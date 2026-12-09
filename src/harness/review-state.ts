// A verdict only speaks for the immutable head it actually read.
import { err, ok, type Result } from '../core/result.js';
import type { TaskRow } from '../memory/store.js';
import { advanceBranch } from '../workers/head.js';
import { isTextFile } from './shape.js';
import { isTestFile } from './hollow.js';
import { git } from './results.js';

const REVIEW_BRANCH_COUNT = 2;

type Branch = Pick<TaskRow, 'branch' | 'worktree'>;
export const reviewHead = async (repo: string, row: Branch): Promise<Result<string, string>> => {
  if (row.branch === null || row.branch === '') return err('it has no branch');
  if (row.worktree) await advanceBranch({ path: row.worktree, branch: row.branch, repo });
  const read = await git(repo, ['rev-parse', row.branch]);
  return read.ok ? ok(read.value.trim()) : read;
};

export const currentReview = async (repo: string, row: Branch, head: string | null | undefined): Promise<Result<void, string>> => {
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
 *  branch's, or a fix's that carries it (a re-check that still blocks records the fix's head, `review.ts recheck`) —
 *  and so is each `newer` branch's, a fix it answers for. A record on a branch that names no head cannot show it is
 *  current, so it is never the answer. */
export const recordStands = async (repo: string, row: Branch & Pick<TaskRow, 'review'>, newer: readonly Branch[] = []): Promise<boolean> => {
  if (row.branch === null || row.branch === '') return true;
  const upTo = row.review?.upTo ?? '';
  if (upTo === '') return false;
  for (const branch of [row, ...newer]) if (!(await carries(repo, branch, upTo))) return false;
  return true;
};

export const atReviewedHead =async (repo: string, row: Branch, o: { readonly head: string | null | undefined; readonly publish: () => void | Promise<void>; readonly stale: (why: string) => void }): Promise<void> => {
  const current = await currentReview(repo, row, o.head);
  if (current.ok) await o.publish();
  else o.stale(current.error);
};


/** Classify the complete immutable change, including paths hidden from the review's displayed diff: the code the clean
 *  check is aimed at, or undefined for prose-only work. **The changed code, not its test** (decision 27, 2026-11-16):
 *  the first non-doc path by name was the worker's test file in 3 of 7 checks that day — `head-guard.test.ts` sorts
 *  before `head-guard.ts` — so h-375's check writer never saw the guard that read `2>&1` as a second file. A change of
 *  tests alone still names one, so it is still checked. */
export const reviewedCodePath = async (repo: string, base: string | null, head: string): Promise<Result<string | undefined, string>> => {
  if (!base || !head) return err('the clean review has no immutable comparison');
  const read = await git(repo, ['diff', '--no-ext-diff', '--name-only', '-z', '--no-renames', base, head, '--']);
  if (!read.ok) return read;
  const code = read.value.split('\0').filter((path) => path !== '' && !isTextFile(path));
  return ok(code.find((path) => !isTestFile(path)) ?? code[0]);
};


/** A final shared ref read leaves no awaited read of the other branch between either comparison and publication. */
export const currentReviewPair = async (repo: string, pair: { readonly root: Branch & { readonly head: string | null | undefined }; readonly fix: Branch & { readonly head: string } }): Promise<Result<void, string>> => {
  if (!pair.root.branch || !pair.fix.branch || !pair.root.head) return err('the fix review has no immutable branch pair');
  const read = await git(repo, ['rev-parse', '--revs-only', '--end-of-options', pair.root.branch, pair.fix.branch]);
  if (!read.ok) return read;
  const heads = read.value.trim().split('\n');
  return heads.length === REVIEW_BRANCH_COUNT && heads.every((head) => /^[a-f\d]{40,64}$/u.test(head)) && heads[0] === pair.root.head && heads[1] === pair.fix.head ? ok(undefined) : err('a branch changed after the fix review; its verdict cannot clear or replace the newer work');
};
