import { randomUUID } from 'node:crypto';
import { invocationStream } from './invocation-stream.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import type { SpendDispatch } from './spend-reservations.js';
import type { WorkerInvocation } from '../workers/worker-invocation.js';

/** Non-native legacy work is labeled explicitly; a missing original front request is never fabricated. */
export const workerInvocation = (options: Pick<TaskRunnerOptions, 'store' | 'spendAllowed'>, p: Progress, dispatch: SpendDispatch): WorkerInvocation | undefined => {
  const { store } = options;
  if (options.spendAllowed === undefined) return undefined;
  if (!dispatch.billed || p.lease.worker.capability.network !== 'daemon') return undefined;
  const row = store.task(p.taskId);
  if (!row.ok) throw row.error;
  if (row.value === null) throw new Error('worker invocation has no durable task');
  const parent = store.ensureWorkRequest({ kind: 'task', id: row.value.id, at: row.value.at }, { repo: p.lease.worktree.repo, input: row.value.brief });
  if (!parent.ok) throw parent.error;
  const identity = { taskId: p.taskId, workerId: p.lease.worker.id, dispatchId: dispatch.dispatchId, requestHash: dispatch.requestHash };
  return {
    store,
    stream: (provider, request, options) => invocationStream(provider, request, { ...options, store }),
    start: { parent: parent.value, taskId: p.taskId, goalId: row.value.goalId, workerId: p.lease.worker.id, dispatchId: dispatch.dispatchId, requestHash: dispatch.requestHash, path: 'worker', role: p.role },
    opened: () => store.beginSpendDispatch(identity),
    closed: () => store.endSpendDispatch(identity),
  };
};

/** Only the daemon's own calls on a key are observed one by one (`workerInvocation`): their claim is settled by those
 *  invocations, whatever the route declares. Every other route books its usage as ledger rows, so its claim is settled
 *  by the rows of its leg (`spend-reservations.ts`); one of them that reports no usage at all is said to (`unreported`):
 *  no claim can hold it. */
const proofOf = ({ capability }: Progress['lease']['worker']): Pick<SpendDispatch, 'proof' | 'unreported'> => {
  if (capability.quota === 'api' && capability.network === 'daemon') return {};
  return { proof: 'ledger', ...(capability.controls.usage === 'none' ? { unreported: true } : {}) };
};
export const workerDispatch = (p: Progress, requestHash: string): SpendDispatch => ({ dispatchId: randomUUID(), requestHash, adapter: p.lease.adapter, billed: p.lease.worker.capability.quota === 'api', ...proofOf(p.lease.worker) });
