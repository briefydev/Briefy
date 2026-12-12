// Recovery groups saved calls before their caller publishes one combined verdict.
import { ASKED_AGAIN, pendingJob, type JobInput } from '../memory/short-jobs.js';
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { pausedByOwner } from './park.js';
import { legacyRecheck, ownerPausedReview, quickReview, unfinishedWork, untaken, type RecoveryRequest } from './job-request.js';
import { endJobs, firstProof, overtaken, owedReview, sayLost, type OwedReview } from './review-owed.js';
import type { Flight } from './review-flight.js';
import { endUnreviewed } from './review-size.js';
import { REVIEW_REFUSAL, reviewerLeaf } from './reviewer-answer.js';
import { reviewerAsk, shortReview, type ReviewerJob } from './review-session.js';
import { combinedReviews, reviewInOneCall, type Called } from './review-call.js';
import { REVIEW } from '../core/budgets.js';
import { reviewRead, runningReview } from './findings.js';
import { chainOf, landedOf, owedBy, reviewTarget } from './fix-line.js';
import { reviewOwnerCurrent } from './clean-review.js';
import { titleOf } from '../ui/work-title.js';

type Recovery = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly repo: string;
  readonly review: (target: TaskRow, jobs: readonly TaskRow[]) => Promise<void>;
  /** A fix's round ended (`review.ts roundEnded`): its checks run. What an earlier version saved to re-check it is ended. */
  readonly round: (fix: TaskRow, target: TaskRow) => Promise<void>;
  /** A finished review session, concluded as at its end. */
  readonly session: (review: TaskRow) => Promise<void>;
  readonly reviewing: Flight['reviewing'];
  readonly detached: (jobs: readonly TaskRow[]) => Promise<void>;
  /** What the task's jobs filed before v50 saved their requests were for, asked again (`legacyAsk`): '' once asked, or
   *  why it could not be. */
  readonly legacy: (targetId: string, jobs: readonly TaskRow[]) => Promise<string>;
  readonly active: Set<string>;
  readonly fly: Flight['fly'];
};

const groupOf = (job: TaskRow): string =>
  JSON.stringify([job.operation, job.targetId, job.fixId, job.inputState?.batchId ?? job.inputState?.runId ?? job.originalRequest]);

/** Saved evidence goes directly to the original session; no current diff is read to reconstruct it. */
export const replayFindings = async (job: ReviewerJob, jobs: readonly TaskRow[]): Promise<Result<Called, string>> => {
  const mains = jobs.filter((r) => r.inputState?.answer !== 'notes');
  if (mains.length === 0) return err('the saved review has no parent findings request');
  const called = await Promise.all(mains.map((replay) => reviewInOneCall({
    line: replay.originalRequest ?? replay.brief, diff: replay.evidence ?? '', rungs: [],
    wrote: replay.inputState?.against ?? job.wrote ?? '', job: { ...job, replay },
  })));
  const failed = called.find((r) => !r.ok);
  if (failed?.ok === false) return failed;
  const read = called.flatMap((r) => r.ok ? [r.value] : []);
  const inputs = [...new Set(mains.map((r) => r.inputState?.reviewInput))];
  if (inputs.length !== 1) return err('the saved review parts have different captured inputs');
  return ok(combinedReviews(read, inputs[0]));
};

export const replayDetached = async (job: ReviewerJob, jobs: readonly TaskRow[]): Promise<void> => {
  for (const replay of jobs) {
    const saved: ReviewerJob = { ...job, replay, wrote: replay.inputState?.against ?? job.wrote ?? '', ...(replay.inputState?.answer === 'findings' ? { answer: 'findings' } : {}) };
    const said = await reviewerAsk(saved, null, replay.originalRequest ?? replay.brief, REVIEW.oneCallTokens);
    if (!said.ok) throw new Error(said.error);
  }
};

const rootsIn = (rows: readonly TaskRow[]): readonly TaskRow[] => {
  const replacements = new Set(rows.flatMap((r) => r.replacementId === undefined ? [] : [r.replacementId]));
  return rows.filter((r) => r.shortRequest !== undefined && r.operation !== 'answer' && !replacements.has(r.id));
};

/** A re-check an earlier version saved of a fix is no longer asked: it is ended, and the fix's round ends as now. */
const dispatch = (d: Recovery, jobs: readonly TaskRow[], target: TaskRow | undefined, fix: TaskRow | undefined): Promise<void> => {
  if (target === undefined) return d.detached(jobs);
  if (fix === undefined) return d.review(target, jobs);
  endJobs(d, jobs);
  return d.round(fix, target);
};

