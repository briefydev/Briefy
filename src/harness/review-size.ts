// **How much review a finished change gets at `medium`: measured, not guessed** (task row 60). The judge used to read
// the task line, the size it was filed at and the paths its report named, and say `none`, `one-call` or `session`.
// Past a trivial change the change itself says it now: the code lines it moved — added and removed, test files and the
// lock file not counted, as the research counted them. At most `SMALL_CHANGE_LINES`, one call on another model (or in a
// fresh session of the writer's own, where no other is set up: `clean-review.ts quickReviewer`);
// more, a reviewer's session on the branch. Free, instant and the same every time: no model call before the review.
//
// Why the lines (row 60's research — this repo's history, two blind judges, kappa 0.74): the share of changes that
// shipped a real bug rises with the lines they moved — 0.9% at 15-50, 3.1% at 51-100, 7.7% at 101-250, 11.4% at
// 251-600, 29% past 600. A trivial change is not measured and not read: its size alone says it gets no review, and its
// row says so in those words (`notReviewed`) — in the owner's own store every review waived was a trivial change's (4 of 4).
//
// The lines measure code. A task that made a file — a film, a deck, a workbook, a PDF — is read by a reviewer's session
// whatever its lines and its size, which opens what it made and checks it against what was asked (`depthOf`).
import type { EventBus } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { parseBriefLine } from '../core/intent.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Arbiter } from './arbiter.js';
import { diffRead, reviewChanges, type DiffRead } from './branch-diff.js';
import { blockingIn, standingRow } from './severity.js';
import { findingsOf, reviewOnRecord, runningReview } from './findings.js';
import { madeDepthSaid } from '../core/made.js';
import { madeOf } from './made-of.js';
import { diffBase } from './diff-base.js';
import { err, ok, type Result } from '../core/result.js';
import type { JobInput } from '../memory/short-jobs.js';
import { changedIn, type Changed } from './changes.js';
import { isTestFile } from './hollow.js';
import { parseSpec, splitSpec } from './spec.js';
import { failedAnswer } from './worker-answer.js';
import { goalStarts, neverRan, queuedAgain, shutFor } from './goal-waits.js';
import { filedFrom, fixesIn } from './fix-line.js';
import { fixOpen } from './merge-wait.js';
import { taskRows } from '../memory/store.js';
import { asMode } from '../core/intent.js';
import { git } from './results.js';
import type { StartTask } from '../tools/types.js';
import type { Flight } from './review-flight.js';

type Depth = Awaited<ReturnType<Arbiter['depth']>>;

type WorkDeps = { readonly store: Store; readonly repo: string; readonly bus: EventBus };
const NO_CHANGES = 'review: none · no changes to review';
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
  return unshown === undefined ? read : err(`a must-fix stands on ${unshown.path}, which nothing changed since the commit it was found on`);
};

/** What a finished leg that left its reviewed commit as it was says of the must-fix still on it. */
const UNCHANGED_SINCE = 'nothing changed since its review';

/** **A must-fix a finished leg left as it was still stands, and its row says so** (the fifth walk, 2026-11-29). A review's
 *  own check failed on #7, its must-fix went back into the task's session (decision 22), and the worker answered "No code
 *  change: the review's proof fails on its own usage step" with nothing committed. The leg's done cleared the row's word
 *  (`task-completion.ts`), a review with nothing new to read reads nothing (`shownSince`), and the board said done while
 *  `/merge` asked about the must-fix. A worker's word is a claim, never a settlement: what the review found stands, said on
 *  the row as its verdict said it (S137), a hold the chat hears with the done — until the owner overrules it (`/dismiss`,
 *  the merge's card) or a review of new work clears it. A room's must-fix is its driver's; one being read waits for it.
 *  One a fix still on its way took is that fix's, as the verdict that filed it said (`fixTaskId`): a `/tell` leg of the
 *  task beside it never says "no fix task" over the fix's work. A failed or dropped fix took nothing away. */
