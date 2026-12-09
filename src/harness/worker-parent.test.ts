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
import { supervisorOn } from './answerer.js';
import { classifierOn } from './judge.js';
import { arbiterOn } from './arbiter.js';
import type { Once } from './answerer.js';
import type { Bill } from './ladder.js';
import { capturedWorkerOnce, type OnceFor } from './worker-parent-call.js';
import { answerAgain, answerInWorker, answerLine } from './worker-answer.js';
import { requestIn } from './job-request.js';
import type { TaskRunner } from './tasks.js';
import { collectText } from '../providers/stream.js';
import { invocationProvider } from './invocation-stream.js';
import type { ChatRequest, Provider } from '../providers/types.js';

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

describe('immutable worker call parents', () => {
  it('uses the bound factory for supervisor, classifier and arbiter ports without sending accounting metadata', async () => {
    const prompts: string[] = [];
    const plain = vi.fn<Once>().mockResolvedValue(err('plain call must not run'));
    const bill: Bill = { taskId: 'work-id', taskAt: 1, request: { repo: 'private-repo', ref: 'private-ref', at: 1 }, role: 'supervision' };
    const factory = vi.fn<OnceFor>(() => (prompt) => { prompts.push(prompt); return Promise.resolve(err('model unavailable')); });
    await supervisorOn(plain, () => false, factory)({ bill, question: 'choose', options: ['yes', 'no'], brief: 'work', card: '', recalled: [], trace: [] });
    await classifierOn(plain, () => false, factory)({ bill, line: 'work', call: 'read a file' });
    const arbiter = arbiterOn(plain, () => false, factory);
    await arbiter.size({ bill, line: 'work', card: '', checks: [] });
    await arbiter.recourse({ bill, line: 'work', failed: [], report: '', decided: [], repeated: false, retries: 0, canAsk: false });
    await arbiter.depth({ bill, line: 'work', size: 'small', summary: '', changed: [] });
    expect(factory.mock.calls.map(([at]) => at)).toEqual([bill, bill, bill, bill, bill]);
    expect(plain).not.toHaveBeenCalled();
    expect(prompts).toHaveLength(5);
    expect(prompts.every((prompt) => !prompt.includes('private-ref') && !prompt.includes('private-repo'))).toBe(true);
  });

  it('uses one explicit unknown root for an unbound call and preserves the live route guard', async () => {
    const store = freshStore(), source = vi.fn<OnceFor>(() => () => Promise.resolve(ok('answer')));
    let ownCalls = false;
    const once = capturedWorkerOnce({ store, repo: '/repo', source, ownCalls: () => ownCalls }, {});
    expect(await once('background', 10)).toEqual(ok('answer'));
    expect(source.mock.calls[0]?.[0].request?.origin).toBe('legacy-work');
    const roots = store.requestsIn('/repo', {});
    expect(roots.ok && roots.value.rows.length).toBe(1);
    ownCalls = true;
    expect((await once('must use workers now', 10)).ok).toBe(false);
    expect(source).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('retains separate parents when concurrent supervisor calls finish out of order', async () => {
    const store = freshStore(), one = work(store, 'task', 'one'), two = work(store, 'task', 'two');
    const first = Promise.withResolvers<Result<string, string>>(), second = Promise.withResolvers<Result<string, string>>();
    const source = vi.fn<OnceFor>((bill) => () => bill.taskId === one.id ? first.promise : second.promise);
    const a = capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: one.id, taskAt: one.at, role: 'answerer' })('first prompt', 10);
    const b = capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: two.id, taskAt: two.at, role: 'answerer' })('second prompt', 10);
    second.resolve(ok('second')); expect(await b).toEqual(ok('second'));
    first.resolve(ok('first')); expect(await a).toEqual(ok('first'));
    expect(source.mock.calls.map(([bill]) => bill.request)).toEqual([one.parent, two.parent]);
    store.close();
  });

  it('refuses a reused task id after the parent was captured', async () => {
    vi.useFakeTimers({ now: 1000 });
    const store = freshStore(), original = work(store, 'task', 'original'), source = vi.fn<OnceFor>(() => () => Promise.resolve(ok('unexpected')));
    try {
      const once = capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: original.id, taskAt: original.at });
      expect(store.deleteTask(original.id).ok).toBe(true);
      vi.setSystemTime(2000);
      expect(store.ensureTask(original.id, 'replacement', 'implement').ok).toBe(true);
      expect(await once('old input', 10)).toEqual(err('accounting task was replaced'));
      expect(source).not.toHaveBeenCalled();
    } finally { store.close(); vi.useRealTimers(); }
  });

  it('starts no model when parent binding or reading fails', async () => {
    const store = freshStore(), original = work(store, 'task', 'original'), source = vi.fn<OnceFor>(() => () => Promise.resolve(ok('unexpected')));
    vi.spyOn(store, 'ensureWorkRequest').mockReturnValue(err(new Error('parent disk failed')));
    const once = capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: original.id, taskAt: original.at });
    expect(await once('input', 10)).toEqual(err('parent disk failed'));
    expect(source).not.toHaveBeenCalled();
    store.close();
  });

  it('preserves unknown legacy provenance even when later caller metadata says front', async () => {
    const store = freshStore(), made = store.addTask('old work', 'implement');
    if (!made.ok) throw made.error;
    const row = taskRow(store, made.value), source = vi.fn<OnceFor>(() => () => Promise.resolve(ok('answer')));
    await capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: row.id, taskAt: row.at })('first', 10);
    const legacy = source.mock.calls[0]?.[0].request;
    if (legacy === undefined) throw new Error('missing captured parent');
    await capturedWorkerOnce({ store, repo: '/repo', source }, { taskId: row.id, taskAt: row.at, request: { ...legacy, origin: 'front' } })('again', 10);
    expect(source.mock.calls.map(([bill]) => bill.request?.origin)).toEqual(['legacy-work', 'legacy-work']);
    expect(store.requestsIn('/repo', {}).ok).toBe(true);
    store.close();
  });

  it('retains goal ledger grouping while the invocation records a separate goal identity', async () => {
    const store = freshStore(), goal = work(store, 'goal', 'goal');
    const provider: Provider = { id: 'openai', toolMode: 'none', keepsHistory: false, async *stream() { await Promise.resolve(); yield { type: 'done', usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 0 }; }, close: () => Promise.resolve() };
    const request: ChatRequest = { model: 'test', prefix: '', messages: [{ role: 'user', content: 'judge' }], tools: [], maxOutputTokens: 10, effort: 'none' };
    const source: OnceFor = (bill) => async () => {
      if (bill.request === undefined) return err('missing parent');
      const metered = invocationProvider(provider, { store, parent: bill.request, dispatchId: null, taskId: null, goalId: goal.id, workerId: 'aside', path: 'test', role: 'review', model: 'test' });
      const result = await collectText(metered, request, new AbortController().signal);
      return result.ok ? ok(result.value.text) : result;
    };
    expect((await capturedWorkerOnce({ store, repo: '/repo', source }, { goalId: goal.id, goalAt: goal.at })('judge', 10)).ok).toBe(true);
    const rows = store.usage({ taskId: goal.id });
    expect(rows.ok && rows.value.length).toBe(1);
    if (!rows.ok) throw rows.error;
    expect(rows.value[0]?.input).toBe(5);
    store.close();
  });
});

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
