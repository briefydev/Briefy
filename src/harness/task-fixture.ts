// A repo with one finished task whose branch holds a real commit — what everything in the results loop acts on.
//
// It was `reclaim.test.ts`'s own helper until the merge card needed the same thing (R7, and jscpd is a gate):
// a second copy of eighteen lines of git and store setup is two fixtures that drift, and what they set up is
// the *product's* shape, not either test's.
import type { Origin } from '../memory/work-origin.js';
import { fakeDone } from './completion-fixture.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PROGRESS } from '../core/budgets.js';
import { createBus, type EventBus, type KeptFile, type Stamped } from '../core/events.js';
import { openStore, type Store, type TaskRow } from '../memory/store.js';
import { createAsker, type Asker } from './ask.js';
import { createWorktree, uncommittedWork, type Worktree } from '../workers/worktree.js';
import { commitFiles, fixtureRepo, NO_RULES, tempRepo } from '../workers/fixture.js';
import { ok, type Result } from '../core/result.js';
import { SCRIPTED } from '../evals/scripted.js';
import { capabilityNamed } from '../evals/kit.js';
import type { AdapterId, WorkerEvent } from '../workers/adapter.js';
import { jailFor, unjailed } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import { emptyReport } from '../workers/report.js';
import { placeOf } from './kept.js';
import { roomDone, type Checked } from './room-done.js';
import type { Verification } from './verify.js';
import { leg, type Progress } from './legs.js';
import { createSwitcher } from './task-switch.js';
import { createWatch } from './watch.js';

/** The switcher of one running task '7', its board the store's row. */
export const switcherOn = (on: { readonly store: Store; readonly bus: EventBus }, lease: Leased): ReturnType<typeof createSwitcher> => createSwitcher({
  ...on, active: new Map([['7', lease]]), switches: new Map(), told: new Map(), interrupt: () => ok('interrupted'),
  board: (id, patch) => { on.store.updateTask(id, patch); },
});

/** A leg over an in-process worker: the real watcher, with no check or head process to stop. */
export const legProgress = (taskId: string, lease: Leased): Progress => ({
  taskId, lease, line: 'do the task', mode: lease.mode, role: 'builder', handoffText: '', prev: null, rotations: 0, briefId: '',
  watch: createWatch(), progress: { stop: () => undefined, history: () => [] }, head: { stop: () => Promise.resolve() },
});

/** Task `taskId`'s worker on `adapter` says `events`, then an empty report, through the real leg relay: no checkout or git. */
export const relayed = async (o: Parameters<typeof leg>[0], taskId: string, events: readonly WorkerEvent[], on: { readonly adapter: AdapterId; readonly input: string; readonly workerId?: string }): Promise<void> => {
  await leg(o, legProgress(taskId, {
    taskId, adapter: on.adapter, model: null, mode: 'implement', port: 0, warm: false, jail: unjailed(),
    worktree: { path: '/r', repo: '/r', branch: 'feat/x', base: '' },
    worker: {
      id: on.workerId ?? 'w', capability: capabilityNamed(on.adapter, 'api'),
      interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
      async *send(): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        for (const event of events) yield event;
        yield { type: 'output', output: emptyReport() };
      },
    },
  }), { input: on.input, onAlert: () => undefined });
};

/** git in a checkout, as the test user: the identity is the repo's, never the machine's (CI has none). */
export const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });

/** What the board says about this task now — what a command left behind, read back off the store. */
export const board = (store: Store, id: string): TaskRow | undefined => {
  const rows = store.tasks();
  return rows.ok ? rows.value.find((r) => r.id === id) : undefined;
};

/** One run of a trivial check under a progress watch (`progress.ts`): the tree read, `test -f`, the tree read again.
 *  Measured at 65–125 ms from the run's start to its verdict at load 13, and at load 36–57 23–236 ms from the timer
 *  to the run's start and 56–322 ms from there to its verdict (2026-10-16): this is that many times over. */
const CHECK_RUN_MS = 1500;
/** The clock the waits below allow for: the product's, also in a case that quickens the watch (`budgets-fixture.ts
 *  quickWatch`). The machine and its file events are no faster there, and a wait for something ends when it comes. */
