// **How much review a finished change gets at `medium`: measured, not guessed.** Past a trivial change the change
// itself says it: every line it moved, added and removed, tests and docs too. At most `SMALL_CHANGE_LINES`, one call on
// another model (or a fresh session of the writer's own where no other is set up: `review-state.ts quickReviewer`);
// more, a reviewer's session on the branch. Free, instant and the same every time: no model call before the review.
//
// Why the lines: in this repo's history the share of changes that shipped a real bug rises with the lines they moved —
// 0.9% at 15-50, 3.1% at 51-100, 7.7% at 101-250, 11.4% at 251-600, 29% past 600. A trivial change is not measured and
// not read: its size alone says it gets no review, and its row says so (`notReviewed`).
//
// The lines measure code. A task that made a file, or whose filing asked for a full review, is read by a reviewer's
// session whatever its lines (`depthOf`).
import type { EventBus } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { NO_CHANGES, type Unread } from '../core/words.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Arbiter } from './arbiter.js';
import { diffRead, reviewChanges, type DiffRead } from './branch-diff.js';
import { blockingIn, standingRow } from './severity.js';
import { findingsOf, reviewOnRecord, runningReview } from './findings.js'; import { reviewMissing } from './reviewed.js';
import { madeDepthSaid } from '../core/made.js';
import { madeOf } from '../memory/made-of.js';
import { filedEvent } from '../memory/task-filing.js';
import { diffBase } from './diff-base.js';
import { err, ok, type Result } from '../core/result.js';
import type { JobInput } from '../memory/short-jobs.js';
import { changedIn, type Changed } from '../core/changes.js';
import { resolvedOn } from '../workers/merge-preview.js';
import { readsResolution } from '../memory/work-origin.js';
import { parseSpec } from './spec.js';
import { ANSWER_ENDS, failedAnswer } from './worker-answer.js';
import { goalStarts, notResumed, queuedAgain, shutFor, unrun } from './goal-waits.js';
import { filedFrom, fixesIn } from './fix-line.js';
import { fixOpen } from './merge-wait.js';
import { taskRows } from '../memory/store.js';
import { asMode } from '../core/intent.js';
import { git } from './results.js';
import { taskStopReason } from './task-stop.js';
import type { StartTask } from '../tools/types.js';
import type { Flight } from './review-flight.js';

type Depth = Awaited<ReturnType<Arbiter['depth']>>;

type WorkDeps = { readonly store: Store; readonly repo: string; readonly bus: EventBus };
const usableRef = (ref: string): boolean => ref !== '' && !ref.startsWith('-') && !ref.includes('..') && !/\s/u.test(ref);
const savedRange = (row: TaskRow, input: JobInput | undefined): Result<Parameters<typeof reviewChanges>[3], string> => {
  if (input === undefined) return ok(undefined);
  const at = { base: input.base ?? row.base ?? '', head: input.head ?? '' };
  return usableRef(at.base) && usableRef(at.head) ? ok(at) : err('the saved review has no immutable diff range');
};
/** Every review first reads actual paths. Recovery reads its saved range, however the branch moved since. */
export const reviewWork = async (d: WorkDeps, row: TaskRow, input?: JobInput): Promise<Result<boolean, string>> => {
  const at = savedRange(row, input);
  if (!at.ok) return at;
  const changed = await reviewChanges(d.store, d.repo, row.id, at.value);
  if (!changed.ok) return changed;
  if (changed.value.length > 0) return ok(true);
  const written = d.store.updateTask(row.id, { lastAction: NO_CHANGES });
  if (!written.ok) return err(written.error.message);
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: NO_CHANGES });
  return ok(false);
};

/** A read since the reviewed commit is no call's while a must-fix of that review stands on a file it does not show: the
 *  call is handed the diff and the files it touches, and a must-fix it does not say again is cleared (`findings.ts`) —
 *  unread, where its file was never before it (a must-fix in `a.ts` and one in `b.ts`, a fix that touched `a.ts`). A
 *  read that shows nothing shows none of them. A session, with the files themselves, verifies it instead. `previous`:
 *  that review, where the read is since it. */
