// Whether full-auto means to take a finished task and has not yet: the one fact a restart takes work up on.
import { attempt, type Result } from '../core/result.js';
import type { Db } from './db.js';

/** v79: since when full-auto means to take the task and has not yet, 0 when it does not. Rows from before it
 *  read 0: no decision of theirs is open, so a restart says them and never takes them. */
export const DECIDING_V79: readonly string[] = ['ALTER TABLE tasks ADD COLUMN deciding INTEGER NOT NULL DEFAULT 0'];

/** Kept apart from the row's own fields: no client reads it, and setting it is no change of the row. */
export type DecidingStore = {
  readonly markDeciding: (taskId: string, at: number) => Result<void, Error>;
  readonly clearDeciding: (taskId: string) => Result<void, Error>;
  /** The tasks of `repo` whose decision is open, oldest first, each closed as it is read: taken up once at most. */
  readonly takeDeciding: (repo: string) => Result<readonly string[], Error>;
};

/** `work` answers whether full-auto still means to take the task, its merge having refused in words: the mark is kept
 *  then, and cleared on any other answer. A merge that throws is such an answer (`disposition.ts taken`). A throw before
 *  any answer leaves the mark as it stood: a live decision's stays, so the next start tries it once more, and a start's
 *  was closed as it was read. `open` marks it first; a start does not, so a take that brings the daemon down is tried
 *  once more at the next start and never after it. */
export const whileDeciding = (store: DecidingStore, taskId: string, work: () => Promise<boolean>, o: { readonly open: boolean; readonly still: () => boolean }): Promise<void> => {
  if (o.open) store.markDeciding(taskId, Date.now());
  return work().then((meant) => {
    if (!o.still()) return;
    if (meant) store.markDeciding(taskId, Date.now()); else store.clearDeciding(taskId);
  });
};

export const decidingStore = (db: Db): DecidingStore => {
  const mark = db.prepare('UPDATE tasks SET deciding = ? WHERE id = ?');
  const open = db.prepare("SELECT id FROM tasks WHERE deciding > 0 AND COALESCE(repo, '') = ? ORDER BY deciding, id");
  return {
    markDeciding: (taskId, at) => attempt(() => { mark.run(at, taskId); }),
    clearDeciding: (taskId) => attempt(() => { mark.run(0, taskId); }),
    takeDeciding: (repo) => attempt(() => open.all(repo).map((row) => { const id = String(row['id']); mark.run(0, id); return id; })),
  };
};
