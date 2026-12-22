// Tasks forgotten whole (task row 107). The dry run's demo task and its review stayed in the store as history after
// the dry run was put away. Forget its row, events, sealed tape, spend, pull request and completion proofs together,
// or none. Their numbers stay taken (`short-jobs.ts TASK_HIGH`): freeing them made the tour's #18 the next agent's #18
// too (the first-time walk, 2026-11-28) — a number you were shown never names another task.
import { attempt, type Result } from '../core/result.js';
import { onFirstUse, transact, type Db } from './db.js';

export type ForgetStore = {
  /** Every row these tasks have, in every table a task id keys: gone, so nothing of them is read again — only ever for
   *  rows nothing will look for, the dry run's. Their ids are never filed again. */
  forgetTasks(ids: readonly string[]): Result<void, Error>;
};

// Its correction limits too (`task-retries.ts`): every task is born with a row there keyed by its id and filing time, so
// a forgotten task's row left behind refused the next task filed with that id in the same millisecond.
const KEYED = ['tasks WHERE id', 'events WHERE task_id', 'tapes WHERE task_id', 'usage WHERE task_id', 'prs WHERE work_id', 'task_retry_state WHERE task_id', 'task_issues WHERE task_id', 'task_must_pass WHERE task_id'];

export const forgetStore = (db: Db, removeTask: (id: string) => void): ForgetStore => {
  // Read through the rows they sit beside, so taken first: an id used again must find none. A store only read may be
  // older than the table, so nothing names it before a forget.
  const asked = onFirstUse(() => db.prepare('DELETE FROM usage_asked WHERE usage_id IN (SELECT id FROM usage WHERE task_id IN (SELECT value FROM json_each(?)))'));
  const drops = KEYED.map((table) => db.prepare(`DELETE FROM ${table} IN (SELECT value FROM json_each(?))`));
  const proofs = db.prepare(`DELETE FROM receipts WHERE name = 'task-completion' AND (
    CASE WHEN json_valid(body) THEN json_extract(body, '$.taskId') END IN (SELECT value FROM json_each(?))
    OR key IN (SELECT json_extract(body, '$.completion.receipt') FROM events
      WHERE task_id IN (SELECT value FROM json_each(?)) AND type IN ('task.done', 'task.reverted'))
  )`);
  return {
    forgetTasks: (ids) =>
      attempt(() => {
        const list = JSON.stringify(ids);
        transact(db, () => {
          // Historical proofs lack taskId; read their event references before deleting those events.
          proofs.run(list, list);
          asked().run(list);
          for (const drop of drops) drop.run(list);
        });
        // A later table's failure rolls the task rows back too; kept state changes only after the commit.
        for (const id of ids) removeTask(id);
      }),
  };
};
