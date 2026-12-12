import { reviewCheckContext } from './prove.js'; import { plural } from '../core/words.js'; import { keptForReview } from './kept-shown.js'; import { carriedDraft } from './kept-saved.js';
import { CHECK_REFUSAL, type ReviewCheckAnswer } from '../workers/review-check.js';
import { reviewHead } from './review-state.js';
import { REVIEW_REFUSAL } from './reviewer-answer.js';
import { capturedReviewJob, fileCapturedReview, admitCleanReview, cleanReviewCheck, decisionVerdict, reviewOwnerCurrent, reviewWriter, quickReviewer, reviewVerdictFact, recheckedVerdict } from './clean-review.js';
import { ownerSaid } from './goal-requirements.js';
// Review is not a favour a worker does itself (A3, pains 9 and 12): when a task finishes, a *different* model
// reads its change and reports findings; blockers get at most three fix rounds in this same loop.
// Each finished fix is re-checked on its own tip; only fresh findings can spend the next round.
//
// **Scaled, not skipped** (fix 4, the owner 2026-09-16): how much review a change is worth is its measured size
// past a trivial change, and the judge's call for a trivial one (`review-size.ts`, task row 60). `none` is the row saying so; `one-call` is the diff put to one stateless call on the
// other model, findings back, no worker row (`review-call.ts`); `session` — a large change's, or one that made a file,
// whatever its size — is a reviewer's own session on the branch. A one-call that cannot be made falls back to the session: a review that
// could not happen is not a review that found nothing.
import type { StartTask, TaskControls } from '../tools/types.js';
import { REVIEW } from '../core/budgets.js';
import { asMode, type Mode } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { identityOf } from '../workers/adapter.js';
import { arbiterOn, type Arbiter } from './arbiter.js';
import { decidedBlock, taskDecisions, guardDecisionRead } from './decided.js';
import { reviewPriced } from './estimate.js';
import type { Bill, Rung } from './ladder.js';
import { REVIEW_LEG } from './spend.js';
import { diffRead, type DiffRead } from './branch-diff.js';
import { touchedFiles } from './review-files.js';
import type { CallInput } from './review-call.js';
import { createEarlyReview } from './review-early.js';
import { notRead, reviewMissing, reviewRan } from './reviewed.js';
import { blockingIn, reviewFailed, standingRow } from './severity.js';
import { DEFAULT_EFFORT, reviewRounds, reviewWay, type Effort } from './effort.js';
import type { TestsMode } from './tests-mode.js';
import { depthOf, reviewWork, startWithChanges, resumeFiledReview, endUnreviewed, readsAgain, unreadOn, type Unread, shownSince, standsUnchanged, waivedTrivial, quickBySize } from './review-size.js';
import { FIX_UNCHANGED, recheckFix, shownFirst } from './recheck.js';
import { reviewInBatches } from './review-batches.js';
import { createFlight } from './review-flight.js';
import { passedChecks, passedTestFiles, refuted } from './refute.js';
import { findingsOf as storedFindings, reviewOnRecord, reviewRead, runningReview, supersededKept } from './findings.js';
import { clip, fixableIn, fixedIn, fixesIn, fixInSession, fixLineOf, landedOf, owedBy, reviewAt, reviewTarget, fixOwnerRefusal, fixChainRefusal, noFix, fixNotice, backInSession, fixCap, keepRecheck, feedbackAttempt, reviewedTip, reviewBefore, continueReviewFeedback, type FixAttempt, type ReviewFeedback } from './fix-line.js';
import { untestedOf } from './mutants.js';
import { endedUnsettled, legacyAsk, recoveryFor, replayDetached, savedReview, recheckInput, tookNothing } from './review-recovery.js';
import type { RecoveryRequest } from './job-request.js';
import type { JobInput } from '../memory/short-jobs.js';
import { DEFAULT_CONFIG, ownCallsOr, type Config } from '../core/config.js';
import type { Asker } from './ask.js';
import { createReviewDecision, reviewDecisionNotice } from './review-rounds.js';
import { reviewWarnings } from './review-warnings.js';
import { filedProvers } from './review-owed.js';
import { billedReview, findingsWithCheck, reportOf, reviewable, reviewerUnavailable, reviewLineOf, shortReview, refusedReview, verifiedTests, type ReviewAt, type ReviewerJob } from './review-session.js';
export { independentReviewAssignments } from './review-session.js';

/** on: every task you asked for is reviewed when it finishes · off: only `/review <task>` does. */
export type ReviewMode = 'on' | 'off';

/** **One call reads the whole change or does not review it** (2026-09-24, #83): the diff was cut inside a 112 KB
 *  lock file, the call was shown `.gitignore` and `index.html`, and it said clean about a `src/` it never saw. A
 *  change past what one call holds goes to a reviewer session, which reads the files itself: the sentence the
 *  task is told, or null where one call holds it all. */
const unheld = (read: Result<DiffRead, string>): string | null =>
  read.ok && (read.value.shown < read.value.files.length || read.value.text.length > REVIEW.oneCallChars) ? `review: ${plural(read.value.files.length, 'file')} ${read.value.files.length === 1 ? 'is' : 'are'} more than one call reads whole · a reviewer session reads it instead` : null;