export const standsUnchanged = (d: WorkDeps, row: TaskRow): void => {
  const all = taskRows(d.store);
  const blocking = blockingIn(findingsOf(d.store, row.id)).length;
  const fixTaskId = fixesIn(all, row.id).find(fixOpen)?.id ?? '';
  const { lastAction } = standingRow({ taskId: row.id, blocking, blockers: blocking, fixTaskId, room: row.room !== '', why: UNCHANGED_SINCE });
  if (lastAction === undefined || runningReview(all, row.id) !== undefined) return;
  d.store.updateTask(row.id, { lastAction });
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'no-take', detail: lastAction });
};

/** The explicit and legacy review doors keep the same preflight as automatic completion. */
export const startWithChanges = async (d: WorkDeps, row: TaskRow, start: (row: TaskRow) => Result<string, string>): Promise<Result<string, string>> => {
  if (row.branch === null || row.branch === '') return err(`task #${row.id} has no branch to review`);
  const work = await reviewWork(d, row);
  if (!work.ok) return err(`cannot read the diff: ${work.error}`);
  if (!work.value) return ok(NO_CHANGES);
  const filed = start(row);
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
  const written = d.store.updateTask(row.id, { lastAction: NO_CHANGES });
  if (!written.ok) { failedAnswer(d, row.id, written.error.message); return; }
  failedAnswer(d, row.id, NO_CHANGES);
};

const awaitingWorker = (row: TaskRow): boolean => neverRan(row) || (row.state === 'queued' && row.workerId === null && (row.branch ?? '') === '');
/** Restart and /resume keep the filed row and starting branch, with one preflight in flight per row. */
export const resumeFiledReview = (d: WorkDeps & { readonly start: StartTask }, taskId: string, flight: Pick<Flight, 'fly' | 'reviewing'>): string | null => {
  const row = taskIn(d.store, taskId);
  const from = row !== undefined && awaitingWorker(row) && !goalStarts(row) && shutFor(d.store, row.goalId) === null ? filedFrom(taskRows(d.store), row) : null;
  if (row === undefined || from === null) return null;
  if (flight.reviewing(taskId)) return `task #${taskId} is already starting as it was filed`;
  queuedAgain(d, taskId);
  flight.fly([row.id, row.reviewOf ?? row.id], () => startFiledReview(d, row, () => { d.start(taskId, row.brief, asMode(row.mode), from); }));
  return `task #${taskId} is checking changes before restarting from ${from.from}, as it was filed`;
};

/** The most code lines a change may move and still get the quick read: past 250 the research's escape rate is 11-29%. */
export const SMALL_CHANGE_LINES = 250;

/** The code lines a change moved: added and removed, test files left out — the measure the risk was read in. */
export const codeLines = (files: readonly Changed[]): number => files.filter((f) => !isTestFile(f.file)).reduce((n, f) => n + f.added + f.removed, 0);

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

/** Why a finished task got no review: waived, the dial off, or nothing in it to read — `unchanged`, its branch holds its
 *  landing fork's files, so there is nothing to land either; `quiet`, only files no review reads, a lock file's alone. */
export type Unread = 'waived' | 'off' | 'unchanged' | 'quiet' | 'kind' | 'unread';
/** A change with nothing a review reads, as its ending says it. */
export const NOTHING_TO_READ: Readonly<Record<Exclude<Unread, 'waived' | 'off'>, string>> = {
  unchanged: 'nothing read this: its branch changes no file',
  quiet: 'nothing read this: its branch changes no file a review reads',
  kind: 'nothing read this: no review reads work of its kind',
  unread: 'review could not be read: it read nothing, and once more when asked again',
};

