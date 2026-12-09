// E142 — **a failed merge is kept** (2026-09-22 drive, row 7).
//
// The drive: `/merge 2` on a task whose branch had nothing to land. The daemon answered `merge failed and was
// aborted: On branch main nothing to commit, working tree clean`; the line was drawn for ~3 s on the transient
// row above the composer and then deleted itself. Captured 8 s later the screen showed complete silence — twice —
// and a developer who reads silence after asking for a merge concludes the merge happened. A merge that *lands*
// is on the board and `^Z` can still reach it; the one that did not was durable nowhere at all.
//
// One cause under it. `orError` flattened the command's `Result` at the front's own door, so the one fact that
// decides where an answer belongs — did it work — was gone before the turn reached the bus, and every refusal
// arrived as ordinary answer text. The client then picked the surface off the line that was **typed**
// (`surfaces.ts`: `/merge` → toast), which is right for "merged task #1 into main" and wrong for a refusal.
// Three things followed from that one guess: the words expired with the corner, the dot was drawn **ok**-coloured
// (`toastOf` reads a non-empty undo as success), and the body offered `^Z undoes the merge` over an event tail
// whose newest `task.merged` belonged to some earlier merge entirely.
//
// So: real git, the real `/merge`, three of its endings, each read the way a client reads it — off the bus, off
// the conversation the reducer keeps, and off the corner the engine says it in. And the fourth ending, a merge
// that lands, read the same three ways, because the fix must not turn every outcome into a paragraph.
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import type { Booted } from '../../harness/boot.js';
import { handlersFor } from '../../harness/handlers.js';
import { cornerSaid, type Say } from '../../engine/say.js';
import { createSession, type Session } from '../../engine/session.js';
import { cockpitFrom } from '../../ui/screens/cockpit-live.js';
import { undoOf } from '../../ui/surfaces.js';
import { commitAll, fixtureRepo, gitIn } from '../../workers/fixture.js';
import { caseGroup, clientOn, observed, OK_COLUMN, reading, readyToMerge, runEval, type Checks } from '../kit.js';
import { openEvalFront } from '../front-fixture.js';
import { TEST_CAPS } from '../frame-fixture.js';

const BRANCH = 'briefy/task-1';
const LANDED = 'landed.txt';
const LINE = '/merge 1';
const WINDOW = 200_000;
const AT = 1_000;
const COLS = 160;
const ROWS = 44;
/** What a refusal leaves in the conversation: the line that asked, and the reason — both halves (`state.ts`). */
const BOTH_HALVES = 2;

/** A repo with one declared check, green or red as the case needs it. Green is the ordinary repo: the merge's own
 *  gate is not what cases 1–3 are about. Red is case 5, where the merge is made on a trial and never lands (S121). */
const repoWith = (check: 'green' | 'red'): Record<string, string> => ({
  '.briefy.json': JSON.stringify({ checks: [{ name: 'guard', run: `node -e "process.exit(${check === 'green' ? '0' : '1'})"` }] }),
  'README.md': 'e142\n',
});

type Drove = {
  readonly b: Booted;
  readonly repo: string;
  readonly seen: readonly Stamped[];
  readonly out: { readonly ok: boolean; readonly said: string };
  readonly before: string;
  readonly head: string;
  readonly state: string;
};

/** One finished task on its own branch, and `/merge 1` really typed at the front.
 *
 *  `work` is the one line the three endings differ by. **An empty commit is the drive's own shape**: the branch is
 *  ahead of `main`, so `mergeTarget`'s `is-ancestor` lets it through, and then `git merge --squash` stages nothing
 *  and `git commit` answers "nothing to commit, working tree clean" — which is, to the word, what the drive read
 *  and then lost. A real file is the merge that lands. */
