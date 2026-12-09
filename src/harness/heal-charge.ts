// **A heal is charged to the request that found it** (the architecture plan, "Budget and context": a fresh session, new
// child task or changed request revision does not create a fresh allowance). The 2026-11-16 audit: a heal the throw-probe
// filed (`base-heal.ts`) had no link to the task whose check found the red, so it spent on an allowance of its own.
//
// The link is the work-request parent the store already keeps, and keeps immutable (`memory/work-request.ts`): the heal
// is bound to its finder's request in the transaction that files it. A heal and the other work of that request then
// spend one task allowance — legs and weighted tokens, read by the budget's one reader (`spend.ts spentBefore`), and
// correction rounds, read by the refusal's round (`recourse.ts afterRefusal`) — both ways, so the finder's later legs
// count the heal's too. A goal's own work is held by its goal's ceiling, not by a task's, so it shares nothing here. A
// heal the main watch filed on its own has no finder: its own request, and the day's budget.
import { KILL } from '../core/budgets.js';
import { ok, type Result } from '../core/result.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { accountingParent, bindFiledParent } from './accounting-parent.js';
import { isHealLine } from './heal-line.js';

/** Work a goal planned is held by its goal's ceiling; only work outside a goal shares a task's allowance. */
const outsideGoal = (row: TaskRow | null): row is TaskRow => row !== null && row.goalId === null;

type Parent = RequestIdentity;
const sameRequest = (a: Parent, b: Parent | null): boolean => b !== null && a.repo === b.repo && a.ref === b.ref && a.at === b.at;

/** A heal's sharers: every other task of its request outside a goal, by the one reader of a request's tasks. A heal is
 *  rare, so this full read of the request runs only when one starts. */
const ofRequest = (store: Store, taskId: string, parent: Parent): Result<readonly TaskRow[], Error> => {
  const ids = store.requestTasks(parent);
  if (!ids.ok) return ids;
  const rows: TaskRow[] = [];
  for (const id of ids.value.filter((other) => other !== taskId)) {
    const other = store.task(id);
    if (!other.ok) return other;
    if (outsideGoal(other.value)) rows.push(other.value);
  }
  return ok(rows);
};

/** Any other task's sharers: the heals charged to its request. Only a heal filed since the request or the task began can
 *  be one, so those few are read off the store's listing, kept in memory (scale step 1, design §4.1 "a thin main loop"),
 *  and each asked its request by its key: an ordinary task's start adds no query of the whole request. */
const healsOf = (store: Store, row: TaskRow, parent: Parent): Result<readonly TaskRow[], Error> => {
  const since = Math.min(row.at, parent.at);
  const rows: TaskRow[] = [];
  for (const other of taskRows(store).filter((r) => r.id !== row.id && r.goalId === null && r.at >= since)) {
    if (!isHealLine(other.brief)) continue;
    const bound = store.workRequest({ kind: 'task', id: other.id, at: other.at });
    if (!bound.ok) return bound;
    if (sameRequest(parent, bound.value)) rows.push(other);
  }
  return ok(rows);
};

/** **The tasks whose spend counts against this one's allowance**: the others of its request, where one of the two is a
 *  heal. A task with no heal beside it shares with nothing, as before. An unreadable row is the error, never a share of
 *  nothing: a budget reader must not start a fresh counter on missing evidence. */
const sharers = (store: Store, taskId: string): Result<readonly TaskRow[], Error> => {
  const read = store.task(taskId);
  if (!read.ok || !outsideGoal(read.value)) return read.ok ? ok([]) : read;
  const row = read.value;
  const parent = store.workRequest({ kind: 'task', id: row.id, at: row.at });
  if (!parent.ok || parent.value === null) return parent.ok ? ok([]) : parent;
  return isHealLine(row.brief) ? ofRequest(store, taskId, parent.value) : healsOf(store, row, parent.value);
};

/** The correction rounds the work sharing this task's allowance has spent. Unreadable, it is the whole limit: no fresh
 *  round is offered on evidence that cannot be read. */
export const sharedRetries = (store: Store, taskId: string): number => {
  const rows = sharers(store, taskId);
  if (!rows.ok) return KILL.verifyRetries;
  return rows.value.reduce((n, row) => {
    const read = store.taskRetries(row.id);
    return n + (read.ok ? read.value.state.retries : KILL.verifyRetries);
  }, 0);
};

/** Bind a heal, inside its filing transaction, to the request of the task that found its red. */
export const chargeToFinder = (store: Store, heal: string, finder: { readonly taskId: string; readonly repo: string }): Result<void, Error> => {
  const parent = accountingParent(store, finder.repo, { taskId: finder.taskId });
  return parent.ok ? bindFiledParent(store, { kind: 'task', id: heal }, parent.value) : parent;
};
