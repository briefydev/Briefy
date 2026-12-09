// A saved short job belongs to the request it was asked for. A caller asking something else — a goalless
// investigation after a restart, say — never takes over a planner left behind for another request, and never
// reads that request's answer as its own. Rejoining one by id reads that row, not the whole board.
import { describe, expect, it, vi } from 'vitest';
import { afterRestart } from './restart.js';
import { freshStore, recording } from './fixture.js';
import { startedJob } from './review-fixture.js';
import { answerInWorker } from './worker-answer.js';
import { awaitAnswer, originalAnswer } from './answer-request.js';
import { originalReviewer } from './reviewer-answer.js';
import type { TaskRunner } from './tasks.js';
import type { EventBus } from '../core/events.js';
import { LEFT_BEHIND, type ShortJobRequest } from '../memory/short-jobs.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { emptyReport, type Report } from '../workers/report.js';
import { err, ok, type Result } from '../core/result.js';
import { fakeDone } from './completion-fixture.js';

const OLD = 'plan the upload retries';
const NEW = 'plan the jail egress card';
const hangs = { run: (): Promise<Result<Report, string>> => new Promise<never>(() => undefined) };
const answers = (notes: string): ReturnType<typeof vi.fn<TaskRunner['run']>> => vi.fn<TaskRunner['run']>(() => Promise.resolve(ok(emptyReport({ notes }))));
const done = (store: Store, bus: EventBus, id: string, notes: string): void => {
  expect(fakeDone(store, id, { workerId: 'answer-worker', branch: 'main', report: JSON.stringify(emptyReport({ notes })) }, bus)).toEqual(ok(undefined));
};

/** A store and a bus of their own for one check, taken away after it. */
const board = async (check: (store: Store, bus: EventBus) => Promise<void>): Promise<void> => {
  const store = freshStore();
  try { await check(store, recording(store).bus); } finally { store.close(); }
};

const REVIEW: ShortJobRequest = {
  originalRequest: 'Review the upload retries change.',
  operation: 'review',
  targetId: '2568',
  fixId: null,
  goalId: null,
  repo: '/repos/briefy',
  evidence: 'diff --git a/src/harness/uploads.ts',
  inputState: { head: 'task-2568-head' },
};
const RECHECK: ShortJobRequest = { ...REVIEW, operation: 'recheck', fixId: '2593', originalRequest: 'Re-check fix #2593.', inputState: { head: 'fix-2593-head', targetHead: 'task-2568-head' } };

/** Every row whose stored request was read, each id once: what a scan of the board costs past its cheap columns. */
const watching = (store: Store, read: string[]): Store => {
  const watched = (row: TaskRow): TaskRow => new Proxy(row, {
    get: (target, field: string | symbol): unknown => {
      if (field === 'shortRequest') read.push(target.id);
      return Reflect.get(target, field);
    },
  });
  const tasks = (): Result<readonly TaskRow[], Error> => {
    const rows = store.tasks();
    return rows.ok ? ok(rows.value.map(watched)) : rows;
  };
  return { ...store, tasks };
};

describe('a saved answer request belongs to the request it was asked for', () => {
  it('retains a left-behind planner for its own caller and runs an unrelated ask as itself', () => board(async (store, bus) => {
    void answerInWorker({ store, bus, runner: hangs })(OLD, { mode: 'investigate' });
    startedJob(store, '1');
    afterRestart(store, bus, '', undefined);
    const run = answers('{"plan":["the egress card"]}');
    expect(await answerInWorker({ store, bus, runner: { run } })(NEW, { mode: 'investigate' })).toEqual(ok('{"plan":["the egress card"]}'));
    expect(run.mock.calls[0]?.[1]).toContain(NEW);
    const left = taskIn(store, '1');
    expect([left?.summary, left?.originalRequest, left?.replacementId]).toEqual([LEFT_BEHIND, OLD, undefined]);
    const pending = originalAnswer(store, { mode: 'investigate', requestId: '1' });
    expect(pending.ok ? pending.value?.originalRequest : pending.error).toBe(OLD);
  }));

  it('never reads a planner’s answer as the answer to an unrelated ask', () => board(async (store, bus) => {
    void answerInWorker({ store, bus, runner: hangs })(OLD, { mode: 'investigate' });
    const run = answers('{"plan":["the egress card"]}');
    const asked = answerInWorker({ store, bus, runner: { run } })(NEW, { mode: 'investigate' });
    done(store, bus, '1', '{"plan":["the upload retries"]}');
    expect(await asked).toEqual(ok('{"plan":["the egress card"]}'));
    expect(run).toHaveBeenCalledTimes(1);
  }));

  it('rejoins a request by id without listing the whole board on each event', () => board(async (store, bus) => {
    const goal = store.addGoal('Judge the upload changes');
    if (!goal.ok) throw goal.error;
    void answerInWorker({ store, bus, runner: hangs })(`judge goal ${goal.value}`, { mode: 'review', goalId: goal.value });
    for (const other of ['one', 'two', 'three', 'four', 'five']) store.addTask(`another task: ${other}`, 'implement');
    const listed = vi.spyOn(store, 'tasks');
    const awaited = awaitAnswer(store, bus, { mode: 'review', goalId: goal.value, requestId: '1' });
    for (const id of ['2', '3', '4']) bus.emit({ type: 'task.created', taskId: id, brief: 'another task', compiled: null });
    done(store, bus, '1', '{"verdict":"met"}');
    expect(await awaited).toEqual(ok('{"verdict":"met"}'));
    expect(listed).toHaveBeenCalledTimes(0);
  }));

  it('reports an unreadable answer request to its caller', () => board((store) => {
    const filed = store.addTask('Review goal g220 against its Done when', 'review', { ...REVIEW, operation: 'answer', targetId: null, goalId: 'g220', originalRequest: 'judge goal g220', inputState: {} });
    if (!filed.ok) throw filed.error;
    vi.spyOn(store, 'task').mockReturnValue(err(new Error('the answer request cannot be read')));
    const read = originalAnswer(store, { mode: 'review', goalId: 'g220', requestId: filed.value });
    expect(read.ok ? `answer request #${read.value?.id ?? 'none'} was returned unread` : read.error).toBe('the answer request cannot be read');
    return Promise.resolve();
  }));

  it('finds a left-behind re-check without reading a finished short job’s stored request', () => board((store) => {
    for (const other of ['one', 'two', 'three']) {
      const old = store.addTask(`reviewed ${other}`, 'review', { ...REVIEW, targetId: other });
      if (!old.ok) throw old.error;
      expect(fakeDone(store, old.value, { workerId: `reviewer-${other}` })).toEqual(ok(undefined));
    }
    const left = store.addTask(RECHECK.originalRequest, 'review', RECHECK);
    if (!left.ok) throw left.error;
    store.updateTask(left.value, { state: 'failed', summary: LEFT_BEHIND });
    const read: string[] = [];
    const found = originalReviewer(watching(store, read), RECHECK);
    expect(found.ok ? found.value?.id : found.error).toBe(left.value);
    expect([...new Set(read)]).toEqual([left.value]);
    return Promise.resolve();
  }));
});
