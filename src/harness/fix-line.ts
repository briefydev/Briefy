// **What a fix is asked** (M16 16.2a): exactly the blockers a review — or a fix's re-check — found, on the branch they
// were found on, with every constraint the task was given. Its own file so the review loop stays one read.
import { REVIEW } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { DEFAULT_DONE, asMode, briefLine, parseBriefLine, type Intent } from '../core/intent.js';
import { guarded } from '../core/guard.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { identityOf } from '../workers/adapter.js';
import { splitSpec } from './spec.js';
import { blockingIn, hostOnly } from './severity.js';
import { tellSession, type SessionTeller } from './tell-card.js';
import { feedbackOwed, REVIEW_FEEDBACK } from './kept-session.js';
import { rootOf } from '../core/fixes.js';
export { REVIEW_FEEDBACK } from './kept-session.js';

type Finding = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string };

export type ReviewFeedback = { readonly store: Store; readonly bus: EventBus; readonly runner?: SessionTeller };
type SessionFix = { readonly blockers: readonly Finding[]; readonly settled: 'no' | undefined; readonly signal: AbortSignal };

/** **A correction goes back into the session that wrote the work** (decision 22, 2026-11-16): each fix task was a fresh
 *  worker and tester reading their way back in — 0.72M of a 3.87M bench pair, beside 0.26M for their testers. Why this
 *  task's own saved session cannot take the findings, or null where it can: a finished task no fix task has taken over,
 *  whose session the runner can still reopen (`reopen.ts reopensNow`). The verdict and the owner's extra round both
 *  read it, so they choose the same way. */
const sessionRefusal = (o: ReviewFeedback, of: TaskRow): string | null => {
  const root = taskIn(o.store, of.id) ?? of;
  if (o.runner?.reopens === undefined) return 'no session resume control';
  if (root.state !== 'done') return `task #${root.id} is ${root.state}`;
  if (fixesIn(taskRows(o.store), root.id).length > 0) return 'a fix task already carries this work';
  return o.runner.reopens(root.id);
};
const sessionFixable = (o: ReviewFeedback, root: TaskRow, at: Pick<SessionFix, 'blockers' | 'settled'>): boolean =>
  at.settled !== 'no' && at.blockers.length > 0 && root.room === '' && sessionRefusal(o, root) === null;
/** **Whether a verdict's must-fix go back into the writer's own session**, asked once by the verdict (`review.ts`) and
 *  carried on `task.reviewed` as `inSession`: the standing line, the review row and the news read that field, never a
 *  refusal's words (the sixth walk, 2026-11-29: "1 must-fix standing, no fix task — feedback goes back into its own
 *  session", then "review feedback pending … continuing in its saved session", and the row's "yours to fix"). */
export const backInSession = (o: ReviewFeedback, reviewed: TaskRow, at: Pick<SessionFix, 'blockers' | 'settled'> & { /** The owner decides the next round first. */ readonly waiting: boolean }): { readonly inSession?: true } =>
  !at.waiting && sessionFixable(o, fixedIn(o.store, reviewed) ?? reviewed, { ...at, blockers: fixableIn(at.blockers) }) ? { inSession: true } : {};
/** The checkout kept for the session goes back once the review has spoken and the session takes nothing
 *  (`reclaim.ts awaitsFeedback`). */
const release = async (o: ReviewFeedback, root: TaskRow): Promise<void> => { await o.runner?.giveBack?.(root.id); };

/** Findings remain on their existing review until a fresh review clears them. Failures stay visible on that row. Every
 *  blocking finding goes, as a fix task is given every one; where the session takes none, its kept checkout goes back. */
