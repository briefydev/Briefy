// **Which request a task's spend is counted under** (the architecture plan, "Budget and context"): bound once, before its
// first leg. It is a record, never a limit (2026-12-15): what stops work is billed money alone, the day's and a goal's.
import { isGoalId } from '../core/goal.js';
import { err, ok, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store, TaskRow } from '../memory/store.js';
import { accountingParent, fileChild } from './accounting-parent.js';
import { carriesOn } from './goal-block.js';

/** The work a task answers to, where it was filed before requests were bound at filing: a review's or a fix's task, a
 *  remainder's carried task, a goal. Null where it answers to none, or where that work is gone. */
type Parent = { readonly id: string; readonly repo?: string | null };
const taskParent = (store: Store, row: TaskRow): Parent | null => {
  const upId = row.reviewOf !== null && !row.reviewOf.startsWith('pr:') ? row.reviewOf : carriesOn(row);
  const up = upId === null ? null : store.task(upId);
  return up?.ok === true && up.value !== null ? { id: up.value.id, repo: up.value.repo } : null;
};
const goalParent = (store: Store, goalId: string | null): Parent | null => {
  const goal = goalId === null || !isGoalId(goalId) ? null : store.goal(goalId);
  return goal?.ok === true && goal.value !== null ? { id: goal.value.id, repo: goal.value.repo } : null;
};
const parentOf = (store: Store, row: TaskRow): Parent | null => taskParent(store, row) ?? goalParent(store, row.goalId);
const boundNow = (store: Store, work: TaskRow): Result<RequestIdentity, Error> => {
  const read = store.workRequest({ kind: 'task', id: work.id, at: work.at });
  if (!read.ok) return read;
  return read.value === null ? err(new Error('the task’s request did not bind')) : ok(read.value);
};

/** **The request a task spends**, established before its leg: the one bound to it when it was filed; else the request of
 *  the work it answers to, bound to it now (`accounting-parent.ts fileChild`, for rows filed before that); else a labelled
 *  root of its own. A request that cannot be read or bound is the error, and no leg starts: the plan's "if trusted state
 *  cannot be read or committed, deny new billable work". */
export const requestOfTask = (store: Store, taskId: string): Result<RequestIdentity, Error> => {
  const row = store.task(taskId);
  if (!row.ok) return row;
  if (row.value === null) return err(new Error(`no task #${taskId} to charge`));
  const work = row.value, bound = store.workRequest({ kind: 'task', id: work.id, at: work.at });
  if (!bound.ok) return bound;
  if (bound.value !== null) return ok(bound.value);
  const parent = parentOf(store, work);
  if (parent === null) return accountingParent(store, work.repo ?? '', { taskId: work.id, taskAt: work.at });
  const tied = fileChild(store, parent, () => ok(work.id));
  return tied.ok ? boundNow(store, work) : tied;
};
