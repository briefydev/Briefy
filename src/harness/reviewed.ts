// **A review that could not run is not a review that found nothing** (2026-09-22 drive, row 4).
//
// The drive: task #10 reviewed #7 and reported *"Review could not be completed because the managed sandbox
// rejected all repository reads and test execution before Git or npm could start"* — confidence 0, no findings,
// and two of its own acceptance criteria ticked ✗ with the sandbox's error as their evidence. The row was stored
// `done`, indistinguishable from a review that ran and passed, and the verdict it filed on #7 read
// `blockers: 0 · blocking: 0 · findings: []` — "reviewed, nothing found" on every screen. Under `full-auto` that
// verdict is what `disposition.ts` merges on: *verified · independently reviewed · no blockers*.
//
// A review produces no diff, so the repo's own checks have nothing to judge (`verify.ts reviewed`) — the
// reviewer's account of itself is the only evidence there is. What makes that safe to gate on is an asymmetry:
// a tick is worth nothing and a cross is worth everything. A `met: true` can be wishful — the same drive found
// two acceptance lines ticked against their own evidence (row 13) — while `met: false` and `confidence: 0` are
// a worker saying it did not do the work, an admission against its own interest, and neither is ever a default
// (`report.ts` reads a confidence left out as unknown, `null`, and `done_when` as empty).
//
// Read against every review report this machine has on record — 22 of them, four homes: the **five the sandbox
// blocked are exactly the five this refuses**, all of them confidence 0 with no findings; all 17 that ran pass,
// including three that honestly found nothing (confidence 0.35, 0.7, 0.95) and one that ticked a criterion ✗
// while reporting two findings.
import { REVIEW } from '../core/budgets.js';
import { tickOf, type Report } from '../workers/report.js';

/** What a review claims about itself: the fields a report writes about its own work. */
type ReviewClaim = Pick<Report, 'summary' | 'findings' | 'confidence' | 'done_when'>;

/** The persisted failed state is absence of a review, even when an older verdict had zero blockers. */
export const REVIEW_UNREAD = 'not reviewed — the last review did not read the change';

/** The criteria the reviewer says it did not meet, in its own words. */
const unmet = (r: ReviewClaim): readonly string[] => r.done_when.filter((d) => tickOf(d) === 'unmet').map((d) => `${d.criterion}${d.evidence === '' ? '' : ` — ${d.evidence}`}`);

/** Did this review read the change? Findings are proof that it did. Without them the report is taken at its
 *  word: a reviewer that disowns its own work (`confidence: 0`) or says it did not do what it set out to do
 *  reviewed nothing, whatever its summary reads like. A confidence left out is unknown, not disowned. */
export const reviewRan = (r: ReviewClaim): boolean => r.findings.length > 0 || (r.confidence !== 0 && unmet(r).length === 0);

/** Why it did not run, in the reviewer's own words — the sandbox's error, the criteria it crossed off — so what
 *  a developer reads is evidence rather than briefy's guess at it. */
export const notRead = (r: ReviewClaim): string => {
  const said = [r.summary, ...unmet(r), ...(r.confidence !== 0 ? [] : ['the reviewer reported no confidence in it'])].filter((t) => t !== '').join(' · ');
  return said.length <= REVIEW.claimChars ? said : `${said.slice(0, REVIEW.claimChars)}…`;
};

/** The one sentence the reviewed task is told, whichever way its review ended: refused by the gate and failed,
 *  or a report that says it read nothing. It names the row, the reason and the door back (R7 — five surfaces
 *  said a pause five ways before `words.ts`, and this is the same shape of fact). */
const NOTHING_READ = ' · nothing was found because nothing was read · ';
export const reviewMissing = (o: { readonly taskId: string; readonly reviewTaskId: string; readonly why: string }): string =>
  `review: task #${o.reviewTaskId} did not read the change — ${o.why}${NOTHING_READ}/review ${o.taskId} again buys another`;
/** That line, read back: the review it ends is over, so no row waits on it (`ui/tree.ts waits`). */
export const isReviewMissing = (detail: string): boolean => detail.startsWith('review: ') && detail.includes(NOTHING_READ);