/** **What a branch no review found a change on holds over the branch it lands on**, read where the verifier reads it
 *  (`diff-base.ts`). A review reads from the row's own base, so the rest of a task handed on near its cap that added
 *  nothing, or a room carrying on another's branch, reads empty over work that still lands: null, and nothing is said of
 *  it. Null too where git cannot tell. */
export const unreadOn = async (d: Pick<WorkDeps, 'repo'>, row: TaskRow): Promise<keyof typeof NOTHING_TO_READ | null> => {
  const [head, base] = [row.branch ?? '', row.base ?? ''];
  const fork = await diffBase({ cwd: d.repo, head, landsOn: row.landsOn ?? '', rowBase: base, leaseBase: base });
  const trees = fork.ok ? await git(d.repo, ['rev-parse', `${fork.value}^{tree}`, `${head}^{tree}`]) : fork;
  if (!fork.ok || !trees.ok) return null;
  const [was, now] = trees.value.trim().split('\n');
  if (was === now) return 'unchanged';
  const changed = await changedIn(git, d.repo, `${fork.value}..${head}`);
  return changed.ok && changed.value.length === 0 ? 'quiet' : null;
};

/** A finished task nothing will read (`review.ts unreviewed`). A waived review is said on the row by both roads to it,
 *  with the command that reads the change anyway: a trivial task with own calls on said nothing there at all. A task
 *  with nothing on a branch has nothing standing anywhere, so it closes nothing. */
/** **With nobody to ask, a review that read nothing is filed again once** (go-http, 2026-12-05: refused, and the work sat
 *  unmerged with nobody asked); read nothing again, the work ends unread, which full-auto takes with that note
 *  (`disposition.ts nobodyRead`). The same review's two endings count once. */
export const readsAgain = (d: { readonly unattended: (() => boolean) | undefined; readonly rowOf: (id: string) => TaskRow | null; readonly start: (row: TaskRow) => unknown; readonly unread: (row: TaskRow) => void }): ((id: string, reviewTaskId: string) => void) => {
  const first = new Map<string, string>();
  return (id, reviewTaskId) => {
    const row = d.rowOf(id), was = first.get(id);
    if (d.unattended?.() === true && row?.state === 'done' && (was !== reviewTaskId || was === '')) { if (was === undefined) { first.set(id, reviewTaskId); d.start(row); } else d.unread(row); }
  };
};
export const endUnreviewed = (bus: EventBus, row: TaskRow, why: Unread): void => {
  if (why === 'waived') bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `review: none · ${notReviewed(row.brief)} — /review ${row.id} reads it anyway` });
  if (row.branch !== null && row.branch !== '') bus.emit({ type: 'task.unreviewed', taskId: row.id, why });
};

type DepthDeps = { readonly store: Store; readonly repo: string; readonly bus: EventBus; readonly judge: Arbiter; /** A model to make one call: none (the dry run), and a small change is a session's too, and its row says so. */ readonly callable: boolean; /** That call is the writer's own model in a fresh session, no other being set up (`clean-review.ts quickReviewer`): its row says so. */ readonly own?: boolean; /** A review of it is on record and is not of this commit: read, whatever its size. */ readonly owed?: boolean; /** The verdict before this review and the commit it read (`review.ts at`): what moved since is what this review reads, so that is what is measured — where it shows every must-fix that verdict left (`shownSince`). */ readonly previous?: { readonly tip: string; readonly findings: readonly Finding[] } | undefined };

/** What this review reads, measured: the fix alone where a verdict already read the rest (`since`), else the change. */
const measuredRead = async (d: DepthDeps, row: TaskRow): Promise<{ readonly read: Awaited<ReturnType<typeof diffRead>>; readonly fix: boolean }> => {
  const fix = d.previous === undefined ? undefined : shownSince(await diffRead(d.store, d.repo, row.id, { read: 'review', since: d.previous.tip }), d.previous);
  return fix?.ok === true ? { read: fix, fix: true } : { read: await diffRead(d.store, d.repo, row.id, 'review'), fix: false };
};
/** One call reads a small change — and, after a verdict, only the change since it that shows every must-fix's file
 *  (`shownSince`): where that read cannot be the call's, a session reads the branch, however small the whole change is. */