export const shownSince = (read: Result<DiffRead, string>, previous: { readonly findings: readonly Finding[] } | undefined): Result<DiffRead, string> => {
  if (!read.ok) return read;
  const standing = blockingIn(previous?.findings ?? []);
  if (standing.length > 0 && read.value.files.length === 0 && read.value.shown === 0) return err('no change is shown since the commit its must-fixes were found on');
  const unshown = standing.find((f) => !read.value.files.some((changed) => changed.file === f.path));
  return unshown === undefined ? read : err(unshown.path === '' ? 'a must-fix stands on the whole change' : `a must-fix stands on ${unshown.path}, which nothing changed since the commit it was found on`);
};

/** What a finished leg that left its reviewed commit as it was says of the must-fix still on it. */
const UNCHANGED_SINCE = 'nothing changed since its review';

/** **A must-fix a finished leg left as it was still stands, and its row says so**. A must-fix goes back into the task's
 *  session, and its worker can answer that there is no code change, with nothing committed. The leg's done clears the
 *  row's word (`task-completion.ts`) and a review with nothing new to read reads nothing (`shownSince`), so the board
 *  would say done while `/merge` asks about the must-fix. A worker's word is a claim, never a settlement: what the
 *  review found stands, said on the row as its verdict said it, a hold the chat hears with the done — until the
 *  user overrules it (`/dismiss`, the merge's card) or a review of new work clears it. A room's must-fix is its
 *  driver's; one being read waits for it. One a fix still on its way took is that fix's, as the verdict that filed it
 *  said (`fixTaskId`): a `/tell` leg of the task beside it never says "no fix task" over the fix's work. A failed or
 *  dropped fix took nothing away. */
export const standsUnchanged = (d: WorkDeps, row: TaskRow): void => {
  const all = taskRows(d.store);
  const blocking = blockingIn(findingsOf(d.store, row.id)).length;
  const fixTaskId = fixesIn(all, row.id).find(fixOpen)?.id ?? '';
  const { lastAction } = standingRow({ taskId: row.id, blocking, blockers: blocking, fixTaskId, room: row.room !== '', why: UNCHANGED_SINCE });
  if (lastAction === undefined || runningReview(all, row.id) !== undefined) return;
  d.store.updateTask(row.id, { lastAction });
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'no-take', detail: lastAction });
};

/** Why work that has landed gets no review of its own: the merge took the branch one would be cut from. Null where it has not. */
export const landedAlready = (store: Pick<Store, 'task'>, id: string): Result<never, string> | null =>
  taskIn(store, id)?.state === 'merged' ? err(`task #${id} is merged already, so no review of it was started — /report ${id} has the details`) : null;

/** The explicit and legacy review doors keep the same preflight as automatic completion. */
export const startWithChanges = async (d: WorkDeps, row: TaskRow, start: (row: TaskRow) => Promise<Result<string, string>>): Promise<Result<string, string>> => {
  if (row.branch === null || row.branch === '') return err(`task #${row.id} has no branch to review`);
  const landed = landedAlready(d.store, row.id);
  if (landed !== null) return landed;
  const work = await reviewWork(d, row);
  if (!work.ok) return err(`cannot read the diff: ${work.error}`);
  if (!work.value) return ok(NO_CHANGES);
  const filed = await start(row);
  return filed.ok ? ok(`task #${filed.value} reviews #${row.id}`) : filed;
};

/** A kept reviewer can reach the worker queue before its recovery caller has checked the saved diff. */
export const startFiledReview = async (d: WorkDeps, row: TaskRow, start: () => unknown): Promise<void> => {
  const id = row.targetId ?? row.reviewOf;
  // Detached evidence, goal answers and re-checks keep their original evidence contracts.
  if (row.mode !== 'review' || id === null || row.operation === 'answer' || row.operation === 'recheck') { await start(); return; }
  const target = taskIn(d.store, id);
  if (target === undefined) { failedAnswer(d, row.id, `no reviewed task #${id}`); return; }
  const work = await reviewWork(d, target, row.inputState);
  if (!work.ok) { failedAnswer(d, row.id, `cannot read the diff: ${work.error}`); return; }
  if (work.value) { await start(); return; }
  await endNothingToReview(d, row, target);
};
/** Nothing to review ends the row, marked so the loop does not read it as a failed review (`refusedReview`), and the
 *  reviewed task ends as the live road ends it (`review.ts judged`): with a reason only where git gives one, a hold in its
 *  words, never asked again from here. That word comes first: the row's end can settle its goal, whose take reads it. */
