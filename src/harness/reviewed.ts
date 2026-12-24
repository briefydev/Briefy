// **A review that could not run is not a review that found nothing.** A review produces no diff, so the repo's own checks
// have nothing to judge: the reviewer's account of itself is the only evidence there is. A tick is worth nothing and a
// cross is worth everything: `met: true` can be wishful, while `met: false`, `confidence: 0` and a named `unread` part are
// a worker saying it did not do the work, and none of them is ever a default (`report.ts` reads a confidence left out as
// unknown, `null`, and the lists as empty).
import { REVIEW } from '../core/budgets.js';
import type { Store, TaskRow } from '../memory/store.js';
import { tickOf, type Report } from '../workers/report.js';

/** What a review claims about itself: the fields a report writes about its own work. */
type ReviewClaim = Pick<Report, 'summary' | 'findings' | 'confidence' | 'done_when' | 'unread'>;

/** The persisted failed state is absence of a review, even when an older verdict had zero blockers. */
export const REVIEW_UNREAD = 'not reviewed — the last review gave no verdict';

const clipped = (said: string): string => (said.length <= REVIEW.claimChars ? said : `${said.slice(0, REVIEW.claimChars)}…`);
/** What the reviewer named as unread, on one line; '' where it read the whole change. */
export const unreadIn = (r: Pick<Report, 'unread'>): string => clipped((r.unread ?? []).map((part) => part.replace(/\s+/gu, ' ').trim()).filter((part) => part !== '').join(', '));
const COULD_NOT_READ = 'not reviewed: the reviewer could not read ';
export const couldNotRead = (what: string): string => `${COULD_NOT_READ}${what}`;
export const saysUnread = (lastAction: string): boolean => lastAction.startsWith(COULD_NOT_READ);
/** Why this row's work is not reviewed, for every surface, or null. A review started since its last verdict ended without one. */
export const unreadSaid = (store: Pick<Store, 'events'>, row: { readonly id: string; readonly review?: TaskRow['review'] | undefined }): string | null => {
  if (row.review?.state !== 'failed') return null;
  const read = store.events(row.id, 1, ['task.reviewed', 'review.priced']), last = read.ok ? read.value.at(-1) : undefined;
  return last?.type === 'task.reviewed' && last.unread !== undefined ? couldNotRead(last.unread) : REVIEW_UNREAD;
};

/** The criteria the reviewer says it did not meet, in its own words. */
const unmet = (r: ReviewClaim): readonly string[] => r.done_when.filter((d) => tickOf(d) === 'unmet').map((d) => `${d.criterion}${d.evidence === '' ? '' : ` — ${d.evidence}`}`);

/** Did this review read the change? Not where it names a part it could not. Else findings are proof that it did, and without
 *  them it is taken at its word: `confidence: 0` or a line it crossed off reviewed nothing, a confidence left out is unknown. */
export const reviewRan = (r: ReviewClaim): boolean => unreadIn(r) === '' && (r.findings.length > 0 || (r.confidence !== 0 && unmet(r).length === 0));

/** Why it did not run, in the reviewer's own words — the sandbox's error, the criteria it crossed off — so what
 *  a developer reads is evidence rather than briefy's guess at it. */
export const notRead = (r: ReviewClaim): string => {
  const unread = unreadIn(r);
  return clipped([unread === '' ? '' : `it could not read ${unread}`, r.summary, ...unmet(r), ...(r.confidence !== 0 ? [] : ['the reviewer reported no confidence in it'])].filter((t) => t !== '').join(' · '));
};
/** Why a review's report is no answer at all, or null: one that names what it could not read is an answer, and says so. */
export const noAnswer = (r: Report | null): string | null =>
  r === null ? 'the review left no readable report' : unreadIn(r) !== '' || reviewRan(r) ? null : notRead(r);

/** The one sentence the reviewed task is told where its review gave no verdict: the row, the reason and the door back.
 *  What the reviewer read is its own to say, in the reason: one that read everything can still end without a verdict. */
const BUYS_ANOTHER = ' again buys another';
export const reviewMissing = (o: { readonly taskId: string; readonly reviewTaskId: string; readonly why: string }): string =>
  `review: ${o.reviewTaskId === '' ? '' : `task #${o.reviewTaskId} gave `}no verdict — ${o.why} · this change is not reviewed · /review ${o.taskId}${BUYS_ANOTHER}`;
/** That line, read back: the review it ends is over, so no row waits on it (`ui/tree.ts waits`). */
export const isReviewMissing = (detail: string): boolean => detail.startsWith('review: ') && detail.endsWith(BUYS_ANOTHER);