const QUIET_MS = 2000, POLL_MS = 5000;
/** Enough for the quiet window and one run of a trivial check. */
export const ONE_RUN_MS = QUIET_MS + CHECK_RUN_MS;
/** A write's verdict, whether the watch heard it or not: up to a poll before a write fs.watch lost is found, its quiet
 *  window, that window once more because a late event inside it starts it again (`progress.ts schedule`), and a run.
 *  At load 36–57, 63 writes (2026-10-16): the event 22 ms–6.7 s late where it came at all (38), the poll first for 36;
 *  32 windows started again; each red's verdict 2.2–7.9 s on. Every event late is one more restart, so this is a
 *  measured envelope, not a bound FSEvents promises. */
export const JUDGED_MS = POLL_MS + QUIET_MS + ONE_RUN_MS;
/** How long a case that expects no verdict waits for one, on the clock its watch runs at: a poll, the window twice, a run. */
export const UNJUDGED_MS = PROGRESS.pollMs + PROGRESS.quietMs + PROGRESS.quietMs + CHECK_RUN_MS;
/** The verdict on a checkout's first write: its window also starts again on the checkout's own startup writes, and the
 *  watch's first run, on the tree before it, may still be under way — measured up to 10.7 s on, through 8 restarts. */
export const FIRST_JUDGED_MS = JUDGED_MS + ONE_RUN_MS;

export type Ready = { readonly repo: string; readonly store: Store; readonly path: string; readonly id: string };

/** The ready task's branch, as its row holds it. */
export const branchOf = (r: Ready): string => board(r.store, r.id)?.branch ?? '';

/** A store of its own, with one task filed in it. */
export const filedTask = (brief: string, db = ':memory:', origin?: Origin): { readonly store: Store; readonly id: string } => {
  const opened = openStore(db);
  if (!opened.ok) throw new Error('no store');
  const filed = origin === undefined ? opened.value.addTask(brief, 'run') : opened.value.addTaskFrom(origin, brief, 'run');
  if (!filed.ok) throw new Error('no task');
  return { store: opened.value, id: filed.value };
};

/** A repo that lands by rebase, set up in `readyTask`'s `before`; `more` runs after, in the same repo. */
export const landsByRebase = (more: (repo: string) => void = () => undefined) => (repo: string): void => {
  writeFileSync(join(repo, '.briefy.json'), '{"checks":[],"merge":"rebase"}\n');
  git(repo, ['commit', '-q', '-am', 'land by rebase']);
  more(repo);
};

/** `before` shapes the repo before the task's checkout is cut from it — what a test about the repo's own files needs.
 *  `verification` is what its completion records its checks ran and kept: a pass with no checks unless said. */
export const readyTask = async (o: { readonly before?: (repo: string) => void; readonly verification?: Verification; /** The store's file, for a test that opens it again. */ readonly db?: string; /** The door it was filed through. */ readonly origin?: Origin } = {}): Promise<Ready> => {
  const repo = await tempRepo();
  o.before?.(repo);
  const { store, id } = filedTask('add a file', o.db, o.origin);
  // The shape the pool cuts (§5): `<type>/<slug>`, the industry's and not Briefy's. A bare `task-1` is a name
  // the product cannot produce any more — and one whose ref sits straight in `refs/heads`, which is the one
  // place a worker is never opened for (`workers/own-refs.ts`), so a fixture using it would prove nothing.
  const w = await createWorktree(repo, `feat/task-${id}`, NO_RULES, { fresh: true });
  if (!w.ok) throw new Error('no worktree');
  // A real change, not an empty commit: an empty merge has nothing to revert, so `^Z` would fail for a reason
  // that has nothing to do with what is being tested.
  writeFileSync(join(w.value.path, 'WORK.md'), 'the worker wrote this\n');
  // The worker's own file, not `-A`: a checkout also holds what Briefy put there, and that is not the work.
  git(w.value.path, ['add', 'WORK.md']);
  git(w.value.path, ['commit', '-q', '-m', 'work']);
  // Stamped with the repo, as `forRepo` stamps every task the daemon files (A8): `/drop` reclaims through it.
  const saved = fakeDone(store, id, { branch: w.value.branch, worktree: w.value.path, base: w.value.base, summary: 'did it', repo, ...(o.verification === undefined ? {} : { verification: o.verification }) });
  if (!saved.ok) throw saved.error;
  return { repo, store, path: w.value.path, id };
};