export const fixInSession = async (o: ReviewFeedback, row: TaskRow, at: SessionFix): Promise<Result<void, string>> => {
  const blockers = fixableIn(at.blockers);
  const root = fixedIn(o.store, row) ?? row;
  if (!sessionFixable(o, root, { ...at, blockers })) {
    await release(o, root);
    return err('no saved-session feedback is eligible');
  }
  const pending = `${REVIEW_FEEDBACK} pending for task #${root.id} — continuing in its saved session`;
  o.store.updateTask(root.id, { lastAction: pending });
  o.bus.emit({ type: 'task.alert', taskId: root.id, kind: 'declared', detail: pending });
  const result = o.runner === undefined ? err('no session resume control') : await tellSession(o.runner, root.id, fixLineOf(root, blockers), at.signal);
  if (result.ok) return ok(undefined);
  const detail = at.signal.aborted
    ? `${REVIEW_FEEDBACK} stopped for task #${root.id} — not delivered`
    : `${REVIEW_FEEDBACK} could not continue task #${root.id}: ${result.error}`;
  o.store.updateTask(root.id, { lastAction: detail });
  o.bus.emit({ type: 'task.alert', taskId: root.id, kind: 'no-start', detail });
  return err(detail);
};

/** Only code findings can send a fix worker: a host-run note can never be settled by another jailed task. */
export const fixableIn = <F extends Finding>(findings: readonly F[]): readonly F[] => blockingIn(hostOnly(findings));

/** A claim or a path as a row can hold it — never a fix brief's: the worker sent to fix a blocker reads it whole (S41). */
export const clip = (text: string): string => (text.length <= REVIEW.claimChars ? text : `${text.slice(0, REVIEW.claimChars)}…`);

/** The two ways a fix task's line opens: after a review, and after a fix's own re-check. One spelling (R7): the line is
 *  built from them here, and `isFixLine` reads them back — the worker model's `auto` puts a fix round on opus by it. */
const AFTER_REVIEW = 'Fix what the review of task #';
const AFTER_FIX = 'Fix what still stands after fix #';

/** Is this a fix task's line — its brief, spec and all? `briefLine` puts the task first, so a fix's line starts with its opening. */
export const isFixLine = (line: string): boolean => line.startsWith(AFTER_REVIEW) || line.startsWith(AFTER_FIX);

/** What the fix worker is asked: exactly the blockers, on the branch they were found on — and every constraint
 *  the original task was given. A fix task is a *rewrite* of an ask, and it used to subtract: the developer's
 *  typed "do not touch the fixtures" reached the worker, the reviewer and no further, so the model sent to fix
 *  the blockers was the one model in the chain that had never been told (M16 16.2a). `guarded` puts back
 *  whatever a rewrite drops, and the brief is rendered from the intent so every load-bearing line lands on a row
 *  `parseBriefLine` can read back (A12/A4). */
export const fixLineOf = (reviewed: Pick<TaskRow, 'id' | 'brief'>, blockers: readonly Finding[], before?: Pick<TaskRow, 'id'>): string => {
  const { line, spec } = splitSpec(reviewed.brief);
  const asked = parseBriefLine(line);
  // A second round says why it is one: the first fix moved where the defect shows, and its re-check proved it.
  const opening = before === undefined ? `${AFTER_REVIEW}${reviewed.id} found.` : `${AFTER_FIX}${before.id} of task #${reviewed.id}: its re-check proved these on the fix's own commit — fix the defect itself, not where it shows.`;
  // Every blocker, every word (S41): #199's first blocker reached its worker cut at `ver…`, and the rest of it was
  // nowhere the worker could read. The task segment is never dropped from a brief, so what is written here arrives.
  const framed: Intent = {
    task: [`${opening} Blockers:`, ...fixableIn(blockers).map((f) => `- ${f.path}:${String(f.line)} ${f.claim}`)].join('\n'),
    constraints: ['change only what these findings require'],
    // The 17-job matrix, 2026-11-30: "existing tests still pass", added here, was no outcome the person asked for; a test
    // that failed before the work contradicted their "plain output unchanged", and the worker stopped on a card. The
    // findings and the person's own outcomes say what the fix must do.
    doneWhen: ['the change is committed on the task branch'],
    mode: 'implement',
  };
  // Only what the developer typed is worth protecting: a done-when that is merely the mode's default is not a
  // clause anyone wrote, and restoring it duplicates what `framed` already says (R20 review).
  const typed = asked.doneWhen.length === DEFAULT_DONE.implement.length && asked.doneWhen.every((d, i) => d === DEFAULT_DONE.implement[i]) ? [] : asked.doneWhen;
  // The spec travels with the fix (M17 E1). A fix task is judged by the same verifier as the task it fixes, and
  // a fix filed without the spec would be a task whose acceptance list is the two generic defaults — the very
  // contract this item replaced. It is appended rather than rebuilt: the supervisor already paid for it once.
  const rewritten = briefLine(guarded({ ...asked, doneWhen: typed, mode: 'implement' }, framed).intent);
  return spec === '' ? rewritten : `${rewritten}\n${spec}`;
};