const drove = async (o: { readonly check: 'green' | 'red'; readonly work: 'nothing' | 'a file' }): Promise<Drove> => {
  const repo = await fixtureRepo(repoWith(o.check), 'init');
  gitIn(repo, ['checkout', '-q', '-b', BRANCH]);
  if (o.work === 'a file') {
    await writeFile(join(repo, LANDED), 'the work\n');
    commitAll(repo, 'do the work');
  } else gitIn(repo, ['commit', '-q', '--allow-empty', '-m', 'looked, and changed nothing']);
  gitIn(repo, ['checkout', '-q', 'main']);
  const { b, seen } = observed(await openEvalFront(repo));
  readyToMerge(b, { id: '1', branch: BRANCH, summary: `added ${LANDED}` });
  const before = gitIn(repo, ['rev-parse', 'HEAD']);
  // The composer's own door: `/merge 1` as a developer types it, through the real front and the real git.
  const r = await b.front.run(LINE);
  const rows = b.store.tasks();
  return {
    b,
    repo,
    seen: [...seen],
    out: { ok: r.ok, said: r.ok ? r.value.text : r.error },
    before,
    head: gitIn(repo, ['rev-parse', 'HEAD']),
    state: rows.ok ? (rows.value.find((row) => row.id === '1')?.state ?? '') : '',
  };
};

/** The turn events the client is given, in the order the bus emitted them. */
const turnOf = (d: Drove): readonly Stamped[] => d.seen.filter((e) => e.type.startsWith('turn.'));
const kindsIn = (d: Drove): readonly string[] => turnOf(d).map((e) => e.type);
/** What a `turn.error` on the bus said, or '' where there was none. */
const refusalIn = (d: Drove): string => {
  const said = turnOf(d).find((e) => e.type === 'turn.error');
  return said?.type === 'turn.error' ? said.message : '';
};

// ── the client, built as the launcher builds it, and driven with the turn the daemon really emitted ───────────

type Toast = NonNullable<ReturnType<typeof cockpitFrom>['toasts']>[number];
type Read = { readonly lines: readonly string[]; readonly drawn: readonly string[]; readonly toasts: readonly Toast[] };

/** A client built the way the launcher builds one, attached to this repo and holding nothing: the tail is
 *  replayed by hand below, one event at a time, so the corner and the reducers see them in the loop's order. */
const sessionOn = (d: Drove): Session =>
  createSession(
    { client: clientOn(handlersFor(d.b).handlers), caps: TEST_CAPS, windowTokens: WINDOW, repo: d.repo, folder: d.repo, candidate: 'fake:one', adapters: [], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [] },
    { cols: COLS, rows: ROWS },
  );

/** Every surface of the client that could carry this turn, read off **one** session driven exactly as the loop
 *  drives it: the corner first and the reducers after, because the reducer is what clears `quiet` and a turn that
 *  refused clears it on the very event the corner is there to say (`say.ts`). */
const readOn = (d: Drove, reader = false): Read => {
  const s = sessionOn(d);
  const outcomes: ReturnType<typeof s.frame>['extra']['outcomes'][number][] = [];
  // `createSay`'s own two halves, so what `cornerSaid` decides is read exactly as the loop would act on it: the
  // transcript's copy unless the caller says quiet, and the card in the corner. What the drive's green dot and
  // its `^Z undoes the merge` were wrong about is the second; whether a screen reader hears one sentence or two
  // is the first. The `at` stamp is the only thing here that stands in for anything.
  const say: Say = (text, undo, o) => {
    if (o?.quiet !== true) s.dispatch({ type: 'local.note', text });
    outcomes.push({ text, at: AT, undo: undo ?? '', ...(o?.note === undefined ? {} : { note: o.note }) });
  };
  for (const e of turnOf(d)) {
    cornerSaid(s, e, { say, reader });
    s.event(e);
  }
  s.setExtra((x) => ({ ...x, outcomes }));
  s.set({ now: AT });
  const view = cockpitFrom(s.frame());
  return {
    lines: s.state().screen.lines.map((l) => `${l.kind}: ${'text' in l ? l.text : ''}`),
    drawn: (view.dock?.lines ?? []).map((cells) => cells.map((c) => c.text).join('')),
    toasts: view.toasts ?? [],
  };
};

