import { describe, expect, it, vi } from 'vitest';
import type { TaskRow } from '../memory/store.js';
import { goalIn, taskIn, taskRows } from '../memory/store.js';
import { resumeWithWords } from './task-stop.js';
import { freshStore, markCutOff, noTasks, recording } from './fixture.js';
import { createGoalConflicts, leftOn, predecessors, unblock, unblockable, waitLine, waitShort, waitsOn } from './goal-block.js';
import { err, mapOk, ok } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import { createAsker } from './ask.js';
import { NO_RULES } from '../workers/fixture.js';
import { fakeDone } from './completion-fixture.js';

/** Rows filed through the store, each with the state and the predecessors given. */
const board = (rows: readonly (readonly [string, readonly string[]])[]): readonly TaskRow[] => {
  const store = freshStore();
  for (const [state, deps] of rows) {
    const id = store.addTask(`task in ${state}`, 'implement');
    if (!id.ok) throw id.error;
    const patch = { dependsOn: JSON.stringify(deps) };
    expect((state === 'done' ? fakeDone(store, id.value, patch) : store.updateTask(id.value, { ...patch, state })).ok).toBe(true);
  }
  return taskRows(store);
};

const ids = (rows: readonly TaskRow[]): readonly string[] => rows.map((r) => r.id);
const state = (r: TaskRow): string => r.state;

describe('unblockable', () => {
  it('frees what waited only on the task that finished', () => {
    expect(ids(unblockable(board([['done', []], ['blocked', ['1']], ['blocked', ['2']]]), '1', state))).toEqual(['2']);
  });
  // A failure of its own holds nothing; money (the day's ceiling) and your own stop do.
  it('frees it past another that failed on its own, and keeps it behind one still held', () => {
    const behind = (second: Partial<TaskRow>) => ids(unblockable(board([['done', []], ['failed', []], ['blocked', ['1', '2']]]).map((r) => (r.id === '2' ? { ...r, ...second } : r)), '1', state));
    expect([behind({}), behind({ summary: 'killed by you: stopped from the board' }), behind({ state: 'blocked' }), behind({ summary: 'held: the day’s ceiling' })]).toEqual([['3'], [], [], []]);
  });
  it('touches nothing that is not blocked, nor what never waited on it', () => {
    expect(ids(unblockable(board([['done', []], ['queued', ['1']], ['blocked', []]]), '1', state))).toEqual([]);
  });
});

// Rows an earlier version filed, their link made a fact as the store was opened (`work-origin.ts`).
describe('what waited on a task handed on', () => {
  /** #1 stopped and carried on by #2 and #3, and #4 waiting on it — only for a file it shares, where `shares` says so. */
  const carriedOn = (states: readonly [string, string], waiter: Partial<TaskRow> = {}): readonly TaskRow[] => board([['failed', []], [states[0], []], [states[1], []], ['blocked', ['1']]])
    .map((r) => (['2', '3'].includes(r.id) ? { ...r, origin: { kind: 'goal', ref: 'g1', facts: { carries: '1' } } } : r.id === '4' ? { ...r, ...waiter } : r));
  const freed = (rows: readonly TaskRow[], doneId: string): readonly string[] => ids(unblockable(rows, doneId, state));
  const waits = (rows: readonly TaskRow[]): readonly string[] => rows.flatMap((r) => (r.id === '4' ? ids(predecessors(rows, r, state)) : []));
  it('is freed by a task carrying it on, past another that failed on its own, and kept while another is held', () => {
    expect([freed(carriedOn(['done', 'done']), '3'), freed(carriedOn(['done', 'failed']), '2'), freed(carriedOn(['done', 'blocked']), '2')]).toEqual([['4'], ['4'], []]);
  });
  it('waits only for a shared file on none of them that stopped, and on every one for a result too', () => {
    const shared = { sharesOn: '["1"]' };
    expect([
      waits(carriedOn(['running', 'failed'], shared)), waits(carriedOn(['running', 'failed'])),
      waits(carriedOn(['running', 'failed'], { ...shared, dependsOn: '["1","3"]' })),
    ]).toEqual([['2'], ['2', '3'], ['2', '3', '3']]);
    expect([freed(carriedOn(['done', 'blocked'], shared), '2'), freed(carriedOn(['done', 'blocked'], { ...shared, dependsOn: '["1","3"]' }), '2')]).toEqual([['4'], []]);
  });
});

