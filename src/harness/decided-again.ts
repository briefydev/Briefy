// A task done on the very commit its newest blocking review read is decided again, without another review.
import { git } from '../core/git-output.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { findingsOf } from './findings.js';
import { feedbackOwed } from './kept-session.js';
import { blockingIn } from './severity.js';

/** The task's branch is still the commit its newest review read: work since is a new review's to decide. */
export const readAtHead = async (cwd: string, row: TaskRow): Promise<boolean> => {
  const head = (row.review?.upTo ?? '') === '' ? null : await git(cwd, ['rev-parse', '--verify', '--quiet', `${row.branch ?? ''}^{commit}`]);
  return head?.ok === true && head.value.trim() === row.review?.upTo;
};

/** **A task done on the very commit its newest blocking review read is decided again** (17-job matrix, 2026-12-01): no review
 *  reads it again (`review-size.ts standsUnchanged`). With no must-fix standing now it is decided clear;
 *  after a session round that ran and changed nothing — never one still owed — Briefy's one retry is over (`retryOver`). */
type Verdict = { readonly blocking: number; readonly blockers: number; readonly fixTaskId: string; readonly inSession?: true | undefined };
type Again<R> = { readonly store: Store; readonly cwd: string; readonly ours: (row: TaskRow | undefined) => boolean; readonly newest: (taskId: string) => R | undefined; readonly decide: (r: R) => Promise<void> };
const standsNow = <R extends Verdict>(store: Store, row: TaskRow, newest: R | undefined): R | null => {
  if (row.state !== 'done' || newest === undefined || Math.max(newest.blocking, newest.blockers) === 0) return null;
  if (blockingIn(findingsOf(store, row.id)).length === 0) return { ...newest, blockers: 0, blocking: 0, fixTaskId: '' };
  return newest.inSession === true && !feedbackOwed(row) ? { ...newest, inSession: undefined } : null;
};
export const decidedAgain = async <R extends Verdict>(d: Again<R>, taskId: string): Promise<void> => {
  const row = taskIn(d.store, taskId), now = row !== undefined && d.ours(row) ? standsNow(d.store, row, d.newest(taskId)) : null;
  if (row !== undefined && now !== null && await readAtHead(d.cwd, row)) await d.decide(now);
};