const cornerOf = (r: Read): string => r.toasts.map((t) => `[${t.note ?? 'no dot'}] ${t.text}${t.body === undefined ? '' : ` ⟨${t.body}⟩`}`).join('\n');
const saw = (d: Drove, r: Read): string =>
  [`bus:     ${kindsIn(d).join(' → ')}`, `answer:  ${d.out.ok ? 'ok' : 'refused'} · ${d.out.said.split('\n')[0] ?? ''}`, `lines:   ${r.lines.join(' | ') || '(nothing in the conversation)'}`, `corner:  ${cornerOf(r) || '(nothing said)'}`, `row:     #1 ${d.state}`].join('\n');

/** A stand: one merge really attempted, and the one client reading of it its cases share. The three refusal
 *  cases below are three readings of **one** merge and not three merges — the drive's screen was one moment. */
type Stand = { readonly d: Drove; readonly r: Read };
const stood = async (o: Parameters<typeof drove>[0]): Promise<Stand> => {
  const d = await drove(o);
  return { d, r: readOn(d) };
};

// ── 1. a merge that could not land says so, where a merge that landed would have ─────────────────────────────

const couldNotLand = ({ d, r }: Stand): Checks & { readonly ok: boolean } =>
  reading('the drive’s own merge, refused', saw(d, r), [
    // The bus, first: the refusal is on it as the word a turn that did not work has always had.
    ['the bus carries the refusal as a turn that did not work', kindsIn(d).includes('turn.error')],
    ['…and not as an answer, which is what made it indistinguishable from a merge that landed', !kindsIn(d).includes('turn.delta')],
    ['the front says it refused, rather than answering with the reason as prose', !d.out.ok],
    ['it is the drive’s own failure, in git’s own words', refusalIn(d).includes('nothing to commit, working tree clean')],
    ['…and it names the task, because the corner draws one line with nothing above it', refusalIn(d).includes('task #1')],
    ['…and says the merge was taken back, not left half-done', refusalIn(d).includes('aborted')],
    // Nothing happened, which is the whole reason the words have to survive.
    ['the developer’s checkout has not moved', d.head === d.before],
    ['the branch’s work is not in their tree', !existsSync(join(d.repo, LANDED))],
    ['the row is still waiting to be merged', d.state === 'done'],
    ['and nothing on the bus says a merge happened', !d.seen.some((e) => e.type === 'task.merged')],
  ]);

// ── 2. the conversation keeps it, under the line that asked for it ───────────────────────────────────────────

const theConversationKeepsIt = ({ d, r }: Stand): Checks & { readonly ok: boolean } =>
  reading('the conversation, after the corner’s clock has run out', saw(d, r), [
    // Both halves, or neither (`state.ts surfaced`): a quiet turn draws no `❯` row on the promise that its answer
    // is going somewhere else, so the moment that promise is broken the line comes with the reason.
    ['the refusal is in the conversation, which is the one place that does not expire', r.lines.length === BOTH_HALVES],
    ['…under the line that earned it, so a minute later it still says which merge', r.lines[0] === `you: ${LINE}`],
    ['…and the reason is the daemon’s own sentence', (r.lines[1] ?? '').startsWith('failed: ') && (r.lines[1] ?? '').includes('nothing to commit')],
    ['it reaches the screen, and not only the state behind it', r.drawn.some((l) => l.includes(LINE)) && r.drawn.some((l) => l.includes('aborted'))],
  ]);

// ── 3. the corner still says it — in red, and offering nothing it cannot honour ──────────────────────────────

const theCornerSaysItInRed = ({ d, r }: Stand): Checks & { readonly ok: boolean } => {
  const toast = r.toasts[0];
  return reading('the corner', saw(d, r), [
    ['the corner still says it, because that is where you are looking when it lands', r.toasts.length === 1],
    ['it reads as a refusal in words, whatever the terminal can colour', (toast?.text ?? '').startsWith('rejected:')],
    ['…and the dot is the failing one, where the drive drew the ok-coloured one', toast?.note === 'fail'],
    // `undoOf` reads the **typed line**, so it answered `the merge` for a merge that never happened; `^Z` reads
    // the event tail, whose newest `task.merged` is then some earlier merge of some other task's work.
    ['`^Z` is not offered over a merge that did not happen', !(toast?.body ?? '').includes('undoes')],
    ['…though the line alone still says it would be, which is what the corner used to be told', undoOf(LINE) === 'the merge'],
    // Said **once**, wherever you are reading it. `say`'s note is the transcript's copy and reader mode takes it,
    // because a screen reader has no corner and no toasts — but the conversation keeps a refusal for every client
    // now, so that note would be the same sentence a second time.
    ['a screen reader, which has no corner, is told once and not twice', readOn(d, true).lines.join('|') === r.lines.join('|')],
  ]);
};

