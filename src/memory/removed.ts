// Work the user took off the board: only their word lands, publishes or fixes it.
import { attempt } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from './store.js';

/** The user's own removal of this row from the board, standing since its last start: Briefy's sweeps write no `by`. */
export const removedByOwner = (store: Pick<Store, 'events'>, task: Pick<TaskRow, 'id' | 'at' | 'dismissedAt'>): boolean => {
  const read = store.events(task.id, 1, ['task.dismissed']);
  if (!read.ok) throw read.error;
  const last = read.value[0];
  return task.dismissedAt > 0 && last?.type === 'task.dismissed' && last.by === 'owner' && last.at >= task.at;
};

/** The user took this row itself off the board: only their word lands or publishes it. It is never read through what
 *  carries the row, so a fix tidied away does not hold the task it answers. A history that cannot be read holds it. */
export const removedHolds = (store: Pick<Store, 'tasks' | 'task' | 'events'>, id: string): string | null => {
  const row = taskIn(store, id), removed = attempt(() => row !== undefined && removedByOwner(store, row));
  return !removed.ok ? removed.error.message : removed.value ? `you removed it from the board — /merge ${id} lands it` : null;
};
