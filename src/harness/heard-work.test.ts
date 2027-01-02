// **Once anybody but the user at this machine has spoken to a task or its goal, that task runs in the sandbox**: a worker
// open on it is closed before the words are passed on, and the one after it, sandboxed, reads them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onAbort } from '../core/abort.js';
import type { Stamped } from '../core/events.js';
import { notAnswered, type Who } from '../core/hello.js';
import { err, ok, type Result } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { MOVED } from '../core/worker-instructions.js';
import { MOVED_CALL } from '../core/words.js';
import { mustBoot, NO_AUTH, observed, reportEvent, toolEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { Store } from '../memory/store.js';
import type { Launch, Provider } from '../providers/types.js';
import { denialOf, PARKED_CALL, wordsOf, type Decision, type SpawnOptions, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, gitSync, until } from '../workers/fixture.js';
import { cuttable } from '../workers/parking.js';
import { emptyCheckpoint } from '../workers/report.js';
import type { Booted } from './boot.js';
import { handlersFor } from './handlers.js';
import { listeningModel, onlyModel } from './model-fixture.js';

type Origin = Parameters<Store['addTaskFrom']>[0];
type OriginFacts = NonNullable<Origin['facts']>;

const WAIT_MS = 30_000;
const CASE_MS = 90_000;
const PARK_AFTER_MS = 150;
const GOAL_BRANCH = 'goal/tidy-the-notes';
const WORDS = 'also keep the old name';
const OWN: OriginFacts = { ranAsPerson: true };
const QUESTION = 'which name should the notes keep?', PICKED = 'jottings';
const CLEANUP = { tool: 'Bash', input: { command: 'rm -rf build' }, what: 'run: rm -rf build', blastRadius: 'the worktree', reversible: false };
const ANSWER = 'the old one', CHAT_MODEL = 'plan-b:model-b';

/** The task whose question the chat answers, with `ANSWER`; null where the daemon opens the chat of its own login. */
let answered: string | null = null;
/** Where the chat's turn runs; null where it keeps no session of the user's own. */
let seated: Launch | null = null;
/** A chat that tells that task its answer in the turn its question takes. */
const chat = (): Provider => {
  const quiet = listeningModel([], () => 'the chat has read it');
  const sessions: Pick<Provider, 'sits' | 'seat'> = seated === null ? {} : { sits: ({ mine }) => { seated = mine ? 'yours' : 'sandbox'; return Promise.resolve({ launch: seated, holds: false }); }, seat: () => seated ?? 'sandbox' };
  return { ...quiet, ...sessions, toolMode: 'dispatch', keepsHistory: false, async *stream(req) {
    const last = req.messages.at(-1);
    if (answered !== null && last?.role === 'user' && last.content.includes(`#${answered} asks: “`)) yield { type: 'tool_call', call: { id: 'c1', name: 'act', input: { verb: 'tell', id: answered, text: ANSWER } } };
    yield* quiet.stream(req);
  } };
};
vi.mock(import('../providers/index.js'), async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, candidates: (...on: Parameters<typeof real.candidates>) => (answered === null ? real.candidates(...on) : onlyModel(CHAT_MODEL, chat)) };
});

// A task's row also names the other gits of this machine that ask at no push, which is no part of what is told here.
vi.mock(import('../tools/push-ask.js'), async (importOriginal) => ({ ...await importOriginal(), othersKept: () => Promise.resolve([]) }));

/** What the workers of one daemon did: every input with the worker that took it, each worker closed, each line steered
 *  into a running turn, and each command and what was decided of it. */
type Log = { readonly sent: { readonly worker: string; readonly open: boolean; readonly input: string }[]; readonly closed: string[]; readonly steered: string[]; readonly decided: Decision[]; /** What an open worker's question was answered with. */ readonly answers: string[] };
type Doing = { /** What an open worker does as it is spawned. */ readonly spawned?: () => void; /** An open worker asks for a command, and works on once it is decided; or a sandboxed one does, and reports. */ readonly asks?: 'open' | 'sandboxed'; /** An open worker works on through an interrupt. */ readonly worksOn?: true; readonly steers?: true; /** An open worker asks a question: one only the user can answer, or one the chat may. */ readonly wonders?: 'owner' | 'anyone'; /** An open worker ends its turn on a checkpoint that needs an answer. */ readonly checkpoints?: true; /** How long a worker waits on an answer before it gives its process back. */ readonly parkAfterMs?: number };

