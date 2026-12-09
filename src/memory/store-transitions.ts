// Row guards and the existing sequenced event log share one commit. This is also the synchronous door
// for completion evidence checks; policy failure must precede any row, counter or notification change.
import { LIVE_EVENTS, type PendingEvent, type Stamped } from '../core/events.js';
import { guardLifecycle, LIFECYCLE } from '../core/lifecycle.js';
import { attempt, type Result } from '../core/result.js';
import { afterCommit, transact, type Db } from './db.js';
import type { EventLog } from './store-events.js';
import type { GoalPatch, GoalRow, GoalStore } from './store-goals.js';
import type { PrPatch, PrRow, PrStore } from './store-prs.js';
import type { TaskPatch, TaskRow, TaskStore } from './store-tasks.js';

export type RowWrite = (
  | { readonly kind: 'task'; readonly patch: TaskPatch; readonly expectedStopRevision?: number }
  | { readonly kind: 'goal'; readonly patch: GoalPatch }
  | { readonly kind: 'pr'; readonly patch: PrPatch }
) & { readonly id: string; readonly expectedState?: string };

type Completion = (
  | { readonly kind: 'task'; readonly before: TaskRow; readonly patch: TaskPatch }
  | { readonly kind: 'goal'; readonly before: GoalRow; readonly patch: GoalPatch }
  | { readonly kind: 'pr'; readonly before: PrRow | null; readonly patch: PrPatch }
) & { readonly id: string; readonly event: PendingEvent };

/** Called inside the transaction for explicit done/merged writes, including same-state patches.
 *  Return an error to refuse completion. Throwing also rolls back. Never perform external side effects. */
export type CompletionPolicy = (completion: Completion) => Result<void, Error>;

type Done = Extract<Stamped, { readonly type: 'task.done' }>;
export type RowEventStore = {
  /** Validate the same row guard and completion policy before an external operation, without writing or publishing. */
  checkRowEvent(write: RowWrite, event: PendingEvent): Result<void, Error>;
  /** A guarded row write and a durable event, or neither. The publisher receives the already persisted
   *  stamp after the outermost commit (e.g. RootBus.inject); it must not allocate or append it again.
   *  PRs may be created; missing tasks/goals and stale expected states are errors. */
  writeRowEvent(write: RowWrite, event: PendingEvent, publish: (event: Stamped) => void): Result<Stamped, Error>;
  /** After done commits, learn and enrich its still-unpublished counts together. A failed enrichment rolls
   *  memory back too; callers may then publish the original zero counts. No second done event is allocated. */
  learnTaskDone(event: Done, learn: () => Done['kept'], publish: (event: Done) => void): Result<void, Error>;
};

const valueOf = <T>(result: Result<T, Error>): T => {
  if (result.ok) return result.value;
  throw result.error;
};

type RowStores = TaskStore & GoalStore & PrStore & Pick<EventLog, 'nextSeq'>;
const completionOf = (stores: RowStores, write: RowWrite, event: PendingEvent): Completion => {
  const common = { id: write.id, event };
  if (write.kind === 'task') {
    const before = valueOf(stores.task(write.id));
    if (before === null) throw new Error(`no task #${write.id}`);
    return { ...common, kind: 'task', before, patch: write.patch };
  }
  if (write.kind === 'goal') {
    const before = valueOf(stores.goal(write.id));
    if (before === null) throw new Error(`no goal ${write.id}`);
    return { ...common, kind: 'goal', before, patch: write.patch };
  }
  return { ...common, kind: 'pr', before: valueOf(stores.prOf(write.id)), patch: write.patch };
};
const guardStopRevision = (write: RowWrite, completion: Completion): void => {
  if (write.kind === 'task' && completion.kind === 'task' && write.expectedStopRevision !== undefined && (completion.before.stopRevision ?? 0) !== write.expectedStopRevision) throw new Error(`task ${write.id} stop authority changed before its update`);
};
const checkCompletion = (write: RowWrite, completion: Completion, policy?: CompletionPolicy): void => {
  const state = completion.before?.state ?? LIFECYCLE[write.kind].initial;
  if (write.expectedState !== undefined && state !== write.expectedState) throw new Error(`${write.kind} ${write.id} changed before its update`);
  guardStopRevision(write, completion);
  guardLifecycle(write.kind, state, write.patch.state, write.patch.fromStates);
  if (policy !== undefined && ['done', 'merged'].includes(write.patch.state ?? '')) valueOf(policy(completion));
};

export const rowEventStore = (
  db: Db,
  stores: RowStores,
  completionPolicy?: CompletionPolicy,
): RowEventStore => ({
  checkRowEvent: (write, event) => attempt(() => { checkCompletion(write, completionOf(stores, write, event), completionPolicy); }),
  writeRowEvent: (write, event, publish) => attempt(() => transact(db, () => {
    if (LIVE_EVENTS.has(event.type)) throw new Error('a row change requires a durable event');
    checkCompletion(write, completionOf(stores, write, event), completionPolicy);
    if (write.kind === 'task') afterCommit(db, valueOf(stores.updateTaskDeferred(write.id, write.patch)));
    else if (write.kind === 'goal') valueOf(stores.updateGoal(write.id, write.patch));
    else valueOf(stores.keepPr(write.id, write.patch));
    const seq = stores.nextSeq(event);
    if (seq === null || !Number.isInteger(seq)) throw new Error('a row change requires a durable event');
    const stamped: Stamped = { ...event, seq };
    afterCommit(db, () => { publish(stamped); });
    return stamped;
  })),
  learnTaskDone: (event, learn, publish) => attempt(() => { transact(db, () => {
    const body = JSON.stringify(event);
    if (db.prepare('SELECT 1 FROM events WHERE seq = ? AND body = ?').get(event.seq, body) === undefined) throw new Error('completion changed before learning');
    const learned = { ...event, kept: learn() };
    const saved = db.prepare('UPDATE events SET body = ? WHERE seq = ? AND body = ?').run(JSON.stringify(learned), event.seq, body);
    if (Number(saved.changes) !== 1) throw new Error('completion counts could not be saved');
    afterCommit(db, () => { publish(learned); });
  }); }),
});