/** **The task a fix answers to**, or null for a row that is not a fix. A fix filed after a session review points
 *  at the review's row; one filed after a one-call review points at the reviewed task itself, there being no
 *  review row (fix 4). One owner, because `review.ts fixesOf`, the disposition's closing word (row 5) and the
 *  fix's branch name (`identity.ts`, S27) all have to agree about which task a fix belongs to. Here, not in
 *  `review.ts`, because the identity a task starts with is read beneath the review loop. */
export const fixesWhat = (rows: readonly TaskRow[], fix: TaskRow): TaskRow | null => answeredBy((id) => rows.find((r) => r.id === id), fix);

/** `fixesWhat`, each row it reads found by `of`: a listing's own map, or the store by its key. */
const answeredBy = (of: (id: string) => TaskRow | undefined, fix: TaskRow): TaskRow | null => rootOf(of, fix);

/** `fixesWhat` off the store, following only this chain by key, never listing the board (scale step 1). */
export const fixedIn = (store: Pick<Store, 'task'>, fix: TaskRow): TaskRow | null => answeredBy((id) => taskIn(store, id), fix);

/** The task a finished fix is owed a re-check by (`review.ts recheck`): not one with an open PR, whose watch pushes and
 *  answers its own fixes (`pr-fix.ts`). */
export const owedBy = (store: Pick<Store, 'task' | 'prOf'>, fix: TaskRow): TaskRow | null => {
  if (fix.state !== 'done') return null;
  const of = fixedIn(store, fix);
  const pr = of === null ? null : store.prOf(of.id);
  return pr?.ok === true && pr.value !== null && pr.value.state !== 'merged' ? null : of;
};

/** The findings that filed this round belong to its immediate subject, unwrapping a session review, not earlier fixes. */
export const fixSourceIn = (store: Pick<Store, 'task'>, fix: TaskRow, root: TaskRow): TaskRow => {
  const source = taskIn(store, fix.reviewOf ?? '') ?? root;
  return asMode(source.mode) === 'review' ? taskIn(store, source.reviewOf ?? '') ?? root : source;
};

/** Every fix filed against this task, oldest first: implement rows whose `reviewOf` points at one of its reviews — or
 *  at the task itself, where a one-call review's fix points (`fixesWhat`). The rows are found by a map of their ids,
 *  once: a lookup per row through the list was a pass of the board for every row (scale step 1). */
export const fixesIn = (rows: readonly TaskRow[], id: string): readonly TaskRow[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows.filter((r) => answeredBy((x) => byId.get(x), r)?.id === id);
};

/** Every fix in the chain this row is in, oldest first: the fixes of the task it fixes, or of the row itself. */
export const chainOf = (rows: readonly TaskRow[], row: TaskRow): readonly TaskRow[] => fixesIn(rows, (fixesWhat(rows, row) ?? row).id);

/** One chain's current subject, including an unfinished newest fix: never review an older branch behind it. */
export const reviewTarget = (rows: readonly TaskRow[], row: TaskRow): TaskRow => chainOf(rows, row).at(-1) ?? fixesWhat(rows, row) ?? row;

/** A current, finished fix's clear verdict can settle older reviews once Git confirms the tip. */
type ClearFix = TaskRow & { readonly branch: string; readonly review: NonNullable<TaskRow['review']> };
const clearFix = (row: TaskRow | undefined): row is ClearFix =>
  row !== undefined && (row.state === 'done' || row.state === 'merged') && (row.branch ?? '') !== '' && row.review?.state === 'reviewed' && row.review.blocking === 0 && row.review.upTo !== '';

/** Older review facts are history once the newest fix is clear; a merge also verifies its exact Git tip. */
export const clearedBy = (rows: readonly TaskRow[], row: TaskRow): ClearFix | undefined => {
  const newest = reviewTarget(rows, row);
  return newest.id !== row.id && clearFix(newest) ? newest : undefined;
};