it('waits on a task that stopped for its result, and not where only a shared file made it wait', () => {
  const waits = (waiter: Partial<TaskRow>): readonly string[] => {
    const rows = board([['failed', []], ['running', []], ['blocked', ['1', '2']]]).map((r) => (r.id === '3' ? { ...r, ...waiter } : r));
    return ids(predecessors(rows, rows.find((r) => r.id === '3') ?? expect.fail('no waiter'), state));
  };
  expect([waits({}), waits({ sharesOn: '["1"]' }), waits({ sharesOn: '["1","2"]' })]).toEqual([['1', '2'], ['2'], ['2']]);
});

it('unblocks later siblings after one refusal, forgetting only saved rows and resuming their goal', () => {
  const store = freshStore();
  const { bus, seen } = recording();
  const goal = store.addGoal('isolated dependent work');
  if (!goal.ok) throw goal.error;
  expect(store.updateGoal(goal.value, { state: 'failed' }).ok).toBe(true);
  for (const [state, dependsOn] of [['done', []], ['blocked', ['1']], ['blocked', ['1']]] as const) {
    const filed = store.addTask('fake work', 'implement');
    if (!filed.ok) throw filed.error;
    const patch = { dependsOn: JSON.stringify(dependsOn), goalId: goal.value };
    expect((state === 'done' ? fakeDone(store, filed.value, patch) : store.updateTask(filed.value, { ...patch, state })).ok).toBe(true);
  }
  const rows = taskRows(store);
  const memory = new Set(['2', '3']);
  const update = store.updateTask.bind(store);
  const save = vi.spyOn(store, 'updateTask').mockImplementation((id, patch) => id === '2' ? err(new Error('row changed')) : update(id, patch));
  try {
    unblock({ store, bus, rows, stateOf: state, goal: goalIn(store, goal.value) ?? null, forget: [memory] }, '1');
    expect(taskRows(store).map((r) => r.state)).toEqual(['done', 'blocked', 'queued']);
    expect([...memory]).toEqual(['2']);
    expect(goalIn(store, goal.value)).toMatchObject({ state: 'running', summary: 'runs on: #1 finished, #3 unblocked' });
    expect(seen.filter((e) => e.type === 'task.alert')).toMatchObject([{ taskId: '2', detail: 'could not save work state: row changed' }]);
  } finally { save.mockRestore(); store.close(); }
});