/** A file a check kept, as `kept.ts` keeps one: `bytes` in `store` where their fingerprint puts them, and its record. */
export const keptInStore = async (store: string, path: string, bytes: string, facts?: KeptFile['facts']): Promise<KeptFile> => {
  const sha256 = createHash('sha256').update(bytes).digest('hex'), { at } = placeOf({ path, sha256 });
  await mkdir(dirname(join(store, at)), { recursive: true });
  await writeFile(join(store, at), bytes, { mode: 0o600 });
  return { path, sha256, bytes: Buffer.byteLength(bytes), at, ...(facts === undefined ? {} : { facts }) };
};

/** A plain folder of three small text files and no git: what a first setup of a folder starts from. */
export const plainFolder = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'briefy-plain-'));
  for (const f of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(root, f), f);
  return root;
};

/** A sha256 in hex: 64 characters, a pair at a time. */
const HEX_PAIRS = 32;
/** A deck a race's `deck` check kept, drawn: `pages` pages and a contact sheet, named by `sha`. */
export const deckKept = (sha: string, pages: number): KeptFile => ({ path: 'out/deck.pdf', sha256: sha.repeat(HEX_PAIRS), bytes: 2048, at: `${sha}/x/deck.pdf`, facts: { pages }, sheet: `${sha}/x/sheet.png` });

/** A verification whose render passed and kept `kept` — beside a check that did not pass, where it is `red`. */
export const keptBy = (kept: readonly KeptFile[], o: { readonly red?: true } = {}): Verification =>
  ({ passed: o.red !== true, checks: [{ name: 'render', ok: true, evidence: 'rendered', kept: [...kept] }, ...(o.red === true ? [{ name: 'lint', ok: false, evidence: 'lint failed' }] : [])] });

/** One card, as a client would see it: what it asked, what it offered, and what each answer was said to cost. */
export type Card = { readonly text: string; readonly options: readonly string[]; readonly costs: Readonly<Record<string, string>> };

/** An asker that answers every card it is shown with this word, and remembers what it was asked.
 *
 *  Its own helper in `merge-card.test.ts` until E129 drove the same merge; one copy, because what it models is
 *  a client at the keyboard and not either caller's idea of one (R7, and jscpd is a gate). */
export const answering = (word: string): { readonly asker: Asker; readonly bus: EventBus; readonly cards: readonly Card[] } => {
  const bus = createBus();
  const asker = createAsker(bus);
  const cards: Card[] = [];
  bus.subscribe((e) => {
    if (e.type !== 'question.asked') return;
    cards.push({ text: e.text, options: e.options, costs: e.consequences ?? {} });
    asker.answer(e.questionId, word);
  });
  return { asker, bus, cards };
};

/** Every line the PR road says (row 1), in order, as it says them: what E149 and the watch's tests read back. */
export const prLines = (bus: EventBus): string[] => {
  const said: string[] = [];
  bus.subscribe((e) => {
    if (e.type === 'task.alert' && e.kind === 'pr') said.push(e.detail);
  });
  return said;
};

/** The worker commits once more in `dir`: MORE.md, under the subject `more` and each of `body` as a paragraph. */
export const commitMore = (dir: string, ...body: readonly string[]): void => {
  writeFileSync(join(dir, 'MORE.md'), 'more\n');
  git(dir, ['add', 'MORE.md']);
  git(dir, ['commit', '-q', '-m', 'more', ...body.flatMap((b) => ['-m', b])]);
};

/** A bare `origin` beside the repo, for the PR road's pushes; its path comes back. */
export const bareOrigin = (repo: string, folder = tmpdir()): string => {
  const bare = mkdtempSync(join(folder, 'briefy-origin-'));
  git(bare, ['init', '-q', '--bare', '-b', 'main']);
  git(repo, ['remote', 'add', 'origin', bare]);
  return bare;
};

/** The repo's own notes, as a test repo keeps them in AGENTS.md (rows 52-53): three lines a task, a fix or you edit. */
export const NOTES = 'line one\nline two\nline three\n';

/** An edit to the repo's own AGENTS.md, committed in `dir`: in a task's checkout the way a worker makes it — the text
 *  changed beside Briefy's block, then staged by Briefy's own reading (`uncommittedWork`) — and in yours as you do. */