/** A clear verdict settles its chain only at the exact tip it read, carried by this merge. */
export const clearNewestAt = async (newest: ClearFix, at: { readonly head: (branch: string) => Promise<Result<string, string>>; readonly lands: (branch: string) => Promise<boolean> }): Promise<boolean> => {
  const head = await at.head(newest.branch);
  return head.ok && head.value.trim() === newest.review.upTo && await at.lands(newest.branch);
};

/** The last of these fixes that landed: a next round is cut from its branch, so what it got right stays. */
/** Where a row's work is now: the commit it landed as once it was merged — landing takes its branch away (the bench's
 *  oracle found nothing to check out on three runs of 17 November) — else its branch. */
export const workOf = (row: Pick<TaskRow, 'branch' | 'landed'> | null | undefined): string | null =>
  row === undefined || row === null ? null : row.landed !== null && row.landed !== '' ? row.landed : row.branch;
export const landedOf = (fixes: readonly TaskRow[]): TaskRow | undefined => fixes.filter((f) => f.state === 'done' && f.branch !== null && f.branch !== '').at(-1);

/** A verdict may continue only the newest finished round, never replace a paused fix or replay an old review. */
const followsLatest = (fixes: readonly TaskRow[], of: TaskRow): boolean => {
  const last = fixes.at(-1);
  if (last === undefined) return true;
  const source = asMode(of.mode) === 'review' ? of.reviewOf : of.id;
  return landedOf([last]) !== undefined && source === last.id;
};

export type FixAttempt = { readonly fix: Result<string, string> | null; readonly why: string };
export const noFix = (why: string): FixAttempt => ({ fix: null, why });
export const feedbackAttempt = (v: { readonly settled?: 'no' | undefined; readonly allowed: boolean }, file: () => FixAttempt): FixAttempt => {
  if (v.settled === 'no') return noFix('the re-check could not settle the findings; no new fix round can use an unread verdict');
  return v.allowed ? file() : noFix('the owner decides whether another review round runs');
};
export const reviewedTip = (row: Pick<TaskRow, 'review'>): string | undefined => row.review?.state === 'reviewed' && row.review.upTo !== '' ? row.review.upTo : undefined;

/** A directly reviewed fix inherits the root's preceding verdict until it has a verdict of its own. */
export const reviewBefore = (store: Pick<Store, 'task'>, row: TaskRow): TaskRow => reviewedTip(row) === undefined ? fixedIn(store, row) ?? row : row;

const needsReview = (row: TaskRow, blockers: readonly Finding[]): boolean => row.room !== '' || blockers.length === 0 || blockers.some((f) => f.claim.startsWith('undoes decision '));

/** The decision spends one more leg through the same filing or saved-session path as the verdict — and so does a
 *  verdict's feedback the last daemon never delivered (`review-rounds.ts recover`): into the session where it still
 *  reopens, else one fix task, which clears the owed word so a later boot files none again. */
export const continueReviewFeedback = async (o: ReviewFeedback, row: TaskRow, at: { readonly signal: AbortSignal; readonly findings: readonly Finding[]; readonly file: (blockers: readonly Finding[]) => FixAttempt; readonly review: () => Result<string, string> }): Promise<Result<string, string>> => {
  if (at.signal.aborted || row.state !== 'done') return err('the work is still running or feedback was stopped; finish it before another round');
  const blockers = fixableIn(at.findings);
  if (needsReview(row, blockers)) return at.review();
  const root = fixedIn(o.store, row) ?? row;
  if (sessionFixable(o, root, { blockers, settled: undefined })) {
    const sent = await fixInSession(o, row, { blockers, settled: undefined, signal: at.signal });
    return sent.ok ? ok(row.id) : sent;
  }
  const attempt = at.file(blockers);
  if (attempt.fix?.ok !== true) return err(attempt.why);
  const id = attempt.fix.value;
  o.store.updateTask(row.id, { reviewFindings: JSON.stringify(at.findings.map((f) => blockers.includes(f) ? { ...f, fix: id } : f)), ...(feedbackOwed(row) ? { lastAction: '' } : {}) });
  await release(o, root);
  return ok(id);
};

/** Refusals retain their reason instead of collapsing into the same empty fix id. A finding the writer's own session
 *  takes is no fix task's (`fixInSession`, called with the same verdict). */