describe('the tasks a goal’s wait names', () => {
  /** A goal whose wait names these tasks, as its row keeps it. */
  const waitingOn = (...ids: readonly string[]) => {
    const store = freshStore(), filed = store.addGoal('ship the login');
    if (!filed.ok) throw filed.error;
    const said = waitLine(ids.map((id) => ({ id, why: 'paused by you', lift: `/resume ${id}` })));
    expect(store.updateGoal(filed.value, { state: 'awaiting', summary: said }).ok).toBe(true);
    return { store, said, goal: goalIn(store, filed.value) ?? null };
  };
  it('reads one as it always read, and several with each its own why and lift — a why they share said once', () => {
    expect([waitingOn('4').said, waitingOn('4668', '4741').said]).toEqual([
      'waiting on #4: paused by you — /resume 4',
      'waiting on #4668, #4741: paused by you — /resume 4668 · /resume 4741',
    ]);
    expect(waitShort(waitingOn('4668', '4741').said)).toBe('waits on #4668, #4741 — /resume 4668 · /resume 4741');
    expect(waitShort('the planner failed')).toBeNull();
  });
  it('says a command that lifts one before an answer that lifts another', () => {
    expect(waitLine([{ id: '1', why: 'a', lift: 'answer “go on?”' }, { id: '2', why: 'b', lift: '/resume 2' }])).toBe('waiting on #1, #2: #1 a · #2 b — /resume 2 · answer “go on?”');
  });
  it('is read back whole: #4 is never #41, and a task its reason alone speaks of is not waited on', () => {
    const { goal } = waitingOn('41', '5');
    expect(['41', '5', '4', '1', '15', undefined].map((id) => waitsOn(goal, id))).toEqual([true, true, false, false, false, true]);
    expect(goal === null ? [] : [waitsOn({ ...goal, state: 'running' }, '41'), waitsOn({ ...goal, summary: 'waiting on #7: held by #41, #5: both stopped' }, '41')]).toEqual([false, false]);
  });
  it('runs on when any one of them leaves the crew, and for no other', () => {
    const { store, goal } = waitingOn('41', '5');
    expect([leftOn(store, goal, '4'), leftOn(store, goal, '5')]).toEqual([false, true]);
    expect(goal === null ? null : goalIn(store, goal.id)).toMatchObject({ state: 'running', summary: 'runs on: #5 left the crew' });
  });
});

// 2026-12-16: each resume starts a task's counts over, so a planner that settled the same conflict again and again would
// send planner and worker round for ever. It settles one once; met again, the goal waits and says how to carry on.
type Resume = (id: string, settled?: string, by?: 'briefy') => Promise<ReturnType<typeof ok<string>> | ReturnType<typeof err<string>>>;
/** A goal and its task, with a planner that settles every conflict it is asked about. */
const settling = (resume: (store: ReturnType<typeof freshStore>, taskId: string, bus: ReturnType<typeof recording>['bus']) => Resume) => {
  const store = freshStore(), { bus } = recording(store);
  const goalId = store.addGoal('add auth'), taskId = store.addTask('add the token check', 'implement');
  if (!goalId.ok || !taskId.ok) throw new Error('not filed');
  const worker = (): Promise<ReturnType<typeof ok<string>>> => Promise.resolve(ok(JSON.stringify({ kind: 'settled', answer: 'the goal holds' })));
  const conflicts = createGoalConflicts({ store, bus, asker: createAsker(bus), rules: () => NO_RULES, tasks: { ...noTasks, resume: resume(store, taskId.value, bus) }, worker });
  return { store, bus, goalId, taskId, conflicts };
};
it('lets the planner settle a task’s conflict once, and then waits for you', async () => {
  const resumed: string[] = [];
  const { store, goalId, taskId, conflicts } = settling(() => (id) => { resumed.push(id); return Promise.resolve(ok('resumed')); });
  for (const said of ['first', 'second']) {
    store.updateGoal(goalId.value, { state: 'running' });
    store.updateTask(taskId.value, { goalId: goalId.value, state: 'failed', summary: `conflict: ${said}` });
    await conflicts.finish(goalIn(store, goalId.value) ?? null, taskRows(store), (r) => r.state);
  }
  expect(resumed).toEqual([taskId.value]);
  expect(goalIn(store, goalId.value)?.summary).toContain('the planner settled this once');
  conflicts.stop(); store.close();
});