const participants = (rows: readonly TaskRow[], job: TaskRow): Result<{ readonly target: TaskRow | undefined; readonly fix: TaskRow | undefined }, string> => {
  const target = rows.find((r) => r.id === job.targetId);
  const fix = rows.find((r) => r.id === job.fixId);
  if (job.targetId !== null && target === undefined) return err(`short job #${job.id} has lost its target`);
  if (job.operation === 'recheck' && fix === undefined) return err(`short job #${job.id} has lost its fix`);
  return ok({ target, fix });
};

/** One recovery in flight: both tasks held until it settles, and a failure said on the task, never swallowed. */
const flown = (d: Recovery, o: { readonly key: string; readonly ids: readonly string[]; readonly work: () => Promise<void> }): void => {
  d.fly(o.ids, () => {
    d.active.add(o.key);
    return o.work().catch((cause: unknown) => {
      d.bus.emit({ type: 'task.alert', taskId: o.ids[0] ?? '', kind: 'no-start', detail: `short job recovery: ${cause instanceof Error ? cause.message : String(cause)}` });
    }).finally(() => { d.active.delete(o.key); });
  });
};

const run = (d: Recovery, rows: readonly TaskRow[], jobs: readonly TaskRow[]): Result<void, string> => {
  const job = jobs[0];
  if (job === undefined) return err('there are no saved review requests');
  if (d.active.has(groupOf(job))) return ok(undefined);
  if (jobs.length < (job.inputState?.batchSize ?? 1)) return err(`short job #${job.id} has an incomplete saved batch`);
  const involved = participants(rows, job);
  if (!involved.ok) return involved;
  const { target, fix } = involved.value;
  const ids = [target?.id ?? job.id, ...(fix === undefined ? [] : [fix.id])];
  flown(d, { key: groupOf(job), ids, work: () => Promise.resolve().then(() => dispatch(d, jobs, target, fix)) });
  return ok(undefined);
};

/** A job filed before v50 saved its request names its task only by `reviewOf`; once what it was for has been asked
 *  again its row says so (`ASKED_AGAIN`). An ask that failed — thrown, as #2600's vendor failure was — leaves it
 *  pending for the next daemon. */
const legacyRow = (r: TaskRow): boolean => r.shortRequest === undefined && shortReview(r);
const askedAgain = (d: Recovery, targetId: string, jobs: readonly TaskRow[]): Result<string, string> => {
  if (jobs.length === 0) return ok(`nothing of #${targetId} is left to ask again`);
  const key = `legacy:${targetId}`;
  if (d.active.has(key)) return ok(`#${targetId} is being asked again already`);
  const fixes = jobs.flatMap((r) => legacyRecheck(r)?.fixId ?? []);
  flown(d, { key, ids: [targetId, ...new Set(fixes)], work: async () => {
    if ((await d.legacy(targetId, jobs)) !== '') return;
    for (const r of jobs) {
      const written = d.store.updateTask(r.id, { summary: ASKED_AGAIN });
      if (!written.ok) throw written.error;
    }
  } });
  return ok(`what #${targetId} was asked is being asked again`);
};

const asks = (r: TaskRow, request: RecoveryRequest): boolean =>
  typeof request === 'string' ? (r.shortRequest === undefined ? r.reviewOf : r.targetId) === request : r.id === request.jobId;

/** The saved answer's parts, the newest of each; a quick review's alone, as it was filed by itself. */
const partsOf = (d: Recovery, rows: readonly TaskRow[], answer: TaskRow): readonly TaskRow[] => {
  const parts = answer.inputState?.batchId === undefined ? [answer] : rootsIn(rows).filter((r) => groupOf(r) === groupOf(answer));
  return parts.flatMap((r) => { const leaf = reviewerLeaf(d.store, r); return leaf.ok ? [leaf.value] : []; });
};
/** The saved answer published as it would have been: no reviewer is asked again. One overtaken is said lost instead, and
 *  nothing of it is left to run (`review-owed.ts overtaken`). */
const publishOwed = async (d: Recovery, o: { readonly rows: readonly TaskRow[]; readonly pending: readonly TaskRow[] }, owed: OwedReview): Promise<void> => {
  const { answer, target } = owed;
  const parts = partsOf(d, o.rows, answer);
  const why = parts.length < (answer.inputState?.batchSize ?? 1) ? `a part of the answer of task #${answer.id} is missing` : await overtaken(d, owed);
  if (why !== '') {
    sayLost(d, target.id, why);
    endJobs(d, o.pending);
  } else if (quickReview(answer)) await d.review(target, parts);
  else await d.session(answer);
};
/** A prover an earlier version filed is ended: no verdict reads its answer now. A saved answer nobody published is
 *  published. null: the jobs left are asked again themselves. */
