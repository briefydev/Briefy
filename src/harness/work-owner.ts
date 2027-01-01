export { bindTaskOwner } from '../memory/task-owner.js';
import { releaseUnstarted, withTaskOwner } from '../memory/task-owner.js';
import type { EventBus } from '../core/events.js';
// Claims live for this process only. Store views and leaving proxies retain the bound close function, so
// they share claims without confusing two independent stores whose row ids happen to match.
import { err, ok, toError, type Result } from '../core/result.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { lifecycleOwnership, type Lifecycle, type LifecycleOwner } from '../core/lifecycle.js';
import { namesWayBack } from '../core/board.js';
import type { Asker } from './ask.js';
import type { Semaphore } from '../core/semaphore.js';
import { untaken } from './job-request.js';
import { unstartedFiled } from './fix-line.js';
import { shutFor } from './goal-waits.js';

const owners = new WeakMap<Store['close'], Map<string, () => void>>();
const keyOf = (kind: 'task' | 'attachment', id: string): string => `${kind}:${id}`;

export const ownsWork = (store: Pick<Store, 'close'>, kind: 'task' | 'attachment', id: string): boolean =>
  owners.get(store.close)?.has(keyOf(kind, id)) ?? false;

/** A boot's rows, each claim of an ended run given back where its record proves no agent start (`releaseUnstarted`). */
export const rowsAtBoot = (store: Store, bus: Pick<EventBus, 'inject'>): readonly TaskRow[] =>
  taskRows(store).map((row) => ownsWork(store, 'task', row.id) ? row : releaseUnstarted({ store, bus }, row));

/** Boot and runtime inspect the same owners. A pending card or queue is the primary runner's current wait,
 *  rather than a second worker. Durable holds and parent handoffs apply only when no live run owns the row. */
type TaskOwnerContext = {
  readonly asker?: Pick<Asker, 'pending'>;
  readonly slots?: Pick<Semaphore, 'positionOf'>;
  readonly onPerson?: ReadonlySet<string | undefined>;
};
/** Only rows the existing review recovery can start belong to that loop, including reviews of finished work. */
export const filedReview = (store: Store, row: TaskRow, onPerson: ReadonlySet<string | undefined>): boolean =>
  row.reviewOf !== null && row.state === 'queued' && row.workerId === null && row.room === '' && !onPerson.has(row.id)
  && shutFor(store, row.goalId) === null && unstartedFiled(() => taskRows(store), row) !== null;
const waitingOwners = (row: TaskRow, o: TaskOwnerContext): LifecycleOwner[] => {
  const evidence: LifecycleOwner[] = (o.asker?.pending() ?? []).filter((card) => card.taskId === row.id)
    .map((card) => ({ kind: 'card', key: card.questionId, reason: card.text }));
  if ((o.slots?.positionOf(row.id) ?? 0) > 0) evidence.push({ kind: 'queue', key: row.id, reason: row.lastAction });
  return evidence;
};
export const taskOwnership = (store: Store, row: TaskRow, o: TaskOwnerContext = {}): ReturnType<typeof lifecycleOwnership> => {
  const empty = lifecycleOwnership('task', row.state, []);
  if (empty.status === 'finished' || empty.status === 'unknown') return empty;
  const evidence = waitingOwners(row, o);
  if (evidence.length === 0) {
    if (ownsWork(store, 'task', row.id)) evidence.push({ kind: 'worker', key: row.id, reason: 'primary runner owns this run' });
    else {
      const reason = taskBlocker(store, row, o);
      if (reason !== null) evidence.push({ kind: 'blocker', key: row.id, reason });
    }
  }
  return lifecycleOwnership('task', row.state, evidence);
};

/** A recorded worker id is history, not a live owner. Reuse the holds and parent recovery mechanisms as recorded. */
const taskBlocker = (store: Store, row: TaskRow, o: TaskOwnerContext): string | null => {
  if ((row.state === 'paused' || row.state === 'blocked') && row.summary.trim() !== '') return row.summary;
  if (namesWayBack(row)) return row.lastAction;
  if (filedReview(store, row, o.onPerson ?? new Set()) && !untaken(row)) return `waiting for the review loop to restart #${row.id} as it was filed`;
  return parentBlocker(store, row);
};

const unfinishedParent = (kind: Lifecycle, read: Result<{ readonly id: string; readonly state: string } | null, Error> | null): string | null => {
  if (read?.ok !== true || read.value === null) return null;
  return lifecycleOwnership(kind, read.value.state, []).status === 'ownerless' ? read.value.id : null;
};

const parentBlocker = (store: Store, row: TaskRow): string | null => {
  const goal = unfinishedParent('goal', row.goalId === null ? null : store.goal(row.goalId));
  if (goal !== null) return `waiting on planned work ${goal}`;
  const review = unfinishedParent('task', row.reviewOf === null ? null : store.task(row.reviewOf));
  if (review !== null) return `waiting on review #${review}`;
  // Room revival takes running rows; a historical session id on a blocked row cannot pick work up.
  if (row.room !== '' && row.state === 'running') return `waiting for room session ${row.room} to be restored`;
  return null;
};

/** Take ownership before work or row repair. Only a detached bare front may retire admission before draining. */
const claimWork = (store: Store, kind: 'task' | 'attachment', id: string): Result<() => void, string> => {
  let held = owners.get(store.close);
  if (held === undefined) { held = new Map(); owners.set(store.close, held); }
  const key = keyOf(kind, id);
  if (held.has(key)) return err(`${kind} ${id} already has a running owner`);
  let released = false;
  const release = (): void => { if (!released) { released = true; held.delete(key); } };
  held.set(key, release);
  return ok(release);
};

/** A detached bare front owns no task rows. Hand admission to its successor while its old turn still drains.
 *  Reuse the idempotent release so that front's eventual stop cannot release its successor's claim. */
export const retireBareAttachment = (store: Pick<Store, 'close'>, folder: string): void => {
  owners.get(store.close)?.get(keyOf('attachment', `folder ${folder}`))?.();
};

/** Every runner, including one made through another store view, shares the same admission claim. */
export const ownedTaskRun = <T>(store: Store, id: string, busy: string, run: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const owned = claimWork(store, 'task', id);
  if (!owned.ok) return Promise.resolve(err(busy));
  try { return withTaskOwner(store, id, run).finally(owned.value); } catch (cause) { owned.value(); return Promise.reject(toError(cause)); }
};

/** A failed boot releases its claim; stop releases it once, including a bare front that already retired. */
export const ownedAttachment = async <T extends { readonly stop: () => Promise<void> }>(store: Store, id: string, boot: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const owned = claimWork(store, 'attachment', id);
  if (!owned.ok) return owned;
  try {
    const attached = await boot();
    if (!attached.ok) { owned.value(); return attached; }
    // The same object back, its stop wrapped: a spread copy read an attachment's getters once, and the folder it grows
    // into a repo would answer through a copy that still said it was bare (`boot.ts`).
    let stopping: Promise<void> | undefined;
    const inner = attached.value.stop;
    return ok(Object.assign(attached.value, { stop: () => stopping ??= inner().finally(owned.value) }));
  } catch (cause) { owned.value(); throw cause; }
};