// ── 4. a merge that lands is still quiet ─────────────────────────────────────────────────────────────────────

const aMergeThatLandsIsQuiet = ({ d, r }: Stand): Checks & { readonly ok: boolean } => {
  const toast = r.toasts[0];
  return reading('a merge that landed', saw(d, r), [
    ['the merge runs', d.out.ok && d.out.said.includes('merged task #1')],
    ['the work is in the developer’s checkout', existsSync(join(d.repo, LANDED))],
    ['the board says merged', d.state === 'merged'],
    // The quiet is not withdrawn wholesale — only a refusal breaks it. An outcome is still not a paragraph in
    // the middle of a conversation (pass 4 §2); the board is where a merge that happened is read.
    ['the bus carries it as an answer, not as a turn that failed', kindsIn(d).includes('turn.delta') && !kindsIn(d).includes('turn.error')],
    ['nothing of it is written into the conversation', r.lines.length === 0],
    ['the corner says it, once', r.toasts.length === 1 && (toast?.text ?? '').includes('merged task #1')],
    ['…and offers the undo it really can honour', toast?.note === 'ok' && (toast.body ?? '').includes('^Z undoes the merge')],
  ]);
};

// ── 5. and the merge the repo's own checks refused is kept too ───────────────────────────────────────────────

const refusedByTheGateIsKeptToo = ({ d, r }: Stand): Checks & { readonly ok: boolean } =>
  reading('a merge the repo’s own gate refused before it landed', saw(d, r), [
    // The gravest of the three, and the one that vanished the same way: the only account of it was three seconds in
    // a corner. It used to land and be reverted; now the gate runs on a trial and the checkout never moves (S121).
    ['the gate refuses it on the merged tree', !d.out.ok && refusalIn(d).includes('red on the merged tree')],
    ['…naming the task and the check that was red', refusalIn(d).includes('task #1') && refusalIn(d).includes('guard')],
    ['the developer’s checkout never moved, so nothing landed', d.head === d.before && !existsSync(join(d.repo, LANDED))],
    ['the row is still waiting, with its branch', d.state === 'done'],
    ['and the account of it is in the conversation, under the line that asked', r.lines.length === BOTH_HALVES && r.lines[0] === `you: ${LINE}`],
  ]);

await runEval<Checks>({
  id: 'e142',
  casesPath: 'src/evals/sets/e142.jsonl',
  defaultLimit: 5,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: a `/merge` that did not happen reaches the bus as a turn that did not work, is kept in the conversation under the line that asked for it, and is said in the corner in red with no undo it cannot honour — while a merge that lands stays as quiet as it ever was',
  run: async () => {
    const refused = await stood({ check: 'green', work: 'nothing' });
    const landed = await stood({ check: 'green', work: 'a file' });
    const reverted = await stood({ check: 'red', work: 'a file' });
    const group = await caseGroup('e142', 'merge-failure-stays', [
      ['e142-01 the refusal is on the wire', () => couldNotLand(refused)],
      ['e142-02 the conversation keeps it', () => theConversationKeepsIt(refused)],
      ['e142-03 the corner says it in red', () => theCornerSaysItInRed(refused)],
      ['e142-04 a merge that lands is still quiet', () => aMergeThatLandsIsQuiet(landed)],
      ['e142-05 refused by the gate, and kept', () => refusedByTheGateIsKeptToo(reverted)],
    ]);
    for (const s of [refused, landed, reverted]) await s.d.b.stop();
    return [group];
  },
});
