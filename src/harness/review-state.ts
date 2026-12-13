// A verdict only speaks for the immutable head it actually read.
import { err, ok, type Result } from '../core/result.js';
import type { TaskRow } from '../memory/store.js';
import { advanceBranch } from '../workers/head.js';
import { git } from './results.js';

type Branch = Pick<TaskRow, 'branch' | 'worktree'>;
export const reviewHead = async (repo: string, row: Branch): Promise<Result<string, string>> => {
  if (row.branch === null || row.branch === '') return err('it has no branch');
  if (row.worktree) await advanceBranch({ path: row.worktree, branch: row.branch, repo });
  const read = await git(repo, ['rev-parse', row.branch]);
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
