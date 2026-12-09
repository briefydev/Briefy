// Worker observations only: missing routes, runtime proofs and windows remain unknown.
// The window-derived ceiling is not proof that checkpointing was enabled; current events never say so.
import { z } from 'zod';
import type { Stamped } from '../../core/events.js';
import type { Store } from '../../memory/store.js';
import { assignmentRuntime } from '../../memory/native-assignment.js';
import { checkpointLimit } from '../../core/budgets.js';

export const runtimeSchema = z.object({
  session: z.enum(['before', 'current']), taskId: z.string(), workerId: z.string(), route: z.string().nullable(),
  runtimes: z.array(z.object({ version: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/u) })).min(1).readonly().nullable(),
  windows: z.array(z.object({ window: z.number().positive(), windowCeiling: z.number().positive(), checkpoint: z.number().positive().nullable() })).min(1).readonly().nullable(),
  issues: z.array(z.string()).readonly(),
});
export type Runtime = z.infer<typeof runtimeSchema>;
type Worker = { taskId: string; workerId: string; route: string | null; routes: Set<string>; windows: Set<number> };

const knownWindow = (window: number | null | undefined): window is number =>
  window !== undefined && window !== null && Number.isFinite(window) && window > 0;

const workersIn = (seen: readonly Stamped[]): readonly Worker[] => {
  const workers = new Map<string, Worker>();
  const worker = (taskId: string, workerId: string): Worker => {
    const key = JSON.stringify([taskId, workerId]);
    let row = workers.get(key);
    if (row === undefined) { row = { taskId, workerId, route: null, routes: new Set(), windows: new Set() }; workers.set(key, row); }
    return row;
  };
  for (const event of seen) {
    if (event.type === 'task.started') worker(event.taskId, event.workerId).routes.add(event.adapter);
    else if (event.type === 'worker.rotated') {
      const row = worker(event.taskId, event.to), from = worker(event.taskId, event.from);
      for (const route of event.adapter === undefined ? from.routes : [event.adapter]) row.routes.add(route);
    }
    else if (event.type === 'worker.usage') {
      const row = worker(event.taskId, event.workerId), window = event.window;
      if (knownWindow(window)) row.windows.add(window);
    }
  }
  return [...workers.values()].map((row) => ({ ...row, route: row.routes.size === 1 ? [...row.routes][0] ?? null : null }));
};

type ReceiptRead = { readonly taskId: string; readonly key: string; readonly read: ReturnType<Store['findReceipt']> };
const runtimeFrom = (receipt: ReceiptRead): { readonly proof: ReturnType<typeof assignmentRuntime>; readonly issue: string | null } => {
  if (!receipt.read.ok) return { proof: null, issue: 'native assignment receipt could not be read' };
  const row = receipt.read.value;
  const proof = row?.name === 'native-assignment' && row.key === receipt.key ? assignmentRuntime(row.body) : null;
  return proof?.key === receipt.key ? { proof, issue: null } : { proof: null, issue: 'native assignment runtime is unobserved or invalid' };
};

/** Read only this capture's event-referenced receipts before shutdown. Never export host/owner identity. */
export const runtimeDuring = (store: Pick<Store, 'findReceipt'>, seen: readonly Stamped[], session: Runtime['session']): readonly Runtime[] | null => {
  const references = seen.flatMap((event) => event.type === 'task.alert' && event.why?.startsWith('native-assignment:') === true ? [{ taskId: event.taskId, key: event.why }] : []);
  const receipts = [...new Map(references.map((ref) => [ref.key, ref])).values()].map((ref) => ({ ...ref, read: store.findReceipt(ref.key) }));
  const workers = workersIn(seen);
  if (workers.length === 0) return null;
  return workers.map((worker) => {
    const runtimes: NonNullable<Runtime['runtimes']>[number][] = [], issues: string[] = [];
    for (const receipt of receipts.filter((ref) => ref.taskId === worker.taskId)) {
      const { proof, issue } = runtimeFrom(receipt);
      if (issue !== null) issues.push(issue);
      if (proof !== null && worker.route === 'codex-native' && proof.taskId === worker.taskId && proof.workerId === worker.workerId) runtimes.push(proof.runtime);
    }
    return { session, taskId: worker.taskId, workerId: worker.workerId, route: worker.route,
      runtimes: runtimes.length === 0 ? null : [...new Map(runtimes.map((runtime) => [JSON.stringify(runtime), runtime])).values()],
      windows: worker.windows.size === 0 ? null : [...worker.windows].sort((a, b) => a - b).map((window) => ({ window, windowCeiling: checkpointLimit(window), checkpoint: null })), issues };
  });
};