const endNothingToReview = async (d: WorkDeps, row: TaskRow, target: TaskRow): Promise<void> => {
  const why = await unreadOn(d, target);
  const written = d.store.updateTask(row.id, { lastAction: NO_CHANGES });
  if (!written.ok) { failedAnswer(d, row.id, written.error.message); return; }
  const state = taskIn(d.store, row.id)?.state;
  if (typeof why === 'string' && ANSWER_ENDS.some((s) => s === state)) endUnreviewed(d.bus, target, why);
  if (why !== null && typeof why === 'object') { const detail = reviewMissing({ taskId: target.id, reviewTaskId: row.id, why: why.held }); d.store.updateTask(target.id, { lastAction: detail }); d.bus.emit({ type: 'task.alert', taskId: target.id, kind: 'declared', detail }); }
  failedAnswer(d, row.id, NO_CHANGES, { noChanges: true });
};

/** Where a filed review `/resume` starts again as it was filed would start from, or null for any other row. */
const filedStart = (d: WorkDeps, row: TaskRow | undefined): ReturnType<typeof filedFrom> | null => (row !== undefined && unrun(row) && !goalStarts(row) && shutFor(d.store, row.goalId) === null ? filedFrom(taskRows(d.store), row) : null);
/** Why a filed review's `/resume` is refused now, asked before the resume keeps anything: its start is under way with
 *  nothing against it. A pause or stop put on it meanwhile would refuse that start; the resume lifts it instead. */
export const filedStarting = (d: WorkDeps, taskId: string, flight: Pick<Flight, 'reviewing'>): string | null => {
  const row = taskIn(d.store, taskId);
  return row?.state === 'queued' && filedStart(d, row) !== null && flight.reviewing(taskId) && taskStopReason(d.store, taskId) === '' ? `task #${taskId} is already starting as it was filed` : null;
};
/** Restart and /resume keep the filed row and starting branch, with one preflight in flight per row. */
export const resumeFiledReview = (d: WorkDeps & { readonly start: StartTask }, taskId: string, flight: Pick<Flight, 'fly' | 'reviewing'>, cleared?: number): Result<string, string> | null => {
  const row = taskIn(d.store, taskId), from = filedStart(d, row);
  if (row === undefined || from === null) return null;
  // Queued again first: a `/pause` put on it sets no stop for the resume to clear, and a paused row refuses its start.
  const queued = queuedAgain(d, taskId, cleared);
  if (!queued.ok) return err(notResumed(taskId, queued.error));
  // Past `filedStarting`, the start under way runs on the row as the resume left it: it reads its stop when it runs.
  if (flight.reviewing(taskId)) return ok(`task #${taskId} is already starting as it was filed`);
  flight.fly([row.id, row.reviewOf ?? row.id], () => startFiledReview(d, row, () => { d.start(taskId, row.brief, asMode(row.mode), from); }));
  return ok(`task #${taskId} is checking changes before restarting from ${from.from}, as it was filed`);
};

/** The most lines a change may move and still get the quick read: past 250 the research's escape rate is 11-29%. */
export const SMALL_CHANGE_LINES = 250;

/** Every line a change moved, added and removed: its tests and docs are read too. */
export const changedLines = (files: readonly Changed[]): number => files.reduce((n, f) => n + f.added + f.removed, 0);

/** A change small enough for the quick read. */
const small = (lines: number): boolean => lines <= SMALL_CHANGE_LINES;

/** What the row says the measure bought: how many lines, and which review — never a call with no model to make it
 *  (task row 107: the dry run promised "one call on another model", then said it could not make one). */
const sizeSaid = (lines: number, o: { readonly quick: boolean; readonly own: boolean; readonly fix: boolean }): string => {
  const moved = `${String(lines)} lines changed${o.fix ? ' since its review' : ''}`;
  if (!small(lines)) return `review: full · ${moved}, a big change — a reviewer reads the branch`;
  if (!o.quick) return `review: ${moved} — a reviewer reads the branch`;
  return `review: quick · ${moved}, a small change — one call ${o.own ? 'in a fresh session of the writer’s model' : 'on another model'}`;
};

