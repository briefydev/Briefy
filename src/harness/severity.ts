// **One severity vocabulary** (T57 row 1). A reviewer is asked for `blocker|must-fix|nit` (`review-call.ts`),
// and until this file existed every reader made up its own mind about what those words meant: the verdict
// counted `severity === 'blocker'` and nothing else, the review pane counted `blocker` and `must-fix`, the
// front's line read the verdict's number, and `/report` read the builder's own list instead of the reviewer's.
//
// So on the developer drive (2026-09-21) a review that found **four `must-fix`** on task #1 reached the room as
// *"Review of #1 clean, 0 blockers — merge 1 to land it"*, `/review 1` said `0 must-fix`, `/report 1` listed
// none, and the change was merged by a developer who had been told there was nothing to read.
//
// One list of words, one blocking set, read by the verdict, the fix task and every screen.
import type { RowReview } from '../core/board-row.js';

/** The words a reviewer may answer with, worst first. `review-call.ts` offers exactly these to the model, so
 *  the vocabulary the readers below judge by is the vocabulary the reviewer was actually given. */
export const SEVERITIES = ['blocker', 'must-fix', 'nit'] as const;

/** Decision 21: classify against the request and evidence, never by words in the finding's prose. Shared by the
 *  first review, the fix re-check and the existing proof ask; runtime readers still use the explicit severity. A rare way
 *  round is a nit (the builder race of 2026-12-03: three rounds chased aliases and unusual flags while the ordinary
 *  case went untried); one the review's own check runs and shows failing still blocks (`clean-review.ts`). */
export const REQUESTED_GUARD_RULE = 'A concrete way around a refusal or guard the request asks for is must-fix when ordinary use takes it. In the finding, give the command or input, explain the incorrect result, and quote the exact request sentence it violates. Try the ordinary case first and rank by how often real use meets it: a rare way round (an unusual flag, alias, wrapper or chain of commands) is a nit, so a fix round settles the common case instead of chasing every edge. A speculative risk with no shown failing input, or a missing-test note without a defect, stays a nit unless the request explicitly requires that test. The word "bypass" alone is not evidence.';

/** The one word that does not stand in the way — everything else in the list blocks. */
const QUIET = 'nit';

/** How the finding of a review's own check that ran and failed opens (`clean-review.ts`), so a reader knows it by that. */
export const OWN_CHECK = "the review's own check of this change failed: ";

/** Does this finding stand in the way?
 *
 *  **Anything the vocabulary does not know blocks.** The defect this module exists to stop is a finding that
 *  reached nobody because no reader recognised its word, so a reviewer that answers `critical` — or `major`, or
 *  `high` — is heard rather than quietly filed as a note. Only `nit`, the word the ask itself offers for
 *  "worth saying, not worth stopping for", is quiet. */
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
 *  claim reaches clips its tail (`fix-line.ts clip`), and a reason written after a long claim was the part cut. Said as
 *  one sentence (the first-time walk, 2026-11-28: "set down: not shown: a test written for it passes…" read as noise). */
export const setDown = <F extends { readonly severity: string; readonly claim: string }>(f: F, why: string): F => ({ ...f, severity: QUIET, claim: `not a blocker, as ${why} — ${f.claim}` });

/** S202: a run the jail cannot make belongs to the post-push host gate, never a fix worker.
 *  Keep the run tied to the jail: a bare fraction, EPERM or skipped worker is still a code finding. */
const JAIL = /\b(?:host[- ]only|onHost|insideJail|jail(?:ed)?|BRIEFY_JAILED|seatbelt|nested sandbox(?:es)?|on the host)\b/iu;
const RUNS = String.raw`(?:(?:the|these|those|both|all|target|host[- ]only|onHost|one|two|three|four|consecutive|\d+)\s+)*(?:tests?|cases?|runs?|commands?|checks?|evals?|suites?|e\d+)`;
// Recognise execution evidence positively, clause by clause. An unrecognised clause stays blocking:
// no finite list of defect verbs can establish that the run is the finding's only ask.
const RUN_EVIDENCE = [
  String.raw`(?:both|${RUNS})\s+(?:are|were|is|was)\s+(?:onHost\s+and\s+)?skipped\s+(?:here|in\s+(?:this|the)\s+jail)`,
  String.raw`${RUNS}(?:\s+this fix targets\s+\('[^']*', lines [\d, ]+\))?\s+(?:are|is)\s+declared with onHost\s*=\s*it\.skipIf\(insideJail\(\)\)`,
  String.raw`in\s+(?:this|the)\s+jail,?\s+they\s+(?:are|were)\s+skipped|(?:the\s+)?host gate runs them`,
  String.raw`e\d+\s+(?:could|can)(?:\s*not|n['’]t)\s+run in\s+(?:this|the)\s+jail(?:: listen EPERM)?|its pass is not shown`,
  String.raw`(?:without|needs?|requires?)\s+(?:a\s+)?host run of\s+\x60[^\x60]+\x60,\s+nothing proves\s+[^;]+`,
  String.raw`\x60[^\x60]+\x60\s+here ends\s+'[^']*', not \d+\/\d+`,
  String.raw`the commit message quotes no run output|nothing here shows\s+${RUNS}\s+pass(?: with the added\s+\x60[^\x60]+\x60)?`,
  String.raw`the author(?: or the host gate)? must show\s+(?:(?:one|two|three)\s+)?\d+\/\d+(?:\s+runs)?\s+(?:on the host with the command tail|with their times)|I can only report\s+${RUNS}\s+as host-only`,
  String.raw`the Accept line\s+'[^']*'\s+is not shown in this review`,
  String.raw`${RUNS}\s+here \(BRIEFY_JAILED is set\) took about \d+\s+s each and gave \d+\/\d+\s+\('[^']*'\)`,
  String.raw`the\s+(?:one|two|three|\d+)\s+that fail all need a check command to run|the cause is likely that the jail cannot start nested sandboxes(?: \(S\d+\))?`,
].map((source) => new RegExp(`^(?:${source})$`, 'iu'));
const HOST_RUN = 'needs a host run: ';
const HOST_PROOF = ' — post-push full run (scripts/gate.sh --full) — ';