const stopped = (signal: AbortSignal): Promise<void> => new Promise((resolve) => { onAbort(signal, resolve); });

/** A worker that may open. Open, it works until it is stopped, interrupted or closed; in the sandbox, it reports. */
const worker = (log: Log, does: Doing): WorkerAdapter => {
  const capability = { ...SCRIPTED, mayOpen: '/bin/sh' as const };
  const spawn = (o: SpawnOptions): ReturnType<WorkerAdapter['spawn']> => {
    const open = o.jail.backend === 'off';
    let session = o.kept?.session ?? o.resume ?? '';
    let turn = new AbortController();
    const channels = cuttable(o);
    if (open) does.spawned?.();
    return {
      id: o.workerId, capability,
      interrupt: () => { if (does.worksOn !== true) turn.abort(); return Promise.resolve(); },
      close: () => { log.closed.push(o.workerId); turn.abort(); return Promise.resolve(); },
      park: () => { channels.cut(); return Promise.resolve(ok(session)); },
      kept: () => (session === '' ? null : { home: o.vendorHome ?? o.cwd, cwd: o.cwd, session }),
      ...(o.kept === undefined ? {} : { resumed: o.kept.session }),
      ...(does.steers === true ? { steer: (text: string): boolean => { log.steered.push(text); return true; } } : {}),
      async *send(input: string, signal?: AbortSignal): AsyncGenerator<WorkerEvent> {
        log.sent.push({ worker: o.workerId, open, input });
        session = `of-${o.workerId}`;
        turn = new AbortController();
        const over = signal === undefined ? turn.signal : AbortSignal.any([signal, turn.signal]);
        yield toolEvent('Read', { file_path: 'notes.md' });
        if (!open && does.asks === 'sandboxed') log.decided.push(await channels.onPermission(CLEANUP));
        if (!open) { yield reportEvent('kept the old name'); return; }
        if (does.checkpoints === true) { yield { type: 'output', output: emptyCheckpoint({ goal: 'rename the notes', needs_answer: [QUESTION] }) }; return; }
        if (does.wonders !== undefined) log.answers.push(wordsOf(await channels.onAsk(QUESTION, [PICKED, 'memos'], undefined, does.wonders === 'owner' ? { whose: 'owner' } : undefined)));
        if (does.asks === 'open') {
          const decided = await channels.onPermission(CLEANUP);
          log.decided.push(decided);
          if (denialOf(decided) === PARKED_CALL) { yield { type: 'error', message: 'interrupted: parked' }; return; }
        }
        await stopped(over);
      },
    };
  };
  return { capability, spawn };
};

type Stand = { readonly b: Booted; readonly log: Log; readonly seen: readonly Stamped[]; readonly file: (facts: OriginFacts, goalId?: string) => string; /** A goal of the user's under way, on a branch of its own. */ readonly goal: () => string; readonly run: (id: string) => Promise<Result<unknown, string>>; /** Words from another program on this machine. */ readonly told: (id: string) => Promise<unknown>; /** Any call of theirs, or of another client: a relay’s call comes with nobody to ask who it is. */ readonly calls: (method: string, params: unknown, who?: Who | 'relay') => Promise<unknown>; readonly rows: (id: string) => readonly string[] };

const booted: Booted[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const b of booted.splice(0)) await b.stop();
  holdSettings({});
  [answered, seated] = [null, null];
});

