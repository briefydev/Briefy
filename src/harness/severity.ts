// **One severity vocabulary**: a reviewer is asked for `blocker|must-fix|nit` (`review-call.ts`), and the verdict, the fix
// task and every screen judge the answer by this one list and one blocking set. A reader with its own idea of the words
// says "0 blockers" over four must-fix.
import type { RowReview } from '../core/board-row.js';
import { REVIEW } from '../core/budgets.js';
import { claimAt, type Finding } from '../core/hunks.js';
import { couldNotRead, saysUnread } from './reviewed.js';

/** The words a reviewer may answer with, worst first. `review-call.ts` offers exactly these to the model, so
 *  the vocabulary the readers below judge by is the vocabulary the reviewer was actually given. */
export const SEVERITIES = ['blocker', 'must-fix', 'nit'] as const;

/** Classify against the request and evidence, never by words in the finding's prose. Asked of the one review; runtime
 *  readers still use the explicit severity. A rare way round is a nit: the ordinary case is what gets tried. */
export const REQUESTED_GUARD_RULE = 'A concrete way around a refusal or guard the request asks for is must-fix when ordinary use takes it. In the finding, give the command or input, explain the incorrect result, and quote the exact request sentence it violates. Try the ordinary case first and rank by how often real use meets it: a rare way round (an unusual flag, alias, wrapper or chain of commands) is a nit, so a fix round settles the common case instead of chasing every edge. A speculative risk with no shown failing input, or a missing-test note without a defect, stays a nit unless the request explicitly requires that test. The word "bypass" alone is not evidence.';

/** The one word that does not stand in the way — everything else in the list blocks. */
const QUIET = 'nit';

/** Does this finding stand in the way?
 *
 *  **Anything the vocabulary does not know blocks**: a reviewer that answers `critical` or `high` is heard rather than
 *  quietly filed as a note. Only `nit`, the word the ask itself offers for "not worth stopping for", is quiet. */
export const isBlocking = (severity: string): boolean => {
  const word = severity.trim().toLowerCase();
  return word !== '' && word !== QUIET;
};

/** The findings that stand in the way, in the order they were reported. One the owner overruled never does (S146). */
export const blockingIn = <T extends { readonly severity: string; readonly superseded?: string }>(findings: readonly T[]): readonly T[] => findings.filter((f) => f.superseded === undefined && isBlocking(f.severity));

/** A verdict as its board row carries it (board data, 2026-10-24): what blocks, and what stands beside it that does
 *  not — one the owner overruled is neither. The v46 step counts a verdict filed before it the same way (`store-tasks.ts`). */
export const reviewFact = (findings: readonly { readonly severity: string; readonly superseded?: string }[], o: Pick<RowReview, 'confidence' | 'upTo'>): RowReview => {
  const blocking = blockingIn(findings).length;
  return { state: 'reviewed', blocking, other: findings.filter((f) => f.superseded === undefined).length - blocking, ...o };
};

/** A review that read nothing (`reviewed.ts`): failed — what an earlier verdict left standing still counted, as it
 *  still stands on the row. */
export const reviewFailed = (had: RowReview | undefined): RowReview => ({ state: 'failed', blocking: had?.blocking ?? 0, other: had?.other ?? 0, confidence: null, upTo: '' });

/** A finding set down to a nit by evidence against it, the reason first: `not a blocker, as <why> — <claim>`. Every row a
 *  claim reaches clips its tail (`fix-line.ts clip`), so a reason written after a long claim would be the part cut. */
const setDown = <F extends { readonly severity: string; readonly claim: string }>(f: F, why: string): F => ({ ...f, severity: QUIET, claim: `not a blocker, as ${why} — ${f.claim}` });