const owedNow = (d: Recovery, targetId: string, o: { readonly rows: readonly TaskRow[]; readonly pending: readonly TaskRow[] }): Result<string, string> | null => {
  const said = ok(`the saved review of #${targetId} is taken up`);
  const provers = o.pending.filter(firstProof);
  endJobs(d, provers);
  if (provers.length < o.pending.length) return null;
  if (d.reviewing(targetId)) return provers.length === 0 ? null : said;
  const owed = owedReview(d.store, o.rows, targetId);
  if (owed !== undefined) flown(d, { key: `owed:${owed.answer.id}`, ids: [targetId], work: () => publishOwed(d, o, owed) });
  return owed === undefined && provers.length === 0 ? null : said;
};

/** A kept job no worker took (`untaken`), or a review the owner paused, is asked again like a left one: its replay awaits that same row, never a new one.
 *  A task's jobs from before v50 are asked only once none of its saved ones remain: a saved replay answers for it first. */
export const recoverReviews = (d: Recovery, request: RecoveryRequest): Result<string, string> => {
  const read = d.store.tasks();
  if (!read.ok) return err(read.error.message);
  const asked = read.value.filter((r) => (pendingJob(r) || untaken(r) || ownerPausedReview(r)) && r.operation !== 'answer' && asks(r, request));
  const saved = asked.filter((r) => r.shortRequest !== undefined);
  const owed = typeof request === 'string' ? owedNow(d, request, { rows: read.value, pending: saved }) : null;
  if (owed !== null) return owed;
  const pending = saved.filter((r) => !firstProof(r));
  if (pending.length === 0) return typeof request === 'string' ? askedAgain(d, request, asked.filter(legacyRow)) : err(`no pending short job #${request.jobId}`);
  const groups = new Set(pending.map(groupOf));
  const roots = rootsIn(read.value);
  for (const key of groups) {
    const jobs = roots.filter((r) => groupOf(r) === key);
    const leaves = jobs.map((r) => reviewerLeaf(d.store, r));
    const failed = leaves.find((r) => !r.ok);
    if (failed?.ok === false) return failed;
    const started = run(d, read.value, leaves.flatMap((r) => r.ok ? [r.value] : []));
    if (!started.ok) return started;
  }
  return ok('the original review requests are being asked again');
};

export const recoveryFor = (d: Omit<Recovery, 'active'>): ((request: RecoveryRequest) => Result<string, string>) => {
  const active = new Set<string>();
  return (request) => recoverReviews({ ...d, active }, request);
};

type SavedReview = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly jobFor: (row: TaskRow) => ReviewerJob;
  readonly publish: (row: TaskRow, called: Called, request: TaskRow | undefined) => Promise<void>;
  readonly check: (row: TaskRow, input: JobInput | undefined) => Promise<Result<boolean, string>>;
  /** The live review's own ending for a call that could not be made (`review.ts missedCall`). */
  readonly missed: (row: TaskRow, why: string) => void;
};
/** A verdict published after this job was filed has answered for the task: a job paused across it answers nobody. */
const answeredSince = (store: Store, row: TaskRow, job: TaskRow | undefined): boolean => {
  const said = store.events(row.id, 1, ['task.reviewed']);
  const last = said.ok ? said.value.at(-1) : undefined;
  return last !== undefined && job !== undefined && last.at > job.at;
};
/** **A replay that failed or answered badly ends as the live call does**: a refusal is said on the task, anything else
 *  goes to a session, where the task is still the finished work that was asked about. It threw, so after a restart the
 *  task had an alert and neither a verdict nor a review. A request with no findings part was never a review's own. */