const quickRead = (d: DepthDeps, read: { readonly lines: number; readonly fix: boolean }): boolean => small(read.lines) && d.callable && (read.fix || d.previous === undefined);

/** A change that made no file: its measured lines past a trivial change; the judge's call for a trivial one, or for a
 *  change whose diff cannot be read — exactly as before row 60, and never where a read of it is owed.
 *  **After a fix, the fix is what is measured** (the owner's go, 2026-12-03): the final race's one big change, 267
 *  lines, took a second full session for a fix of 9, and the reviews after a fix cost 304 s and 0.88M tokens in all.
 *  The review of a fix is asked about what moved since the commit its verdict read (`review.ts oneCall`), with that
 *  verdict's findings beside it, so those lines say how much there is to read. */
const measuredDepth = async (d: DepthDeps, row: TaskRow, changed: readonly string[]): Promise<Depth> => {
  const size = parseSpec(row.brief)?.size ?? 'large';
  const measured = size === 'trivial' && d.owed !== true ? null : await measuredRead(d, row);
  if (measured?.read.ok === true) {
    const lines = codeLines(measured.read.value.files);
    const quick = quickRead(d, { lines, fix: measured.fix });
    d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: sizeSaid(lines, { quick, own: d.own === true, fix: measured.fix }) });
    return quick ? 'one-call' : 'session';
  }
  if (d.owed === true) return 'session';
  // `none` is said by the caller, which reaches that ending by a second road too (`review.ts unreviewed`).
  return d.judge.depth({ bill: { taskId: row.id, taskAt: row.at, role: 'review-depth' }, line: parseBriefLine(splitSpec(row.brief).line).task, size, summary: row.summary, changed });
};

/** **Whether this change's first review will be one call**, measured as `depthOf` measures it but saying nothing on its
 *  row: made no file, more than trivial, and its code lines small. The early review (`review.ts early`) starts on
 *  this alone, while the checks run; `depthOf` still decides and says the depth when the task is done. */
export const quickBySize = async (store: Store, repo: string, row: TaskRow): Promise<boolean> => {
  if (madeOf(store, row.id).files.length > 0 || (parseSpec(row.brief)?.size ?? 'large') === 'trivial') return false;
  const read = await diffRead(store, repo, row.id, 'review');
  return read.ok && small(codeLines(read.value.files));
};

/** **How much review this finished change gets, said on its row.** A task that made a file — a film, a deck, a workbook,
 *  a PDF — is read by a reviewer's session, whatever its lines, its size and whether another model is callable (the walk
 *  of 2026-11-29: a new user asked for a 30-second Short, and the quick read of its 83 code lines passed the 15-second
 *  Reel it kept). The lines a change moved say how likely its code is to hide a bug — row 60's research read code bugs —
 *  and nothing of whether what it made is what was asked: a session opens the file, with the owner's words beside it
 *  (`kept-shown.ts`). What it made is the record's (`core/made.ts`); a change that made nothing is measured as before. */
export const depthOf = async (d: DepthDeps, row: TaskRow, changed: readonly string[]): Promise<Depth> => {
  const made = madeDepthSaid(madeOf(d.store, row.id));
  if (made === '') return measuredDepth(d, row, changed);
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: made });
  return 'session';
};

/** **A trivial change gets no review, unless it made a file** (`review.ts byEffort`, own calls on): no judge is asked
 *  there, so its size alone decides. A review of it on record is owed a read, and a file it made is a session's
 *  (`depthOf`). */
export const waivedTrivial = (store: Store, row: TaskRow): boolean =>
  parseSpec(row.brief)?.size === 'trivial' && reviewOnRecord(store, row.id) === null && madeOf(store, row.id).files.length === 0;