const onlyRunEvidence = (claim: string): boolean =>
  claim.replace(/`[^`]*`/gu, '`command`').split(/(?<=[.!?;])\s+|,\s+so\s+/u).every((part) => RUN_EVIDENCE.some((pattern) => pattern.test(part.replace(/[.!?;]$/u, ''))));

/** Every affected file comes first, before verdict clipping; retain the evidence after the host proof's name. */
export const hostOnly = <F extends { readonly severity: string; readonly claim: string; readonly path?: string }>(found: readonly F[]): readonly F[] =>
  found.map((f) => {
    const proof = f.claim.indexOf(HOST_PROOF);
    const claim = f.claim.startsWith(HOST_RUN) && proof >= HOST_RUN.length ? f.claim.slice(proof + HOST_PROOF.length) : f.claim;
    if (!JAIL.test(claim) || !onlyRunEvidence(claim)) return f;
    const named = Array.from(claim.matchAll(/\b[\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?\b/gu), (m) => m[0]);
    const files = [...new Set([f.path ?? '', ...named])].filter((p) => p !== '');
    const note = `${HOST_RUN}${files.join(', ')}${HOST_PROOF}${claim}`;
    if (claim !== f.claim && f.claim !== note) return f;
    return f.claim === note && f.severity === QUIET ? f : { ...f, severity: QUIET, claim: note };
  });

/** What a verdict blocks on, read off its event.
 *
 *  `blocking` is the whole blocking set; `blockers` is the part one fix task takes. A `task.reviewed` stored
 *  before T57 carries only `blockers`, and `blocking` defaults to 0 when such an event is replayed — so the
 *  larger of the two is what that event meant, and an old board still reads as it did. */
export const blockingOf = (e: { readonly blocking: number; readonly blockers: number }): number => Math.max(e.blocking, e.blockers);

/** `3 must-fix` — the count in the word every screen says it in. `must-fix` takes no `s`. */
export const mustFixLine = (n: number): string => `${String(n)} must-fix`;

/** **A must-fix no fix task took is said on its row at once, on every dial** (S137): a re-check put one on #391 and
 *  filed no fix, and nothing on the row said so until `/merge 395` asked "merge anyway?". Full-auto's closing word
 *  (`disposition.ts standsAt`) still takes the row after it; the watched dials had no word on the row at all. */
const STANDING = ' standing, no fix task — ';
const standingLine = (taskId: string, n: number, why: string | undefined): string => `${mustFixLine(n)}${STANDING}${why === undefined ? '' : `${why} · `}/review ${taskId} reads them`;

/** Whether a row says must-fix stand that no fix task took — what a done row's detail says above its summary. */
export const saysStanding = (lastAction: string): boolean => lastAction.includes(STANDING);

/** What a verdict puts on its row: the standing line where must-fix stand that no fix task took, nor the writer's own
 *  session (`inSession`, whose own line goes on the row as it starts, `fix-line.ts fixInSession`) — never over a room's
 *  head word (`core/words.ts roomHead`) — and nothing otherwise, so the row keeps what it said. Both the stored row
 *  (`review.ts`) and the live one (`ui/tree.ts`) read it here. `why`: what the line says of them before its command —
 *  a finished leg that left the reviewed commit as it was says so (`review-size.ts standsUnchanged`). */
export const standingRow = (e: { readonly taskId: string; readonly blocking: number; readonly blockers: number; readonly fixTaskId: string; readonly room: boolean; readonly why?: string; readonly inSession?: true | undefined }): { readonly lastAction?: string } =>
  blockingOf(e) > 0 && e.fixTaskId === '' && e.inSession !== true && !e.room ? { lastAction: standingLine(e.taskId, blockingOf(e), e.why) } : {};
