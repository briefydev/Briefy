// Exact controller identity, installed zero-call closure and observed calls used by reservation regressions.
import { randomUUID } from 'node:crypto';
import type { SpendIdentity, Store } from '../memory/store.js';
import { taskRequest } from '../memory/task-completion.js';
export const reservationIdentity = (store: Store, taskId: string): SpendIdentity => {
  const saved = store.ensureTask(taskId, 'keyed work', 'implement');
  if (!saved.ok) throw saved.error;
  const request = taskRequest(store, taskId);
  if (!request.ok) throw request.error;
  return { taskId, workerId: 'raw-openai-1', dispatchId: `dispatch-${taskId}`, requestHash: request.value };
};
export const closedProducer = (store: Store, identity: SpendIdentity): void => {
  const opened = store.beginSpendDispatch(identity);
  if (!opened.ok) throw opened.error;
  const ended = store.endSpendDispatch(identity);
  if (!ended.ok) throw ended.error;
};
/** A call begun under a claim's dispatch, still open: its id. */
export const openCall = (store: Store, identity: SpendIdentity): string => {
  const task = store.task(identity.taskId);
  if (!task.ok || task.value === null) throw new Error('fixture task missing');
  const parent = store.ensureWorkRequest({ kind: 'task', id: task.value.id, at: task.value.at }, { repo: '/a', input: task.value.brief });
  if (!parent.ok) throw parent.error;
  const id = randomUUID();
  const started = store.beginInvocation({ id, parent: parent.value, ...identity, model: 'gpt-5', path: 'worker', role: 'builder', goalId: null });
  if (!started.ok || !started.value.inserted) throw new Error('fixture invocation refused');
  return id;
};
/** A call's whole usage observed, with the attempt coverage `coverage` says. */
export const callObserved = (store: Store, id: string, coverage: 'single-observed-fetch' | undefined): void => {
  const saved = store.observeInvocation(id, { usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 }, completeness: 'complete', terminal: true, ...(coverage === undefined ? {} : { coverage }) });
  if (!saved.ok) throw saved.error;
};