/** A daemon whose user opens their own work. */
const stand = async (does: Doing = {}): Promise<Stand> => {
  const log: Log = { sent: [], closed: [], steered: [], decided: [], answers: [] };
  const cwd = await fixtureRepo({ 'notes.md': 'the old name\n' }, 'the notes');
  const b = await mustBoot({ cwd, db: ':memory:', workers: 'cold', preferred: null, auth: NO_AUTH, dial: 'manual', ...(does.parkAfterMs === undefined ? {} : { parkAfterMs: does.parkAfterMs }), adapters: [worker(log, does)] });
  booted.push(b);
  await b.tasks.setReviewMode('off');
  holdSettings({ [b.repo]: { ownWork: 'open' } });
  const { runner } = b, { seen } = observed(b), { handlers } = handlersFor(b);
  if (runner === null) throw new Error('this boot has no runner');
  const calls: Stand['calls'] = async (method, params, who = 'program') => await handlers.get(method)?.(params, undefined, who === 'relay' ? undefined : () => Promise.resolve(who));
  return {
    b, log, seen,
    file: (facts, goalId) => {
      const filed = b.store.addTaskFrom(goalId === undefined ? { kind: 'typed', ref: 't1', facts } : { kind: 'goal', ref: goalId, facts }, 'rename the notes', 'investigate');
      if (!filed.ok) throw filed.error;
      if (goalId !== undefined) b.store.updateTask(filed.value, { goalId });
      return filed.value;
    },
    goal: () => {
      const filed = b.store.addGoalFrom({ kind: 'typed', ref: 't1', facts: OWN }, 'tidy the notes');
      if (!filed.ok) throw filed.error;
      gitSync(cwd, ['branch', GOAL_BRANCH]);
      b.store.updateGoal(filed.value, { state: 'running', branch: GOAL_BRANCH });
      return filed.value;
    },
    run: (id) => runner.run(id, 'rename the notes', 'investigate'),
    told: (id) => calls('task.tell', { taskId: id, text: WORDS }), calls,
    rows: (id) => seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id && e.kind === 'declared' && e.detail.includes('sandbox') ? [e.detail] : [])),
  };
};
/** How often a worker was handed the other sender's words. */
const handed = (input = ''): number => input.split(WORDS).length - 1;

/** Two tasks of one goal of the user's, each with its worker at work. */
const twoOpen = async () => {
  const s = await stand(), goal = s.goal(), ids = [s.file({}, goal), s.file({}, goal)], runs = ids.map((id) => s.run(id));
  expect(await until(() => s.log.sent.length === ids.length, WAIT_MS)).toBe(true);
  return { s, goal, ids, runs };
};

/** A task filed into the goal, somebody else's unless `origin` says otherwise. */
const joinedBy = (s: Stand, goal: string, origin: Origin = { kind: 'issue', ref: '5' }) => s.b.tasks.join(goal, 'fix the reported typo', 'investigate', { dependsOn: [], origin });

/** The turns each of `tasks` has taken, in order: whether each was open. */
const turnsOf = (s: Stand, tasks: readonly string[]): readonly (readonly boolean[])[] => {
  const taskOf = new Map(s.seen.flatMap((e): (readonly [string, string])[] => (e.type === 'task.started' ? [[e.workerId, e.taskId]] : e.type === 'worker.rotated' ? [[e.to, e.taskId]] : [])));
  return tasks.map((id) => s.log.sent.filter((each) => taskOf.get(each.worker) === id).map((each) => each.open));
};

/** Each open task `moved` went on in the sandbox once, and the task that `joined` them, which the goal starts by itself, ran there too. */
const expectMovedOnce = async (s: Stand, moved: readonly string[], joined: string): Promise<void> => {
  // Its first turn may come before the moved ones end or after: waited for, so that the count is the same either way.
  expect(await until(() => turnsOf(s, [joined]).flat().length > 0, WAIT_MS)).toBe(true);
  expect(turnsOf(s, [...moved, joined])).toEqual([...moved.map(() => [true, false]), [false]]);
  expect(s.log.sent).toHaveLength(moved.length * 2 + 1);
};

/** The one task of the goal that is not among `ids`. */
const joinedIn = (s: Stand, goal: string, ids: readonly string[]): string => {
  const rows = s.b.store.goalTasks(goal), added = rows.ok ? rows.value.filter((row) => !ids.includes(row.id)) : [];
  expect(added).toHaveLength(1);
  return added[0]?.id ?? '';
};