/** **Why a finished change got no review, said plainly wherever that ending is shown** — its row, the hand-back line
 *  (`disposition.ts`), a room's ready card (`room-verdict.ts`). A trivial task is read by nothing: its size alone
 *  decides (`arbiter.ts defaultDepth`), and "the judge read this change as its own review" said a read had happened.
 *  Past trivial, only the judge's call on a change whose diff could not be read ends here, and it was shown the task
 *  line and the report, never the diff. */
export const notReviewed = (brief: string): string =>
  parseSpec(brief)?.size === 'trivial'
    ? 'not reviewed: the task was sized as trivial, and a trivial change gets no review'
    : 'not reviewed: the judge saw the task line and the report, not the diff, and asked for no review';

/** **What a branch no review found a change on holds over the branch it lands on**, read where the verifier reads it
 *  (`diff-base.ts`). A review reads from the row's own base, so the rest of a task handed on near its cap that added
 *  nothing, or a room carrying on another's branch, reads empty over work that still lands: null, and nothing is said of
 *  it. Null too where git cannot tell. A repair's read is its resolutions alone (`emptyOn`). */
export const unreadOn = async (d: Pick<WorkDeps, 'repo'>, row: TaskRow): Promise<Unread | { readonly held: string } | null> => {
  const [head, base] = [row.branch ?? '', row.base ?? ''];
  const fork = await diffBase({ cwd: d.repo, head, landsOn: row.landsOn ?? '', rowBase: base, leaseBase: base });
  const trees = fork.ok ? await git(d.repo, ['rev-parse', `${fork.value}^{tree}`, `${head}^{tree}`]) : fork;
  if (!fork.ok || !trees.ok) return null;
  const [was, now] = trees.value.trim().split('\n');
  return was === now ? 'unchanged' : emptyOn(d, row, `${fork.value}..${head}`);
};
/** Why a read showed none: files no review reads alone, or for a repair what its merges met (`merge-preview.ts resolvedOn`). */
const emptyOn = async (d: Pick<WorkDeps, 'repo'>, row: TaskRow, range: string): Promise<Unread | { readonly held: string } | null> => {
  const met = readsResolution(row) ? await resolvedOn(d.repo, `${row.base ?? ''}..${row.branch ?? ''}`) : 'unmerged';
  if (met !== 'unmerged') return met === null || typeof met === 'string' ? met : { held: `not reviewed: its merge committed the conflict in ${met.kept.join(', ')} as git wrote it, so there is no resolution to read` };
  const changed = await changedIn(git, d.repo, range);
  return changed.ok && changed.value.length === 0 ? 'quiet' : null;
};

/** **With nobody to ask, a review that gave no answer is filed again once**; with none again, the work ends unread, which
 *  full-auto takes with that note (`disposition.ts nobodyRead`). Each finish has its own second ask, by the commit it finished on; the same review's two endings count once. */
export const readsAgain = (d: { readonly finished: (id: string) => string; readonly unattended: (() => boolean) | undefined; readonly rowOf: (id: string) => TaskRow | null; readonly start: (row: TaskRow) => unknown; readonly unread: (row: TaskRow) => void }): ((id: string, reviewTaskId: string) => void) => {
  const first = new Map<string, string>();
  return (id, reviewTaskId) => {
    const row = d.rowOf(id), at = `${id} ${d.finished(id)}`, was = first.get(at);
    if (d.unattended?.() === true && row?.state === 'done' && (was !== reviewTaskId || was === '')) { if (was === undefined) { first.set(at, reviewTaskId); d.start(row); } else d.unread(row); }
  };
};
/** A finished task nothing will read (`review.ts unreviewed`): a waived review is said on the row, with the command that reads
 *  it anyway. A task with nothing on a branch closes nothing. */
export const endUnreviewed = (bus: EventBus, row: TaskRow, why: Unread): void => {
  if (why === 'waived') bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `review: none · ${notReviewed(row.brief)} — /review ${row.id} reads it anyway` });
  if (row.branch !== null && row.branch !== '') bus.emit({ type: 'task.unreviewed', taskId: row.id, why });
};