export const editNotes = async (dir: string, from: string, to: string): Promise<void> => {
  const file = join(dir, 'AGENTS.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));
  await uncommittedWork(dir);
  git(dir, ['commit', '-qam', `the notes: ${to}`]);
};

/** A repo that keeps `NOTES` as its own AGENTS.md, beside `files`, and a task's checkout of it cut as the pool cuts one:
 *  with Briefy's block in it, read back (`keptNotes`) before anything moves it. */
export const notedCheckout = async (files: Readonly<Record<string, string>> = {}): Promise<{ readonly repo: string; readonly w: Worktree; readonly block: string }> => {
  const repo = await fixtureRepo({ 'AGENTS.md': NOTES, ...files }, 'the repo’s own notes');
  const cut = await createWorktree(repo, 'feat/notes', NO_RULES, { fresh: true, detach: true });
  if (!cut.ok) throw cut.error;
  return { repo, w: cut.value, block: await keptNotes(cut.value.path) };
};

/** How Briefy's block opens: its start line, then its seal. */
const BLOCK_OPENS = '<!-- briefy:managed start -->\n<!-- briefy:rules ';

/** A checkout's AGENTS.md as Briefy keeps it (rows 52-53), read back: Briefy's block, where the file is the repo's text
 *  as HEAD has it with that block beside it, git leaves the file alone and nothing of it is uncommitted — else what
 *  differs, and the file. The bit is read first: `uncommittedWork` sets it on a file holding Briefy's seal. */
export const keptNotes = async (dir: string): Promise<string> => {
  const disk = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
  const theirs = `${git(dir, ['show', 'HEAD:AGENTS.md']).trimEnd()}\n\n`;
  const bit = git(dir, ['ls-files', '-v', '--', 'AGENTS.md']).slice(0, 1);
  const left = await uncommittedWork(dir);
  const said = left.ok ? left.value : left.error.message;
  return disk.startsWith(`${theirs}${BLOCK_OPENS}`) && bit === 'S' && said === '' ? disk.slice(theirs.length) : `not kept (bit ${bit}, left "${said}"):\n${disk}`;
};

/** A room's `/done` in `repo`'s own checkout on `branch`, for a task filed in `store` with `brief`, its CLI a scripted
 *  one that claims `claimed`: what it gave back, and every line it said. One copy, for the readers of a room's diff and
 *  of its leftover commit's credit alike (R7, and jscpd is a gate). */
export const roomDoneAt = async (o: { readonly store: Store; readonly repo: string; readonly branch: string; readonly base: string; readonly brief: string; readonly claimed: string }): Promise<{ readonly done: Result<Checked, string>; readonly said: readonly string[]; readonly emitted: readonly Stamped[] }> => {
  const filed = o.store.addTask(o.brief, 'implement');
  if (!filed.ok) throw filed.error;
  o.store.updateTask(filed.value, { workerId: 'w-1', branch: o.branch, base: o.base, repo: o.repo });
  const row = board(o.store, filed.value);
  if (row === undefined) throw new Error('no row');
  const bus = createBus();
  const lease: Leased = {
    worker: { id: 'w-1', capability: SCRIPTED, send: async function* () { await Promise.resolve(); }, interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
    worktree: { repo: o.repo, path: o.repo, branch: o.branch, base: o.base },
    adapter: SCRIPTED.id,
    model: null,
    taskId: row.id,
    mode: 'implement',
    jail: jailFor({ backend: 'off', worktree: o.repo, writable: [], net: 'none', home: o.repo, denied: [], guarded: [], vendor: [] }),
    port: 0,
    warm: false,
  };
  const said: string[] = [];
  const emitted: Stamped[] = [];
  bus.subscribe((e) => void emitted.push(e));
  const done = await roomDone({ store: o.store, bus, asker: createAsker(bus), repo: o.repo, say: (_id, line) => said.push(line) }, lease, { ...row, branch: o.branch, landsOn: 'main', base: o.base }, { claimed: () => o.claimed, passed: () => undefined });
  return { done, said, emitted };
};

/** The errors that are a paused worker's own, and how each ends its task. */
export const OWN_ERRORS = [
  ['execution_failed: the process crashed', 'task.failed', {}],
  ['authentication_failed: the login expired', 'task.paused', { cause: { kind: 'login' } }],
] as const;

/** A repository whose declared checks are none, so a task's report meets the verifier alone. */
export const checklessRepo = async (): Promise<string> => {
  const cwd = await tempRepo();
  await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [] }) }, 'Declare checks');
  return cwd;
};
