import { protectedTaskGoal } from './goal-requirements.js';
import { accountingParent, bindFiledParent } from './accounting-parent.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { inputBasis } from './task-completion.js';
// A structured answer from the existing task runner, in its normal pool, slot and checkpoint loop.
// The caller owns the JSON schema and its retries; the worker's report carries those bytes in notes.
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { TaskRunner } from './tasks.js';
import { identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import { outputPrice } from '../providers/models.js';
import type { Assign, AssignTask, Placement } from './assign.js';
import type { RoleRow } from './roles.js';
import type { RoomCliOffer } from './rooms-api.js';
import { reviewerRung, type ReviewerSelection } from './review-call.js';
import { pausedBy, settled, type Leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { verifyWorktree, type Verification } from './verify.js';
import type { Report } from '../workers/report.js';
import { followHead } from '../workers/head.js';
import type { Leased } from '../workers/pool.js';
import { pendingJob, type ShortJobRequest } from '../memory/short-jobs.js';
import { requestIn, runReturned } from './job-request.js';
import { awaitAnswer, currentAnswer, originalAnswer, type AnswerAt } from './answer-request.js';
import type { Rank } from '../core/semaphore.js';
import { shutFor } from './goal-waits.js';
import { ownersWord } from './answers.js';
import { OWNERS_PRECEDENCE } from './brief.js';
import { handoff } from '../workers/handoff.js';
import { filedFrom } from './fix-line.js';
import { rowSaved } from './row-news.js';

type Sources = Pick<Store, 'events' | 'task' | 'tasks'>;
const legacySource = (store: Sources, taskId: string): ReturnType<NonNullable<Assign['filed']>> => {
  const row = taskIn(store, taskId);
  if (row?.mode !== 'review' || row.reviewOf === null) return undefined;
  const rows = store.tasks();
  if (!rows.ok) throw new Error(`reviewer source could not be read: ${rows.error.message}`);
  return filedFrom(rows.value, row) ?? undefined;
};

/** Read one indexed filing event; legacy full reviews retain their existing row-based source. */
export const reviewSource = (store: Sources | undefined, taskId: string): ReturnType<NonNullable<Assign['filed']>> => {
  if (store === undefined) return undefined;
  const read = store.events(taskId, 1, ['task.created']);
  if (!read.ok) throw new Error(`reviewer source could not be read: ${read.error.message}`);
  const created = read.value[0];
  return created?.type === 'task.created' && created.start !== undefined ? created.start : legacySource(store, taskId);
};

const independentModel = (writer: string, model: string | null): boolean =>
  writer === '' || (model !== null && model !== '' && !sameModel(splitIdentity(writer).model, model));

/** Ranking, recovery and resume share saved writers. */
export const independentReviewAssignments = (assign: Assign, enabled: () => boolean, store?: Sources): Assign & Required<Pick<Assign, 'filed' | 'allowsModel'>> => {
  const rowOf = (taskId: string) => store === undefined ? undefined : taskIn(store, taskId);
  const filed: NonNullable<Assign['filed']> = (taskId) => enabled() ? reviewSource(store, taskId) : undefined;
  const placed = (task: AssignTask): { readonly order: readonly Placement[]; readonly against: string | undefined } => {
    const against = task.against ?? filed(task.taskId)?.against;
    return { against, order: assign.rank(against === undefined ? task : { ...task, against }) };
  };
  const answering = (taskId: string): boolean => {
    const row = rowOf(taskId);
    return row !== undefined && answerJob(row);
  };
  const rank: Assign['rank'] = (task) => {
    // Worker answers expand every authorized route into offers before pinReviewer chooses a model.
    if (task.mode !== 'review' || !enabled() || answering(task.taskId)) return assign.rank(task);
    const { order, against } = placed(task);
    const writer = splitIdentity(against ?? '').model;
    const independent = writer === '' ? order : order.filter((pick) => pick.model !== null && !sameModel(writer, pick.model));
    return independent.length === 0 ? order : independent;
  };
  return {
    ...assign, filed, rank,
    allowsModel: (taskId, model, adapter) => {
      if (assign.allowsModel?.(taskId, model, adapter) === false) return false;
      return independentModel(filed(taskId)?.against ?? '', model);
    },
  };
};

/** `goalId`: the goal this answer plans or judges, named in its task's line. */
export type WorkerAnswer = (prompt: string, at: AnswerAt) => Promise<Result<string, string>>;
type Reviewer = { readonly assign: Pick<Assign, 'rank' | 'pin'> & Partial<Pick<Assign, 'roles'>>; readonly offers: () => readonly RoomCliOffer[] };
export type AnswerDeps = { readonly store: Store; readonly bus: EventBus; readonly runner: Pick<TaskRunner, 'run'> | null; readonly reviewer?: Reviewer };
type Running = AnswerDeps & { readonly runner: Pick<TaskRunner, 'run'> };
/** A saved answer request on its own row; `rank` is its place in the slot queue a restart carried (`restart.ts startKept`). */
type FiledAnswer = { readonly taskId: string; readonly taskAt: number; readonly original: ShortJobRequest; readonly mode: AnswerAt['mode']; readonly rank?: Rank };

/** Read-only answers keep HEAD unchanged, so following it would add an idle poll. */
export const headForAnswer = (lease: Leased, answer: true | undefined): Progress['head'] =>
  answer === true ? { stop: () => Promise.resolve() } : followHead(lease.worktree);

/** A short job that cannot run says why on its row and to its caller. */
export const failedAnswer = (o: Pick<AnswerDeps, 'store' | 'bus'>, taskId: string, message: string): Result<never, string> => {
  if (!rowSaved(o.bus, taskId, o.store.updateTask(taskId, { state: 'failed', fromStates: ['queued', 'running', 'verifying'], summary: message }))) return err('could not save answer failure');
  o.bus.emit({ type: 'task.failed', taskId, message });
  return err(message);
};

/** First run, queued replay and explicit resume all read the same immutable request and restrictions. */
export const answerStart = (original: ShortJobRequest): { readonly brief: string; readonly options: { readonly answer: true; readonly from?: string; readonly against?: string } } => {
  const { from, writers } = original.inputState;
  const against = writers?.at(-1);
  return {
    brief: `${original.originalRequest}\n\nRead only the code needed to answer this request, using the existing paths and evidence first. Do not edit files, commit, run checks, or delegate. Return kind "report" with a short summary, no changes, and notes containing only the exact JSON object requested above.`,
    options: { answer: true, ...(from === undefined ? {} : { from }), ...(against === undefined ? {} : { against }) },
  };
};

/** Filed answers use their canonical request; direct runner answers keep their durable full prompt. */
export const preparedAnswer = (store: Store, p: Progress): Progress => {
  const saved = store.transaction(() => attempt(() => {
    const row = store.task(p.taskId);
    if (!row.ok) throw row.error;
    if (row.value === null) throw new Error(`no task #${p.taskId}`);
    if (row.value.unreadableRequest === true) throw new Error('the saved answer request cannot be read; refusing its board label as a prompt');
    const filed = [row.value.shortRequest, row.value.originalRequest, row.value.operation, row.value.targetId, row.value.fixId, row.value.evidence, row.value.inputState].some((field) => field !== undefined);
    const line = filed ? answerStart(requestIn(row.value)).brief : row.value.brief;
    return { ...p, line, prepared: inputBasis(store, p.taskId), preparedLease: p.lease };
  }));
  if (!saved.ok) throw saved.error;
  return saved.value;
};

/** Answers carry their request whole; checkpoints stay inline, including when the same session is reopened. */
export const answerInput = (store: Store, p: Progress, queued: readonly string[]): string => {
  const owner = [protectedTaskGoal(store, p.taskId), ownersWord(store, p.taskId, queued)].filter((text) => text !== '').join('\n\n');
  return [owner === '' ? '' : `${OWNERS_PRECEDENCE}\n${owner}`, p.line, p.handoffText, p.prev === null ? '' : handoff(p.prev, null).text].filter((part) => part !== '').join('\n\n');
};

const runAnswer = async (runner: Pick<TaskRunner, 'run'>, f: FiledAnswer, assignmentReason?: string): Promise<Result<string, string>> => {
  const { brief, options } = answerStart(f.original);
  const ran = await runner.run(f.taskId, brief, f.mode, { ...options, taskAt: f.taskAt, ...(f.rank === undefined ? {} : { rank: f.rank }), ...(assignmentReason === undefined ? {} : { assignmentReason }) });
  return ran.ok ? ok(ran.value.notes ?? '') : ran;
};

/** The owner's choices for the roles that do code work: the front's chat model and the supervisor are not permission
 *  for a reviewer tier, and a choice that names no model (`/role tester codex-native`) permits none. */
const ownerPermitted = (roles: readonly RoleRow[]): readonly string[] =>
  roles.filter((r) => r.role !== 'front' && r.role !== 'supervisor' && r.by === 'chosen for this role' && splitIdentity(r.model).model !== '').map((r) => r.model);

/** Each ranked route offers its models; with none listed, the route's own model stands. */
const reviewerCandidates = (routes: ReturnType<Assign['rank']>, offers: readonly RoomCliOffer[]) =>
  routes.flatMap((r) => {
    const models = offers.find((a) => a.id === r.adapter)?.models.map((m) => m.model) ?? [];
    return (models.length === 0 ? [r.model ?? ''] : models).map((model) => ({ name: identityOf(r.adapter, model), ask: () => Promise.resolve(err('worker models are never called directly')) }));
  }).toSorted((a, b) => (outputPrice(splitIdentity(a.name).model) ?? Infinity) - (outputPrice(splitIdentity(b.name).model) ?? Infinity));

/** The reviewer role's choice precedes price. */
const reviewerPreference = (roles: readonly RoleRow[], first: ReturnType<Assign['rank']>[number]): string => {
  const configured = roles.find((r) => r.role === 'reviewer')?.model ?? '';
  return configured === '' ? identityOf(first.adapter, first.model) : configured;
};

/** Only ranked routes supply models. Role choices permit alternatives, never additional routes.
 *  The shared picker keeps the reviewer role's model ahead of price; when no unused permitted model qualifies it
 *  takes the cheapest unused one and says so, and with every model a writer's it takes the writer's own model in a
 *  fresh session and says so (`review-call.ts onlyModel`, decision 6). */
const pinReviewer = (o: Reviewer & Pick<AnswerDeps, 'store'>, taskId: string, writers: readonly string[]): Result<ReviewerSelection, string> => {
  const against = writers.at(-1) ?? '';
  const routes = o.assign.rank({ taskId, mode: 'review', against });
  const first = routes[0];
  if (first === undefined) return err('no reviewer model is available');
  const roles = o.assign.roles?.(against) ?? [];
  const preferred = reviewerPreference(roles, first);
  const candidates = reviewerCandidates(routes, o.offers());
  const picked = reviewerRung(candidates, against, { preferred, writers, permitted: ownerPermitted(roles) });
  if (!picked.ok) return picked;
  const pinned = o.assign.pin(taskId, picked.value.identity);
  if (!pinned.ok) return pinned;
  const saved = saveReviewer(o.store, taskId, reviewerExplanation(picked.value));
  return saved.ok ? picked : saved;
};

const reviewerExplanation = (picked: ReviewerSelection): string => `${picked.identity} — ${picked.reason}`;

const saveReviewer = (store: Store, taskId: string, explanation: string): Result<string, string> => {
  // The existing row publisher carries this to live clients. Progress can replace it during the run;
  // runFiled restores it after the runner writes the completed answer.
  // Keep the model beside the reason: a generic "pinned" message loses the reviewer's substitution rule.
  const saved = store.updateTask(taskId, { lastAction: explanation });
  return saved.ok ? ok(explanation) : err(`reviewer selection could not be saved: ${saved.error.message}`);
};

/** **The line of a worker's answer task names its goal** (5a's list, 2026-10-27): "Read the code and plan the goal" said
 *  which goal on no board, and `/kill gN` (`goals.ts kill`), which stops the goal's own tasks, left it running. */
export const answerLine = (mode: AnswerAt['mode'], goalId?: string): string => {
  const goal = goalId === undefined ? 'the goal' : `goal ${goalId}`;
  return mode === 'investigate' ? `Read the code and plan ${goal}` : `Review ${goal} against its Done when`;
};

/** A worker's answer task, by its line: what a goal's planner or judge waits on in the daemon that asked. */
export const answerJob = (r: { readonly brief: string; readonly mode: string }): boolean =>
  (r.mode === 'investigate' || r.mode === 'review') && r.brief === answerLine(r.mode, /\bgoal (g\d+)\b/u.exec(r.brief)?.[1]);

const answerRequest = (prompt: string, at: AnswerAt): ShortJobRequest => ({
  originalRequest: prompt, operation: 'answer', targetId: null, fixId: null,
  goalId: at.goalId ?? null, repo: null, evidence: prompt,
  inputState: { ...(at.from === undefined ? {} : { from: at.from }), ...(at.writers === undefined ? {} : { writers: [...at.writers] }) },
});
const answerModel = (o: Running, f: FiledAnswer): Result<string | undefined, string> => {
  const pinned = f.mode === 'review' && o.reviewer !== undefined ? pinReviewer({ ...o.reviewer, store: o.store }, f.taskId, f.original.inputState.writers ?? []) : ok(null);
  return pinned.ok ? ok(pinned.value === null ? undefined : reviewerExplanation(pinned.value)) : pinned;
};
const runFiled = async (o: Running, f: FiledAnswer): Promise<Result<string, string>> => {
  const parent = accountingParent(o.store, f.original.repo ?? '', { taskId: f.taskId, taskAt: f.taskAt });
  if (!parent.ok) return err(parent.error.message);
  const pinned = answerModel(o, f);
  if (!pinned.ok) return failedAnswer(o, f.taskId, pinned.error);
  const ran = await tryCatch(() => runAnswer(o.runner, f, pinned.value));
  runReturned(o.store, f.taskId);
  if (!ran.ok) return failedAnswer(o, f.taskId, ran.error.message);
  if (!ran.value.ok || pinned.value === undefined || f.mode !== 'review') return ran.value;
  const saved = saveReviewer(o.store, f.taskId, pinned.value);
  return saved.ok ? ran.value : failedAnswer(o, f.taskId, saved.error);
};

const answerParent = (o: Running, at: AnswerAt, prior: TaskRow | undefined): Result<RequestIdentity | undefined, string> => {
  if (prior !== undefined) {
    const parent = accountingParent(o.store, prior.repo ?? '', { taskId: prior.id, taskAt: prior.at });
    return parent.ok ? parent : err(parent.error.message);
  }
  if (at.goalId !== undefined) {
    const parent = accountingParent(o.store, '', { goalId: at.goalId, ...(at.goalAt === undefined ? {} : { goalAt: at.goalAt }), ...(at.parentRequest === undefined ? {} : { request: at.parentRequest }) });
    return parent.ok ? parent : err(parent.error.message);
  }
  return ok(at.parentRequest);
};
const bindAnswerRequest = (store: Store, child: { readonly id: string; readonly repo: string | null }, parent: RequestIdentity | undefined): Result<void, Error> => {
  const bound = bindFiledParent(store, { kind: 'task', id: child.id }, parent);
  if (!bound.ok || parent !== undefined) return bound;
  // Bind standalone legacy roots inside the same filing transaction.
  const root = accountingParent(store, child.repo ?? '', { taskId: child.id });
  return root.ok ? ok(undefined) : root;
};
const runRequested = async (o: Running, prompt: string, at: AnswerAt, prior: TaskRow | undefined): Promise<Result<string, string>> => {
  const original = prior === undefined ? answerRequest(prompt, at) : requestIn(prior);
  const shut = shutFor(o.store, original.goalId); if (shut !== null) return err(shut);
  const line = answerLine(at.mode, original.goalId ?? undefined);
  const parent = answerParent(o, at, prior);
  if (!parent.ok) return parent;
  const pending = Promise.withResolvers<Result<string, string>>();
  let failure = 'answer filing rolled back before it committed';
  const filed = o.store.transaction(() => {
    const current = answerParent(o, at, prior);
    if (!current.ok) return err(new Error(current.error));
    if (JSON.stringify(current.value) !== JSON.stringify(parent.value)) return err(new Error('answer accounting parent changed before filing'));
    const made = o.store.addTask(line, at.mode, original, prior?.id);
    if (!made.ok) return made;
    const bound = bindAnswerRequest(o.store, { id: made.value, repo: original.repo }, parent.value);
    if (!bound.ok) return bound;
    const row = o.store.task(made.value);
    if (!row.ok) return row;
    return row.value === null ? err(new Error('new answer row disappeared')) : ok({ id: made.value, at: row.value.at });
  }, (saved) => {
    void tryCatch(async () => {
      o.bus.emit({ type: 'task.created', taskId: saved.id, brief: line, compiled: null });
      return runFiled(o, { taskId: saved.id, taskAt: saved.at, original, mode: at.mode });
    }).then((result) => { pending.resolve(result.ok ? result.value : err(result.error.message)); });
  }, () => { queueMicrotask(() => { pending.resolve(err(failure)); }); });
  if (!filed.ok) { failure = filed.error.message; pending.resolve(err(failure)); }
  return pending.promise;
};

/** **A planner or judge no worker took before a restart** runs on its own row, as it was asked: its caller, asking again,
 *  awaits that row (`answer-request.ts recoveringAnswer`), and nothing files a second one beside it. */
export const answerAgain = (o: Running, row: TaskRow, rank: Rank | undefined): Promise<Result<string, string>> => {
  const mode = row.mode === 'investigate' || row.mode === 'review' ? row.mode : null;
  if (mode === null || row.operation !== 'answer') return Promise.resolve(failedAnswer(o, row.id, `task #${row.id} is not a saved answer request`));
  return runFiled(o, { taskId: row.id, taskAt: row.at, original: requestIn(row), mode, ...(rank === undefined ? {} : { rank }) });
};

const answerIdentity = (store: Store, at: AnswerAt): Result<AnswerAt, string> => {
  if (at.goalId === undefined || at.goalAt !== undefined) return ok(at);
  const goal = store.goal(at.goalId);
  return !goal.ok || goal.value === null ? err('the answer goal is unavailable') : ok({ ...at, goalAt: goal.value.at });
};

/** No direct-call fallback: a missing worker is an error the planner or goal judge already knows how to show. */
export const answerInWorker = (o: AnswerDeps): WorkerAnswer => async (prompt, at) => {
  const runner = o.runner;
  const identity = answerIdentity(o.store, at);
  if (!identity.ok) return identity;
  at = identity.value;
  if (prompt.trim() === '') return err('the worker was given an empty request');
  const read = originalAnswer(o.store, at, prompt);
  if (!read.ok) return read;
  const prior = read.value;
  if (prior !== undefined && !pendingJob(prior)) return currentAnswer(await awaitAnswer(o.store, o.bus, { ...at, requestId: prior.id }), prior, at);
  if (runner === null) return err('no worker is available to answer');
  const ran = await tryCatch(() => runRequested({ ...o, runner }, prompt, at, prior));
  return leftOr(currentAnswer(ran.ok ? ran.value : err(ran.error.message), prior, at));
};

/** Paused for an update, the daemon is leaving with the caller: no answer at all, so its goal is left as it stands and the
 *  next daemon plans or judges it again (`review-session.ts endLeftShortJobs` ends this job there). Read as an answer,
 *  g165's judge and g166's planner each left their goal waiting on a person (2026-10-28, 12:53 and 13:12). */
const leftOr = (answered: Result<string, string>): Promise<Result<string, string>> =>
  !answered.ok && pausedBy(answered.error) === FOR_AN_UPDATE ? new Promise(() => undefined) : Promise.resolve(answered);

/** The runner's read-only verifier, without a compile, progress poll or check run.
 *  Investigations use the review gate too: an answer may read the repo, never edit or commit it. */
export const verifyAnswer = async (o: Pick<TaskRunnerOptions, 'repo'>, p: Progress, r: Leg): Promise<Result<{ readonly report: Report; readonly verification: Verification }, string>> => {
  const answer = settled(r);
  if (!answer.ok) return answer;
  const checked = await verifyWorktree({ cwd: p.lease.worktree.path, repo: o.repo, base: p.lease.worktree.base, mode: 'review', report: answer.value, jail: p.lease.jail, briefId: p.briefId });
  return checked.passed ? ok({ report: answer.value, verification: checked }) : err(checked.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.evidence}`).join('; '));
};
