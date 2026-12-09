// Exact controller identity and installed zero-call closure used by reservation regressions.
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