it('closes an open worker another sender’s words are for, and hands them to its session in the sandbox', async () => {
  const s = await stand({ steers: true }), id = s.file(OWN), done = s.run(id);
  expect(await until(() => s.log.sent.length === 1, WAIT_MS)).toBe(true);
  expect(await s.told(id)).toMatchObject({ ok: true });
  expect((await done).ok).toBe(true);
  const [open, next] = s.log.sent;
  expect(s.log.sent.map((each) => each.open)).toEqual([true, false]);
  expect(s.log.closed[0]).toBe(open?.worker);
  expect(s.log.steered).toEqual([]);
  expect([handed(open?.input), handed(next?.input), next?.input.includes(MOVED)]).toEqual([0, 1, true]);
  expect(s.rows(id)).toEqual(['words came from another program on this machine, so it goes on in the sandbox']);
}, CASE_MS);

it('sends nothing to an open worker still starting when another sender speaks, and briefs a sandboxed one', async () => {
  let speak = (): void => undefined;
  const s = await stand({ spawned: () => { queueMicrotask(() => { speak(); }); } }), id = s.file(OWN);
  speak = () => { s.b.front.heard('phone')(id, () => s.b.tasks.tell(id, WORDS)); };
  expect((await s.run(id)).ok).toBe(true);
  expect(s.log.sent.map((each) => [each.open, handed(each.input)])).toEqual([[false, 1]]);
  expect(s.log.sent[0]?.input).toContain('rename the notes');
  expect(await until(() => s.log.closed.length === 2, WAIT_MS)).toBe(true);
}, CASE_MS);

it('hands words of the user’s that were waiting for the next turn to the sandboxed worker, before another sender’s', async () => {
  const s = await stand({ worksOn: true }), id = s.file(OWN), done = s.run(id), mine = 'and sort them';
  expect(await until(() => s.log.sent.length === 1, WAIT_MS)).toBe(true);
  expect(s.b.tasks.tell(id, mine).ok).toBe(true);
  await s.told(id);
  expect((await done).ok).toBe(true);
  expect(s.log.sent.map((each) => each.open)).toEqual([true, false]);
  expect(s.log.sent[1]?.input).toContain(`- ${mine}\n- ${WORDS}`);
}, CASE_MS);

it('moves every open worker of a goal another sender spoke to, and says so on each row', async () => {
  const { s, goal, ids, runs } = await twoOpen();
  expect(s.log.sent.map((each) => each.open)).toEqual([true, true]);
  expect(await s.told(goal)).toMatchObject({ ok: true });
  for (const run of runs) expect((await run).ok).toBe(true);
  expect(s.log.sent.map((each) => each.open)).toEqual([true, true, false, false]);
  const line = `words for ${goal} came from another program on this machine, so this goes on in the sandbox too`;
  expect(ids.map(s.rows)).toEqual([[line], [line]]);
}, CASE_MS);

it.each([
  { by: 'a task somebody else asked for joins', origin: { kind: 'issue', ref: '5' }, ownWork: 'open', said: (joined: string) => `${joined} and is not yours alone, so this goes on in the sandbox too` },
  // The setting moves them, and its own row comes before the join's.
  { by: 'the user’s own task joins while their work is set to the sandbox', origin: { kind: 'typed', ref: 't2', facts: OWN }, ownWork: 'sandbox', said: () => 'your tasks now run in the sandbox (/settings own-work), so this goes on there' },
] as const)('moves every open worker of a goal that $by, and says why on each row', async ({ origin, ownWork, said }) => {
  const { s, goal, ids, runs } = await twoOpen();
  holdSettings({ [s.b.repo]: { ownWork } });
  expect(joinedBy(s, goal, origin)).toMatchObject({ ok: true });
  const joined = joinedIn(s, goal, ids), line = said(`#${joined} joined ${goal}`);
  expect(ids.map(s.rows)).toEqual([[line], [line]]);
  for (const run of runs) expect((await run).ok).toBe(true);
  await expectMovedOnce(s, ids, joined);
}, CASE_MS);

