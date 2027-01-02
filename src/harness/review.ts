import { shownWhole } from '../workers/shown-finding.js';
import { reviewCheckContext } from './prove.js'; import { changesUnasked, plural, type Unread } from '../core/words.js'; import { keptForReview } from './kept-shown.js';
import type { Finding } from '../core/hunks.js';
import { atReviewedHead, decidedBlock, quickReviewer, reviewHead, reviewOwnerCurrent, reviewWriter } from './review-state.js';
import { answerLeft, sessionOut } from './review-left.js';
import { REVIEW_REFUSAL } from './reviewer-answer.js';
import { ownerSaid } from './goal-requirements.js';
// Review is not a favour a worker does itself: when a task finishes, one review by a *different* model reads its change
// and reports findings. Each must-fix comes with a check Briefy can run, and gets one fix round; then Briefy runs the
// check, and what stands is a note (`round-check.ts`). Nothing reads the fix again.
//
// **Scaled, not skipped**: how much review a change is worth is its measured size past a trivial change, and the
// judge's call for a trivial one (`review-size.ts`). `none` is the row saying so; `one-call` is the diff
// put to one stateless call on the other model, findings back, no worker row (`review-call.ts`); `session` — a large
// change's, or one that made a file, whatever its size — is a reviewer's own session on the branch. A one-call that
// cannot be made falls back to the session: a review that could not happen is not a review that found nothing.
import type { StartTask, TaskControls } from '../tools/types.js';
import { REVIEW } from '../core/budgets.js';
import { asMode, type Mode } from '../core/intent.js';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { RowReview } from '../core/board-row.js'; import { latestCompletion } from '../memory/task-completion.js';
import { reachingAs, refusedFor } from '../workers/check-door.js';
import { arbiterOn, type Arbiter } from './arbiter.js';
import { reviewPriced } from './estimate.js';
import { diffRead, type DiffRead } from './branch-diff.js';
import { baseOf } from './results.js';
import { touchedFiles } from './review-files.js';
import { reviewInOneCall, type CallInput } from './review-call.js';
import { reviewMissing } from './reviewed.js';
import { blockingIn, firstNamed, mustFixLine, reviewFact, reviewFailed, standingRow } from './severity.js';
import { depthOf, landedAlready, reviewWork, startWithChanges, resumeFiledReview, filedStarting, endUnreviewed, readsAgain, unreadOn, shownSince, standsUnchanged, waivedTrivial } from './review-size.js';
import { atOnce, roundLine, roundNotes, sentTo, takeFix, unstartedNotes, whyDown } from './round-check.js';
import { createFlight } from './review-flight.js';
import { findingsOf as storedFindings, reviewOnRecord, reviewStands, runningReview, supersededKept, besideStanding } from './findings.js';
import { clip, fixedIn, fixesIn, fixInSession, fixLineOf, owedBy, reviewAt, reviewTarget, fixOwnerRefusal, noFix, backInSession, reviewedTip, reviewBefore, continueReviewFeedback, type FixAttempt, type ReviewFeedback } from './fix-line.js';
import { feedbackOwed } from './kept-session.js';
import { cutHolds, unaskedHolds } from './merge-wait.js';
import { holding, letGo } from './row-news.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import type { Asker } from './ask.js';
import { reviewWarnings } from './review-warnings.js';
import { answerIn, askedInFull, billedReview, fileReviewTask, reportOf, reviewable, reviewerUnavailable, reviewLineOf, shortReview, refusedReview, verifiedPins, verifiedRed, verifiedTests, type ReviewAt, type ReviewerJob } from './review-session.js';

/** Git failing to say what a branch with nothing in its own range holds: no review, said as one. */
const UNREAD_BRANCH = 'cannot read the diff: git could not say what its branch holds';
export { independentReviewAssignments } from './review-session.js';

/** on: every task you asked for is reviewed when it finishes · off: only `/review <task>` does. */
export type ReviewMode = 'on' | 'off';

/** **One call reads the whole change or does not review it** : shown a cut diff, it would say clean of files it
 *  never saw. A change past what one call holds goes to a reviewer session, which reads the files itself: the sentence
 *  the task is told, or null where one call holds it all. */
const unheld = (read: Result<DiffRead, string>): string | null =>
  read.ok && (read.value.shown < read.value.files.length || read.value.text.length > REVIEW.oneCallChars) ? `review: ${plural(read.value.files.length, 'file')} ${read.value.files.length === 1 ? 'is' : 'are'} more than one call reads whole · a reviewer session reads it instead` : null;

export const asReviewMode = (text: string): ReviewMode | null => (text === 'on' || text === 'off' ? text : null);

