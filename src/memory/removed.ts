// Work the user took off the board: only their word lands, publishes or fixes it.
import { attempt } from '../core/result.js';
import { everLanded } from './landings.js';
import { taskIn, type Store, type TaskRow } from './store.js';

/** The user's own removal of this row from the board, standing since its last start: Briefy's sweeps write no `by`. */
const removedByOwner = (store: Pick<Store, 'events'>, task: Pick<TaskRow, 'id' | 'at' | 'dismissedAt'>): boolean => {
  const read = store.events(task.id, 1, ['task.dismissed']);
  if (!read.ok) throw read.error;
  const last = read.value[0];
  return task.dismissedAt > 0 && last?.type === 'task.dismissed' && last.by === 'owner' && last.at >= task.at;
};

/** Why the user let a part go since its last start, or what kept that from being read; null while it is theirs to run. */
export type LetGo = { readonly why: 'stopped' | 'removed' } | { readonly unread: string };

/** **The one reading of "the user let this part go"**: stopped by them (`stopReason`, `task-stop.ts`), or taken off the
 *  board by them. Completion waives such a part, and nothing of Briefy's own lands it or starts past it unsaid. */
export const letGoOf = (store: Pick<Store, 'events'>, task: Pick<TaskRow, 'id' | 'at' | 'dismissedAt' | 'stopReason'>): LetGo | null => {
  if ((task.stopReason ?? '') !== '') return { why: 'stopped' };
  const removed = attempt(() => removedByOwner(store, task));
  return !removed.ok ? { unread: removed.error.message } : removed.value ? { why: 'removed' } : null;
};

/** `letGoOf` by id, for what holds work on it: a history that cannot be read holds it as well. */
export const letGoIn = (store: Pick<Store, 'tasks' | 'task' | 'events'>, id: string): boolean => {
  const row = taskIn(store, id);
  return row !== undefined && letGoOf(store, row) !== null;
};

/** How a let-go part is named on a row, in a brief and in its goal's report. */
export const letGoSaid = (gone: LetGo): string => ('why' in gone ? `${gone.why} by you` : `whether you let it go could not be read: ${gone.unread}`);

/** A part the user let go none of whose work ever landed on its goal (`landings.ts everLanded`): not the goal's work.
 *  Null where it is, or was never let go; where either history cannot be read, that is said. */
export const notInGoal = (store: Pick<Store, 'events'>, task: Pick<TaskRow, 'id' | 'at' | 'dismissedAt' | 'stopReason' | 'goalId'>): LetGo | null => {
  const gone = letGoOf(store, task);
  if (gone === null || 'unread' in gone) return gone;
  const landed = attempt(() => everLanded(store, task));
  return !landed.ok ? { unread: landed.error.message } : landed.value ? null : gone;
};

/** Left out of its goal by the user, as read: a history that cannot be read keeps it in. */
export const leftOutOfGoal = (store: Pick<Store, 'events'>, task: Parameters<typeof notInGoal>[1]): boolean => {
  const gone = notInGoal(store, task);
  return gone !== null && 'why' in gone;
};

/** What `/remove` adds for a goal's part with work to carry that never landed there: '' for a review, an answer, a
 *  part that rightly changed nothing, or work already in. */
export const partOutOfGoal = (store: Pick<Store, 'events'>, row: TaskRow): string => {
  if (row.goalId === null || row.reviewOf !== null || row.mode === 'review' || row.operation === 'answer' || row.unchanged === true) return '';
  const landed = attempt(() => everLanded(store, row));
  if (!landed.ok) return ` · whether its work is in ${row.goalId} could not be read: ${landed.error.message}`;
  return landed.value ? '' : ` · its work is not in ${row.goalId} and will not be carried into it — /resume ${row.id} brings it back`;
};

/** A goal's part in its report where the user let it go and its work never landed; null where it is the goal's work. */
export const partSaid = (gone: LetGo | null, goalId: string): string | null => (gone === null ? null : `${letGoSaid(gone)} — its work is not in ${goalId}`);

/** The user took this row itself off the board: only their word lands or publishes it. It is never read through what
 *  carries the row, so a fix tidied away does not hold the task it answers. A history that cannot be read holds it. */
export const removedHolds = (store: Pick<Store, 'tasks' | 'task' | 'events'>, id: string): string | null => {
  const row = taskIn(store, id), removed = attempt(() => row !== undefined && removedByOwner(store, row));
  return !removed.ok ? removed.error.message : removed.value ? `you removed it from the board — /merge ${id} lands it` : null;
};