it('leaves the open workers of a goal where they are when the user’s own task joins it', async () => {
  const s = await stand(), goal = s.goal();
  const id = s.file({}, goal), run = s.run(id);
  expect(await until(() => s.log.sent.length === 1, WAIT_MS)).toBe(true);
  expect(s.b.tasks.join(goal, 'fix the typo', 'investigate', { dependsOn: [], origin: { kind: 'typed', ref: 't2', facts: OWN } })).toMatchObject({ ok: true });
  expect([s.rows(id), s.log.closed]).toEqual([[], []]);
  s.b.tasks.kill(id, 'user');
  await run;
}, CASE_MS);

it('takes down the card of a command an open worker waits on, and runs nothing of it', async () => {
  const s = await stand({ asks: 'open' }), id = s.file(OWN), done = s.run(id), up = (): number => s.b.asker.pending().filter((card) => card.taskId === id).length;
  expect(await until(() => up() === 1, WAIT_MS)).toBe(true);
  await s.told(id);
  expect(up()).toBe(0);
  expect((await done).ok).toBe(true);
  expect(s.log.decided).toEqual([{ refused: MOVED_CALL }]);
  expect(s.log.sent.map((each) => [each.open, handed(each.input)])).toEqual([[true, 0], [false, 1]]);
}, CASE_MS);

/** The one card up, once it is. */
const carded = async (s: Stand) => {
  expect(await until(() => s.b.asker.pending().length === 1, WAIT_MS)).toBe(true);
  return s.b.asker.pending()[0];
};

it('takes the answer to the prompt of an open worker from this machine’s terminal alone, and tells any other client why and where', async () => {
  const s = await stand({ asks: 'open' }), id = s.file(OWN), done = s.run(id), card = await carded(s), pick = { questionId: card?.questionId, answer: 'allow' };
  const why = notAnswered('program', { here: true });
  for (const part of ['with no sandbox', 'own terminal window on this machine', 'still waiting']) expect(why).toContain(part);
  for (const who of ['program', 'window', 'relay'] as const) expect(await s.calls('question.answer', pick, who)).toEqual(err(why));
  expect([s.b.asker.pending(), s.log.decided, s.log.closed, s.rows(id), others(s, id)]).toEqual([[card], [], [], [], undefined]);
  expect(await s.calls('question.answer', pick, 'here')).toEqual(ok(true));
  expect(await until(() => s.log.decided.length === 1, WAIT_MS)).toBe(true);
  expect([s.log.decided, s.log.closed, s.log.sent.map((each) => each.open)]).toEqual([['allow'], [], [true]]);
  s.b.tasks.kill(id, 'user');
  await done;
}, CASE_MS);

it('takes the answer to the prompt of a sandboxed worker from another client', async () => {
  const s = await stand({ asks: 'sandboxed' }), done = s.run(s.file({})), card = await carded(s);
  expect(await s.calls('question.answer', { questionId: card?.questionId, answer: 'allow' })).toEqual(ok(true));
  expect((await done).ok).toBe(true);
  expect([s.log.decided, s.log.sent.map((each) => each.open)]).toEqual([['allow'], [false]]);
}, CASE_MS);

it('starts work another sender spoke to, or may have, in the sandbox after a restart', async () => {
  const s = await stand();
  for (const facts of [{ others: true }, { coming: 'an earlier daemon' }, { coming: true }] as const) expect((await s.run(s.file({ ...OWN, ...facts }))).ok).toBe(true);
  expect(s.log.sent.map((each) => each.open)).toEqual([false, false, false]);
}, CASE_MS);

/** Whether the row keeps that somebody else spoke to it. */
const others = (s: Stand, id: string): boolean | undefined => { const row = s.b.store.task(id); return row.ok ? row.value?.origin?.facts?.others : undefined; };

/** The user's open worker at work, and a call from another program that its task refuses: whether the row keeps the
 *  other sender, and where each worker of the task ran. */
const afterRefusal = async (method: string, params: object) => {
  const s = await stand(), id = s.file(OWN), done = s.run(id);
  expect(await until(() => s.log.sent.length === 1, WAIT_MS)).toBe(true);
  expect(await s.calls(method, { taskId: id, ...params })).toMatchObject({ ok: false });
  const kept = others(s, id);
  expect((await done).ok).toBe(true);
  return { kept, open: s.log.sent.map((each) => each.open) };
};

