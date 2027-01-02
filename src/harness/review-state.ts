// A verdict only speaks for the immutable head it actually read.
import { err, ok, type Result } from '../core/result.js';
import { decidedLine } from '../memory/compile.js';
import { toldFor } from '../memory/store-repo.js';
import { taskIn, taskMemoryContext, type Store, type TaskRow } from '../memory/store.js';
import { identityOf, splitIdentity } from '../workers/adapter.js';
import { followedOr } from '../workers/head.js';
import { git } from './results.js';
import { reviewerUnavailable } from './review-session.js';

type Branch = Pick<TaskRow, 'branch' | 'worktree'>;
export const reviewHead = async (repo: string, row: Branch): Promise<Result<string, string>> => {
  if (row.branch === null || row.branch === '') return err('it has no branch');
  // A review of a branch that did not take the checkout's last commit would speak for older work.
  const followed = row.worktree ? await followedOr({ path: row.worktree, branch: row.branch, repo }, '') : ok(''), read = followed.ok ? await git(repo, ['rev-parse', row.branch]) : followed;
  return read.ok ? ok(read.value.trim()) : read;
};

const currentReview = async (repo: string, row: Branch, head: string | null | undefined): Promise<Result<void, string>> => {
  if (head === undefined || head === null || head === '') return err('the review has no immutable input head; ask again for the current work');
  const now = await reviewHead(repo, row);
  if (!now.ok) return now;
  return now.value === head ? ok(undefined) : err('the branch changed after this review was requested; its answer cannot clear the newer work');
};

const carries = async (repo: string, row: Branch, upTo: string): Promise<boolean> => {
  if (row.branch === null || row.branch === '') return true;
  const now = await reviewHead(repo, row);
  return now.ok && (await git(repo, ['merge-base', '--is-ancestor', now.value, upTo])).ok;
};

/** A review on record answers for the branch only while the branch has no commit it did not read: its head is the
 *  branch's, or a fix's that carries it (an earlier version's re-check recorded the fix's head) —
 *  and so is each `newer` branch's, a fix it answers for. A record on a branch that names no head cannot show it is
 *  current, so it is never the answer. */
export const recordStands = async (repo: string, row: Branch & Pick<TaskRow, 'review'>, newer: readonly Branch[] = []): Promise<boolean> => {
  if (row.branch === null || row.branch === '') return true;
  const upTo = row.review?.upTo ?? '';
  if (upTo === '') return false;
  for (const branch of [row, ...newer]) if (!(await carries(repo, branch, upTo))) return false;
  return true;
};

export const atReviewedHead = async (repo: string, row: Branch, o: { readonly head: string | null | undefined; readonly publish: () => void | Promise<void>; readonly stale: (why: string) => void }): Promise<void> => {
  const current = await currentReview(repo, row, o.head);
  if (current.ok) await o.publish();
  else o.stale(current.error);
};

/** Review awaits retain the same task incarnation, owner and stop generation. */
export const reviewOwnerCurrent = (store: Store, row: TaskRow): boolean => {
  const live = taskIn(store, row.id);
  return live?.at === row.at && live.state === row.state && live.ownerRevision === row.ownerRevision && live.ownerToken === row.ownerToken && live.stopRevision === row.stopRevision;
};

export const reviewWriter = (row: TaskRow): string => row.adapter === null ? '' : identityOf(row.adapter, row.model);
/** **A small change's one call needs a model to make it, not a second model**: on another model where the user's roles
 *  give one, else in a fresh session of the writer's own (`review-session.ts sessionAsk`), and `own` has the row say
 *  which. A writer whose model is unknown keeps the full session. `disclose`: the caller about to spend the call says
 *  that the writer's own model reads it (`review-warnings.ts before`). */
export const quickReviewer = (wrote: string, at: { readonly configured: () => string; readonly disclose?: () => void }): { readonly callable: boolean; readonly own: boolean } => {
  const independent = reviewerUnavailable(wrote, at.configured()) === null;
  const own = !independent && splitIdentity(wrote).model !== '';
  if (own) at.disclose?.();
  return { callable: independent || own, own };
};

/** What this repo decided, as a one-call review's ask carries it: the card's own `decided:` lines under the one sentence
 *  that says what a reviewer does with them. Empty for a repo that decided nothing, or whose ledger cannot be read. */
export const decidedBlock = (d: Parameters<typeof toldFor>[0], row: TaskRow): string => {
  const ledger = toldFor(d, row.id).byKind('decision', d.repo, taskMemoryContext(d.store, d.repo, row.id).goalId);
  return !ledger.ok || ledger.value.length === 0 ? '' : ['What this repo decided, with its numbers — a change that undoes one is a finding naming it and the numbers it would need:', ...ledger.value.map((m) => `- ${decidedLine(m)}`)].join('\n');
};