// A resume the user's stop refuses is said in its own words: the goal's wait never reads "[object Object]".
it('waits with the words of the refusal when a task the user stopped has its conflict settled', async () => {
  // The admission the product's resume runs (`task-controls.ts` → `task-stop.ts resumeWithWords`), on the real row.
  const { store, goalId, taskId, conflicts } = settling((rows, id, bus) => (_, settled, by) => {
    const row = taskIn(rows, id);
    return Promise.resolve(row === undefined ? err('no row') : mapOk(resumeWithWords({ store: rows, bus }, ok(row), { text: settled ?? '', by }), () => 'resumed'));
  });
  const id = taskId.value;
  store.updateGoal(goalId.value, { state: 'running' });
  expect(store.updateTask(id, { goalId: goalId.value, state: 'failed', summary: 'conflict: first', stopRevision: 1, stopReason: 'stopped from the board' }).ok).toBe(true);
  await conflicts.finish(goalIn(store, goalId.value) ?? null, taskRows(store), (r) => r.state);
  await vi.waitFor(() => { expect(goalIn(store, goalId.value)?.summary).toContain(`conflict resume failed: #${id} was stopped by the user; /resume ${id} carries it on`); });
  expect(goalIn(store, goalId.value)?.summary).not.toContain('[object');
  conflicts.stop(); store.close();
});

// Research of 2026-11-03 (vendor-out points 5, 9): a vendor's window shut with a reset time, its tasks failed, and 10
// goals waited on a `/resume` nobody typed. The goal waits on the window, says its reset, and resumes the task once.
const WINDOW_AT = 1_000_000;
describe('a goal whose task stopped in a shut window', () => {
  it.each(['live', 'stopped'] as const)('waits on the window and resumes once only while its controller is %s', async (life) => {
    vi.useFakeTimers({ now: WINDOW_AT });
    const store = freshStore();
    try {
      const { bus } = recording(store);
      const goalId = store.addGoal('add auth');
      const taskId = store.addTask('add the token check', 'implement');
      if (!goalId.ok || !taskId.ok) throw new Error('not filed');
      store.updateTask(taskId.value, { goalId: goalId.value, state: 'failed', summary: 'failed to fetch rate limits' });
      bus.emit({ type: 'task.alert', taskId: taskId.value, kind: 'no-start', detail: 'quota: waiting 60 min', wait: waitFor.quota(WINDOW_AT + 60_000) });
      const resumed: string[] = [];
      const tasks = { ...noTasks, resume: (id: string) => { resumed.push(id); return Promise.resolve(ok(`resumed #${id}`)); } };
      const conflicts = createGoalConflicts({ store, bus, asker: createAsker(bus), rules: () => NO_RULES, tasks });
      const step = (): Promise<boolean> => conflicts.finish(goalIn(store, goalId.value) ?? null, taskRows(store), (r) => r.state);
      expect(await step()).toBe(true);
      expect(await step()).toBe(true);
      expect(goalIn(store, goalId.value)?.summary).toContain('resumes by itself');
      expect(resumed).toEqual([]);
      if (life === 'stopped') conflicts.stop();
      expect(vi.getTimerCount()).toBe(life === 'stopped' ? 0 : 1);
      vi.advanceTimersByTime(60_000);
      expect(resumed).toEqual(life === 'stopped' ? [] : [taskId.value]);
      conflicts.stop();
    } finally { vi.useRealTimers(); store.close(); }
  });
});

/** A running goal of tasks that failed as each summary says, and its waits: what Briefy resumed by itself, and its row. */
const failedGoal = (summaries: readonly string[], more: Partial<Parameters<typeof createGoalConflicts>[0]> = {}) => {
  const store = freshStore(), { bus } = recording(store), resumed: string[] = [], asker = createAsker(bus);
  const goal = store.addGoal('add auth');
  if (!goal.ok) throw goal.error;
  store.updateGoal(goal.value, { state: 'running' });
  const tasks = summaries.map((summary) => {
    const task = store.addTask('add the token check', 'implement');
    if (!task.ok) throw task.error;
    store.updateTask(task.value, { goalId: goal.value, state: 'failed', summary });
    return task.value;
  });
  const resume = (id: string): Promise<ReturnType<typeof ok<string>>> => { resumed.push(id); return Promise.resolve(ok(`resumed #${id}`)); };
  const conflicts = createGoalConflicts({ store, bus, asker, rules: () => NO_RULES, tasks: { ...noTasks, resume }, ...more });
  return {
    store, bus, asker, tasks, resumed,
    step: () => conflicts.finish(goalIn(store, goal.value) ?? null, taskRows(store), (r) => r.state),
    row: () => goalIn(store, goal.value)?.summary ?? '',
    stop: () => { conflicts.stop(); store.close(); },
  };
};

