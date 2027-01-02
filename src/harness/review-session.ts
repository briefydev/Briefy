// The review task's one filing path, shared by full branch reviews and bounded reviewer jobs.
import type { EventBus, Stamped } from '../core/events.js';
import { asMode, parseBriefLine, type Mode } from '../core/intent.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { endedEmpty, FOR_AN_UPDATE, liftSaid } from '../core/words.js';
import { columnOf } from '../core/board.js';
import { answerJob } from './worker-answer.js';
import { attempt, err, ok, orThrow, type Result } from '../core/result.js'; import { placeOf } from '../core/hunks.js';
import type { StartTask } from '../tools/types.js';
import { identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import { REVIEW_HEAD, reviewedSpec, splitSpec } from './spec.js';
import { settledScope } from './answers.js';
import { recordedRepair } from './landing.js';
import { shutFor } from './goal-waits.js';
import { announceFiled, nameFiled } from './review-name.js';
import { isShortReview, LEFT_BEHIND, pendingJob, SHORT_REVIEW, type JobInput, type ShortJobRequest } from '../memory/short-jobs.js';
import { quickReview, requestIn, reviewRequest, runReturned, untaken } from './job-request.js';
import { awaitReviewer, originalReviewer, reviewerRefusal } from './reviewer-answer.js';
import { ASIDE, spentOnTask } from './spend.js';
import { isFrom } from '../memory/work-origin.js';
import { writtenBy } from '../memory/origin-text.js';
import { newestVerdict, onBaseOf } from './nothing-ran.js';
import { testsSaid } from './test-files.js';
import { pinnedNote } from '../workers/check-files.js';
import { FINDING_CHECK_ASK } from '../workers/review-check.js';
import { ownsWork } from './work-owner.js';
import { fileChild } from './accounting-parent.js';
import { dependentWhy, notesOf, type ReviewAnswer } from './review-output.js';
import { REQUESTED_GUARD_RULE } from './severity.js';
import { UNREAD_SAID } from '../workers/report.js';
import { moveTask } from './task-row.js';
export { answerIn, askedInFull, reportOf, reviewerOutput, reviewerResult } from './review-output.js';
export { independentReviewAssignments } from './worker-answer.js';

/** The review checks each contract line, rather than judging the worker's headline. */
const REVIEW_ASK = 'Check each thing the request above asks for, in its own words, and every Accept and Omission line, one by one, and name each one the change leaves undone or only partly done as a must-fix that quotes it: a finding the task was given that the diff does not settle is unmet, however much else it fixed; a test rewritten to pass rather than the code fixed leaves its ask undone; and a line that does not apply to this change is no gap. Check that the listed edge cases have tests, and nothing outside the task’s scope changed; report gaps, not style preferences. A departure from what the spec marks as assumed is a nit, never a must-fix: nobody decided it, and a reasonable other choice is not a defect. Worker research, planning records, handoffs, deferrals and acceptance evidence belong in reports or follow-up tasks. Removing those repo artifacts is not loss of the record; retain useful content in the report or a follow-up task. Distinguish them from product documentation and assets explicitly requested by the task.';
const FILE_SCOPE_RULE = 'File:line citations in prose or findings are evidence, not an allowed-file list. Explicit owner Scope lines and Constraints govern edits; otherwise use the files needed for the requested change. Files lists are implementation plans, not exclusive limits.';
const NIT_TEST = 'a missing test is a nit; must-fix is for what breaks the task: a requirement not met, a bug, a security hole.';
const ASKS: readonly string[] = [FILE_SCOPE_RULE, REVIEW_ASK, `Unless the request itself asks for that test, a weak test is a nit at every effort, and ${NIT_TEST}`, REQUESTED_GUARD_RULE];
const clausesOf = (asked: ReturnType<typeof parseBriefLine>, spec: string): readonly string[] => [
  ...(spec === '' ? (asked.constraints.length === 0 ? [] : [`It was told: ${asked.constraints.join(' · ')}`]) : asked.constraints.map((c) => `Constraint: ${c}`)),
  ...(spec !== '' || asked.doneWhen.length === 0 ? [] : [`It had to satisfy: ${asked.doneWhen.join(' · ')}`]),
];
/** `suite`: what the verifier said of the base's test files the change touched (`test-files.ts testsSaid`). */
export type ReviewAt = { /** Where the read its size was measured on begins (`results.ts baseOf`): the range its brief names. */ readonly start?: string; readonly owner?: string; readonly suite?: string; /** What the verifier said of check files the task changed (`workers/check-files.ts pinnedNote`). */ readonly pins?: string; /** What the task's checks kept of its result, and where its sheet is (`kept-shown.ts`). */ readonly kept?: string; /** Declared checks the work was taken with still red (`verifiedRed`). */ readonly red?: string; /** What the reviewer before this one found. */ readonly quick?: readonly import('../core/hunks.js').Finding[]; /** What the reviewer before this one could not read. */ readonly unread?: string; readonly previous?: { readonly tip: string; readonly findings: readonly { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string }[] } };

/** What the verifier said of the base's test files the change touched, for a review that is not handed the whole verdict. */
export const verifiedTests = (store: Pick<Store, 'events'>, row: Pick<TaskRow, 'id'>): string => testsSaid(newestVerdict(store, row.id)?.checks ?? []);
export const verifiedPins = (store: Pick<Store, 'events'>, row: Pick<TaskRow, 'id'>): string => pinnedNote(newestVerdict(store, row.id)?.checks ?? []);
/** The declared checks a task was taken with still red, and whether they were red the same way before it began. */
export const verifiedRed = (store: Pick<Store, 'events'>, row: Pick<TaskRow, 'id'>): string => {
  const v = newestVerdict(store, row.id), red = v?.passed === false ? v.checks.filter((c) => !c.ok && c.warning !== true).map((c) => c.name) : [];
  return red.length === 0 ? '' : `${red.join(', ')}${onBaseOf(store, row.id) === undefined ? '' : ', red the same way before the task began'}`;
};

const reviewRange = (row: Pick<TaskRow, 'origin' | 'base'>, at: ReviewAt): string => {
  const resolution = isFrom(row, 'land');
  const command = resolution || at.previous !== undefined ? 'git log --first-parent --remerge-diff --sparse --format= -p' : 'git diff';
  // A merge fix's resolutions are read from its row's base (`branch-diff.ts askedRange`); other work from where its size was read.
  const base = at.previous?.tip ?? (resolution ? row.base : at.start ?? row.base);
  return base === null || base === '' ? 'Read the branch and the files it touches.' : `Its diff is \`${command} ${base}..HEAD\`; read that and the files it touches.`;
};
const earlierReview = (at: ReviewAt): readonly string[] => at.previous === undefined ? [] : [
  `Previous reviewed tip: ${at.previous.tip}`,
  `Earlier findings:\n${JSON.stringify(at.previous.findings)}`,
  'Review changes since that tip and verify each earlier finding against the current files. Keep any earlier finding that still stands. Exclude changes merely imported from the landing branch. This incremental scope never waives data loss, security holes or broken Done-when requirements on old lines; report those with evidence.',
];
/** What the reviewer who handed the change on found, and what it could not read. */
const reviewerBefore = (at: ReviewAt): readonly string[] => [
  ...(at.quick === undefined || at.quick.length === 0 ? [] : ['The reviewer before you found these and could not settle the change. Check each one against the code, and report it if it holds:', ...at.quick.map((f) => `- ${f.severity} ${placeOf(f)} — ${f.claim}`)]),
  ...(at.unread === undefined ? [] : [`The reviewer before you could not read ${at.unread}. Open it from the branch with the tools you have, and name in unread only what you still cannot read. A file in its own temporary folder went with it: what was left out of this brief, if anything, is named below.`]),
];
/** What the verifier saw that the reviewer reads in the diff: test files of the base, and files of a declared check the task changed. */
const verifierSaw = (at: ReviewAt): readonly string[] => [...(at.suite === undefined || at.suite === '' ? [] : [`The verifier saw test files of the base changed — ${at.suite}. Read that part of the diff and say whether the request asked for it.`]), ...(at.pins === undefined || at.pins === '' ? [] : [`The verifier saw that ${at.pins}. Read that part of the diff and say whether the request asked for it and whether the check still holds the work to what it held before.`]), ...(at.red === undefined || at.red === '' ? [] : [`The work was taken with declared checks still red: ${at.red}. Say whether the task asked for them to pass.`])];
/** Preserve the full review's brief verbatim; short jobs attach their evidence instead of reading git. */
export const reviewLineOf = (row: Pick<TaskRow, 'id' | 'brief' | 'base' | 'origin'>, diff: 'git' | 'attached' = 'git', at: ReviewAt = {}): string => {
  const { line, spec } = splitSpec(row.brief);
  const asked = parseBriefLine(line);
  const resolution = isFrom(row, 'land');
  return [
    `Review the change task #${row.id} made on this branch: ${asked.task}`,
    ...settledScope(row.id, at.owner),
    // What the task made leads, beside the user's words: the reviewer compares the two first (`core/made.ts madeForReview`).
    ...(at.kept === undefined || at.kept === '' ? [] : [at.kept]),
    ...clausesOf(asked, spec), ...writtenBy(row.origin, asked),
    ...line.split('\n').filter((l) => l.startsWith('Scope:')),
    // The spec ends here and the review job begins (`spec.ts REVIEW_HEAD`): the brief caps only the spec above it.
    ...(spec === '' ? [] : [reviewedSpec(spec, asked.doneWhen), REVIEW_HEAD]),
    ...(resolution ? ['Review only the conflict resolutions and subsequent edits this task made; main’s incoming changes and earlier branch work are not this review’s to read. An empty remerge diff means there are no conflict resolution changes to review.'] : []),
    diff === 'attached' ? 'Its diff follows.' : reviewRange(row, at),
    ...verifierSaw(at),
    ...reviewerBefore(at),
    ...earlierReview(at),
    ...ASKS,
    FINDING_CHECK_ASK,
    'Done when: findings listed by severity with file:line, each blocker and must-fix with its check',
  ].join('\n');
};

type SessionDeps = { readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly reviewerFor?: (against: string) => string };
export type ReviewerJob = {
  /** Rechecked at the call boundary after asynchronous prompt preparation. */
  readonly current?: () => boolean;
  readonly session?: SessionDeps;
  readonly from?: string;
  readonly wrote?: string;
  readonly of?: TaskRow;
  readonly replay?: TaskRow;
  readonly inputState?: JobInput;
  readonly onFiled?: (id: string) => void;
  /** Findings jobs read an explicit structured verdict or the older JSON answer in notes. */
  readonly answer?: 'findings';
  /** Test source is returned as JSON; the daemon saves and runs it in its throwaway checkout. */
  readonly proof?: true;
  /** A quick review keeps its writer-exclusion refusal; the full session owns same-model fallback. */
  readonly ownCheck?: true;
  /** What a job reviewing no task of Briefy's is called on its row (`reviewNamed`): a PR review's PR. */
  readonly name?: string;
  /** The loop that awaits this job, stopped: the wait ends with no answer (`inSession`). */
  readonly stopped?: AbortSignal;
};
type Filed = { readonly from?: string; readonly against?: string; readonly of?: TaskRow; readonly replay?: TaskRow; readonly inputState?: JobInput; readonly name?: string; readonly persist?: true; readonly onFiled?: (id: string) => void };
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
const newRow = (d: SessionDeps, row: { readonly line: string; readonly mode: Mode; readonly request: ShortJobRequest | undefined }, o: Filed): Result<string, string> => {
  // A review of a dropped goal's task, or the fix it asks for, is not filed (`goal-waits.ts goalShut`).
  const shut = shutFor(d.store, row.request?.goalId ?? o.of?.goalId);
  if (shut !== null) return err(shut);
  // A review, a fix and a re-check spend the request of the work they answer to (`accounting-parent.ts fileChild`).
  const filed = fileChild(d.store, o.of ?? o.replay, () => d.store.addTaskFrom({ kind: 'review', ref: (o.of ?? o.replay)?.id ?? '' }, row.line, row.mode, { request: row.request, replaces: o.replay?.id }));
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
  if (wrote !== '' && (splitIdentity(by).model === '' || clashes(wrote, by))) return err(dependentWhy(row));
  const notes = notesOf(store, row, answer);
  return notes.ok ? ok({ text: notes.value, by }) : notes;
};

/** Bounded jobs return their JSON to the waiting caller, which alone files the combined verdict. */
export const shortReview = (row: Pick<TaskRow, 'brief'>): boolean => isShortReview(row.brief);

/** What an ending refuses, if it is one: a check that found no change to review refused nothing. */
const refusalIn = (event: Extract<Stamped, { readonly type: 'task.failed' | 'task.paused' }>): string | null => {
  if (event.type === 'task.failed') return endedEmpty(event.message) ? null : event.message;
  return reviewerRefusal(event.taskId, event.why);
};
/** Full sessions publish their refusal on the reviewed row; bounded jobs return it to their waiting caller. */
export const refusedReview = (store: Store, event: Stamped): { readonly of: string; readonly id: string; readonly why: string } | null => {
  if (event.type !== 'task.failed' && event.type !== 'task.paused') return null;
  const why = refusalIn(event);
  if (why === null) return null;
  const row = taskIn(store, event.taskId);
  if (row?.reviewOf === undefined || row.reviewOf === null || asMode(row.mode) !== 'review' || shortReview(row)) return null;
  return { of: row.reviewOf, id: row.id, why };
};

/** **The work a review reads** (`review.ts`): an implement task with a branch, asked for by the developer — never a
 *  review, never a fix a review asked for or a merge resolved between reviewed work (`recordedRepair`). A goal's take asks
 *  a verdict of these alone (`dispose-goal.ts`); the rest are vouched for by the goal's own checks. */
export const reviewable = (store: Pick<Store, 'events'>, row: TaskRow): boolean => row.reviewOf === null && asMode(row.mode) === 'implement' && row.branch !== null && !recordedRepair(store, row);

/** **A short job never outlives the daemon that asked it**: one a worker had is ended, never resumed, and its review, plan
 *  or judgement is asked again at boot. A saved job no worker took (`untaken`) keeps its row and queue place, and the caller
 *  asking again (`asked`) waits on it; a quick review the user paused waits for its `/resume`. */
export const endLeftShortJobs = (store: Pick<Store, 'task' | 'tasks' | 'writeRowEvent' | 'close'>, bus: Pick<EventBus, 'inject'>, asked: readonly string[] = []): void => {
  const read = orThrow(store.tasks());
  const jobs = read.filter((r) => !ownsWork(store, 'task', r.id) && (shortReview(r) || answerJob(r)));
  const interrupted = (r: TaskRow): boolean => r.state !== 'paused' || r.heldBy !== 'user';
  // A quick review no worker took, of a task whose review nobody asks again (`review-left.ts`), would be paid for and unread.
  const early = (r: TaskRow): boolean => untaken(r) && quickReview(r) && !asked.includes(r.targetId ?? '');
  const left = jobs.filter((r) => interrupted(r) && r.state !== 'dropped' && (!untaken(r) || early(r)) && !['done', 'failed'].includes(columnOf(r.state, { waiting: false, review: true })));
  for (const r of left) {
    orThrow(moveTask({ store, bus }, { id: r.id, expectedState: r.state }, { state: 'failed', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked'], summary: LEFT_BEHIND }, { type: 'task.failed', message: LEFT_BEHIND }));
  }
};

const filedOptions = (job: ReviewerJob, onFiled: (id: string) => void): Filed => ({
  ...job, inputState: { ...job.inputState, answer: job.answer ?? 'notes' },
  persist: true, against: job.wrote ?? '', onFiled,
});

/** Each invocation files a separate review-mode task. Completion uses existing events, with no timer or poll. */
const inSession = (d: SessionDeps, job: ReviewerJob, brief: string): Promise<Answer> => new Promise((resolve, reject) => {
  let id = '';
  const finish = (result: Answer): void => { release(); if (id !== '') runReturned(d.store, id); resolve(result); };
  // **Its loop stopped**: the job stays as it stands for the next boot, which asks again (`endLeftShortJobs`), so the wait
  // ends thrown, never read as a failed call. Waited on, the review loop's drain would never finish.
  const left = (): void => { release(); reject(new Error('the review loop is stopped')); };
  const release = (): void => { off(); job.stopped?.removeEventListener('abort', left); };
  // Paused for an update: no answer, and the next daemon asks again. Paused for its route, or a quick review by the
  // user: a wait, not an answer. A spend refusal cannot clear by waiting: the caller ends this review, with no other
  // session.
  const paused = (e: { readonly why: string; readonly lift: string }): void => {
    const refusal = reviewerRefusal(id, e.why);
    if (refusal !== null) finish(err(refusal));
    else if (taskIn(d.store, id)?.heldBy === 'user' && !quickReview(taskIn(d.store, id))) finish(err(`reviewer paused: ${e.why}`));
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

/** Findings share one report, each must-fix with its check; the caller runs a check only after its fix round. */
const briefFor = (job: ReviewerJob, prompt: string, tokens: number): string => job.replay?.originalRequest ?? [
  prompt,
  `${SHORT_REVIEW} Read only the supplied evidence; ${job.proof === true ? 'return test source and focused commands in the requested JSON. Briefy saves and runs those tests in an isolated writable scratch checkout and returns the source and result as evidence; do not write into the reviewed checkout or execute commands yourself' : 'return findings in one report, each must-fix with its check; do not edit files, run checks, or start another review'}. Keep the answer within ${String(tokens)} output tokens.`,
  job.answer === 'findings'
    ? `Return one report with the requested findings in report.findings, each blocker and must-fix with its check. Use notes for reasoning, not for the findings JSON. session and unread are fields of the report itself, never of a finding: session true where a reviewer session should read the branch; unread, ${UNREAD_SAID}. An explicit empty findings list is a clean verdict after reviewing the evidence; confidence may be omitted or null.`
    : 'Return a report with a short summary and the exact requested JSON answer encoded in notes. Use findings: [] on the outer report; the caller reads the answer in notes.',
].join('\n\n');

/** The request a bounded job is saved under, rebuilt exactly as it is filed. */
const savedRequest = (job: ReviewerJob, brief: string): Result<ShortJobRequest, string> => {
  const request = attempt(() => filedRequest(brief, filedOptions(job, () => undefined)));
  if (!request.ok) return err(request.error.message);
  return request.value === undefined ? err('the reviewer job has no saved request') : ok(request.value);
};

const requestedSession = async (d: SessionDeps, job: ReviewerJob, brief: string): Promise<Answer> => {
  const request = savedRequest(job, brief);
  if (!request.ok) return request;
  const prior = originalReviewer(d.store, request.value, job.replay);
  if (!prior.ok) return prior;
  if (prior.value === undefined) return inSession(d, job, brief);
  if (pendingJob(prior.value)) return inSession(d, { ...job, replay: prior.value }, prior.value.originalRequest ?? brief);
  const completed = await awaitReviewer(d.store, d.bus, prior.value, job.stopped);
  return completed.ok ? answerOf(d.store, completed.value.id, job.wrote ?? '', job.answer ?? 'notes') : completed;
};

const reviewerModel = (d: SessionDeps, wrote: string | undefined): string => d.reviewerFor?.(wrote ?? '') ?? '';
/** The quick review of a writer whose model it cannot name: the one it still refuses (`sessionAsk`). */
const unnamedQuick = (job: ReviewerJob, wrote: string | undefined): boolean => job.ownCheck === true && splitIdentity(wrote ?? '').model === '';
/** The session a bounded job is asked in, with its brief and the job as asked. No other model is no review skipped: where
 *  the user's roles give this writer its own model as reviewer, the job runs there in a fresh session without the writer
 *  exclusion, as the full session does (`review.ts start`), or one model's blockers would stand for good. Another model
 *  keeps every refusal, and a writer whose model it cannot name is still refused: its caller files the full session. */
const sessionAsk = (job: ReviewerJob, prompt: string, tokens: number): Result<{ readonly d: SessionDeps; readonly brief: string; readonly job: ReviewerJob }, string> => {
  const d = job.session;
  if (d === undefined) return err('no reviewer worker session is available');
  if (prompt.trim() === '') return err('the reviewer job has no brief');
  const wrote = job.replay?.inputState?.against ?? job.wrote;
  const problem = reviewerUnavailable(wrote, reviewerModel(d, wrote));
  if (problem !== null && unnamedQuick(job, wrote)) return err(problem);
  const asked = problem === null ? job : { ...job, wrote: '' };
  return ok({ d, brief: briefFor(asked, prompt, tokens), job: asked });
};
/** A bounded job, asked in a reviewer's session and read as its typed answer. With no job there is no one to ask. */
export const reviewerAsk = async (job: ReviewerJob | undefined, prompt: string, tokens: number): Promise<Answer> => {
  if (job === undefined) return err('no model is signed in to review with');
  if (job.current?.() === false) return err('the review loop is stopped');
  const asked = sessionAsk(job, prompt, tokens);
  return asked.ok ? requestedSession(asked.value.d, asked.value.job, asked.value.brief) : asked;
};