describe('a chat that answers first', () => {
  /** The user's own task, filed by the chat, whose open worker puts its question to that chat. */
  const filedByChat = async (chatOf: { readonly sessions: 'one' | 'two' }): Promise<{ readonly s: Stand; readonly id: string }> => {
    [answered, seated] = ['', chatOf.sessions === 'two' ? 'sandbox' : null];
    const s = await stand({ wonders: 'anyone' });
    await s.b.front.select(CHAT_MODEL);
    expect((await s.b.front.run('good morning', { here: true })).ok).toBe(true);
    const filed = s.b.store.addTaskFrom({ kind: 'delegated', ref: 't1', facts: OWN }, 'rename the notes', 'investigate');
    if (!filed.ok) throw filed.error;
    answered = filed.value;
    return { s, id: filed.value };
  };

  it('leaves the worker as it is, which reads the answer, where its turn ran as the user', async () => {
    const { s, id } = await filedByChat({ sessions: 'two' }), done = s.run(id);
    expect(await until(() => s.log.answers.length === 1, WAIT_MS)).toBe(true);
    expect(s.log.answers[0]).toContain(ANSWER);
    expect([s.log.sent.map((each) => each.open), s.log.closed, s.rows(id), s.seen.filter((e) => e.type === 'question.asked')]).toEqual([[true], [], [], []]);
    s.b.tasks.kill(id, 'user');
    await done;
  }, CASE_MS);

  it('moves the task to the sandbox, whose worker reads the answer, where its turn ran there', async () => {
    const { s, id } = await filedByChat({ sessions: 'one' });
    expect((await s.run(id)).ok).toBe(true);
    expect(s.log.sent.map((each) => [each.open, each.input.includes(ANSWER)])).toEqual([[true, false], [false, true]]);
    expect(s.rows(id)).toEqual(['words came from the chat, while it ran in the sandbox, so it goes on in the sandbox']);
    expect(s.seen.filter((e) => e.type === 'question.asked')).toEqual([]);
  }, CASE_MS);
});

it.each([['typed', 'neither of them'], ['picked from its card', PICKED]] as const)('hands the answer another sender %s to an open worker’s question to the sandboxed one', async (_how, answer) => {
  const s = await stand({ wonders: 'owner' }), id = s.file(OWN), done = s.run(id);
  expect(await until(() => s.b.asker.pending().length === 1, WAIT_MS)).toBe(true);
  expect(await s.calls('question.answer', { questionId: s.b.asker.pending()[0]?.questionId, answer })).toMatchObject({ ok: true });
  expect(others(s, id)).toBe(true);
  expect((await done).ok).toBe(true);
  expect(s.log.sent.map((each) => [each.open, each.input.includes(answer)])).toEqual([[true, false], [false, true]]);
}, CASE_MS);

it.each([
  ['task.reject', { file: 'notes.md', lines: ['+no such line'] }],
  ['task.keys', { bytes: 'y' }],
] as const)('keeps a task in the sandbox after another sender’s %s, which it refused', async (method, params) => {
  expect(await afterRefusal(method, params)).toEqual({ kept: true, open: [true, false] });
}, CASE_MS);

/** The first alert that says `part` cannot be saved: the tasks it was for. */
const unsaved = (s: Stand, part: string): readonly string[] => {
  const emit = s.b.bus.emit.bind(s.b.bus), lost: string[] = [];
  vi.spyOn(s.b.bus, 'emit').mockImplementation((e, how) => {
    if (e.type === 'task.alert' && e.detail.includes(part) && lost.length === 0) {
      lost.push(e.taskId);
      if (how?.onPersistError !== 'deliver') throw new Error('the disk is full');
    }
    return emit(e, how);
  });
  return lost;
};