type DepthDeps = { readonly store: Store; readonly repo: string; readonly bus: EventBus; readonly judge: Arbiter; /** A model to make one call: none (the dry run), and a small change is a session's too, and its row says so. */ readonly callable: boolean; /** That call is the writer's own model in a fresh session, no other being set up (`review-state.ts quickReviewer`): its row says so. */ readonly own?: boolean; /** A review of it is on record and is not of this commit: read, whatever its size. */ readonly owed?: boolean; /** The verdict before this review and the commit it read (`review.ts at`): what moved since is what this review reads, so that is what is measured — where it shows every must-fix that verdict left (`shownSince`). */ readonly previous?: { readonly tip: string; readonly findings: readonly Finding[] } | undefined };

/** What this review reads, measured: the fix alone where a verdict already read the rest (`since`), else the change. */
const measuredRead = async (d: DepthDeps, row: TaskRow): Promise<{ readonly read: Awaited<ReturnType<typeof diffRead>>; readonly fix: boolean }> => {
  const fix = d.previous === undefined ? undefined : shownSince(await diffRead(d.store, d.repo, row.id, { read: 'review', since: d.previous.tip }), d.previous);
  return fix?.ok === true ? { read: fix, fix: true } : { read: await diffRead(d.store, d.repo, row.id, 'review'), fix: false };
};
/** One call reads a small change — and, after a verdict, only the change since it that shows every must-fix's file
 *  (`shownSince`): where that read cannot be the call's, a session reads the branch, however small the whole change is. */
const quickRead = (d: DepthDeps, read: { readonly lines: number; readonly fix: boolean }): boolean => small(read.lines) && d.callable && (read.fix || d.previous === undefined);

/** A change that made no file: its measured lines past a trivial change; the judge's call for a trivial one, or for a
 *  change whose diff cannot be read, and never where a read of it is owed. **After a fix, the fix is what is measured**:
 *  a second full session for a fix of a few lines cost as much as the first. Its review is asked about what moved
 *  since the commit its verdict read (`review.ts oneCall`), with that
 *  verdict's findings beside it, so those lines say how much there is to read. */
const measuredDepth = async (d: DepthDeps, row: TaskRow): Promise<Depth> => {
  const size = parseSpec(row.brief)?.size ?? 'large';
  const measured = size === 'trivial' && d.owed !== true ? null : await measuredRead(d, row);
  if (measured?.read.ok === true) {
    const lines = changedLines(measured.read.value.files);
    const quick = quickRead(d, { lines, fix: measured.fix });
    d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: sizeSaid(lines, { quick, own: d.own === true, fix: measured.fix }) });
    return quick ? 'one-call' : 'session';
  }
  if (d.owed === true) return 'session';
  // `none` is said by the caller, which reaches that ending by a second road too (`review.ts unreviewed`).
  return d.judge.depth({ size });
};

/** The person asked for this work to be reviewed in depth when it was filed (`delegate` `review`): a session reads it. */
const askedFull = (store: Store, taskId: string): boolean => filedEvent(store, taskId)?.review === 'full';
const ASKED_FULL = 'review: full · you asked for a full review — a reviewer’s session reads the branch';

/** **How much review this finished change gets, said on its row.** A task that made a file (a film, a deck, a PDF) or
 *  whose filing asked for a full review is read by a reviewer's session, whatever its lines and size: the lines say how
 *  likely code is to hide a bug, not whether what it made is what was asked (`kept-shown.ts`). Else it is measured. */
export const depthOf = async (d: DepthDeps, row: TaskRow): Promise<Depth> => {
  const made = madeDepthSaid(madeOf(d.store, row.id)) || (askedFull(d.store, row.id) ? ASKED_FULL : '');
  if (made === '') return measuredDepth(d, row);
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: made });
  return 'session';
};

/** **A trivial change gets no review, unless it made a file or you asked for a full one** (`review.ts bySize`): no
 *  judge is asked there, so its size alone decides. A review on record is owed a read; the other two are a session's. */
export const waivedTrivial = (store: Store, row: TaskRow): boolean =>
  parseSpec(row.brief)?.size === 'trivial' && reviewOnRecord(store, row.id) === null && madeOf(store, row.id).files.length === 0 && !askedFull(store, row.id);
