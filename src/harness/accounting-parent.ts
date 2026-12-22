// Legacy work gets an explicitly labeled accounting root, never a claim about its original front request. Work filed from
// other work inherits that work's request (`fileChild`).
import { randomUUID } from 'node:crypto';
import { isGoalId } from '../core/goal.js';
import { err, ok, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import type { PlanFrom } from '../memory/work-origin.js';

/** **Whose money a call is** (the 2026-09-22 drive, row 6). An aside is the front's own by default and belongs to no
 *  task; a call made on a task's or a goal's behalf is that one's, so `/report` can name it. */
type Bill = { readonly taskId?: string; readonly taskAt?: number; readonly goalId?: string; readonly goalAt?: number; readonly role?: string; readonly request?: RequestIdentity };

const explicitParent = (store: Store, parent: RequestIdentity): Result<RequestIdentity, Error> => {
  const found = store.findRequest(parent.repo, parent.ref);
  return !found.ok ? found : found.value?.at === parent.at ? ok(parent) : err(new Error('accounting parent request is missing or replaced'));
};
const taskParent = (store: Store, repo: string, bill: Bill & { readonly taskId: string }): Result<RequestIdentity, Error> => {
  const row = store.task(bill.taskId);
  if (!row.ok) return row;
  if (bill.taskAt !== undefined && row.value?.at !== bill.taskAt) return err(new Error('accounting task was replaced'));
  return row.value === null ? err(new Error('accounting task is missing')) : store.ensureWorkRequest({ kind: 'task', id: row.value.id, at: row.value.at }, { repo: row.value.repo ?? repo, input: row.value.brief });
};
const goalParent = (store: Store, repo: string, bill: Bill & { readonly goalId: string }): Result<RequestIdentity, Error> => {
  const row = store.goal(bill.goalId);
  if (!row.ok) return row;
  if (bill.goalAt !== undefined && row.value?.at !== bill.goalAt) return err(new Error('accounting goal was replaced'));
  return row.value === null ? err(new Error('accounting goal is missing')) : store.ensureWorkRequest({ kind: 'goal', id: row.value.id, at: row.value.at }, { repo, input: row.value.line });
};
const matchedParent = (store: Store, held: Result<RequestIdentity, Error>, expected: RequestIdentity | undefined): Result<RequestIdentity, Error> => {
  if (!held.ok || expected === undefined) return held;
  if (held.value.repo !== expected.repo || held.value.ref !== expected.ref || held.value.at !== expected.at) return err(new Error('accounting parent conflicts with the work origin'));
  const checked = explicitParent(store, expected);
  return checked.ok ? held : checked;
};
export const accountingParent = (store: Store, repo: string, bill: Bill = {}): Result<RequestIdentity, Error> => {
  if (bill.taskId !== undefined) return matchedParent(store, taskParent(store, repo, { ...bill, taskId: bill.taskId }), bill.request);
  if (bill.goalId !== undefined) return matchedParent(store, goalParent(store, repo, { ...bill, goalId: bill.goalId }), bill.request);
  if (bill.request !== undefined) return explicitParent(store, bill.request);
  const ref = `legacy-work:${randomUUID()}`, saved = store.takeRequest(repo, ref, 'Briefy background call; original front request unknown');
  return saved.ok ? ok({ repo, ref, at: saved.value.request.at, origin: 'legacy-work' }) : saved;
};

export const bindFiledParent = (store: Store, work: { readonly kind: 'task' | 'goal'; readonly id: string }, parent?: RequestIdentity): Result<void, Error> => {
  if (parent === undefined) return ok(undefined);
  const row = work.kind === 'task' ? store.task(work.id) : store.goal(work.id);
  if (!row.ok) return row;
  return row.value === null ? err(new Error('newly filed work disappeared')) : store.bindWorkRequest({ ...work, at: row.value.at }, parent);
};

export const fileParentGoal = (store: Store, input: { readonly line: string; readonly owner: string } & PlanFrom): Result<string, Error> => store.transaction(() => {
  const made = store.addGoalFrom(input.origin, input.line, input.owner);
  if (!made.ok) return made;
  const bound = bindFiledParent(store, { kind: 'goal', id: made.value }, input.parent);
  return bound.ok ? made : bound;
});
/** A goal's parts spend the goal's request; a lone task's remainder spends the request of the task it carries on. */
export const planRequest = (store: Store, goalId: string | null, carried: string | null = null): Result<RequestIdentity | undefined, Error> => {
  if (goalId !== null) return accountingParent(store, '', { goalId });
  return carried === null ? ok(undefined) : accountingParent(store, '', { taskId: carried });
};

/** Work a child is filed from: a task, or a goal (`core/goal.ts isGoalId`, as a PR row's `workId` says it). */
type ParentWork = { readonly id: string; readonly repo?: string | null };
/** **A child of existing work spends that work's request** (the architecture plan, "Budget and context": a new child task
 *  does not create a fresh allowance). The parent's request is read, or made once as its labelled legacy root and kept on
 *  the parent: a work row's request is immutable (`memory/invocation-usage.ts`), so the chain keeps one from then on. */
const requestOfWork = (store: Store, parent: ParentWork): Result<RequestIdentity, Error> =>
  accountingParent(store, parent.repo ?? '', isGoalId(parent.id) ? { goalId: parent.id } : { taskId: parent.id });

/** File new work and bind it to its request in one commit, so no child is ever seen with no request, or a fresh one. A
 *  request that cannot be read or bound files nothing. */
export const fileUnder = (store: Store, request: () => Result<RequestIdentity, Error>, file: () => Result<string, Error>): Result<string, Error> => store.transaction(() => {
  const parent = request();
  if (!parent.ok) return parent;
  const filed = file();
  if (!filed.ok) return filed;
  const bound = bindFiledParent(store, { kind: 'task', id: filed.value }, parent.value);
  return bound.ok ? filed : bound;
});
/** File new work under the request of the work it is filed from; work filed from nothing is filed as it was. */
export const fileChild = (store: Store, parent: ParentWork | undefined, file: () => Result<string, Error>): Result<string, Error> =>
  parent === undefined ? file() : fileUnder(store, () => requestOfWork(store, parent), file);