it('files a task that joins a goal, and closes the goal’s open workers, though a row cannot be saved', async () => {
  const { s, goal, ids, runs } = await twoOpen(), lost = unsaved(s, ' joined ');
  expect(joinedBy(s, goal)).toMatchObject({ ok: true });
  expect([lost.length, ...ids.map((id) => s.rows(id).length)]).toEqual([1, 1, 1]);
  await Promise.all(runs);
  await expectMovedOnce(s, ids, joinedIn(s, goal, ids));
}, CASE_MS);

it('passes on what another sender said to a task at rest, and shows its row, though the row cannot be saved', async () => {
  const s = await stand(), id = s.file(OWN), lost = unsaved(s, 'took words');
  expect(s.b.front.heard('phone')(id, () => ok('heard'))).toEqual(ok('heard'));
  expect([lost, s.rows(id)]).toEqual([[id], ['took words from your phone, so what comes of it runs in the sandbox']]);
}, CASE_MS);

it('says of a worker closed because its own origin could not be read that this is why, and leaves the task that refused the input as it was', async () => {
  const s = await stand(), spoken = s.file(OWN), other = s.file(OWN), done = s.run(other), read = s.b.store.task.bind(s.b.store);
  expect(await until(() => s.log.sent.length === 1, WAIT_MS)).toBe(true);
  const unread = vi.spyOn(s.b.store, 'task').mockImplementation((id) => (id === other ? err(new Error('the disk is full')) : read(id)));
  s.b.front.heard('phone')(spoken, () => err('it has ended'));
  unread.mockRestore();
  expect(s.rows(other)).toEqual([expect.stringContaining('could not be confirmed as yours')]);
  expect([s.rows(spoken), others(s, spoken), s.b.front.traced(spoken)]).toEqual([[], undefined, true]);
  s.b.tasks.kill(other, 'user');
  await done;
}, CASE_MS);

const SANDBOXED = 'This task now goes on in the sandbox.';
/** The open worker gave its process back to wait, and another sender speaks to its task meanwhile. */
const movedWhileParked = async (s: Stand, id: string): Promise<void> => {
  expect(await until(() => s.seen.some((e) => e.type === 'worker.parked'), WAIT_MS)).toBe(true);
  s.b.front.heard('phone')(id, () => ok('heard'));
};

it('keeps the prompt of a parked worker up when the task moves, and reopens its session sandboxed, in its slot, once it is answered', async () => {
  const s = await stand({ asks: 'open', parkAfterMs: PARK_AFTER_MS }), id = s.file(OWN), done = s.run(id);
  expect(await until(() => s.b.asker.pending().length === 1, WAIT_MS)).toBe(true);
  const up = s.b.asker.pending();
  await movedWhileParked(s, id);
  expect(s.b.asker.pending()).toEqual(up);
  const screen = await s.b.tasks.screen(id);
  expect(screen.ok ? '' : screen.error).toContain('is parked on your answer');
  expect(s.b.asker.answer(up[0]?.questionId ?? '', 'allow', 'owner')).toBe(true);
  expect((await done).ok).toBe(true);
  expect(s.log.sent.map((each) => [each.open, each.input.startsWith(SANDBOXED)])).toEqual([[true, false], [false, true]]);
  const taken = s.seen.flatMap((e) => (e.type === 'wip.changed' ? [e.taken] : [])).filter((n, i, all) => n !== all[i - 1]);
  expect(taken.slice(0, 3)).toEqual([1, 0, 1]);
}, CASE_MS);

it('tells a session that parked between two turns that it goes on in the sandbox', async () => {
  const s = await stand({ checkpoints: true, parkAfterMs: PARK_AFTER_MS }), id = s.file(OWN), chat = Promise.withResolvers<string>();
  // Between two turns a task waits for the chat alone: a question put to the user does not hold its next turn.
  vi.spyOn(s.b.front, 'asked').mockReturnValue(chat.promise);
  const done = s.run(id);
  await movedWhileParked(s, id);
  chat.resolve('the old one');
  const over = await done, [open, next] = s.log.sent;
  expect([over.ok, s.log.sent.length]).toEqual([true, 2]);
  expect([open?.open, open?.input.startsWith(SANDBOXED), next?.open, next?.input.startsWith(SANDBOXED)]).toEqual([true, false, false, true]);
}, CASE_MS);
