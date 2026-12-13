import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Stamped } from '../core/events.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { LEFT_BEHIND, shortJobSchema } from '../memory/short-jobs.js';
import type { Store } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { freshStore, recording, recordedHarness } from './fixture.js';
import { answerAgain, answerInWorker, answerLine } from './worker-answer.js';
import { requestIn } from './job-request.js';
import type { TaskRunner } from './tasks.js';

const root = (store: Store, ref: string): RequestIdentity => {
  const saved = store.takeRequest('/repo', ref, `request ${ref}`);
  if (!saved.ok) throw saved.error;
  return { repo: '/repo', ref, at: saved.value.request.at, origin: 'front' };
};
const work = (store: Store, kind: 'task' | 'goal', ref: string) => {
  const parent = root(store, ref), made = kind === 'task' ? store.addTask(`work ${ref}`, 'implement') : store.addGoal(`goal ${ref}`);
  if (!made.ok) throw made.error;
  const row = kind === 'task' ? store.task(made.value) : store.goal(made.value);
  if (!row.ok || row.value === null) throw new Error('missing fixture work');
  const saved = store.bindWorkRequest({ kind, id: made.value, at: row.value.at }, parent);
  if (!saved.ok) throw saved.error;
  return { id: made.value, at: row.value.at, parent };
};
const taskRow = (store: Store, id: string) => { const row = store.task(id); if (!row.ok || row.value === null) throw new Error('missing task'); return row.value; };
const refusal = (): ReturnType<typeof vi.fn<TaskRunner['run']>> => vi.fn<TaskRunner['run']>().mockResolvedValue(err('worker stopped'));

const noChildPublished = (run: ReturnType<typeof refusal>, seen: readonly Stamped[]): void => {
  expect(run).not.toHaveBeenCalled();
  expect(seen.filter((event) => event.type === 'task.created')).toHaveLength(0);
};
const priorAnswer = (store: Store, goalId: string, inputState: Record<string, string>) => {
  const original = shortJobSchema.parse({ originalRequest: 'original plan', operation: 'answer', targetId: null, fixId: null, goalId, repo: '/repo', evidence: 'original plan', inputState });
  const made = store.addTask(answerLine('investigate', goalId), 'investigate', original);
  if (!made.ok) throw made.error;
  return { original, row: taskRow(store, made.value) };
};