export const fixOwnerRefusal = (o: ReviewFeedback, root: TaskRow, blockers: readonly Finding[]): string | null => {
  if (root.room !== '') return 'the room owns these findings; its driver must address them';
  if (blockers.length > 0 && sessionRefusal(o, root) === null) return `${REVIEW_FEEDBACK} goes back into task #${root.id}'s own session`;
  if (blockers.length === 0) return 'no code findings are eligible for an automatic fix';
  if (root.branch === null || root.branch === '') return `root task #${root.id} has no branch`;
  return null;
};

export const fixChainRefusal = (earlier: readonly TaskRow[], of: TaskRow, at: { readonly additional?: boolean } = {}): string | null => {
  if (at.additional !== true && earlier.length >= REVIEW.fixRounds) return `stopped after ${String(REVIEW.fixRounds)} fix rounds; ${FIX_CAP}`;
  return followsLatest(earlier, of) ? null : behindNewest(earlier.at(-1));
};

/** Why no round follows this newest fix. One that has landed closes its chain — nothing of it is left to finish or
 *  review first (2026-11-26: a fix that went out in its task's PR is marked merged with it, `goal-tasks.ts`). */
const behindNewest = (newest: TaskRow | undefined): string =>
  newest?.state === 'merged'
    ? `newest fix #${newest.id} has already landed; another round is new work on landed code — file it as a task of its own`
    : `this review does not follow newest fix #${newest?.id ?? ''} (${newest?.state ?? 'unknown'}); finish and review that fix before another round`;

type Cap = { readonly row: { readonly lastAction?: string }; readonly announce: () => void };
const NO_CAP: Cap = { row: {}, announce: () => undefined };
/** The cap already closes the loop; disposition must keep that explanation instead of narrating a second ending. */
export const FIX_CAP = 'no fourth round';

type Unfiled = FixAttempt & { readonly taskId: string; readonly blockers: number; readonly blocking: number; readonly excluded: number; readonly inSession?: true };
/** Whether the must-fix the reviewer listed went somewhere: a fix task took them, or the writer's own session does —
 *  whose own line says so as it starts (`fixInSession`). */
const taken = (v: Unfiled): boolean => v.fix?.ok === true || v.inSession === true;
const unfiledReasons = (v: Unfiled): readonly string[] => [
  ...(v.blocking > 0 && !taken(v) ? [v.why] : []),
  ...(v.blocking > v.blockers + v.excluded ? [`${String(v.blocking - v.blockers - v.excluded)} host-only finding(s) require a host run; automatic fixes exclude them`] : []),
  ...(v.excluded > 0 ? [`${String(v.excluded)} decision finding(s) require the owner's new evidence; automatic fixes exclude them`] : []),
];
const unfiledLine = (v: Unfiled, cap: string | undefined): string | undefined => {
  const reasons = unfiledReasons(v);
  if (reasons.length === 0) return undefined;
  if (cap !== undefined) return v.blocking > v.blockers ? `${cap} · ${reasons.slice(1).join(' · ')}` : undefined;
  return `${String(taken(v) ? v.blocking - v.blockers : v.blocking)} must-fix standing, no fix task — ${reasons.join(' · ')} · /review ${v.taskId} reads them`.replace(/\s+/gu, ' ').trim();
};

/** Announce after task.reviewed: the live board applies the generic standing row to that event too.
 *  Preserve the cap's once-only announcement where it already explains every unfiled blocker. */
export const fixNotice = (o: { readonly bus: EventBus }, v: Unfiled, cap: Cap): Cap => {
  const detail = unfiledLine(v, cap.row.lastAction);
  if (detail === undefined) return NO_CAP;
  return { row: { lastAction: detail }, announce: () => { o.bus.emit({ type: 'task.alert', taskId: v.taskId, kind: v.fix !== null && !v.fix.ok ? 'no-start' : 'no-take', detail }); } };
};

const capWasSaid = (o: { readonly store: Store; readonly bus: EventBus }, id: string): boolean => {
  const alerts = o.store.events(id, Number.MAX_SAFE_INTEGER, ['task.alert']);
  if (!alerts.ok) {
    o.bus.emit({ type: 'task.alert', taskId: id, kind: 'no-start', detail: `fix-round limit notice could not be read — ${alerts.error.message}` });
    return false;
  }
  return alerts.value.some((e) => e.type === 'task.alert' && e.detail.includes(FIX_CAP));
};