/** What one reviewer leaves the next: what it found, and what it could not read. */
type Handed = { readonly findings: readonly Finding[]; readonly unread?: string };
/** A verdict's own fact on the board row: what it counted, how sure it was, and the commit it read. */
const verdictFact = (findings: readonly Finding[], v: { readonly confidence?: number | null | undefined; readonly upTo: string | null; readonly unread?: string | undefined }): RowReview => {
  const fact = reviewFact(findings, { confidence: v.confidence ?? null, upTo: v.upTo ?? '' });
  return v.unread === undefined ? fact : reviewFailed(fact);
};
/** A fresh verdict retires the failed review's retry hint; standing blockers supply their own action. */
const reviewAction = (review: TaskRow['review']): { readonly lastAction?: string } => review?.state === 'failed' ? { lastAction: '' } : {};

export type Review = {
  /** Review one task now, whatever the dial says. `again` is the developer asking for a *fresh* one over a
   *  review already on record — without it the record is read instead, and nothing is spent (`boot.ts`). */
  readonly review: (taskId: string, again?: boolean) => Promise<Result<string, string>>;
  readonly reviewMode: () => ReviewMode; readonly setReviewMode: (m: ReviewMode) => Promise<void>;
  /** Whether a finished task's review is still being made in this daemon — judged, called, or its round checked. Until it
   *  lands its verdict nothing may take the work: `/merge` refuses and its goal is not done (play-test, 2026-09-30). */
  readonly reviewing: (taskId: string) => boolean;
  /** A goal's review, or the fix one asked for, paused before it ever ran, started again as it was filed (S262): its
   *  goal never starts it (`goal-waits.ts goalStarts`), so on its `/resume` nothing else would. What it says, or null
   *  for any other row. */
  readonly resumeFiled: (taskId: string, cleared?: number) => Result<string, string> | null;
  /** Why such a row's `/resume` is refused now, before anything of it is kept: its start is under way. Null otherwise. */
  readonly filedStarting: (taskId: string) => string | null;
  /** A finished task whose review a restart cut off before its verdict: taken up again. */
  readonly recover: (taskId: string) => void;
  readonly stop: () => void; readonly drain: () => Promise<void>;
};

export type ReviewOptions = ReviewFeedback & {
  readonly start: StartTask;
  readonly ownContext?: (id: string) => boolean;
  /** What would answer as the reviewer against this identity — asked *before* the review is filed, so a review
   *  that cannot be independent says so before it spends. */
  readonly reviewerFor: (against: string) => string;
  readonly saved: ReviewMode;
  readonly save: (mode: ReviewMode) => Promise<void>;
  /** The judge that says how much review a finished task is worth (fix 3, gate c). Absent — a test — every
   *  task reads as it did before there was one: a trivial change none, a small one one call, a large one a session. */
  readonly judge?: Arbiter;
  /** The repository the diff is read through (`results.ts diffOf`), for the one-call review. */
  readonly repo: string;
  /** Told once a finished task's review has let go of it (`reviewing` false again): its goal may settle now. */
  readonly settled?: (taskId: string) => void;
  readonly config?: () => Config;
  readonly asker?: Asker; readonly plan?: TaskControls['plan']; /** Nobody is asked (full-auto): a review that gave no verdict is filed again once a finish (`readsAgain`). */ readonly unattended?: () => boolean;
};

/** Every fix filed against this task, oldest first: what its PR says was fixed, and who wrote its diff with it. */
export const fixesOf = (store: Pick<Store, 'tasks'>, id: string): readonly TaskRow[] => fixesIn(taskRows(store), id);