/** …of `count` tasks whose vendor's window is shut, on a clock the test moves: it opens a minute after `WINDOW_AT`. */
const shutGoal = (count: number): ReturnType<typeof failedGoal> => {
  vi.useFakeTimers({ now: WINDOW_AT });
  const g = failedGoal(Array.from({ length: count }, () => 'failed to fetch rate limits'));
  for (const taskId of g.tasks) g.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: 'quota: waiting 60 min', wait: waitFor.quota(WINDOW_AT + 60_000) });
  return { ...g, stop: () => { vi.useRealTimers(); g.stop(); } };
};

describe('a failed task of a cut-off phone in a goal of the user’s', () => {
  it.each([['before the goal waits on it', [0], [1]], ['while the goal waits on it', [1], [1]], ['never', [], [0]]] as const)('is not started when its window opens, and the goal goes on with the user’s own: cut off %s', async (_when, cutAt, starts) => {
    const g = shutGoal(2);
    try {
      const [theirs = '', own = ''] = g.tasks;
      for (const at of [0, 1]) {
        if (cutAt.some((cut) => cut === at)) markCutOff(g.store, theirs);
        expect(await g.step()).toBe(true);
      }
      expect(g.row()).toContain(`waiting on #${starts[0] === 1 ? own : theirs}:`);
      expect(g.row()).toContain('resumes by itself');
      vi.advanceTimersByTime(60_000);
      expect(g.resumed).toEqual(starts.map((at) => g.tasks[at]));
      // The user's own is over: the goal waits on the other one, for the user alone.
      expect(g.store.updateTask(own, { state: 'merged' }).ok).toBe(true);
      if (cutAt.length > 0) {
        await g.step();
        expect([g.row().includes(`/resume ${theirs}`), g.row().includes('by itself')]).toEqual([true, false]);
      }
    } finally { g.stop(); }
  });

  it.each([true, false])('is not started by a window whose wait was set before (cut off: %s)', async (cut) => {
    const g = shutGoal(1), [id = ''] = g.tasks;
    try {
      await g.step();
      if (cut) markCutOff(g.store, id);
      vi.advanceTimersByTime(60_000);
      expect(g.resumed).toEqual(cut ? [] : [id]);
    } finally { g.stop(); }
  });

  it.each([true, false])('is not started by the planner’s answer to its conflict (cut off: %s)', async (cut) => {
    const read = Promise.withResolvers<undefined>(), answer = ok(JSON.stringify({ kind: 'settled', answer: 'the goal holds' }));
    const g = failedGoal(['conflict: a or b'], { worker: async () => { await read.promise; return answer; } });
    const step = g.step(), [id = ''] = g.tasks;
    if (cut) markCutOff(g.store, id);
    read.resolve(undefined);
    await step;
    expect(g.resumed).toEqual(cut ? [] : [id]);
    g.stop();
  });

  it('has its conflict’s open card withdrawn, and the goal’s row names the resume', async () => {
    const question = ok(JSON.stringify({ kind: 'question', question: 'Which?', choices: ['a', 'b'] }));
    const g = failedGoal(['conflict: a or b'], { worker: () => Promise.resolve(question) }), [id = ''] = g.tasks;
    await g.step();
    expect(g.asker.pending()).toHaveLength(1);
    markCutOff(g.store, id);
    g.bus.emit({ type: 'task.alert', taskId: id, kind: 'cut-off', detail: '' });
    expect(await g.step()).toBe(true);
    expect([g.asker.pending(), g.resumed, g.row().includes(`/resume ${id}`)]).toEqual([[], [], true]);
    g.stop();
  });
});
