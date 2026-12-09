// Repair a clearing verdict before releasing its reviewer; the existing report retry survives recovery.
import type { Result } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { CLEAN_CHECK_ASK, type ReviewCheckAnswer } from '../workers/review-check.js';
import type { Report } from '../workers/report.js';
import type { Leg, Progress } from './legs.js';
import type { Refusals } from './recourse.js';
import type { Step } from './early-ask.js';
import { findingsWithCheck } from './review-output.js';
import { reviewRan } from './reviewed.js';
import { reviewedCodePath } from './review-state.js';
import { blockingIn } from './severity.js';
import { clearRefusal, grantRefusal } from './retry-limits.js';

type Deps = { readonly store: Store; readonly repo: string };
const verdictRow = (store: Store, p: Progress): TaskRow | undefined => {
  if (p.mode !== 'review') return undefined;
  const row = taskIn(store, p.taskId);
  if (row?.shortRequest !== undefined) return row.inputState?.answer === 'findings' ? row : undefined;
  return (row?.reviewOf ?? null) === null ? undefined : row;
};
const codeIn = (d: Deps, row: TaskRow, p: Progress): Promise<Result<string | undefined, string>> => {
  const target = row.shortRequest?.targetId ?? row.reviewOf;
  const base = target === null ? row.inputState?.base : taskIn(d.store, target)?.base;
  return reviewedCodePath(d.repo, base ?? null, row.inputState?.head ?? row.base ?? p.lease.worktree.base);
};
const repaired = (d: Deps, p: Progress, l: Refusals): null => {
  if (l.reportRetried === true) clearRefusal(d, p, l);
  return null;
};
/** One follow-up, never a second: a verdict still without a check goes on, noted on the reviewed row (`clean-review.ts`). */
const missingCheck = (d: Deps, p: Progress, l: Refusals): Step<Progress> | null => {
  const spent = d.store.reportRetrySpent(p.taskId);
  if (!spent.ok || l.reportRetried === true || spent.value) return repaired(d, p, l);
  const input = `Your clearing verdict has no review_check or reason. This is the only follow-up, in this same review session. Keep your findings and return a complete report with the check or the specific reason none can run.\n${CLEAN_CHECK_ASK}`;
  grantRefusal(d, p, l, { reportRetried: true, sent: input });
  return { next: { p, input } };
};
/** **A reviewer that says why no check can run is taken at its word** (2026-12-08: three reviews failed "the independent
 *  clean check could not be written" on reasons that were right). Its verdict goes on; the reviewed row notes the reason. */
const answeredCheck = (d: Deps, p: Progress, l: Refusals, check: ReviewCheckAnswer | null): Step<Progress> | null =>
  check === null ? missingCheck(d, p, l) : repaired(d, p, l);
const needsCheck = (answer: Extract<ReturnType<typeof findingsWithCheck>, { readonly ok: true }>['value']): boolean =>
  blockingIn(answer.findings).length === 0 && (answer.review_check === null || 'reason' in answer.review_check);
/** What a bounded job's caller reads (`review-output.ts notesOf`): what is left of a broken list is no clearing verdict. A kept
 *  blocker, and a full review's list, read as they did. */
const answerIn = (store: Store, row: TaskRow, report: Report): ReturnType<typeof findingsWithCheck> => {
  const kept = findingsWithCheck(store, row, report);
  return kept.ok && needsCheck(kept.value) ? findingsWithCheck(store, row, report, { whole: row.shortRequest !== undefined }) : kept;
};
/** Only code verdicts that would clear the change spend the single report-repair allowance. */
export const reviewCheckFollowup = async (d: Deps, p: Progress, leg: Leg, l: Refusals): Promise<Step<Progress> | null> => {
  const row = verdictRow(d.store, p), report = leg.output;
  if (row === undefined || leg.error !== null || report?.kind !== 'report' || !reviewRan(report)) return null;
  const answer = answerIn(d.store, row, report);
  if (!answer.ok) return { outcome: answer };
  if (!needsCheck(answer.value)) return repaired(d, p, l);
  const code = await codeIn(d, row, p);
  // No comparison to check against is no reason to ask again, and none to fail the reviewer: the reviewed row's own
  // clean check says that refusal (`clean-review.ts prepareCheck`), as it did before this follow-up (S262's review, 18 Nov).
  if (!code.ok) return repaired(d, p, l);
  return code.value === undefined ? repaired(d, p, l) : answeredCheck(d, p, l, answer.value.review_check);
};
