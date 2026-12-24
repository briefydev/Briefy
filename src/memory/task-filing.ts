// **What was asked of a task when it was filed**, read back from its `task.created` event: the one place the store keeps
// the fields its row has no column for, as `work-origin.ts` and `must-pass.ts` keep theirs beside it.
import type { Stamped } from '../core/events.js';
import { isGoalId } from '../core/goal.js';
import { attempt, mapErr, type Result } from '../core/result.js';
import { taskIn, type Store } from './store.js';

/** Events of a task read to find its filing: it is among a task's first few. */
const FILED_READ = 50;
/** This row's own filing event, never one an older task of the same number left; null where it has none. */
export const filedEvent = (store: Pick<Store, 'events' | 'task'>, taskId: string): Extract<Stamped, { type: 'task.created' }> | null => {
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  const row = task.value;
  if (row === null) return null;
  const rows = store.events(taskId, FILED_READ, ['task.created']);
  if (!rows.ok) throw rows.error;
  const created = rows.value.find((e) => e.type === 'task.created' && e.at >= row.at);
  return created?.type === 'task.created' ? created : null;
};

type Filings = Pick<Store, 'events' | 'task' | 'goalTasks'>;
/** On a task's own filing, on any task of a goal, and on the work a conflict's fix carries, since the fix lands in that
 *  work's place. */
const askedSeparate = (store: Filings, id: string): boolean => {
  if (isGoalId(id)) {
    const tasks = store.goalTasks(id);
    if (!tasks.ok) throw tasks.error;
    return tasks.value.some((t) => askedSeparate(store, t.id));
  }
  if (filedEvent(store, id)?.commits === 'separate') return true;
  const origin = taskIn(store, id)?.origin;
  return origin?.kind === 'land' && !isGoalId(origin.ref) && askedSeparate(store, origin.ref);
};
/** Whether separate commits were asked for. A store that cannot be read is an error, never a no: a no squashes them. */
export const commitsSeparate = (store: Filings, id: string): Result<boolean, string> =>
  mapErr(attempt(() => askedSeparate(store, id)), (e) => `whether separate commits were asked for could not be read: ${e.message}`);