export const asReviewMode = (text: string): ReviewMode | null => (text === 'on' || text === 'off' ? text : null);

type Finding = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string };

/** A fresh verdict retires the failed review's retry hint; standing blockers supply their own action. */
const reviewAction = (review: TaskRow['review']): { readonly lastAction?: string } => review?.state === 'failed' ? { lastAction: '' } : {};

export type Review = {
  /** Review one task now, whatever the dial says. `again` is the developer asking for a *fresh* one over a
   *  review already on record — without it the record is read instead, and nothing is spent (`boot.ts`). */
  readonly review: (taskId: string, again?: boolean) => Promise<Result<string, string>>;
  readonly reviewMode: () => ReviewMode; readonly setReviewMode: (m: ReviewMode) => Promise<void>;
  /** Whether a finished task's review is still being made in this daemon — judged, called, or re-checked. Until it
   *  lands its verdict nothing may take the work: `/merge` refuses and its goal is not done (play-test, 2026-09-30). */
  readonly reviewing: (taskId: string) => boolean;
  /** A goal's review, or the fix one asked for, paused before it ever ran, started again as it was filed (S262): its
   *  goal never starts it (`goal-waits.ts goalStarts`), so on its `/resume` nothing else would. What it says, or null
   *  for any other row. */
  readonly resumeFiled: (taskId: string) => string | null;
  readonly recover: (request: RecoveryRequest) => Result<string, string>;
  readonly stop: () => void; readonly drain: () => Promise<void>;
};

export type ReviewOptions = ReviewFeedback & {
  readonly start: StartTask;
  /** What would answer as the reviewer against this identity — asked *before* the review is filed, so a review
   *  that cannot be independent says so before it spends (the owner, 2026-09-03: $0.33 to learn it afterwards). */
  readonly reviewerFor: (against: string) => string;
  readonly saved: ReviewMode;
  readonly save: (mode: ReviewMode) => Promise<void>;
  /** The judge that says how much review a finished task is worth (fix 3, gate c). Absent — a test — every
   *  task reads as it did before there was one: a trivial change none, a small one one call, a large one a session. */
  readonly judge?: Arbiter;
  /** The repository the diff is read through (`results.ts diffOf`), for the one-call review. */
  readonly repo: string;
  /** The front's ladder (fix 4): the models a one-call review can be put to, cheapest first. Absent, or empty —
   *  no front is up — a one-call review is a session review. */
  readonly rungs?: (bill?: Bill) => readonly Rung[];
  /** **The effort dial** (2026-09-25): `low` buys one read of the diff without asking the judge, `high` a session,
   *  `medium` the change's measured size, the judge only for a trivial one (task row 60). Absent — a test — reads as
   *  `medium`. */
  readonly effort?: () => Effort;
  /** The owner's `/tests` word (task row 60): with it `off`, a missing test is a nit at every effort. Absent reads as `on`. */
  readonly tests?: () => TestsMode;
  /** Told once a finished task's review has let go of it (`reviewing` false again): its goal may settle now. */
  readonly settled?: (taskId: string) => void;
  readonly config?: () => Config; readonly folder?: string;
  readonly asker?: Asker; readonly plan?: TaskControls['plan']; /** Nobody is asked (full-auto): a review that read nothing is filed again once (`readsAgain`). */ readonly unattended?: () => boolean;
};

/** Every fix filed against this task, oldest first: what its PR says was fixed, and who wrote its diff with it. */
export const fixesOf = (store: Pick<Store, 'tasks'>, id: string): readonly TaskRow[] => fixesIn(taskRows(store), id);

