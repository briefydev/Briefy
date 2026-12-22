// **What a leg's usage writes as it streams** (the 2026-10-16 usage accounting): the bus and the board hear every
// served request, and the ledger books one row per billed turn — with the model that served it and the tool calls
// it ran, so a task's tokens add up by kind, by model and by tool call without counting anything twice (R7).
import { EMPTY_USAGE } from '../providers/types.js';
import type { WorkerEvent } from '../workers/adapter.js';
import type { Store, TaskPatch } from '../memory/store.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import { spentOnTask } from './spend.js';
import { routingRow } from './task-routing.js';
import { rowSaved } from './task-row.js';

/** **The tool calls a worker session made since its last ledger row.** A vendor bills a turn once, at its end and
 *  after every tool it ran, so each call is booked on the row of the turn that made it — one row, once. Keyed by
 *  the session itself: a rotation is a new session and starts its own count. */
const toolsSince = new WeakMap<object, number>();

/** One tool call, counted against the session that made it until its turn is booked. */
export const countTool = (p: Progress): void => {
  toolsSince.set(p.lease.worker, (toolsSince.get(p.lease.worker) ?? 0) + 1);
};

/** **The leg each session is in** (v66): its dispatch, from the moment it is admitted to the moment it ends
 *  (`spend.ts workerDispatchHold`, `dispatchEnded`), so every row the leg books names the claim it settles. A row a
 *  session books outside a leg names none. */
const legOf = new WeakMap<object, string>();
export const legDispatched = (p: Progress, dispatchId: string): void => { legOf.set(p.lease.worker, dispatchId); };
export const legEnded = (p: Progress): void => { legOf.delete(p.lease.worker); };
export const legTag = (p: Progress): { readonly dispatchId?: string } => {
  const dispatchId = legOf.get(p.lease.worker);
  return dispatchId === undefined ? {} : { dispatchId };
};

/** The session's tool calls since its last row, handed to the row that books them and forgotten. */
const takeTools = (p: Progress): number => {
  const n = toolsSince.get(p.lease.worker) ?? 0;
  toolsSince.delete(p.lease.worker);
  return n;
};

/** A served call is a billing fact, not a new assignment: it may predate a live switch or belong to the tester.
 *  Keep the current worker's saved model; learn the model it ran on only when none was assigned. */
const assignedModel = (store: Store, p: Progress, served: string | null): Pick<TaskPatch, 'model'> => {
  const row = routingRow(store, p.taskId);
  if (row === undefined) return {};
  const held = row.workerId === p.lease.worker.id;
  if (row.workerId && !held) return {};
  const saved = held ? row.model : null;
  const model = (saved === '' ? null : saved) ?? p.lease.model ?? served;
  return model === null ? {} : { model };
};

const askedOf = (p: Progress, ev: { readonly asked?: string }): string | null => ev.asked ?? p.lease.model;
const recordUsage = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, p: Progress, ev: Extract<WorkerEvent, { type: 'usage' }>): void => {
  const taskId = p.taskId, workerId = p.lease.worker.id;
  if (ev.invocationMetered !== undefined) {
    const saved = o.store.invocationTools(ev.invocationMetered, takeTools(p));
    if (!rowSaved(o.bus, taskId, saved)) throw saved.error;
  } else if (ev.nativeMetered === undefined) {
    const saved = o.store.addUsage({ taskId, workerId, path: 'worker', role: p.role, ...ev.usage, costUsd: ev.costUsd, model: ev.model ?? '', askedModel: askedOf(p, ev), toolCalls: takeTools(p), ...(ev.sourceKey === undefined ? {} : { sourceKey: ev.sourceKey }), ...(ev.settlement === undefined ? {} : { settlement: ev.settlement }), ...legTag(p) });
    if (!rowSaved(o.bus, taskId, saved)) throw saved.error;
  } else {
    const saved = o.store.nativeUsageTools(ev.nativeMetered, { taskId, workerId, path: 'worker', role: p.role }, toolsSince.get(p.lease.worker) ?? 0);
    if (!rowSaved(o.bus, taskId, saved)) throw saved.error;
    toolsSince.delete(p.lease.worker);
  }
};

/** Usage is billed and boarded; context mid-turn moves the gauge and writes nothing to the ledger. */
export const relayUsage = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, p: Progress, ev: Extract<WorkerEvent, { type: 'usage' | 'context' }>): void => {
  const { taskId } = p;
  const workerId = p.lease.worker.id;
  if (ev.type === 'context') {
    o.bus.emit({ type: 'worker.usage', taskId, workerId, usage: EMPTY_USAGE, contextTokens: ev.contextTokens, costUsd: 0, model: ev.model, window: null, ...(ev.estimateUsd === undefined ? {} : { estimateUsd: ev.estimateUsd }) });
    o.store.updateTask(taskId, { contextTokens: ev.contextTokens, ...assignedModel(o.store, p, ev.model) });
    return;
  }
  o.bus.emit({ type: 'worker.usage', taskId, workerId, usage: ev.usage, contextTokens: ev.contextTokens ?? 0, costUsd: ev.costUsd, model: ev.model, ...(ev.asked === undefined ? {} : { asked: ev.asked }), window: ev.window });
  recordUsage(o, p, ev);
  o.store.updateTask(taskId, { contextTokens: ev.contextTokens ?? 0, costUsd: spentOnTask(o.store, taskId).costUsd, ...assignedModel(o.store, p, ev.model ?? ev.asked ?? null) });
};