/** A must-fix set down with nothing showing it fixed: its own claim stays with it, for the merge that leaves it so. */
export const leftUnfixed = <F extends Finding>(f: F, why: string): F => ({ ...setDown(f, why), unfixed: f.claim });
/** A must-fix its own check showed fixed: settled, and drawn so. */
export const shownFixed = <F extends Finding>(f: F, why: string): F => ({ ...setDown(f, why), fixed: f.claim });
type Settled = Pick<Finding, 'severity' | 'superseded' | 'fixed'>;
export const settledWord = (f: Settled): 'set aside' | 'fixed' | null => (f.superseded !== undefined ? 'set aside' : f.fixed !== undefined ? 'fixed' : null);
/** The word a finding is drawn with: what settled it, else how bad it is. */
export const foundWord = (f: Settled): string => settledWord(f) ?? f.severity;
export const openIn = <F extends Settled>(findings: readonly F[]): readonly F[] => findings.filter((f) => settledWord(f) === null);
/** `1 fixed`, `2 set aside`: how many of these each way of settling took; none where all are open. */
export const settledSaid = (findings: readonly Settled[]): readonly string[] => {
  const by = Map.groupBy(findings.flatMap((f) => settledWord(f) ?? []), (word) => word);
  return [...by].map(([word, all]) => `${String(all.length)} ${word}`);
};
export const unfixedIn = (findings: readonly Finding[]): readonly Finding[] => findings.filter((f) => f.superseded === undefined && f.unfixed !== undefined);
/** What a merge says of the must-fix it carries: how many, and the first of them; '' where none. */
export const openSaid = (findings: readonly Finding[]): string => {
  const stand = blockingIn(findings), left = unfixedIn(findings);
  return stand.length > 0 ? `${mustFixLine(stand.length)} stand unfixed: ${firstNamed(stand)}` : left.length > 0 ? `${mustFixLine(left.length)} not shown fixed: ${firstNamed(left)}` : '';
};
/** The first of these by its place and what it says, on one line, and how many more there are. */
export const firstNamed = (found: readonly Finding[]): string => {
  const [first, ...more] = found, claim = (first?.unfixed ?? first?.claim ?? '').split('\n')[0] ?? '';
  return first === undefined ? '' : `${claimAt({ ...first, claim: claim.length <= REVIEW.namedChars ? claim : `${claim.slice(0, REVIEW.namedChars)}…` })}${more.length === 0 ? '' : `, and ${String(more.length)} more`}`;
};

/** What a verdict blocks on, read off its event: `blocking` is the whole set, `blockers` the part one fix task takes. An
 *  old stored event carries only `blockers` and replays with `blocking` 0, so the larger of the two is what it meant. */
export const blockingOf = (e: { readonly blocking: number; readonly blockers: number }): number => Math.max(e.blocking, e.blockers);

/** `3 must-fix` — the count in the word every screen says it in. `must-fix` takes no `s`. */
export const mustFixLine = (n: number): string => `${String(n)} must-fix`;

/** **A must-fix no fix task took is said on its row at once, on every dial**, until full-auto's closing word
 *  (`disposition.ts standsAt`) takes the row after it. */
const STANDING = ' standing, no fix task — ';
const standingLine = (taskId: string, n: number, why: string | undefined): string => `${mustFixLine(n)}${STANDING}${why === undefined ? '' : `${why} · `}/review ${taskId} reads them`;

/** Whether a row says must-fix stand that no fix task took, or that nobody could read the change — what a done row's detail says above its summary. */
export const saysStanding = (lastAction: string): boolean => lastAction.includes(STANDING) || saysUnread(lastAction);

/** What a verdict puts on its row: the standing line where must-fix stand that no fix task took, nor the writer's own
 *  session (`inSession`, whose own line goes on the row as it starts, `fix-line.ts fixInSession`) — never over a room's
 *  head word (`core/words.ts roomHead`) — and nothing otherwise, so the row keeps what it said. Both the stored row
 *  (`review.ts`) and the live one (`ui/tree.ts`) read it here. `why`: what the line says of them before its command —
 *  a finished leg that left the reviewed commit as it was says so (`review-size.ts standsUnchanged`). */
export const standingRow = (e: { readonly taskId: string; readonly blocking: number; readonly blockers: number; readonly fixTaskId: string; readonly room: boolean; readonly why?: string; readonly inSession?: true | undefined; readonly unread?: string | undefined }): { readonly lastAction?: string } => {
  if (e.fixTaskId !== '' || e.inSession === true || e.room) return {};
  const said = [...(e.unread === undefined ? [] : [couldNotRead(e.unread)]), ...(blockingOf(e) > 0 ? [standingLine(e.taskId, blockingOf(e), e.why)] : e.unread === undefined ? [] : [`/review ${e.taskId} again buys another`])];
  return said.length === 0 ? {} : { lastAction: said.join(' · ') };
};