export const createReview = (o: ReviewOptions): Review => {
  const feedback = new AbortController();
  const config = o.config ?? (() => DEFAULT_CONFIG);
  let mode: ReviewMode = o.saved; let stopped = false; let seen = config().review; // another project's `/review` reaches this one live
  const judge = o.judge ?? arbiterOn();
  const rows = (): readonly TaskRow[] => taskRows(o.store);
  // One row by its key: the loop hears every task's end, and a listing of the board per event held the loop (scale step 1).
  const rowOf = (taskId: string): TaskRow | null => taskIn(o.store, taskId) ?? null;
  /** The ask's settings for this row, read now: one place, so the three ways a review is bought ask the same thing (R7). */
  const at = (row: TaskRow, previous = reviewBefore(o.store, row)): ReviewAt => ({ owner: ownerSaid(o.store, row.id), suite: verifiedTests(o.store, row), pins: verifiedPins(o.store, row), red: verifiedRed(o.store, row), kept: keptForReview(o.store, row.id), ...(previous.review?.state === 'reviewed' && previous.review.upTo !== '' ? { previous: { tip: previous.review.upTo, findings: storedFindings(o.store, previous.id) } } : {}) });

  /** A review filed, said on the task it reads: what it is expected to cost, where that is known. */
  const priced = (taskId: string, reviewTaskId: string, price = { ms: 0, costUsd: 0, tokens: 0 }): void => {
    o.bus.emit({ type: 'review.priced', taskId, reviewTaskId, ms: price.ms, costUsd: price.costUsd, tokens: price.tokens });
    letGo(o, [taskId]); // the review's own row says from here whether it reads or waits
  };
  const file = (brief: string, taskMode: Mode, of: TaskRow, { price, ...opts }: { readonly from?: string; readonly against?: string; readonly price?: ReturnType<typeof reviewPriced> }): Result<string, string> =>
    stopped ? err('the review loop is stopped') : fileReviewTask(o, brief, taskMode, { ...opts, of, ...(taskMode === 'review' ? { persist: true as const, onFiled: (id: string) => { priced(of.id, id, price); } } : {}) });

  const warnings = reviewWarnings(o);
  const pricedSummary = (id: string, line: string): void => { if (rowOf(id)?.state !== 'paused') o.store.updateTask(id, { summary: line }); };

  const start = (row: TaskRow, before: Handed, from: string | undefined): Result<string, string> => {
    if (stopped) return err('the review loop is stopped');
    if (!row.branch) return err(`task #${row.id} has no branch to review`);
    // A merge can land while the diff was read.
    const landed = landedAlready(o.store, row.id);
    if (landed !== null) return landed;
    const pending = runningReview(rows(), row.id);
    if (pending !== undefined) return ok(pending.id);
    const wrote = reviewWriter(row);
    // Only the full session may fall back to the user's reviewer without a writer exclusion. Persist that
    // choice in its existing start event too, so recovery and /resume do not reintroduce the refusal.
    const independent = reviewerUnavailable(wrote, o.reviewerFor(wrote)) === null;
    const price = reviewPriced(taskRows(o.store));
    warnings.before(row);
    const filed = file(reviewLineOf(row, 'git', { ...at(row), ...(from === undefined ? {} : { start: from }), quick: before.findings, ...(before.unread === undefined ? {} : { unread: before.unread }) }), 'review', row, { ...(independent ? reviewAt(row, row.branch) : { from: row.branch }), price });
    if (!filed.ok) sayNoReview(row.id, '', filed.error);
    else pricedSummary(filed.value, `review of #${row.id} · ${price.line}`);
    return filed;
  };

  /** The session review, told the range its size was read on: the branch from where its work begins (`results.ts baseOf`),
   *  as every read of the change is, never its row's base where the branch has since taken in what it lands on. Where there is
   *  no repo to ask, or the row has no base, none is worked out and the row's own base speaks, as before. */
  const started = async (row: TaskRow, before: Handed = { findings: [] }): Promise<Result<string, string>> =>
    start(row, before, o.repo === '' || row.branch === null || (row.base ?? '') === '' ? undefined : await baseOf(o.repo, { ...row, kind: 'task', branch: row.branch }));

  /** The task's one fix round, as a fix task, where the writer's own session cannot take it (`fix-line.ts fixInSession`). */
  const fixFor = (reviewed: TaskRow, of: TaskRow, blockers: readonly Finding[]): FixAttempt => {
    const root = fixedIn(o.store, reviewed) ?? reviewed;
    // A room's findings go back to the one driving it, on its ready card — never to a worker of Briefy's (task row 4).
    const ownerRefusal = unaskedHolds(o.store, reviewed.id) ?? fixOwnerRefusal(o, root, blockers);
    if (ownerRefusal !== null) return noFix(ownerRefusal);
    const fix = file(fixLineOf(root, blockers), 'implement', of, { from: root.branch ?? '' });
    return { fix, why: fix.ok ? '' : `the blockers could not be filed as a fix task: ${fix.error}` };
  };

  /** The same start `file` made, on the row it filed (`fix-line.ts filedFrom`), queued again first so the row no
   *  longer says it is paused. */
  const resumeFiled = (taskId: string, cleared?: number): Result<string, string> | null => stopped ? null : resumeFiledReview(o, taskId, { fly, reviewing }, cleared);
  const starting = (taskId: string): string | null => (stopped ? null : filedStarting(o, taskId, { reviewing }));

  /** Whether the writer's own session takes the round: never on work a cut-off phone started. */
  const sessionFor = (row: TaskRow, blockers: readonly Finding[]): ReturnType<typeof backInSession> => (unaskedHolds(o.store, row.id) === null ? backInSession(o, row, { blockers }) : {});
  const HISTORY = 100;
  const verdictsOf = (id: string): readonly Extract<Stamped, { readonly type: 'task.reviewed' }>[] => { const read = o.store.events(id, HISTORY, ['task.reviewed']); return read.ok ? read.value.flatMap((e) => (e.type === 'task.reviewed' ? [e] : [])) : []; };
  /** **One fix round per task**: spent once a fix task was filed against it, or a verdict sent its must-fix back into its
   *  own session. A later review's must-fix are notes at once. */
  const roundSpent = (row: TaskRow): boolean => { const root = fixedIn(o.store, row) ?? row; return fixesOf(o.store, root.id).length > 0 || verdictsOf(root.id).some((e) => e.inSession === true || e.fixTaskId !== ''); };

  /** A review's verdict, whoever gave it: the findings reach the developer. Each must-fix goes to the task's
   *  one fix round — the writer's own session where it still reopens, else one fix task; where the round is spent or cannot start it is a note at
   *  once, with why, as on work a cut-off phone started. `of` is the row the fix answers to; `reviewTaskId` is '' for a review that was one call.
   *
   *  `confidence` and `upTo` (the head it read) go on the board row's review where the review knows them. */
  const effectiveFindings = (row: TaskRow, found: readonly Finding[], partial = false): readonly Finding[] => { const had = storedFindings(o.store, row.id); return supersededKept(had, partial ? besideStanding(had, found) : found); };
  const verdict = (reviewed: TaskRow, v: { readonly found: readonly Finding[]; readonly by: string; readonly reviewTaskId: string; readonly of: TaskRow; readonly confidence?: number | null | undefined; readonly upTo: string | null; /** What it could not read: the row and every line say the work is not reviewed. */ readonly unread?: string | undefined }): void => {
    // What the user overruled stays so, restated or not, before anything else reads the list.
    const found = effectiveFindings(reviewed, v.found, v.unread !== undefined).map(shownWhole);
    const spent = roundSpent(reviewed), send = spent ? [] : blockingIn(found);
    const session = sessionFor(reviewed, send);
    const attempt = send.length === 0 ? noFix('') : fixFor(reviewed, v.of, send);
    const filed = attempt.fix?.ok === true ? attempt.fix.value : '', sent: readonly Finding[] = session.inSession === true || filed !== '' ? send : [];
    // Once the fix that took a must-fix is in the branch being merged, `/merge` reads it settled (S215).
    const { findings, line } = atOnce(found, { sent, filed, why: whyDown({ spent, couldNot: attempt.why }), taskId: reviewed.id });
    // **Filed where the three commands read it**  (`/review N`, `/report N`, `/dismiss`), whatever shape the review took: a
    // one-call review has no row of its own. The event carries the same list in the same commit.
    // Where the must-fix go is decided once, here, and carried on the event: every line about them reads it (`fix-line.ts`).
    const said = { taskId: reviewed.id, blockers: sent.length, blocking: blockingIn(findings).length, fixTaskId: filed, ...(sent.length === 0 ? {} : session), ...(v.unread === undefined ? {} : { unread: v.unread }) };
    o.store.updateTask(reviewed.id, { reviewFindings: JSON.stringify(findings), review: verdictFact(findings, v), ...reviewAction(reviewed.review), ...standingRow({ ...said, room: reviewed.room !== '' }), ...line });
    o.bus.emit({ type: 'task.reviewed', reviewTaskId: v.reviewTaskId, adapter: v.by, ...said, found: findings.length, findings: ((open, blocks) => [...blocks.filter((f) => !open.includes(f)).slice(0, REVIEW.findingsShown - Math.min(open.length, REVIEW.findingsShown)), ...open, ...findings.filter((f) => !open.includes(f) && !blocks.includes(f))].slice(0, REVIEW.findingsShown).map((f) => ({ path: f.path, line: f.line, severity: f.severity, ...(open.includes(f) ? { claim: f.claim, unasked: 'changes-behaviour' as const, ...(f.effect === undefined ? {} : { effect: f.effect }) } : { claim: clip(f.claim), ...(f.unasked === 'harmless' ? { unasked: f.unasked } : {}) }) })))(changesUnasked(findings), blockingIn(findings)) });
    // Where the session takes nothing, its kept checkout goes back.
    if (said.inSession === true) sessionRound(reviewed); else track(fixInSession(o, reviewed, { blockers: [], signal: feedback.signal }).then(() => undefined));
  };
  /** A verdict's must-fix sent to the writer's session: the task's one round, into that session where it still reopens and
   *  takes them, else one fix task (`fix-line.ts continueReviewFeedback`); where neither can be, each is a note. */
  const sessionRound = (row: TaskRow): void => {
    const cut = unaskedHolds(o.store, row.id);
    const read = () => { const findings = storedFindings(o.store, row.id); return { findings, blockers: sentTo(findings, undefined) }; }, { blockers } = read();
    if (blockers.length > 0) track((cut === null ? continueReviewFeedback(o, rowOf(row.id) ?? row, { signal: feedback.signal, blockers, read, file: (b) => fixFor(row, row, b) }) : Promise.resolve(err(cut))).then((r) => { if (!r.ok && !feedback.signal.aborted) unstarted(row, r.error); }));
  };

  /** What a round settled, set down on the work as a note: its row, and the word the disposition takes the work on. */
  const noted = (of: TaskRow, findings: readonly Finding[], at: { readonly upTo: string; readonly line: string; readonly took: readonly Finding[] }): void => {
    const now = rowOf(of.id) ?? of, last = verdictsOf(of.id).at(-1);
    o.store.updateTask(of.id, { reviewFindings: JSON.stringify(findings), review: verdictFact(findings, { confidence: now.review?.confidence, upTo: at.upTo, unread: last?.unread }), lastAction: at.line });
    o.bus.emit({ type: 'task.review-accepted', taskId: of.id, reviewTaskId: last?.reviewTaskId ?? '', adapter: last?.adapter ?? '', upTo: at.upTo, followups: '', noted: at.line, findings: at.took.map((f) => ({ path: f.path, line: f.line, severity: f.severity, claim: clip(f.claim) })) });
  };
  /** A round that could not start — its session not reopened, or not delivered after a restart: what it was to take is a note. */
  const unstarted = (of: TaskRow, why: string): void => {
    const before = storedFindings(o.store, of.id), took = blockingIn(before).filter((f) => f.fix === undefined);
    if (took.length === 0) return;
    noted(of, unstartedNotes(before, why), { upTo: rowOf(of.id)?.review?.upTo ?? '', took, line: `${mustFixLine(took.length)} kept as a note: the fix round could not start (${why}) · ${firstNamed(took)} — the work goes on; /review ${of.id} reads them` });
  };
  /** **The round's end** (`round-check.ts`): a fix task's work is taken into the task it fixes, each must-fix the round
   *  took has its check run on the task's head, and each is set down as a note — settled only where its check passes. No model reads the fix again, and no second round follows: the work goes on. */
  const roundEnded = async (of: TaskRow, round: TaskRow): Promise<void> => {
    const fixId = round.id === of.id ? undefined : round.id, before = storedFindings(o.store, of.id), took = sentTo(before, fixId);
    if (took.length === 0 || !reviewCurrent(of)) return;
    const taken = fixId === undefined ? ok('') : await takeFix(o, of, round);
    const now = rowOf(of.id) ?? of, head = await reviewHead(o.repo, now);
    const notes = await reachingAs(o.repo, of.id, () => roundNotes(o.repo, head, before, fixId));
    if (reviewCurrent(now)) noted(now, notes.findings, { upTo: head.ok ? head.value : '', took, line: roundLine(of.id, notes, [taken, head]) });
  };
  /** The writer's own session took the round and finished it: the row is done again with must-fix it was sent. */
  const sentBack = (row: TaskRow): boolean => row.reviewOf === null && sentTo(storedFindings(o.store, row.id), undefined).length > 0 && verdictsOf(row.id).at(-1)?.inSession === true;

  /** What a verdict sent to the writer's session and the last daemon never delivered gets the same round, once. */
  const owedFeedback = (): void => { rows().filter((r) => r.reviewOf === null && feedbackOwed(r)).forEach(sessionRound); };
  queueMicrotask(() => { if (!feedback.signal.aborted) owedFeedback(); });

  /** The row's review where none gave a verdict: what is filed on it still counts. */
  const noVerdictOn = (row: TaskRow | null): RowReview => reviewFailed((row?.reviewFindings ?? null) === null || row === null ? row?.review : reviewFact(storedFindings(o.store, row.id), { confidence: null, upTo: '' }));
  /** What the reviewed task is told when its review did not happen: the row it was on, the reason, and the door back. Said
   *  once, from every ending that leaves no answer. */
  const sayNoReview = (reviewedId: string, reviewTaskId: string, why: string): void => {
    const detail = reviewMissing({ taskId: reviewedId, reviewTaskId, why });
    if (rowOf(reviewedId)?.lastAction !== detail) { o.store.updateTask(reviewedId, { review: noVerdictOn(rowOf(reviewedId)), lastAction: detail }); o.bus.emit({ type: 'task.alert', taskId: reviewedId, kind: 'declared', detail }); }
    if (cutHolds(o.store, reviewedId) === null) readAgain(reviewedId, reviewTaskId);
  };
  const readAgain = readsAgain({ finished: (id) => latestCompletion(o.store, id)?.head ?? '', unattended: o.unattended, rowOf, start: (row) => { fly([row.id], () => started(row).then(() => undefined)); }, unread: (row) => { endUnread(row); } });
  /** Work whose reviews gave no verdict: a must-fix found on the way still gets the one fix round. One whose round is already out is that round's to end. */
  const endUnread = (row: TaskRow): void => { const found = storedFindings(o.store, row.id); if (roundSpent(row) || sentTo(found, undefined).length === 0) unreviewed(row, 'unread'); else verdict(row, { found, by: '', reviewTaskId: '', of: row, upTo: null, unread: 'all of it' }); };

  /** Every form of review publishes only for the immutable head it read; one the branch has moved past keeps what stood. */
  const reviewCurrent = (row: TaskRow): boolean => !stopped && reviewOwnerCurrent(o.store, row);
  const pinnedVerdict = async (row: TaskRow, v: Parameters<typeof verdict>[1]): Promise<void> => {
    if (!reviewCurrent(row)) return;
    await atReviewedHead(o.repo, rowOf(row.id) ?? row, {
      head: v.upTo,
      stale: (why) => { if (reviewCurrent(row)) sayNoReview(row.id, v.reviewTaskId, why); },
      publish: () => { if (reviewCurrent(row)) verdict(row, v); },
    });
  };

  const conclude = async (review: TaskRow): Promise<void> => {
    const reviewed = review.reviewOf === null ? null : rowOf(review.reviewOf);
    if (reviewed === null || verdictsOf(reviewed.id).some((e) => e.reviewTaskId === review.id)) return;
    // **A review that could not read the change is no verdict of a clean one**: "I could not read it" is never "nothing was found".
    const answer = answerIn(reportOf(review));
    if (!answer.ok) { sayNoReview(reviewed.id, review.id, answer.error); return; }
    const { findings: found, sites, ...said } = answer.value, read = review.base ?? '';
    if (said.unread !== undefined && !rows().some((r) => r.reviewOf === reviewed.id && r.id !== review.id && askedInFull(r, read)) && !refusedFor(o.repo, review.id, sites)) { await fullRead(reviewed, answer.value); return; }
    warnings.after(reviewed, review);
    // The review's checkout was cut at the reviewed branch's head (`worktree.ts` forks it there): its base is the head it
    // read, and a branch that has moved on since is newer work this verdict never read, so it cannot settle it.
    await pinnedVerdict(reviewed, { found, by: review.adapter ?? '', reviewTaskId: review.id, of: review, ...said, upTo: review.base });
  };

  /** A quick review's bounded job: filed on its own row, its own spend, its filing said on the task it reads. */
  const jobFor = (row: TaskRow, inputState: { readonly head: string; readonly base: string }): ReviewerJob => ({
    stopped: feedback.signal, inputState, session: o, of: row, wrote: reviewWriter(row), ownCheck: true, ...(row.branch === null ? {} : { from: row.branch }),
    onFiled: (id) => { priced(row.id, id); },
  });

  /** One call with the diff on the other model, or in a fresh session of the writer's own where the user's roles give
   *  no other (`review-state.ts quickReviewer`), concluded as a session would be. A call that cannot be made, or that
   *  asks for a session, is the session review instead, which is handed what the call `said`. */
  const missedCall = async (row: TaskRow, why: string, detail = `review: one call could not be made — ${why} · a reviewer session reads it instead`, said: Handed = { findings: [] }): Promise<void> => {
    if (!reviewCurrent(row)) return;
    const cut = cutHolds(o.store, row.id);
    if (cut !== null || why.startsWith(REVIEW_REFUSAL)) { sayNoReview(row.id, '', cut ?? why); return; }
    o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail });
    await started(row, said);
  };
  /** **A review that could not read the change is retried once a commit**, by a full review told why, but not where all it
   *  missed was for sites you said no to. The second is the last: the work goes on, said as not reviewed. */
  const fullRead = async (row: TaskRow, said: Handed): Promise<void> => {
    if (cutHolds(o.store, row.id) !== null) {
      if (reviewCurrent(row)) verdict(row, { found: said.findings, by: '', reviewTaskId: '', of: row, upTo: null, unread: said.unread ?? 'all of it' });
      return;
    }
    // A must-fix is on the task from here: the full review may end without a verdict to file it. After the one round ended, it is a note.
    const had = storedFindings(o.store, row.id), must = blockingIn(effectiveFindings(row, said.findings, true)), late = roundSpent(row) && blockingIn(had).length === 0;
    const filed = atOnce(must, { sent: late ? [] : must, filed: '', why: whyDown({ spent: true, couldNot: '' }), taskId: row.id }).findings;
    if (must.length > 0) o.store.updateTask(row.id, { reviewFindings: JSON.stringify([...filed, ...had.filter((f) => blockingIn([f]).length === 0)]) });
    await missedCall(row, '', `review: full · ${said.unread === undefined ? 'the quick reviewer asked for a session' : `the reviewer could not read ${said.unread}`} — a reviewer reads the branch`, said);
  };
  /** The one call's question for this row as it stands, or why there is none: the diff unread, or too big for one call. */
  const callFor = async (row: TaskRow): Promise<{ readonly read: Result<DiffRead, string>; readonly whole: string | null; readonly input?: CallInput }> => {
    const read = shownSince(await diffRead(o.store, o.repo, row.id, { read: 'review', since: reviewedTip(reviewBefore(o.store, row)) }), at(row).previous), whole = unheld(read);
    if (whole !== null || !read.ok) return { read, whole };
    const { head, base, text } = read.value;
    return { read, whole, input: { line: `${reviewLineOf(row, 'attached', at(row))}\n\n${await reviewCheckContext(o.repo, head)}`, decided: decidedBlock(o, row), diff: text, files: await touchedFiles(o.repo, head, read.value.files.map((f) => f.file)), wrote: reviewWriter(row), job: jobFor(row, { head, base }) } };
  };

  const oneCall = async (row: TaskRow): Promise<void> => {
    const wrote = reviewWriter(row);
    if (!quickReviewer(wrote, { configured: () => o.reviewerFor(wrote), disclose: () => { warnings.before(row); } }).callable) { await started(row); return; }
    const { read, whole, input } = await callFor(row);
    if (whole !== null) { await missedCall(row, whole, whole); return; }
    const called = input === undefined ? err(read.ok ? 'the diff could not be read' : read.error) : await reviewInOneCall(input);
    // Billed to the task it reads (row 6): a one-call review is the only review a `small` change gets, and as an
    // unattributed aside its cost reached no row, no `/report` and no sum of what the task cost.
    billedReview(o, row);
    if (!called.ok) { await missedCall(row, called.error); return; }
    if (called.value.session === true) { await fullRead(row, called.value); return; }
    await pinnedVerdict(row, { found: called.value.findings, by: called.value.by, reviewTaskId: '', of: row, upTo: read.ok ? read.value.head : '' });
  };

  /** The task a finished fix answers to, where its round's end is this loop's (`fix-line.ts owedBy`), and none is being
   *  made now. */
  const fixedBy = (fix: TaskRow): TaskRow | null => (reviewing(fix.id) ? null : owedBy(o.store, fix));
  const wanted = (row: TaskRow): boolean => mode === 'on' && reviewable(row);

  /** **An ending that produces no review is still an ending**: a change waived or `/review off` closes the loop too
   *  (`disposition.ts nobodyRead`), and only this loop knows which a task had. Nothing on a branch closes nothing. */
  const unreviewed = (row: TaskRow, why: Unread): void => { endUnreviewed(o.bus, row, why); };

  /** **How much review the change is worth** (fix 3 gate c; measured since task row 60, `review-size.ts`): a session for
   *  one that made a file, whatever its size; else the code lines it moved past a trivial change, the judge's call for a
   *  trivial one. `none` is said on the row and nothing is
   *  filed — the same ending `/review off` gives a task, so it waits for `/merge` as one does. `one-call` is one call
   *  with the diff (fix 4); `session` is today's reviewer session. */
  const byJudge = async (row: TaskRow): Promise<void> => {
    const depth = await depthOf({ store: o.store, repo: o.repo, bus: o.bus, judge, owed: reviewOnRecord(o.store, row.id) !== null, previous: at(row).previous, ...quickReviewer(reviewWriter(row), { configured: () => o.reviewerFor(reviewWriter(row)) }) }, row);
    if (depth === 'none') unreviewed(row, 'waived');
    else if (depth === 'one-call') await oneCall(row);
    else await started(row);
  };

  /** The size policy. A review on record that does not answer for the commit now on the branch (`judged`
   *  returned on one that does) is owed until that commit is read, or a trivial task the user had reviewed has its
   *  repair waived, and its row says "not reviewed" over the verdict. A trivial task that made a file is read too: a
   *  session opens what it made (`review-size.ts waivedTrivial`, `depthOf`). */
  const bySize = async (row: TaskRow): Promise<void> => {
    if (waivedTrivial(o.store, row)) unreviewed(row, 'waived');
    else await byJudge(row);
  };

  /** A finished change passes the current-review preflight, then the size policy. */
  const judged = async (row: TaskRow): Promise<void> => {
    const changed = await reviewWork(o, row);
    if (!changed.ok) { sayNoReview(row.id, '', `cannot read the diff: ${changed.error}`); return; }
    // Nothing in its own range: git says why nothing is read, or git failed, which is no review, never silence.
    if (!changed.value) { const why = await unreadOn(o, row); if (typeof why === 'string') unreviewed(row, why); else sayNoReview(row.id, '', why?.held ?? UNREAD_BRANCH); return; }
    // Failed verdicts clear upTo: the record owes a read unless a replacement review is already running.
    // A leg that left the reviewed commit as it was — a worker's "no code change" — is never read again: there is nothing
    // to show, and its row says what still stands (`standsUnchanged`).
    if (sessionOut(rows(), row.id) || (await reviewStands(o.store, o.repo, row))) { standsUnchanged(o, row); return; }
    const cut = cutHolds(o.store, row.id);
    if (cut === null) await bySize(row);
    else sayNoReview(row.id, '', cut);
  };

  /** What a finished task goes to, in one place so a road that says nothing cannot be added by accident (row 5):
   *  a review concludes, work the developer asked for is judged, a fix round ends with its checks run, and the dial being
   *  off is the other ending that produces no review. A review row speaks through its verdict. */
  const { fly: flown, track, reviewing, dispatch, stop: stopFlights, drain } = createFlight(o.settled);
  const fly: typeof flown = (ids, road) => { flown(ids, () => holding(o, ids, road)); };

  const routeDone = (row: TaskRow): void => {
    if (asMode(row.mode) === 'review') {
      if (!shortReview(row)) fly([row.reviewOf ?? row.id], () => conclude(row));
      return;
    }
    if (sentBack(row)) {
      fly([row.id], () => roundEnded(row, row));
      return;
    }
    if (wanted(row)) {
      fly([row.id], () => judged(row));
      return;
    }
    const of = fixedBy(row);
    if (of !== null && reviewTarget(rows(), of).id === row.id) {
      fly([row.id, of.id], () => roundEnded(of, row));
      return;
    }
    // Every other road ends unread and says so, so its done news never waits for a verdict that never comes.
    unreviewed(row, unreadWhy(row, of));
  };
  /** Why a row ends unread: the dial, for your own work it would have read; its kind, for everything else. */
  const unreadWhy = (row: TaskRow, of: TaskRow | null): Unread => (mode === 'off' && of === null && row.reviewOf === null && asMode(row.mode) === 'implement' ? 'off' : 'kind');

  /** **A review the last daemon left unsaid is asked again** (`review-left.ts`): a finished session's answer no verdict was
   *  filed from is read as at its end; anything else goes where its finish sends it, and a job already out for the same
   *  question is waited on, never bought twice (`reviewer-answer.ts originalReviewer`). */
  const recover = (taskId: string): void => {
    const row = rowOf(taskId);
    if (stopped || row?.state !== 'done' || reviewing(row.id)) return;
    routeDone(answerLeft(o.store, row) ?? row);
  };

  const unsubscribe = o.bus.subscribe((e) => {
    const refused = refusedReview(o.store, e);
    if (refused !== null) { sayNoReview(refused.of, refused.id, refused.why); return; }
    if (e.type !== 'task.done') return;
    dispatch(e.taskId, () => { const row = rowOf(e.taskId); if (row?.state === 'done') routeDone(row); });
  });

  const stop = (): void => { if (stopped) return; stopped = true; feedback.abort(); unsubscribe(); stopFlights(); };
  return {
    recover,
    review: async (taskId) => {
      if (stopped) return err('the review loop is stopped'); const row = rowOf(taskId);
      if (row === null) return err(`no task #${taskId}`);
      const target = reviewTarget(rows(), row); const work = startWithChanges(o, target, (r) => started(r));
      fly([target.id], () => work.then(() => undefined));
      return work;
    },
    reviewMode: () => { const now = config().review; if (now !== seen) { seen = now; mode = asReviewMode(now) ?? mode; } return mode; }, reviewing, resumeFiled, filedStarting: starting,
    setReviewMode: async (next) => { if (stopped) return; mode = next; await o.save(next); },
    stop, drain: () => { stop(); return drain(); },
  };
};
