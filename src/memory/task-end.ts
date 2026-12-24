// When a task is over, and when nothing of it is left to land: as its row says it, and as its events do.
import type { Stamped } from '../core/events.js';
import { LIFECYCLE } from '../core/lifecycle.js';
import type { Store } from './store.js';

const UNFINISHED: ReadonlySet<string> = new Set(LIFECYCLE.task.unfinished);
/** Whether a task is over for good, or stopped by you and only winding down. One that cannot be read is not said to be. */
export const isOver = (store: Pick<Store, 'task'>, taskId: string): boolean => {
  const row = store.task(taskId);
  return row.ok && (row.value === null || !UNFINISHED.has(row.value.state) || (row.value.stopReason ?? '') !== '');
};
/** Whether nothing of a task's is left to land: over, and not merely done. Work that is done is still checked, on the
 *  merged tree and before its pull request merges, so what you answered for the task holds until then. */
export const isClosed = (store: Pick<Store, 'task'>, taskId: string): boolean => {
  const row = store.task(taskId);
  const awaitsLanding = row.ok && row.value?.state === 'done' && row.value.dismissedAt === 0 && (row.value.stopReason ?? '') === '';
  return !awaitsLanding && isOver(store, taskId);
};

const CLOSES: readonly string[] = ['task.failed', 'task.dismissed', 'task.merged'];
export const isKill = (e: Stamped): boolean => e.type === 'task.alert' && e.kind === 'kill';
/** Whether this event leaves nothing of this task's to land: a kill too, yours or a watch's. */
export const closesTask = (e: Stamped, taskId: string): boolean => 'taskId' in e && e.taskId === taskId && (CLOSES.includes(e.type) || isKill(e));
/** Whether this event ends this task's run: a close, or its work done. A room's `/done` as well: its CLI, still open, is
 *  refused this once and asks again on a card that names no task, which nothing takes down. */
export const endsTask = (e: Stamped, taskId: string): boolean => closesTask(e, taskId) || (e.type === 'task.done' && e.taskId === taskId);

/** How many of a task's newest closes and alerts are read for one that closed it. */
const CLOSES_READ = 2000;
/** Whether the log has this task closed at or after `at` — or cannot say: unread, or more in it than is read. */
export const closedSince = (store: Pick<Store, 'events'>, taskId: string, at: number): boolean => {
  const read = store.events(taskId, CLOSES_READ, [...CLOSES, 'task.alert']);
  if (!read.ok) return true;
  return (read.value.length === CLOSES_READ && (read.value[0]?.at ?? at) >= at) || read.value.some((e) => e.at >= at && closesTask(e, taskId));
};