export const createReview = (o: ReviewOptions): Review => {
  const feedback = new AbortController();
  const config = o.config ?? (() => DEFAULT_CONFIG), folder = o.folder ?? o.repo;
  let mode: ReviewMode = o.saved; let stopped = false; let seen = config().review; // another project's `/review` reaches this one live
  const judge = o.judge ?? arbiterOn();
  const rows = (): readonly TaskRow[] => taskRows(o.store);
  // One row by its key: the loop hears every task's end, and a listing of the board per event held the loop (scale step 1).
  const rowOf = (taskId: string): TaskRow | null => taskIn(o.store, taskId) ?? null;
  const effortNow = (): Effort => o.effort?.() ?? DEFAULT_EFFORT;
  /** The ask's settings for this row, read now: one place, so the three ways a review is bought ask the same thing (R7). */
  const at = (row: TaskRow, previous = reviewBefore(o.store, row)): ReviewAt => ({ untested: untestedOf(o.store, row.id), owner: ownerSaid(o.store, row.id), suite: verifiedTests(o.store, row), kept: keptForReview(o.store, row.id), ...(previous.review?.state === 'reviewed' && previous.review.upTo !== '' ? { previous: { tip: previous.review.upTo, findings: storedFindings(o.store, previous.id) } } : {}) });

  const file = (brief: string, taskMode: Mode, of: TaskRow, opts: { readonly from?: string; readonly against?: string; readonly price?: ReturnType<typeof reviewPriced> }): Result<string, string> => stopped ? err('the review loop is stopped') : fileCapturedReview(o, brief, taskMode, { ...opts, of, ...(taskMode === 'review' && ownCallsOr(o.config, folder) ? { persist: true as const } : {}) });

  const warnings = reviewWarnings(o);
  const pricedSummary = (id: string, line: string): void => { if (rowOf(id)?.state !== 'paused') o.store.updateTask(id, { summary: line }); };

  const start = (row: TaskRow): Result<string, string> => {
    if (stopped) return err('the review loop is stopped');
    if (!row.branch) return err(`task #${row.id} has no branch to review`);
    const pending = runningReview(rows(), row.id);
    if (pending !== undefined) return ok(pending.id);
    if (decisions.hold(row)) return err('Review needs the owner’s decision before another round.');
    const wrote = row.adapter === null ? '' : identityOf(row.adapter, row.model);
    // Only the full session may fall back to the owner's reviewer without a writer exclusion. Persist that
    // choice in its existing start event too, so recovery and /resume do not reintroduce the refusal.
    const independent = reviewerUnavailable(wrote, o.reviewerFor(wrote)) === null;
    const listed = o.store.tasks();
    const price = reviewPriced(listed.ok ? listed.value : []);
    warnings.before(row);
    const filed = file(reviewLineOf(row, 'git', at(row)), 'review', row, { ...(independent ? reviewAt(row, row.branch) : { from: row.branch }), price });
    if (!filed.ok) sayNoReview(row.id, '', filed.error);
    else pricedSummary(filed.value, `review of #${row.id} · ${price.line}`);
    return filed;
  };

  /** Every review of a fix spends the same chain's budget. A next round keeps the newest fix's work;
   *  an unfinished or explicitly stopped fix is never replaced automatically. */
  const fixFor = (reviewed: TaskRow, of: TaskRow, blockers: readonly Finding[]): FixAttempt => {
    const root = fixedIn(o.store, reviewed) ?? reviewed;
    // A room's findings go back to the one driving it, on its ready card — never to a worker of Briefy's (task row 4).
    const ownerRefusal = fixOwnerRefusal(o, root, blockers);
    if (ownerRefusal !== null) return noFix(ownerRefusal);
    const additional = decisions.additional(root);
    const earlier = fixesOf(o.store, root.id), chainRefusal = fixChainRefusal(earlier, of, { additional });
    if (chainRefusal !== null) return noFix(chainRefusal);
    const landed = landedOf(earlier);
    const fix = file(fixLineOf(root, blockers, landed), 'implement', of, { from: landed?.branch ?? root.branch ?? '' });
    return { fix, why: fix.ok ? '' : `the blockers could not be filed as a fix task: ${fix.error}` };
  };

  /** The same start `file` made, on the row it filed (`fix-line.ts filedFrom`), queued again first so the row no
   *  longer says it is paused. */
  const resumeFiled = (taskId: string): string | null => stopped ? null : resumeFiledReview(o, taskId, { fly, reviewing });

  /** A review's verdict, whoever gave it: the findings reach the developer, and what blocks reaches one fix task
   *  — never a second. `of` is the row the fix answers to; `reviewTaskId` is '' for a review that was one call.
   *
   *  **`found` and `cited` are two lists on purpose.** `found` is the reviewer's; `cited` is Briefy's own, from
   *  the decision ledger, and a reverted decision is *shown and never auto-fixed* — it asks for new numbers,
   *  and new numbers are a person's answer rather than a diff (T27, E110). So the fix task takes the blocking
   *  part of `found` alone, while everything that blocks — both lists, one vocabulary (`severity.ts`) — is what
   *  the event counts and every screen says (T57 row 1). */
  /** `settled: 'no'` — a re-check that could not be made: what the review found stands, and no round is filed on it.
   *  `confidence` and `upTo` (the head it read) go on the board row's review where the review knows them. */
  const effectiveFindings = (row: TaskRow, found: readonly Finding[]): readonly Finding[] => refuted(supersededKept(storedFindings(o.store, row.id), found), { green: passedChecks(o.store, row.id), picked: passedTestFiles(o.store, row.id) });
  const verdict = (reviewed: TaskRow, v: { readonly found: readonly Finding[]; readonly cited: readonly Finding[]; readonly by: string; readonly reviewTaskId: string; readonly of: TaskRow; readonly settled?: 'no'; readonly confidence?: number | null | undefined; readonly upTo?: string | null; readonly reviewInput?: string; readonly checkReceipt?: string; readonly check?: ReviewCheckAnswer; readonly rootHead?: string; readonly fixHead?: string }): void => {
    // A claim that the build fails, where the branch's own checks passed, is refuted (`refute.ts`).
    // What the owner overruled stays so, restated or not (S146), before anything else reads the list.
    const found = effectiveFindings(reviewed, v.found);
    const takes = fixableIn(found);
    // A re-check that could not be made read no repair: it is never judged as one that made no progress.
    const needsDecision = !decisions.continues(reviewed, v.settled === 'no' ? undefined : found);
    const attempt = feedbackAttempt({ settled: v.settled, allowed: !needsDecision }, () => fixFor(reviewed, v.of, takes));
    const { fix } = attempt;
    // Each blocker the fix took names it (S215): once that fix is in the branch being merged, `/merge` reads it settled,
    // whether or not its re-check could move this row (`merge-wait.ts standingAt`). One a re-check proves anew is untagged.
    const findings = [...(fix?.ok === true ? found.map((f) => (takes.includes(f) ? { ...f, fix: fix.value } : f)) : found), ...v.cited];
    // **Filed where the three commands read it** (T57 row 2), whatever shape the review took. A one-call review
    // has no row of its own, so until this line its findings lived in the event and nowhere else: `/review N`,
    // `/report N` and `/dismiss` each read an empty list while four `must-fix` stood. The event carries the same
    // list in the same commit (R29).
    // Where the must-fix go is decided once, here, and carried on the event: every line about them reads it (`fix-line.ts`).
    const said = { taskId: reviewed.id, blockers: takes.length, blocking: blockingIn(findings).length, fixTaskId: fix?.ok === true ? fix.value : '', ...backInSession(o, reviewed, { blockers: takes, settled: v.settled, waiting: needsDecision }) };
    const cap = fixCap(o, reviewed, { blockers: takes.length, fix, settled: v.settled, ownerWaiting: needsDecision });
    const notice = fixNotice(o, { ...attempt, ...said, excluded: blockingIn(v.cited).length }, cap);
    // A must-fix no fix took goes on the row with the verdict, on every dial (S137).
    o.store.updateTask(reviewed.id, { reviewFindings: JSON.stringify(findings), review: reviewVerdictFact(findings, v), ...reviewAction(reviewed.review), ...standingRow({ ...said, room: reviewed.room !== '' }), ...cap.row, ...notice.row });
    keepRecheck(o.store, reviewed, v.of, v.settled);
    o.bus.emit({
      type: 'task.reviewed',
      reviewTaskId: v.reviewTaskId,
      ...(v.checkReceipt === undefined ? {} : { checkReceipt: v.checkReceipt }),
      adapter: v.by,
      ...said, ...reviewDecisionNotice({ waiting: needsDecision, blocking: said.blocking, settled: v.settled }),
      findings: findings.slice(0, REVIEW.findingsShown).map((f) => ({ path: f.path, line: f.line, severity: f.severity, claim: clip(f.claim) })),
    });
    cap.announce();
    notice.announce();
    if (needsDecision && blockingIn(findings).length > 0 && v.settled !== 'no') decisions.hold(reviewed);
    else track(fixInSession(o, reviewed, { blockers: takes, settled: v.settled, signal: feedback.signal }).then(() => undefined));
  };

  const decisions = createReviewDecision({ ...o, rounds: () => reviewRounds(effortNow()), more: (row) => continueReviewFeedback(o, row, { signal: feedback.signal, findings: storedFindings(o.store, row.id), review: () => start(row), file: (blockers) => fixFor(row, fixesOf(o.store, row.id).at(-1) ?? row, blockers) }) });
  queueMicrotask(() => { if (!feedback.signal.aborted) decisions.recover(); });

  /** The decisions applicable to this task (T27): what a revert is refused against, and what a one-call ask carries. */

  /** A finished review session. Briefy's own findings join the reviewer's on the row's report, so the pane, `/report`
   *  and `/dismiss` read one list — and the verdict carries the same list (R29). */
  /** What the reviewed task is told when its review did not happen: the row it was on, the reviewer's own
   *  reason, and the door back. Said once, from both endings a review has (`task.done` with a report that read
   *  nothing, and `task.failed`), because to the task being reviewed they are the same fact — nobody read it. */
  const sayNoReview = (reviewedId: string, reviewTaskId: string, why: string): void => {
    const detail = reviewMissing({ taskId: reviewedId, reviewTaskId, why });
    if (rowOf(reviewedId)?.lastAction !== detail) { o.store.updateTask(reviewedId, { review: reviewFailed(rowOf(reviewedId)?.review), lastAction: detail }); o.bus.emit({ type: 'task.alert', taskId: reviewedId, kind: 'declared', detail }); }
    readAgain(reviewedId, reviewTaskId);
  };
  const readAgain = readsAgain({ unattended: o.unattended, rowOf, start: (row) => start(row), unread: (row) => { unreviewed(row, 'unread'); } });

  /** Every form of review publishes only for the immutable head it read; one the branch has moved past keeps what stood. */
  type VerdictInput = Omit<Parameters<typeof verdict>[1], 'cited'>;
  const reviewCurrent = (row: TaskRow): boolean => !stopped && reviewOwnerCurrent(o.store, row);
  const checkClean = (row: TaskRow, v: VerdictInput, input: string | undefined) => {
    const by = v.reviewTaskId === '' ? v.by : identityOf(v.of.adapter ?? '', v.of.model), current = () => reviewCurrent(row) && (v.rootHead === undefined || reviewCurrent(v.of)); return cleanReviewCheck(o, { current, ...(input === undefined ? {} : { input }), row, by, ...(v.upTo === undefined ? {} : { head: v.upTo }), ...(v.check === undefined ? {} : { check: v.check }), job: { ...jobFor(row), inputState: { ...(input === undefined ? {} : { reviewInput: input }), head: v.upTo ?? '' } } });
  };
  /** `since`: when the saved review was filed, where a restart cut its verdict short. */
  const pinnedVerdict = async (row: TaskRow, v: VerdictInput, since?: number): Promise<void> => {
    const prepared = await decisionVerdict(o, row, await shownFirst(o.repo, v, { brief: row.brief, owner: () => ownerSaid(o.store, row.id), found: effectiveFindings(row, v.found), prover: () => rungsFor(row.id)[0] ?? (ownCallsOr(o.config, folder) ? null : undefined), job: () => ({ ...jobFor(row), current: () => reviewCurrent(row), ...(since === undefined ? {} : { filed: filedProvers(rows(), row.id, since) }) }) }));
    if (!reviewCurrent(row) || (v.rootHead !== undefined && !reviewCurrent(v.of))) return;
    if (!prepared.ok) { sayNoReview(row.id, v.reviewTaskId, prepared.error); return; }
    const next = prepared.value; await admitCleanReview(o, row, next, {
      current: () => reviewCurrent(row) && (next.rootHead === undefined || reviewCurrent(next.of)), required: () => next.settled !== 'no' && blockingIn([...effectiveFindings(rowOf(row.id) ?? row, next.found), ...next.cited]).length === 0, check: (key) => checkClean(row, next, key),
      publish: (accepted) => { if (accepted.settled === 'no' && blockingIn([...effectiveFindings(row, accepted.found), ...accepted.cited]).length === 0) { sayNoReview(row.id, accepted.reviewTaskId, 'the re-check could not establish a clean verdict'); return; } const report = reportOf(v.of); if (v.reviewTaskId !== '' && accepted.cited.length > 0 && report !== null) o.store.updateTask(v.of.id, { report: JSON.stringify({ ...report, findings: [...v.found, ...accepted.cited] }) }); verdict(row, accepted); }, stale: (why) => { sayNoReview(row.id, v.reviewTaskId, why); },
    });
  };

  const conclude = async (review: TaskRow, since?: number): Promise<void> => {
    const reviewed = review.reviewOf === null ? null : rowOf(review.reviewOf);
    if (reviewed === null) return;
    if (decisions.concluded(reviewed, review.id)) return;
    const report = reportOf(review);
    // **A review that could not read the change files no verdict** (row 4). The gate refuses such a report
    // (`verify.ts reviewed`), so this is the second half of the same rule: by whatever road a report reaches
    // `task.done` — the judge accepting the refusal is one (`recourse.ts`) — nothing turns "I could not read it"
    // into "nothing was found", which is what `0 blockers · 0 blocking · []` says to every screen and to
    // `disposition.ts`. Without a readable report there is no verdict either: keep any earlier findings standing.
    if (report === null || !reviewRan(report)) {
      sayNoReview(reviewed.id, review.id, report === null ? 'the review left no readable report' : notRead(report));
      return;
    }
    const answer = findingsWithCheck(o.store, review, report);
    if (!answer.ok) {
      sayNoReview(reviewed.id, review.id, answer.error);
      return;
    }
    warnings.after(reviewed, review);
    const { findings: found, review_check: check } = answer.value;
    // The review's checkout was cut at the reviewed branch's head (`worktree.ts` forks it there): its base is the head it
    // read, and a branch that has moved on since is newer work this verdict never read, so it cannot settle it.
    await pinnedVerdict(reviewed, { found, by: review.adapter ?? '', reviewTaskId: review.id, of: review, confidence: report.confidence, upTo: review.base, ...(check === null ? {} : { check }) }, since);
  };

  /** The models a review of this task may call, cheapest first — none where nothing is signed in. */
  const rungsFor = (taskId: string): readonly Rung[] => o.rungs?.({ taskId, role: REVIEW_LEG }) ?? [];
  /** Worker reviews keep their own spend; the task link lets the existing report and live row find it. */
  const jobFor = (row: TaskRow, of: TaskRow = row): ReviewerJob => capturedReviewJob(o, row, of, { folder, config, stopped: feedback.signal });

  /** One call with the diff on the other model, or in a fresh session of the writer's own where the owner's roles give
   *  no other (`clean-review.ts quickReviewer`) (fix 4): no row and no session of its own, read through the repo
   *  at the branch, and concluded as a session would be, the fix answering to the task itself. A call that
   *  cannot be made — no front, a timeout, an answer that is not findings — is the session review instead. */
  /** A change too big for one call: at `low` read whole in batches (`review-batches.ts`), else a reviewer session. */
  const tooBig = async (row: TaskRow, whole: string): Promise<void> => {
    const since = at(row).previous?.tip;
    const called = effortNow() === 'low' ? await reviewInBatches({ store: o.store, repo: o.repo, row, line: reviewLineOf(row, 'attached', at(row)), decided: decidedBlock(taskDecisions(o, row)), wrote: row.adapter === null ? '' : identityOf(row.adapter, row.model), rungs: rungsFor(row.id), job: { ...jobFor(row), ownCheck: true }, ...(since === undefined ? {} : { since }) }) : null;
    if (called?.ok === true) {
      billedReview(o, row);
      await pinnedVerdict(row, { ...called.value, found: called.value.findings, by: called.value.by, reviewTaskId: '', of: row, upTo: called.value.head, ...(called.value.reviewInput === undefined ? {} : { reviewInput: called.value.reviewInput }) });
      return;
    }
    missedCall(row, called?.error ?? whole, whole);
  };

  const missedCall = (row: TaskRow, why: string, detail = `review: one call could not be made — ${why} · a reviewer session reads it instead`): void => {
    if (why.startsWith(CHECK_REFUSAL) || why.startsWith(REVIEW_REFUSAL)) { sayNoReview(row.id, '', why); return; }
    o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail });
    start(row);
  };
  /** The one call's question for this row as it stands, or why there is none: the diff unread, or too big for one call. */
  const callFor = async (row: TaskRow, job: ReviewerJob, rungs: readonly Rung[]): Promise<{ readonly read: Result<DiffRead, string>; readonly whole: string | null; readonly input?: CallInput }> => {
    const read = shownSince(await diffRead(o.store, o.repo, row.id, { read: 'review', since: reviewedTip(reviewBefore(o.store, row)) }), at(row).previous), whole = unheld(read); if (whole !== null || !read.ok) return { read, whole };
    return { read, whole, input: { line: `${reviewLineOf(row, 'attached', at(row))}\n\n${await reviewCheckContext(o.repo, read.value.head)}`, decided: decidedBlock(taskDecisions(o, row)), diff: read.value.text, files: await touchedFiles(o.repo, read.value.head, read.value.text), wrote: reviewWriter(row), rungs, job: { ...job, inputState: { ...job.inputState, head: read.value.head, base: read.value.base } } } }; };

  /** The quick review asked while the checks run (`review-early.ts`): only where this change's first review will be one call. */
  const early = createEarlyReview(o.runner?.kill === undefined ? {} : { kill: o.runner.kill }), earlyFirst = async (row: TaskRow): Promise<boolean> => {
    const wrote = reviewWriter(row), workers = ownCallsOr(o.config, folder), way = reviewWay(effortNow()); if (!wanted(row) || decisions.hold(row) || reviewOnRecord(o.store, row.id) !== null || at(row).previous !== undefined) return false;
    if (!quickReviewer(wrote, { workers, configured: () => o.reviewerFor(wrote), rungs: rungsFor(row.id) }).callable || (workers ? waivedTrivial(o.store, row) : way === 'session')) return false; return (!workers && way === 'quick') || quickBySize(o.store, o.repo, row); };
  const startEarly = (taskId: string): void => { const row = rowOf(taskId); if (row === null || stopped) return;
    early.start(taskId, async (at) => { const current = (): boolean => !stopped && at.live() && ['verifying', 'done'].includes(rowOf(taskId)?.state ?? ''); if (!(await earlyFirst(row))) return null; const job = jobFor(row); const c = await callFor(row, { ...job, ownCheck: true, current, stopped: AbortSignal.any([feedback.signal, at.stopped]), onFiled: (id) => { job.onFiled?.(id); at.filed(id); } }, rungsFor(row.id)); return c.input !== undefined && current() ? c.input : null; }); };

  /** The row's review stage at the end: no model to call (the dry run), or an early ask it now waits on — whose own job
   *  was priced while the checks ran, which the row leaves on its checks (`ui/tree-board.ts reviewPatch`). */
  const sayReviewing = async (row: TaskRow, job: ReviewerJob, { workers }: { readonly workers: boolean }): Promise<void> => { if (!workers || await early.waits(row.id)) o.bus.emit({ type: 'review.priced', taskId: row.id, reviewTaskId: '', ms: 0, costUsd: 0, tokens: 0, ...(job.inputState?.reviewInput === undefined ? {} : { inputReceipt: job.inputState.reviewInput }) }); };
  const oneCall = async (row: TaskRow, rungs: readonly Rung[]): Promise<void> => {
    const wrote = reviewWriter(row), workers = ownCallsOr(o.config, folder), job: ReviewerJob = { ...jobFor(row), ownCheck: true };
    if (!quickReviewer(wrote, { workers, configured: () => o.reviewerFor(wrote), rungs, disclose: () => { warnings.before(row); } }).callable) { early.drop(row.id); start(row); return; }
    // **No model to call is no call to fail** (task row 107): the dry run has none by design, and its "one call could
    // not be made — no model is signed in" read as your login broken. The session review is the way, said by itself.
    await sayReviewing(row, job, { workers }); const c = await callFor(row, job, rungs); if (c.whole !== null) { early.drop(row.id); return tooBig(row, c.whole); }
    // Billed to the task it reads (row 6): a one-call review is the only review a `small` change gets, and as an
    // unattributed aside its cost reached no row, no `/report` and no sum of what the task cost.
    const called = await early.answer(row.id, c.input, c.read.ok ? 'the diff could not be read' : c.read.error); billedReview(o, row); if (!called.ok) { missedCall(row, called.error); return; }
    await pinnedVerdict(row, { ...called.value, found: called.value.findings, by: called.value.by, reviewTaskId: '', of: row, upTo: c.read.ok ? c.read.value.head : '', ...(called.value.reviewInput === undefined ? {} : { reviewInput: called.value.reviewInput }) });
  };


  /** **A landed fix, read once more** (`recheck.ts`): what it changed against what its review found. Clean, the task
   *  it fixes takes it and the verdict lands there — which is what the disposition takes, PR and all; not clean, or
   *  not readable, the verdict says what stands. Fresh must-fixes file the next bounded round. Resolves to why it could
   *  not be made, '' where it was. */
  const rechecked = async (fix: TaskRow, of: TaskRow, jobs?: readonly TaskRow[], at?: JobInput): Promise<string> => {
    if (decisions.hold(of)) return 'Review needs the owner’s decision before another round.';
    const current = () => reviewCurrent(of) && reviewCurrent(fix), rootHead = await reviewHead(o.repo, of); if (!current()) return 'the review loop or owner changed'; if (!rootHead.ok) { sayNoReview(of.id, '', rootHead.error); return rootHead.error; }
    const job = { ...jobFor(fix, of), current }, input = recheckInput({ store: o.store, of, fix, job: { ...job, ...(at === undefined ? {} : { inputState: { ...job.inputState, ...at } }) }, rungs: rungsFor(of.id), jobs });
    const last = decisions.last(of, input.work.last);
    const r = await recheckFix(o.repo, { ...input.work, last, stops: (found) => !decisions.continues(of, effectiveFindings(of, found)), unread: () => { o.store.updateTask(of.id, { review: reviewFailed(of.review) }); }, carried: (head) => { carriedDraft(o, { taskId: of.id, fixId: fix.id, head }); } }, input.ask, input.prover); if (!current()) return 'the review loop or owner changed'; if (r.why === FIX_UNCHANGED) { tookNothing(o.store, of, fix); if (decisions.unchanged(of, fix.id)) return r.why; }
    billedReview(o, of);
    if (endedUnsettled({ ...o, unread: (why) => { sayNoReview(of.id, '', why); } }, { of, fix, result: r, jobs })) return r.why;
    // A second round is for a blocker the re-check proves on the fix's own commit, never for the review's old words
    // standing because no re-check could be made (E27 on the way to main, 2026-09-26: a fix filed on them).
    await pinnedVerdict(of, recheckedVerdict(of, fix, r, { rootHead: rootHead.value, job: input.work.job }));
    return r.why;
  };
  const recheck = (fix: TaskRow, of: TaskRow, jobs?: readonly TaskRow[]): Promise<void> => rechecked(fix, of, jobs).then(() => undefined);

  /** The task a finished fix answers to, where the re-check is this loop's to make (`fix-line.ts owedBy`), and none is
   *  being made now. */
  const fixedBy = (fix: TaskRow): TaskRow | null => (reviewing(fix.id) ? null : owedBy(o.store, fix));
  const wanted = (row: TaskRow): boolean => mode === 'on' && reviewable(o.store, row);

  /** **An ending that produces no review is still an ending** (2026-09-22 drive, row 5, second half). The loop
   *  closes at the two moments a *review* produces — a verdict with no fix coming, and a fix round landing
   *  (`disposition.ts standsAt`) — and two endings produce no review at all: the judge reading a change as its
   *  own review, which is the drive's own task #3, and `/review off`. Nothing was listening for either, so
   *  under full-auto they were neither taken nor mentioned, exactly as #8 was not.
   *
   *  This loop is the one place that knows which of them a task had. A task with nothing on a branch has
   *  nothing standing anywhere, so it closes nothing. */
  const unreviewed = (row: TaskRow, why: Unread): void => { endUnreviewed(o.bus, row, why); };

  /** **How much review the change is worth** (fix 3 gate c; measured since task row 60, `review-size.ts`): a session for
   *  one that made a file, whatever its size; else the code lines it moved past a trivial change, the judge's call for a
   *  trivial one. `none` is said on the row and nothing is
   *  filed — the same ending `/review off` gives a task, so it waits for `/merge` as one does. `one-call` is one call
   *  with the diff (fix 4); `session` is today's reviewer session. */
  const byJudge = async (row: TaskRow): Promise<void> => {
    taskDecisions(o, row); const rungs = rungsFor(row.id), workers = ownCallsOr(o.config, folder);
    const depth = await depthOf({ store: o.store, repo: o.repo, bus: o.bus, judge, owed: (await priorReview(row)) !== null, previous: at(row).previous, ...quickReviewer(reviewWriter(row), { workers, configured: () => o.reviewerFor(reviewWriter(row)), rungs }) }, row, reportOf(row)?.changes.map((c) => c.path) ?? []);
    if (depth === 'none') unreviewed(row, 'waived');
    else if (depth === 'one-call') await oneCall(row, rungs);
    else start(row);
  };

  /** The effort and size policy. A review on record that does not answer for the commit now on the branch (`judged`
   *  returned on one that does) is owed until that commit is read: a trivial task the owner had reviewed had its repair
   *  waived, and its row said "not reviewed" over the verdict. A trivial task that made a file is read too: a session
   *  opens what it made (`review-size.ts waivedTrivial`, `depthOf`). */
  const byEffort = async (row: TaskRow): Promise<void> => {
    if (ownCallsOr(o.config, folder)) {
      if (waivedTrivial(o.store, row)) unreviewed(row, 'waived');
      else await byJudge(row);
      return;
    }
    const way = reviewWay(effortNow());
    if (way === 'quick') await oneCall(row, rungsFor(row.id));
    else if (way === 'session') start(row);
    else await byJudge(row);
  };

  /** A finished change passes the current-review preflight, then the effort and size policy. */
  // **The early ask's own reviewer job is this end's answer, not a review before it** (g305, 2026-12-04): asked only
  // where no review stood (`earlyFirst`), its job, still running at the end, read as "being reviewed now" — the end
  // took nothing, then dropped the early ask and stopped that job, and the goal's merge found no finished review.
  const priorReview = async (row: TaskRow): Promise<string | null> => ((await early.waits(row.id)) ? null : reviewOnRecord(o.store, row.id)), judged = async (row: TaskRow): Promise<void> => { try { await judgedNow(row); } finally { early.drop(row.id); } };
  const judgedNow = async (row: TaskRow): Promise<void> => { taskDecisions(o, row);
    const changed = await reviewWork(o, row);
    if (!changed.ok) { sayNoReview(row.id, '', `cannot read the diff: ${changed.error}`); return; }
    if (!changed.value) { const why = await unreadOn(o, row); if (why !== null) unreviewed(row, why); return; }
    // Failed verdicts clear upTo: the record owes a read unless a replacement review is already running.
    // A round the owner granted that left the reviewed commit as it was is never read again: there is nothing to show.
    // Any other leg that left it so — a worker's "no code change" — says on its row what still stands (`standsUnchanged`).
    if ((await priorReview(row)) !== null && (await reviewRead(o.store, o.repo, row.id, undefined)) !== null) { if (!decisions.unchanged(row, row.id)) standsUnchanged(o, row); return; }
    if (decisions.hold(row)) return;
    await byEffort(row);
  };

  /** What a finished task goes to, in one place so a road that says nothing cannot be added by accident (row 5):
   *  a review concludes, work the developer asked for is judged, a fix is re-checked, and the dial being off is the
   *  other ending that produces no review. A review row speaks through its verdict. */
  const { fly, track, reviewing, dispatch, stop: stopFlights, drain } = createFlight(o.settled);
  const guardReview = (row: TaskRow, work: () => Promise<void>): Promise<void> => guardDecisionRead(work, (why) => { if (reviewCurrent(row)) sayNoReview(row.id, '', why); });
  const recover = recoveryFor({ ...o, fly, reviewing, recheck,
    session: (review) => guardReview(rowOf(review.reviewOf ?? review.id) ?? review, () => conclude(review, review.at)),
    review: savedReview({ store: o.store, bus: o.bus, jobFor, missed: missedCall, check: (row, input) => reviewWork(o, row, input), publish: (row, called, request) => pinnedVerdict(row, { ...called, found: called.findings, by: called.by, reviewTaskId: '', of: row, upTo: request?.inputState?.head ?? '', ...(called.reviewInput === undefined ? {} : { reviewInput: called.reviewInput }) }, request?.at) }),
    detached: (jobs) => replayDetached({ folder, config, session: o }, jobs),
    legacy: legacyAsk({ store: o.store, repo: o.repo, recheck: rechecked, start: (row) => startWithChanges(o, row, start) }),
  });

  const routeDone = (row: TaskRow): void => { if (!wanted(row)) early.drop(row.id);
    if (asMode(row.mode) === 'review') {
      if (!shortReview(row)) fly([row.reviewOf ?? row.id], () => guardReview(rowOf(row.reviewOf ?? row.id) ?? row, () => conclude(row)));
      return;
    }
    if (wanted(row)) {
      fly([row.id], () => guardReview(row, () => judged(row)));
      return;
    }
    const of = fixedBy(row);
    if (of !== null && reviewTarget(rows(), of).id === row.id) {
      fly([row.id, of.id], () => guardReview(of, () => recheck(row, of)));
      return;
    }
    // **Every other road ends unread, and says so** (the first-time walk, 2026-11-28): a plan, a merge resolve, a repair
    // or a fix whose work another row's review reads went silent here, and its done news waited out the whole review
    // hold (`front-wake.ts reviewing`, ten minutes) for a verdict that never comes — then landed amid later work.
    unreviewed(row, unreadWhy(row, of));
  };
  /** Why a row ends unread: the dial, for your own work it would have read; its kind, for everything else. */
  const unreadWhy = (row: TaskRow, of: TaskRow | null): Unread => (mode === 'off' && of === null && row.reviewOf === null && asMode(row.mode) === 'implement' ? 'off' : 'kind');

  const unsubscribe = o.bus.subscribe((e) => {
    const refused = refusedReview(o.store, e);
    if (refused !== null) { sayNoReview(refused.of, refused.id, refused.why); return; }
    if (e.type === 'task.verifying') { startEarly(e.taskId); return; } if (e.type === 'task.failed' || e.type === 'task.paused') { early.drop(e.taskId); return; }
    if (e.type !== 'task.done') return;
    dispatch(e.taskId, () => { const row = rowOf(e.taskId); if (row?.state === 'done') routeDone(row); });
  });

  const stop = (): void => { if (stopped) return; stopped = true; feedback.abort(); decisions.stop(); unsubscribe(); stopFlights(); };
  return {
    recover: (request) => stopped ? err('the review loop is stopped') : recover(request),
    review: async (taskId) => {
      if (stopped) return err('the review loop is stopped'); const row = rowOf(taskId);
      if (row === null) return err(`no task #${taskId}`);
      const target = reviewTarget(rows(), row); const work = startWithChanges(o, target, start);
      fly([target.id], () => work.then(() => undefined));
      return work;
    },
    reviewMode: () => { const now = config().review; if (now !== seen) { seen = now; mode = asReviewMode(now) ?? mode; } return mode; }, reviewing, resumeFiled,
    setReviewMode: async (next) => { if (stopped) return; mode = next; await o.save(next); },
    stop, drain: () => { stop(); return drain(); },
  };
};