describe('short-job parent commit ordering', () => {
  it.each(['commit', 'rollback'] as const)('publishes and runs only after outer %s', async (outcome) => {
    const store = freshStore(), goal = work(store, 'goal', outcome), { bus, seen } = recording(store), run = refusal();
    const worker = answerInWorker({ store, bus, runner: { run } });
    let answer: Promise<Result<string, string>> = Promise.resolve(err('not called'));
    const saved = store.transaction(() => {
      answer = worker('plan the goal', { mode: 'investigate', goalId: goal.id, goalAt: goal.at, parentRequest: goal.parent });
      noChildPublished(run, seen);
      return outcome === 'commit' ? ok(undefined) : err(new Error('outer refused'));
    });
    expect(saved.ok).toBe(outcome === 'commit');
    expect(await answer).toEqual(err(outcome === 'commit' ? 'worker stopped' : 'answer filing rolled back before it committed'));
    expect(run).toHaveBeenCalledTimes(outcome === 'commit' ? 1 : 0);
    expect(seen.filter((event) => event.type === 'task.created')).toHaveLength(outcome === 'commit' ? 1 : 0);
    if (outcome === 'rollback') expect(store.tasks()).toEqual(ok([]));
    store.close();
  });

  it('commits the parent before the worker can observe the new row from another store', async () => {
    const path = join(await tempDir(), 'child-parent.sqlite'), store = freshStore(path), other = freshStore(path), goal = work(store, 'goal', 'source');
    const { bus } = recording(store);
    const run = vi.fn<TaskRunner['run']>((id) => {
      const row = taskRow(other, id);
      expect(other.workRequest({ kind: 'task', id, at: row.at })).toEqual(ok(goal.parent));
      return Promise.resolve(err('worker stopped'));
    });
    expect(await answerInWorker({ store, bus, runner: { run } })('plan', { mode: 'investigate', goalId: goal.id, goalAt: goal.at })).toEqual(err('worker stopped'));
    expect(run).toHaveBeenCalledTimes(1);
    const call = run.mock.calls[0];
    if (call === undefined) throw new Error('child did not reach runner');
    expect(call[3]?.taskAt).toBe(taskRow(other, call[0]).at);
    other.close(); store.close();
  });

  it('rolls back a failed child parent save with no publication or runner start', async () => {
    const store = freshStore(), goal = work(store, 'goal', 'source'), { bus, seen } = recording(store), run = refusal();
    vi.spyOn(store, 'bindWorkRequest').mockReturnValue(err(new Error('parent write failed')));
    expect(await answerInWorker({ store, bus, runner: { run } })('plan', { mode: 'investigate', goalId: goal.id, goalAt: goal.at })).toEqual(err('parent write failed'));
    expect(store.tasks()).toEqual(ok([]));
    noChildPublished(run, seen);
    store.close();
  });

  it('preserves the prior parent when replacing a left-behind answer under a new caller', async () => {
    const store = freshStore(), goal = work(store, 'goal', 'original'), newCaller = root(store, 'resume'), { bus } = recording(store), run = refusal();
    const { original, row: before } = priorAnswer(store, goal.id, { from: 'tip' });
    expect(store.bindWorkRequest({ kind: 'task', id: before.id, at: before.at }, goal.parent).ok).toBe(true);
    expect(store.updateTask(before.id, { state: 'failed', summary: LEFT_BEHIND }).ok).toBe(true);
    expect(await answerInWorker({ store, bus, runner: { run } })('newly rendered prompt', { mode: 'investigate', goalId: goal.id, goalAt: goal.at, parentRequest: newCaller, from: 'tip' })).toEqual(err('worker stopped'));
    const id = run.mock.calls[0]?.[0];
    if (id === undefined) throw new Error('replacement did not start');
    const after = taskRow(store, id);
    expect(after.id).not.toBe(before.id);
    expect(requestIn(after)).toEqual(original);
    expect(store.workRequest({ kind: 'task', id, at: after.at })).toEqual(ok(goal.parent));
    store.close();
  });

  it('reuses the stored child parent after reopening without filing a second task', async () => {
    const path = join(await tempDir(), 'child-restart.sqlite'), store = freshStore(path), goal = work(store, 'goal', 'original');
    const { row } = priorAnswer(store, goal.id, {});
    expect(store.bindWorkRequest({ kind: 'task', id: row.id, at: row.at }, goal.parent).ok).toBe(true);
    store.close();
    const reopened = freshStore(path), { bus } = recording(reopened), run = refusal();
    expect(await answerAgain({ store: reopened, bus, runner: { run } }, taskRow(reopened, row.id), undefined)).toEqual(err('worker stopped'));
    expect(run.mock.calls.map(([id]) => id)).toEqual([row.id]);
    const rows = reopened.tasks();
    expect(rows.ok && rows.value.length).toBe(1);
    expect(reopened.workRequest({ kind: 'task', id: row.id, at: row.at })).toEqual(ok(goal.parent));
    reopened.close();
  });
});


describe('answer runner creation identity', () => {
  it.each(['removed', 'replaced'] as const)('refuses a child %s after runner acceptance without acquiring a worker', async (change) => {
    vi.useFakeTimers({ now: 1000 });
    const h = recordedHarness();
    const f = answerRunner(h, answerLease(() => { throw new Error('stale child must not send'); }));
    try {
      expect(h.store.ensureTask('saved-child', 'original prompt', 'investigate').ok).toBe(true);
      const original = taskRow(h.store, 'saved-child');
      const pending = f.runner.run(original.id, 'original prompt', 'investigate', { answer: true, taskAt: original.at });
      expect(h.store.deleteTask(original.id).ok).toBe(true);
      if (change === 'replaced') {
        vi.setSystemTime(2000);
        expect(h.store.ensureTask(original.id, 'successor prompt', 'review').ok).toBe(true);
      }
      expect(await pending).toEqual(err('the requested task was removed or replaced'));
      expect(f.acquire).not.toHaveBeenCalled();
      expect(f.compile).not.toHaveBeenCalled();
      const after = h.store.task(original.id);
      expect(after.ok && after.value?.brief).toBe(change === 'replaced' ? 'successor prompt' : undefined);
    } finally { f.runner.stop(); h.store.close(); vi.useRealTimers(); }
  });
});
