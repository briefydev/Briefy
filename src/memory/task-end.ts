// When a task is over: as its row says it, and as its events do.
import type { Stamped } from '../core/events.js';
import { LIFECYCLE } from '../core/lifecycle.js';
import type { Store } from './store.js';

const UNFINISHED: ReadonlySet<string> = new Set(LIFECYCLE.task.unfinished);
/** Whether a task is over for good, or stopped by you and only winding down. One that cannot be read is not said to be. */
export const isOver = (store: Pick<Store, 'task'>, taskId: string): boolean => {
  const row = store.task(taskId);
  return row.ok && (row.value === null || !UNFINISHED.has(row.value.state) || (row.value.stopReason ?? '') !== '');
};

const ENDS: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.dismissed', 'task.merged']);
export const isKill = (e: Stamped): boolean => e.type === 'task.alert' && e.kind === 'kill';
/** Whether this event ends this task: a kill too, yours or a watch's. A room's `/done` as well: its CLI, still open, is
 *  refused this once and asks again on a card that names no task, which nothing takes down. */
export const endsTask = (e: Stamped, taskId: string): boolean => 'taskId' in e && e.taskId === taskId && (ENDS.has(e.type) || isKill(e));

/** How many of a task's newest ends and alerts are read for one that ended it. */
const ENDS_READ = 2000;
/** Whether the log has this task ending at or after `at` — or cannot say: unread, or more in it than is read. */
export const endedSince = (store: Pick<Store, 'events'>, taskId: string, at: number): boolean => {
  const read = store.events(taskId, ENDS_READ, [...ENDS, 'task.alert']);
  if (!read.ok) return true;
  return (read.value.length === ENDS_READ && (read.value[0]?.at ?? at) >= at) || read.value.some((e) => e.at >= at && endsTask(e, taskId));
};