/** The cap is kept with the findings and announced once through the existing row/alert paths. */
type FixVerdict = { readonly blockers: number; readonly fix: Result<string, string> | null; readonly settled: 'no' | undefined; readonly ownerWaiting?: boolean };
const capEligible = (v: FixVerdict): boolean => v.settled !== 'no' && v.blockers > 0 && v.fix === null && v.ownerWaiting !== true;
export const fixCap = (o: { readonly store: Store; readonly bus: EventBus }, reviewed: TaskRow, v: FixVerdict): Cap => {
  if (!capEligible(v)) return NO_CAP;
  const root = fixedIn(o.store, reviewed) ?? reviewed;
  const all = o.store.tasks();
  if (!all.ok) {
    o.bus.emit({ type: 'task.alert', taskId: reviewed.id, kind: 'no-start', detail: `fix rounds could not be counted — ${all.error.message}` });
    return NO_CAP;
  }
  const fixes = fixesIn(all.value, root.id);
  if (fixes.length < REVIEW.fixRounds || fixes.at(-1)?.state !== 'done') return NO_CAP;
  // The task took the last round (`recheck.ts`): its merge, or its goal's, lands that work with what stands, said here.
  const detail = `${String(v.blockers)} must-fix standing — stopped after ${String(REVIEW.fixRounds)} fix rounds; ${FIX_CAP} — /review ${reviewed.id} reads them · /merge ${reviewed.goalId ?? reviewed.id} lands the work with them`;
  const announced = capWasSaid(o, reviewed.id);
  return { row: { lastAction: detail }, announce: () => { if (!announced) o.bus.emit({ type: 'task.alert', taskId: reviewed.id, kind: 'no-take', detail }); } };
};

/** A successful re-check's fact belongs to its tip too. Store onRow emits task.row without a second disposition. */
export const keepRecheck = (store: Pick<Store, 'task' | 'updateTask'>, reviewed: TaskRow, of: TaskRow, settled: 'no' | undefined): void => {
  if (reviewed.id === of.id || asMode(of.mode) !== 'implement' || settled === 'no') return;
  const kept = taskIn(store, reviewed.id);
  if (kept?.review === undefined) return;
  store.updateTask(of.id, { reviewFindings: kept.reviewFindings, review: kept.review });
};

type StartsAt = { readonly from: string; readonly against?: string };

/** A review runs on the reviewed branch, against the identity that wrote it — model and all (A11): the reviewer role
 *  picks the same family's other model, and crosses to another vendor only by choice (16.5). */
export const reviewAt = (reviewed: TaskRow, from: string): StartsAt => ({ from, ...(reviewed.adapter === null ? {} : { against: identityOf(reviewed.adapter, reviewed.model) }) });

/** Where a filed review or fix starts, read again off the rows as `review.ts` chose it when it filed the row, so one
 *  resumed before it ever ran starts as it was filed (S262): a review from the reviewed branch against its author, a fix
 *  from the last landed fix's branch, else the reviewed one — the row itself never ran, so it is no landed fix. Null
 *  where the reviewed row, or its branch, is gone. */
export const filedFrom = (rows: readonly TaskRow[], row: TaskRow): StartsAt | null => {
  const review = asMode(row.mode) === 'review';
  const reviewed = review ? rows.find((r) => r.id === row.reviewOf) : fixesWhat(rows, row);
  const from = reviewed?.branch ?? '';
  if (reviewed === undefined || reviewed === null || from === '') return null;
  return review ? reviewAt(reviewed, from) : { from: landedOf(fixesIn(rows, reviewed.id))?.branch ?? from };
};

/** `filedFrom` of a review loop's row that never cut a branch of its own (#1483), the rows read only then. One that cut
 *  one ran as it was filed, and resumes on its recorded CLI and model (the #1500 review). Null for work you asked for. */
export const unstartedFiled = (rows: () => readonly TaskRow[], row: TaskRow): StartsAt | null => (row.reviewOf === null || (row.branch ?? '') !== '' ? null : filedFrom(rows(), row));