const unanswered = (d: SavedReview, row: TaskRow, jobs: readonly TaskRow[], why: string): void => {
  if (!why.startsWith(REVIEW_REFUSAL) && (!reviewOwnerCurrent(d.store, row) || row.state !== 'done' || jobs.every((r) => r.inputState?.answer === 'notes'))) throw new Error(why);
  d.missed(row, why);
};
/** **A review whose diff cannot be read, or changes nothing, is over**, said once: it threw, and alerted at every boot. */
const unreadable = (d: SavedReview, row: TaskRow, jobs: readonly TaskRow[], why: string): void => {
  // One you paused is yours to go on with, and a newer verdict has answered: neither is marked over by this one.
  if (jobs.some(ownerPausedReview)) return;
  for (const r of jobs.filter(pendingJob)) d.store.updateTask(r.id, { summary: ASKED_AGAIN });
  if (row.state !== 'done' || answeredSince(d.store, row, jobs[0])) return;
  if (why === '') endUnreviewed(d.bus, row, 'unchanged');
  else sayLost(d, row.id, why);
};
/** **An answer for unfinished work is an early one** (`review-early.ts`): asked while the checks ran and cut by the
 *  restart, which leaves its task paused. A finished task never moves back to unfinished, so it is never a verdict: its
 *  jobs are marked asked again, and the task's own end asks its review. */
const earlyLeft = (d: SavedReview, row: TaskRow, jobs: readonly TaskRow[]): boolean => {
  if (!unfinishedWork(row)) return false;
  for (const r of jobs.filter(pendingJob)) d.store.updateTask(r.id, { summary: ASKED_AGAIN });
  return true;
};
export const savedReview = (d: SavedReview): Recovery['review'] => async (row, jobs) => {
  if (earlyLeft(d, row, jobs)) return;
  const work = await d.check(row, jobs[0]?.inputState);
  if (!work.ok || !work.value) {
    unreadable(d, row, jobs, work.ok ? '' : `cannot read the diff: ${work.error}`);
    return;
  }
  const held = jobs.some(ownerPausedReview);
  const called = await replayFindings(d.jobFor(row), jobs);
  if ((held || !called.ok) && answeredSince(d.store, row, jobs[0])) return;
  if (called.ok) await d.publish(row, called.value, jobs[0]);
  else unanswered(d, row, jobs, called.error);
};

/** The fix a task is owed the round's checks of: its chain's newest finished one (`landedOf`), whatever came after it — a
 *  newer fix that failed, was dropped or merged still leaves this one unread — where the round is ours (`owedBy`). */
const owedFix = (store: Store, rows: readonly TaskRow[], row: TaskRow): TaskRow | null => {
  const fix = landedOf(chainOf(rows, row));
  return fix !== undefined && fix.id !== row.id && owedBy(store, fix)?.id === row.id ? fix : null;
};

type Asking = {
  readonly store: Store;
  readonly repo: string;
  readonly round: (fix: TaskRow, of: TaskRow) => Promise<void>;
  readonly start: (row: TaskRow) => Result<string, string> | Promise<Result<string, string>>;
};

/** **What was owed already waits** (2026-10-29 11:31: the first restart onto saved jobs asked #2569's and #2639's old
 *  jobs again beside the reviews #2742 and #2743 of the same fixes, queued under g176, which the owner had paused). A review of it filed and not over answers it (`findings.ts
 *  runningReview`): ''. A goal the owner paused is asked nothing, no token spent on it, until a daemon finds it running
 *  again: why. null: ask it now. */
const notNow = (store: Store, rows: readonly TaskRow[], row: TaskRow, owed: TaskRow): string | null => {
  const goal = row.goalId === null ? null : store.goal(row.goalId);
  if (goal !== null && goal.ok && goal.value !== null && pausedByOwner(goal.value)) return `${titleOf(goal.value.id, store) || 'planned work'} is paused by you: asked again once it runs`;
  return runningReview(rows, owed.id) === undefined ? null : '';
};

/** **A job filed before v50 saved its request, asked again from its rows** (#2600, 2026-10-28 17:41: the re-check of
 *  fix #2593 against #2568's review was ended, and nothing asked it again). It asks what `/review` asks — the record
 *  where it covers the newest commit (`findings.ts reviewCovers`) — and otherwise what was owed: the end of the chain's
 *  newest finished fix's round, or a review of a task with no finished fix. A newer fix still at work ends its round when
 *  it finishes, so nothing is spent on it here. */
export const legacyAsk = (d: Asking): Recovery['legacy'] => async (targetId) => {
  const row = taskIn(d.store, targetId);
  if (row === undefined) throw new Error(`no task #${targetId}`);
  if ((await reviewRead(d.store, d.repo, targetId, undefined)) !== null) return '';
  const rows = taskRows(d.store);
  const fix = owedFix(d.store, rows, row);
  const held = notNow(d.store, rows, row, fix ?? row);
  if (held !== null) return held;
  if (fix !== null) { await d.round(fix, row); return ''; }
  if (reviewTarget(rows, row).id !== row.id) return '';
  const started = await d.start(row);
  if (!started.ok) throw new Error(started.error);
  return '';
};
