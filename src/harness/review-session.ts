// The review task's one filing path, shared by full branch reviews and bounded reviewer jobs.
import { ownCallsInWorkers, type Config } from '../core/config.js';
import type { EventBus, Stamped } from '../core/events.js';
import { asMode, frameBriefLine, parseBriefLine, type Mode } from '../core/intent.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { FOR_AN_UPDATE, liftSaid } from '../core/words.js';
import { columnOf } from '../core/board.js';
import { answerJob } from './worker-answer.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { BY_YOU, type StartTask } from '../tools/types.js';
import { identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import type { Rung } from './ladder.js';
import { REVIEW_HEAD, reviewedSpec, splitSpec } from './spec.js';
import { pinsAsked } from './mutants.js';
import { settledScope } from './answers.js';
import { FILE_SCOPE_RULE, scopeRules } from './spec-paths.js';
import { recordedRepair } from './landing.js';
import { isDocsTask } from './goal-docs.js';
import { shutFor } from './goal-waits.js';
import { announceFiled, nameFiled } from './review-name.js';
import { LEFT_BEHIND, pendingJob, SHORT_REVIEW, type JobInput, type ShortJobRequest } from '../memory/short-jobs.js';
import { ownerPausedReview, quickReview, recoveryOf, unfinishedWork, requestIn, reviewRequest, runReturned, untaken, type RecoveryRequest } from './job-request.js';
import { awaitReviewer, originalReviewer, reviewerRefusal, sameInput } from './reviewer-answer.js';
import { ASIDE, spentOnTask } from './spend.js';
import { LAND_MARKER } from './land-fix.js';
import { newestVerdict } from './nothing-ran.js';
import { testsSaid } from './hollow.js';
import { CLEAN_CHECK_ASK } from '../workers/review-check.js';
import { ownsWork } from './work-owner.js';
import { pausedBy } from './legs.js';
import { fileChild } from './accounting-parent.js';
import { notesOf, reportOf, type ReviewAnswer } from './review-output.js';
import { REQUESTED_GUARD_RULE } from './severity.js';
export { findingsWithCheck, reportOf, reviewerOutput, reviewerResult } from './review-output.js';
export { independentReviewAssignments } from './worker-answer.js';

/** The review checks each contract line, rather than judging the worker's headline. */
const REVIEW_ASK = 'Check every Accept and Omission line one by one, and name each one the change leaves unmet: a finding the task was given that the diff does not settle is unmet, however much else it fixed, and a line that does not apply to this change is no gap. Check that the listed edge cases have tests, and nothing outside the task’s scope changed; report gaps, not style preferences. A departure from what the spec marks as assumed is a nit, never a must-fix: nobody decided it, and a reasonable other choice is not a defect. Worker research, planning records, handoffs, deferrals and acceptance evidence belong in reports or follow-up tasks. Removing those repo artifacts is not loss of the record; retain useful content in the report or a follow-up task. Distinguish them from product documentation and assets explicitly requested by the task.';
const NIT_TEST = 'a missing test is a nit; must-fix is for what breaks the task: a requirement not met, a bug, a security hole.';
const asksOf = (at: ReviewAt): readonly string[] => [FILE_SCOPE_RULE, REVIEW_ASK, `Unless the request itself asks for that test, a weak test is a nit at every effort, and ${NIT_TEST}`, REQUESTED_GUARD_RULE, ...pinsAsked(at.untested ?? [])];
const clausesOf = (asked: ReturnType<typeof parseBriefLine>, spec: string): readonly string[] => [
  ...(spec === '' ? (asked.constraints.length === 0 ? [] : [`It was told: ${asked.constraints.join(' · ')}`]) : asked.constraints.map((c) => `Constraint: ${c}`)),
  ...(spec !== '' || asked.doneWhen.length === 0 ? [] : [`It had to satisfy: ${asked.doneWhen.join(' · ')}`]),
];
/** `suite`: what the verifier said of the tests the change shrank or rewrote (`hollow.ts testsSaid`). */
export type ReviewAt = { readonly untested?: readonly string[]; readonly owner?: string; readonly suite?: string; /** What the task's checks kept of its result, and where its sheet is (`kept-shown.ts`). */ readonly kept?: string; readonly previous?: { readonly tip: string; readonly findings: readonly { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string }[] } };

/** What the verifier said of the tests the change shrank or rewrote, for a review that is not handed the whole verdict. */
export const verifiedTests = (store: Pick<Store, 'events'>, row: Pick<TaskRow, 'id'>): string => testsSaid(newestVerdict(store, row.id)?.checks ?? []);

const reviewRange = (row: Pick<TaskRow, 'brief' | 'base'>, at: ReviewAt): string => {
  const resolution = row.brief.startsWith(LAND_MARKER);
  const command = resolution || at.previous !== undefined ? 'git log --first-parent --remerge-diff --sparse --format= -p' : 'git diff';
  const base = at.previous?.tip ?? row.base;
  return base === null || base === '' ? 'Read the branch and the files it touches.' : `Its diff is \`${command} ${base}..HEAD\`; read that and the files it touches.`;
};
const earlierReview = (at: ReviewAt): readonly string[] => at.previous === undefined ? [] : [
  `Previous reviewed tip: ${at.previous.tip}`,
  `Earlier findings:\n${JSON.stringify(at.previous.findings)}`,
  'Review changes since that tip and verify each earlier finding against the current files. Keep any earlier finding that still stands. Exclude changes merely imported from the landing branch. This incremental scope never waives data loss, security holes or broken Done-when requirements on old lines; report those with evidence.',
];
/** Preserve the full review's brief verbatim; short jobs attach their evidence instead of reading git. */
export const reviewLineOf = (row: Pick<TaskRow, 'id' | 'brief' | 'base'>, diff: 'git' | 'attached' = 'git', at: ReviewAt = {}): string => {
  const { line, spec } = splitSpec(row.brief);
  const asked = parseBriefLine(line);
  const resolution = row.brief.startsWith(LAND_MARKER);
  return [
    // Framed (`intent.ts frameBriefLine`): unframed, the goal's quoted "Done when:" lines ended the task, and the owner's later words went (auto drive, 2026-12-10).
    frameBriefLine(`Review the change task #${row.id} made on this branch: ${asked.task}`),
    ...settledScope(row.id, at.owner).map(frameBriefLine),
    // **What the task made leads, beside the owner's words** (the walk of 2026-11-29): the reviewer compares the two
    // first (`core/made.ts madeForReview`), and the spec and the diff come after.
    ...(at.kept === undefined || at.kept === '' ? [] : [frameBriefLine(at.kept)]),
    ...clausesOf(asked, spec).map(frameBriefLine),
    ...scopeRules(line).map((rule) => frameBriefLine(`Constraint: ${rule}`)),
    // The spec ends here and the review job begins (`spec.ts REVIEW_HEAD`): the brief caps only the spec above it.
    ...(spec === '' ? [] : [reviewedSpec(spec, asked.doneWhen), REVIEW_HEAD]),
    ...(resolution ? ['Review only the conflict resolutions and subsequent edits this task made; main’s incoming changes and earlier branch work are already reviewed. An empty remerge diff means there are no conflict resolution changes to review.'] : []),
    diff === 'attached' ? 'Its diff follows.' : reviewRange(row, at),
    ...(at.suite === undefined || at.suite === '' ? [] : [`The verifier saw the tests change — ${at.suite}. Judge the exact before/after assertions against the original request; a requested change may require a rewrite. An unmatched request clause is unknown, not proof of weakening.`]),
    ...earlierReview(at),
    ...asksOf(at),
    CLEAN_CHECK_ASK,
    'Done when: findings listed by severity with file:line, and review_check source or a specific reason no check can run returned in the same report',
  ].join('\n');
};

type SessionDeps = { readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly reviewerFor?: (against: string) => string };
export type ReviewerJob = {
  /** Rechecked at the call boundary after asynchronous prompt preparation. */
  readonly current?: () => boolean;
  readonly folder: string;
  readonly config: () => Config;
  readonly session?: SessionDeps;
  readonly from?: string;
  readonly wrote?: string;
  readonly of?: TaskRow;
  readonly fix?: TaskRow;
  readonly replay?: TaskRow;
  readonly inputState?: JobInput;
  readonly onFiled?: (id: string) => void;
  /** Findings jobs read an explicit structured verdict or the older JSON answer in notes. */
  readonly answer?: 'findings';
  /** Test source is returned as JSON; the daemon saves and runs it in its throwaway checkout. */
  readonly proof?: true;
  /** A quick review keeps its writer-exclusion refusal; the full session owns same-model fallback. */
  readonly ownCheck?: true;
  /** The row its batch saved for this ask before any part started (`prepareReviewers`): it is started, never filed again. */
  readonly prepared?: string;
  /** What a job reviewing no task of Briefy's is called on its row (`reviewNamed`): a PR review's PR. */
  readonly name?: string;
  /** A verdict taken up after a restart: the provers it had filed (`review-owed.ts filedProvers`), one of which its own ask is. */
  readonly filed?: readonly TaskRow[];
  /** The loop that awaits this job, stopped: the wait ends with no answer (`inSession`). */
  readonly stopped?: AbortSignal;
};
type Filed = { readonly from?: string; readonly against?: string; readonly of?: TaskRow; readonly fix?: TaskRow; readonly replay?: TaskRow; readonly inputState?: JobInput; readonly name?: string; readonly persist?: true; readonly onFiled?: (id: string) => void; readonly prepared?: string };
type Answer = ReviewAnswer;

/** Reconcile direct-call spend onto the board row, and announce the same delta to connected clients. */
export const billedReview = (d: Pick<SessionDeps, 'store' | 'bus'>, row: TaskRow): void => {
  const whole = spentOnTask(d.store, row.id).costUsd;
  const spent = whole - row.costUsd;
  if (spent <= 0) return;
  d.store.updateTask(row.id, { costUsd: whole });
  d.bus.emit({ type: 'worker.usage', taskId: row.id, workerId: ASIDE, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 0, costUsd: spent, model: null, window: null });
};

const filedRequest = (brief: string, o: Filed): ShortJobRequest | undefined => {
  if (o.replay !== undefined) return requestIn(o.replay);
  return shortReview({ brief }) ? reviewRequest(brief, o) : undefined;
};
const legacyLink = (store: Store, id: string, of: TaskRow | undefined): Result<void, Error> =>
  of === undefined ? ok(undefined) : store.updateTask(id, { reviewOf: of.id, ...(of.goalId === null ? {} : { goalId: of.goalId }) });
const requestedFrom = (o: Filed, request: ShortJobRequest | undefined): string | undefined => {
  const input = request?.inputState;
  return input?.branch === undefined ? input?.from ?? o.from : input.head ?? input.from ?? o.from;
};
const startFor = (o: Filed, request: ShortJobRequest | undefined): { readonly from?: string; readonly against?: string } => {
  const input = request?.inputState;
  const from = requestedFrom(o, request);
  const against = input?.against ?? o.against;
  return { ...(from === undefined ? {} : { from }), ...(against === undefined ? {} : { against }) };
};
const keepStart = (o: Filed): boolean => o.of === undefined || o.persist === true;
/** A saved part is started only as the request it was saved for, and only once. */
const preparedRow = (store: Store, id: string, request: ShortJobRequest | undefined): Result<string, string> => {
  const saved = taskIn(store, id);
  if (saved?.shortRequest === undefined || request === undefined || !sameInput(saved.shortRequest, request) || saved.shortRequest.inputState.batchId !== request.inputState.batchId) return err(`saved reviewer request #${id} is not this request`);
  return saved.state === 'queued' ? ok(id) : err(`saved reviewer request #${id} has already started`);
};
const newRow = (d: SessionDeps, row: { readonly line: string; readonly mode: Mode; readonly request: ShortJobRequest | undefined }, o: Filed): Result<string, string> => {
  // A review of a dropped goal's task, or the fix it asks for, is not filed (`goal-waits.ts goalShut`).
  const shut = shutFor(d.store, row.request?.goalId ?? o.of?.goalId);
  if (shut !== null) return err(shut);
  if (o.prepared !== undefined) return preparedRow(d.store, o.prepared, row.request);
  // A review, a fix and a re-check spend the request of the work they answer to (`accounting-parent.ts fileChild`).
  const filed = fileChild(d.store, o.of ?? o.replay, () => d.store.addTask(row.line, row.mode, row.request, o.replay?.id));
  return filed.ok ? filed : err(filed.error.message);
};

export const fileReviewTask = (d: SessionDeps, brief: string, mode: Mode, o: Filed): Result<string, string> => {
  const request = attempt(() => filedRequest(brief, o));
  if (!request.ok) return err(request.error.message);
  const line = request.value?.originalRequest ?? brief;
  const filed = newRow(d, { line, mode, request: request.value }, o);
  if (!filed.ok) return filed;
  const linked = request.value === undefined ? legacyLink(d.store, filed.value, o.of) : ok(undefined);
  if (!linked.ok) return err(linked.error.message);
  const name = nameFiled(d, filed.value, mode, o);
  o.onFiled?.(filed.value);
  const start = startFor(o, request.value);
  announceFiled(d, filed.value, { line, name, ...(keepStart(o) ? { start } : {}) });
  d.start(filed.value, line, mode, start);
  return ok(filed.value);
};

const clashes = (wrote: string, by: string): boolean => wrote !== '' && sameModel(splitIdentity(wrote).model, splitIdentity(by).model);
export const independentReviewModel = (a: TaskRow, b: TaskRow): boolean => a.model !== null && b.model !== null && !sameModel(a.model, b.model);
export const reviewerUnavailable = (wrote: string | undefined, reviewer: string): string | null => {
  if (wrote === undefined) return null;
  if (splitIdentity(wrote).model === '') return 'the writer’s model is unknown';
  return clashes(wrote, reviewer) ? 'no independent reviewer model is available' : null;
};
const answerOf = (store: Store, id: string, wrote: string, answer: 'notes' | 'findings'): Answer => {
  const row = taskIn(store, id);
  if (row === undefined) return err('the reviewer task is missing');
  const by = row.adapter === null ? '' : identityOf(row.adapter, row.model);
  if (wrote !== '' && (splitIdentity(by).model === '' || clashes(wrote, by))) return err('the reviewer did not run on an independent model');
  const notes = notesOf(store, row, answer);
  return notes.ok ? ok({ text: notes.value, by }) : notes;
};

const SHORT_JOB = SHORT_REVIEW;
/** Bounded jobs return their JSON to the waiting caller, which alone files the combined verdict. */
export const shortReview = (row: Pick<TaskRow, 'brief'>): boolean => row.brief.includes(`\n\n${SHORT_JOB} `);

/** Full sessions publish their refusal on the reviewed row; bounded jobs return it to their waiting caller. */
export const refusedReview = (store: Store, event: Stamped): { readonly of: string; readonly id: string; readonly why: string } | null => {
  if (event.type !== 'task.failed' && event.type !== 'task.paused') return null;
  const why = event.type === 'task.failed' ? event.message : reviewerRefusal(event.taskId, event.why);
  if (why === null) return null;
  const row = taskIn(store, event.taskId);
  if (row?.reviewOf === undefined || row.reviewOf === null || asMode(row.mode) !== 'review' || shortReview(row)) return null;
  return { of: row.reviewOf, id: row.id, why };
};

/** **The work a review reads** (`review.ts`): an implement task with a branch, asked for by the developer — never a
 *  review, never a fix a review asked for or a merge resolved between reviewed work (`recordedRepair`), never a docs pass
 *  that changed nothing (S225). A goal's take asks a verdict of these alone (`dispose-goal.ts`); the rest are vouched
 *  for by the goal's own checks and judgment. */
export const reviewable = (store: Pick<Store, 'events'>, row: TaskRow): boolean => row.reviewOf === null && asMode(row.mode) === 'implement' && row.branch !== null && !recordedRepair(store, row) && !(isDocsTask(row.brief) && reportOf(row)?.changes.length === 0);

/** **A short reviewer job never outlives the daemon that asked it**: its caller waited in that daemon, so a job a worker
 *  had — paused for an update or cut by a restart — is ended, never resumed, and the reviews they were for are asked again
 *  here (`boot.ts`). #2344 (2026-10-28) ran again for nobody after an update, and eight such jobs did in two days. So is a
 *  worker's answer to a goal's planner or judge (`answerJob`): the goal plans or judges again at boot by itself, and
 *  g188's resumed planner #2422 ran beside the new one, #2424 (10:56, the same day). A saved job no worker took is kept as
 *  it is (`untaken`) — its row, id and queue place (the owner, 22:24 the same day) — and the restart starts it where it
 *  waited (`restart.ts startKept`); its review is asked again too, and waits on that row.
 *  A quick review the owner paused is left as it is, and its review asked again too, only to wait on that row's `/resume`.
 *  What it returns: the tasks the reviewer jobs were reviewing. */
export const endLeftShortJobs = (store: Pick<Store, 'tasks' | 'writeRowEvent' | 'close'>, bus: Pick<EventBus, 'inject'>): readonly RecoveryRequest[] => {
  const read = store.tasks();
  if (!read.ok) throw read.error;
  const jobs = read.value.filter((r) => !ownsWork(store, 'task', r.id) && (shortReview(r) || answerJob(r)));
  const interrupted = (r: TaskRow): boolean => r.state !== 'paused' || pausedBy(r.summary) !== BY_YOU;
  // An early quick review no worker took is ended too: what it was for is the task's own end (`unfinishedWork`).
  const byId = new Map(read.value.map((r) => [r.id, r])), early = (r: TaskRow): boolean => untaken(r) && quickReview(r) && unfinishedWork(byId.get(r.targetId ?? ''));
  const left = jobs.filter((r) => interrupted(r) && r.state !== 'dropped' && (!untaken(r) || early(r)) && !['done', 'failed'].includes(columnOf(r.state, { waiting: false, review: true })));
  for (const r of left) {
    const written = store.writeRowEvent({ kind: 'task', id: r.id, expectedState: r.state, patch: { state: 'failed', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked'], summary: LEFT_BEHIND } },
      { type: 'task.failed', taskId: r.id, message: LEFT_BEHIND, at: Date.now(), repo: r.repo ?? '' }, bus.inject);
    if (!written.ok) throw written.error;
  }
  return [...new Set(jobs.filter((r) => pendingJob(r) || untaken(r) || ownerPausedReview(r)).flatMap((r) => {
    const request = recoveryOf(r);
    return request === null ? [] : [request];
  }))];
};

const filedOptions = (job: ReviewerJob, onFiled: (id: string) => void): Filed => ({
  ...job, inputState: { ...job.inputState, answer: job.answer ?? 'notes' },
  persist: true, against: job.wrote ?? '', onFiled,
});

/** Each invocation files a separate review-mode task. Completion uses existing events, with no timer or poll. */
const inSession = (d: SessionDeps, job: ReviewerJob, brief: string): Promise<Answer> => new Promise((resolve, reject) => {
  let id = '';
  const finish = (result: Answer): void => { release(); if (id !== '') runReturned(d.store, id); resolve(result); };
  // **Its loop stopped** (main's full CI, 2026-11-17): the job's run stays as it stands for the next boot, which asks again
  // (`endLeftShortJobs`), so the wait ends with no answer and no run returned — thrown, as a road still out ends with the
  // stop (`review-flight.ts`), never read as a failed call. Waited on, a daemon stopped while a reviewer job read the
  // change never finished stopping: the review loop's drain held on to this wait for good.
  const left = (): void => { release(); reject(new Error('the review loop is stopped')); };
  const release = (): void => { off(); job.stopped?.removeEventListener('abort', left); };
  // Paused for an update, its caller goes with this daemon: no answer, and no review filed in its place while it leaves
  // (#2346 was, after the hand-on, and no daemon started it) — the next daemon asks again (`endLeftShortJobs`).
  // **Paused for its route is a wait, not an answer** (2026-11-16): a re-check whose reviewer route was shut or at capacity
  // ended here, and the fix's blockers stood for good while the job only waited. Spend refusals, unlike route capacity,
  // cannot clear by waiting; return the reason so the caller ends this review without another session.
  // So is the owner's own pause of a quick review: ended there, its resumed answer had no reader (`ownerPausedReview`).
  const paused = (e: { readonly why: string; readonly lift: string }): void => {
    const refusal = reviewerRefusal(id, e.why);
    if (refusal !== null) finish(err(refusal));
    else if (e.why === BY_YOU && !quickReview(taskIn(d.store, id))) finish(err(`reviewer paused: ${e.why}`));
    else if (e.why !== FOR_AN_UPDATE) d.bus.emit({ type: 'task.alert', taskId: job.of?.id ?? id, kind: 'declared', detail: `review waits for its reviewer #${id}: ${e.why} — ${liftSaid(e.lift)}` });
  };
  const off = d.bus.subscribe((e) => {
    if (!('taskId' in e) || e.taskId !== id) return;
    if (e.type === 'task.failed') finish(err(e.message));
    else if (e.type === 'task.paused') paused(e);
    else if (e.type === 'task.dismissed') finish(err(`reviewer job #${id} was removed`));
    else if (e.type === 'task.done') finish(answerOf(d.store, id, job.wrote ?? '', job.answer ?? 'notes'));
  });
  job.stopped?.addEventListener('abort', left, { once: true });
  if (job.stopped?.aborted === true) { left(); return; }
  try {
    const active: SessionDeps = { ...d, start: (...args) => {
      if (job.current?.() === false) throw new Error('the review loop is stopped');
      d.start(...args);
    } };
    const filed = fileReviewTask(active, brief, 'review', filedOptions(job, (taskId) => { id = taskId; job.onFiled?.(taskId); }));
    if (!filed.ok) finish(filed);
  } catch (error) { finish(err(error instanceof Error ? error.message : String(error))); }
});

const directAsk = async (rung: Rung | null, prompt: string, tokens: number): Promise<Answer> => {
  if (rung === null) return err('no model is signed in to review with');
  const said = await rung.ask(prompt, tokens);
  return said.ok ? ok({ text: said.value, by: rung.name }) : said;
};

/** Findings and check source share one report; the caller executes the source after a clean verdict. */
const briefFor = (job: ReviewerJob, prompt: string, tokens: number): string => job.replay?.originalRequest ?? [
  prompt,
  `${SHORT_JOB} Read only the supplied evidence; ${job.proof === true ? 'return test source and focused commands in the requested JSON. Briefy saves and runs those tests in an isolated writable scratch checkout and returns the source and result as evidence; do not write into the reviewed checkout or execute commands yourself' : 'return findings and any requested review_check in the same report; do not edit files, run checks, or start another review'}. Keep the answer within ${String(tokens)} output tokens.`,
  job.answer === 'findings'
    ? 'Return one report with the requested findings in report.findings and the check source in report.review_check. Use notes for reasoning, not for the check JSON. An explicit empty findings list is a clean verdict after reviewing the evidence; confidence may be omitted or null.'
    : 'Return a report with a short summary and the exact requested JSON answer encoded in notes. Use findings: [] on the outer report; the caller reads the answer in notes.',
].join('\n\n');

/** The request a bounded job is saved under, rebuilt exactly as it is filed. */
export const savedRequest = (job: ReviewerJob, brief: string): Result<ShortJobRequest, string> => {
  const request = attempt(() => filedRequest(brief, filedOptions(job, () => undefined)));
  if (!request.ok) return err(request.error.message);
  return request.value === undefined ? err('the reviewer job has no saved request') : ok(request.value);
};

const requestedSession = async (d: SessionDeps, job: ReviewerJob, brief: string): Promise<Answer> => {
  const request = savedRequest(job, brief);
  if (!request.ok) return request;
  if (job.prepared !== undefined) return inSession(d, job, brief);
  const prior = originalReviewer(d.store, request.value, job.replay);
  if (!prior.ok) return prior;
  if (prior.value === undefined) return inSession(d, job, brief);
  if (pendingJob(prior.value)) return inSession(d, { ...job, replay: prior.value }, prior.value.originalRequest ?? brief);
  const completed = await awaitReviewer(d.store, d.bus, prior.value, job.stopped);
  return completed.ok ? answerOf(d.store, completed.value.id, job.wrote ?? '', job.answer ?? 'notes') : completed;
};

const directReviewer = (job: ReviewerJob): boolean => job.replay === undefined && job.prepared === undefined && !ownCallsInWorkers(job.config(), job.folder);
const reviewerModel = (d: SessionDeps, wrote: string | undefined): string => d.reviewerFor?.(wrote ?? '') ?? '';
/** The quick review of a writer whose model it cannot name: the one it still refuses (`sessionAsk`). */
const unnamedQuick = (job: ReviewerJob, wrote: string | undefined): boolean => job.ownCheck === true && splitIdentity(wrote ?? '').model === '';
/** The session a bounded job is asked in, with its brief and the job as asked — or null where it is a direct call.
 *  **No other model is no review skipped** (the owner's delegate, 2026-11-16, on the plan's "a fresh session can use the
 *  same subscription"): where the reviewer the owner's roles give this writer is the writer's own model, the job runs in
 *  a fresh session on it without the writer exclusion, as the full session already falls back (`review.ts start`).
 *  A fix's re-check and a clean verdict's check were refused there, so one model left its blockers standing for good and
 *  its clean review unrecorded. Another model configured keeps every refusal. The quick review took the same road on
 *  2026-12-03 (`clean-review.ts quickReviewer`); it still refuses a writer whose model it cannot name, and its caller
 *  files the full session for that one. */
export const sessionAsk = (job: ReviewerJob, prompt: string, tokens: number): Result<{ readonly d: SessionDeps; readonly brief: string; readonly job: ReviewerJob } | null, string> => {
  if (directReviewer(job)) return ok(null);
  const d = job.session;
  if (d === undefined) return err('no reviewer worker session is available');
  if (prompt.trim() === '') return err('the reviewer job has no brief');
  const wrote = job.replay?.inputState?.against ?? job.wrote;
  const problem = reviewerUnavailable(wrote, reviewerModel(d, wrote));
  if (problem !== null && unnamedQuick(job, wrote)) return err(problem);
  const asked = problem === null ? job : { ...job, wrote: '' };
  return ok({ d, brief: briefFor(asked, prompt, tokens), job: asked });
};
/** Off preserves the direct ask and every prompt byte; on reads the bounded job's typed answer. */
export const reviewerAsk = async (job: ReviewerJob | undefined, rung: Rung | null, prompt: string, tokens: number): Promise<Answer> => {
  if (job?.current?.() === false) return err('the review loop is stopped');
  const asked = job === undefined ? ok(null) : sessionAsk(job, prompt, tokens);
  if (!asked.ok) return asked;
  return job === undefined || asked.value === null ? directAsk(rung, prompt, tokens) : requestedSession(asked.value.d, asked.value.job, asked.value.brief);
};
