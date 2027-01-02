import { nativeRequestAuthority } from './native-authority.js';
import { workerInvocation, workerDispatch } from './worker-invocation.js';
// One leg of a task (§3 task path): the brief or a continuation in, every worker event relayed to the bus,
// the ledger and the board, the last output or error out. The runner in tasks.ts sequences legs.
import { KILL, WORKER } from '../core/budgets.js';
import { PAUSE_END, PAUSE_ENDS, plural, resumeLift, ranLong } from '../core/words.js';
import type { Limits } from '../core/limits.js';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import type { CompletionRef } from '../core/completion.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { faulted, faultIn, tryAgain, withCause, withFault, type Cause, type Fault } from '../core/fault.js';
import { board, moveTask, rowSaved, stopOn, type TaskMoves } from './task-row.js'; import { sayLeftOut, waiting } from './row-news.js';
export { board } from './task-row.js'; export { waiting } from './row-news.js';
import { commitsSeparate } from '../memory/task-filing.js';
import { wayFor } from './merge-way.js';
import type { Semaphore } from '../core/semaphore.js';
import type { Curator } from '../memory/curator.js'; import { toldFor } from '../memory/store-repo.js';
import { taskIn, type Store, type TaskPatch, type TaskRow } from '../memory/store.js';
import { cachedInputRatio } from '../providers/models.js';
import { vendorClosed } from '../providers/retry.js';
import { checkpointFollows, type WorkerEvent } from '../workers/adapter.js';
import type { Net } from './offline.js';
import { keepReported, salvageLeg, salvageOn } from './salvage.js';
import type { createCapacity } from './capacity.js';
import type { Assign, Placement } from './assign.js';
import type { Role } from './roles.js';
import type { LoginRow } from '../providers/native-chat.js';
import { callRoom, dispatchEnded, spentOf, workerDispatchHold, type SpendDispatch } from './spend.js';
import { countTool, relayUsage } from './legs-usage.js';
import type { Quota } from './quota.js';
import type { GateOptions } from './gate.js';
import type { Leased, Pool } from '../workers/pool.js';
import { answersOnly, CUT_SHORT, emptyCheckpoint, FACTS_PROMPT, parseWorkerOutput, reportingEvents, REPORT_PROMPT, REVIEW_PROMPT, type Checkpoint, type Report, type WorkerOutput } from '../workers/report.js';
import type { Answerer } from './answers.js';
import type { Asker } from './ask.js';
import { buildBrief, hostOf, siblingsOf } from './brief.js';
import { lapseChanged } from './file-facts.js';
import { briefLabel } from './identity.js';
import { splitSpec } from './spec.js';
import { legEffort, type Effort } from './effort.js';
import type { Compiler } from './spec-expand.js';
import type { Arbiter } from './arbiter.js';
import { asMarkdown, type Section, type StructuredBrief } from '../workers/render.js';
import { leftOutSaid } from '../workers/brief-rest.js';
import { hasWorked, legWatch, vendorLine } from './silence.js';
import type { ProgressWatch } from './progress.js';
import type { Alert, Spent, TaskWatch } from './watch.js';
import type { Check } from './verify.js';
import { speech, relaySpeech, type Speech } from './worker-speech.js';
import type { DriveTurn } from '../drive/worker.js';
import { waitFor } from '../core/wait.js';
import { CHECKOUT_RECOVERY } from '../core/worker-instructions.js';
import { announceDone, turnRequest, inputResponded, progressAfterTurn, type RequestBasis } from './task-completion.js';
import { paidRequest } from '../memory/task-completion.js';
import { nativeUsageFor } from './native-usage.js';
import { cleanupOf } from '../workers/cleanup.js';
import { declaredChecks, taskDiffBase } from './checks.js';
import type { DeclaredCheck } from '../core/prefer.js';
import type { ConfigPatch } from './choices.js'; import { hasLeft, orLeaves, unlessLeft } from '../workers/sandbox-move.js';

/** `holds`, `slowed` and `doors` are the gate's, which the runner is handed whole (`gate.ts`): what a queued row names
 *  when the machine, the plan's pace or the machine's load, or the door block is what holds it (P14). */
export type TaskRunnerOptions = Pick<GateOptions, 'holds' | 'slowed' | 'doors'> & {
  /** The same per-role sign-in doctor, supplied by boot; synthetic workers need no host login. */
  readonly login?: (pick: Placement, role: Role) => Promise<LoginRow>;
  readonly loginEvents?: EventBus;
  /** The live config: the user's model-fallback answer (`capacity.ts`) and each folder's plan-move answer (`plan-move.ts`). */
  readonly config?: () => Partial<Pick<Config, 'modelFallback' | 'planMoves' | 'context'>>;
  /** Where those answers are kept; absent — a test — they hold for this runner only. */
  readonly save?: (patch: ConfigPatch) => Promise<void>;
  /** The daemon's WIP semaphore, shared by every repo it serves (§13). */
  readonly slots: Semaphore;
  readonly store: Store;
  readonly bus: EventBus;
  readonly pool: Pool;
  readonly asker: Asker;
  /** Questions the developer answers, from one place (P1): a checkpoint's open questions and the ones a worker
   *  raises mid-turn are the same question path, and only one of them may hold the memory of a late answer. */
  readonly answerer: Answerer;
  readonly curator: Curator;
  /** Who takes a task and why (A6): the order to try, and the line the row shows. */
  readonly assign: Assign;
  /** What each vendor's window has left (§10), and how long a shut one stays shut (P14): a task queues behind a
   *  429 rather than failing into it. */
  readonly quota: Quota;
  /** The repo these tasks belong to: no brief and no answer may carry another repo's memory (A7, A8). */
  readonly repo: string;
  /** Whether what this work's workers are told is the user's own words alone (`work-origin.ts ownContext`). */ readonly ownContext?: (id: string) => boolean; /** Whether it is known to be the user's own alone. */ readonly traced?: (id: string) => boolean;
  /** This repo's limits as they stand: what the fan-out line promises and what a day may cost. Read at every use, so a
   *  number the user changes holds from the next spawn. */
  readonly limits: () => Limits;
  /** One task line → a spec of six parts, once, before the first leg (M17 E1). Absent in an eval and on a
   *  machine with no login; then the line travels as it always did and the verifier has no acceptance to run. */
  readonly compile?: Compiler;
  /** The judge a refused report goes to (fix 3, `recourse.ts`). Absent — an eval, a test — the gate answers what
   *  the loop answered: back until the retries are spent, and never a third round on the same failure. */
  readonly judge?: Arbiter;
  /** Whether nobody is asked here — the dial at full-auto (`never.ts nobodyAskedFor`) — so
   *  the judge's `ask` is not on offer and no card goes up that nobody would answer. Absent reads as somebody is. */
  readonly nobodyAsked?: (by?: { readonly open?: boolean | undefined }) => boolean;
  /** Whether a worker's commands run with no card, held by its sandbox alone: on every dial but manual, of one that has a sandbox. */ readonly commandsUnasked?: (by: { readonly open?: boolean | undefined }) => boolean;
  /** A run task's checks in the paired Chrome at its report (T5, `browse-run.ts`), on the task's port and brief.
   *  Absent — an eval, a test — and a run task verifies as it always did. */
  readonly browse?: (p: { readonly taskId: string; readonly port: number; readonly brief: string; readonly cwd: string; readonly mode: Mode; readonly open?: true | undefined; readonly drive?: Result<DriveTurn, string> }) => Promise<readonly Check[]>;
  /** **The effort chosen for this repo**, read as every leg starts; null where none is, and the leg's CLI keeps the
   *  level its own settings give it. Absent — an eval, a test — reads the same. */
  readonly effort?: () => Effort | null;
  /** How long a turn may go silent before its session is replaced from its checkout (`WORKER.turnTimeoutMs`); a test seam. */
  readonly turnMs?: number | undefined;
  /** Current worker allowance, reread after tuning and immediately before dispatch. */
  readonly spendAllowed?: ((p: Progress, dispatch: SpendDispatch) => string) | undefined;
  /** A closed consumer triggers exact durable source reconciliation, never an EOF refund. */
  readonly spendSettled?: ((p: Progress, dispatch: SpendDispatch) => void) | undefined;
  /** How the network is asked after a leg ended offline (`offline.ts`); a test seam — absent, the vendor's API is. */
  readonly net?: Net | undefined;
  /** Every harness turn, checkpoint asks too, shares the task's model recovery policy; `delivered`: its worker answered. */
  readonly recover?: (p: Progress, input: string, turn: (p: Progress, input: string, delivered?: () => void) => Promise<Leg>) => Promise<{ readonly p: Progress; readonly leg: Leg }>;
  /** A turn's vendor is retrying or waiting: its model is down, for the fallback card and the next session (`capacity.ts down`). */
  readonly unreachable?: ReturnType<typeof createCapacity<Progress>>['down'];
  /** A turn's vendor says its model has no room and tries again by itself: the user is asked once what a task may do. */
  readonly crowded?: ReturnType<typeof createCapacity<Progress>>['crowded'];
};

type LegEnv = Pick<TaskRunnerOptions, 'store' | 'bus' | 'effort' | 'turnMs' | 'recover' | 'unreachable' | 'crowded' | 'spendAllowed' | 'spendSettled'> & Partial<Pick<TaskRunnerOptions, 'asker' | 'nobodyAsked'>>;

/** `touched`: this worker did something for the task. An interrupted turn ends with no output and no usage (a
 *  terminal worker's stop hook does not fire for an interrupt), so work leaves its own trace on the way past. */
export type Leg = { readonly kept?: string | null; readonly cleanup?: string; readonly admission?: string; readonly requestDelivered?: boolean; readonly request?: string; readonly requestBrief?: string; readonly requestTold?: number; readonly output: WorkerOutput | null; readonly error: string | null; readonly contextTokens: number | null; readonly window: number | null; readonly touched: boolean; /** Inactivity expired: replace the session from its checkout without asking it for a checkpoint. */ readonly timedOut?: boolean; /** What its error's maker said it in, beside the error's words (`core/fault.ts`). */ readonly fault?: Fault | undefined; /** What ended it, where its vendor said so as data. */ readonly cause?: Cause | undefined; /** What this leg **spent** (`spentOf`), which the task's token budget sums — never `contextTokens`, the size of one request. */ readonly spent: Spent };

/** A leg before its first usage event: nothing read, at the table's typical discount rather than a 1 nobody chose. */
const NOTHING_SPENT: Spent = { raw: 0, weighted: 0, cacheRatio: cachedInputRatio(null) };
const failedLeg = (error: string): Leg => ({ output: null, error, contextTokens: null, window: null, touched: false, spent: NOTHING_SPENT });

/** Two readings summed. The newest weight stands: a leg's usage events are one served model's, and a change under
 *  the task is the watch's `model-mismatch`, said on the row. */
const addSpent = (a: Spent, b: Spent): Spent => ({ raw: a.raw + b.raw, weighted: a.weighted + b.weighted, cacheRatio: b.cacheRatio });

/** What a leg's output *means*, for the runner that sequences them. */
export type Paused = { readonly cp: Checkpoint; readonly contextTokens: number | null; readonly window: number | null; /** A silent session is replaced from its checkout, without a checkpoint ask (`tasks.ts`). */ readonly fresh?: true; /** …and the worker that replaces it takes up its conversation, where it can. */ readonly keep?: true; /** The runner cut the turn short to ask for this checkpoint (`parking.ts checkpoint`). */ readonly asked?: true; /** Why its session was ended, for the row (`rotation.ts`). */ readonly why?: string };

/** Git is durable even when the vendor cannot answer a checkpoint request. */
export const fromCheckout = (p: Progress, r: Leg): { readonly p: Progress; readonly paused: Paused; readonly leg: Leg } => {
  const remaining = (p.prev?.remaining ?? [splitSpec(p.line).line]).filter((line) => line !== CHECKOUT_RECOVERY);
  const cp = { ...(p.prev ?? emptyCheckpoint({ goal: splitSpec(p.line).line })), needs_answer: [], open_questions: [], remaining: [CHECKOUT_RECOVERY, ...remaining] };
  return { p, paused: { cp, contextTokens: r.contextTokens, window: r.window, fresh: true, ...(p.retaken === true && !hasLeft(p.lease) ? {} : { keep: true }), ...(r.error === null || hasLeft(p.lease) ? {} : { why: r.error }) }, leg: { ...r, output: cp, error: null, cause: undefined, touched: true } };
};
/** What a leg says that ended because its worker left for the sandbox: no failure, and gone on from as a silent one's is. */
const LEFT = 'its worker was closed: the task goes on in the sandbox';
/** An output given before the worker left stands: nobody else had spoken yet. */
const leftSaid = (p: Progress): string | null => (hasLeft(p.lease) ? LEFT : null);
const silent = (quiet: ReturnType<typeof legWatch>, turnMs: number): string | null => quiet.startupError() ?? (quiet.fired() ? ranLong(turnMs) : null);
/** A silent leg's spend is counted as an ask's, never as a leg. */
export const charged = (p: Progress, r: Leg): void => { if (r.timedOut === true) p.watch.ask(r.spent); else p.watch.leg(r.spent); };

/** A leg that ended on `report` and spent nothing: what checks cut by an update read again (`update-leave.ts`). */
export const reportLeg = (report: Report): Leg => ({ output: report, error: null, contextTokens: null, window: null, touched: false, spent: NOTHING_SPENT });

export const settled = (r: Leg): Result<Report, string> => (r.output?.kind === 'report' ? ok(r.output) : faulted(r.error ?? 'no output', r));

export const pausedOf = (r: Leg): Paused | null => (r.error === null && r.output?.kind === 'checkpoint' ? { cp: r.output, contextTokens: r.contextTokens, window: r.window } : null);

/** **What the run that goes on reads first after a checkpoint the runner asked for** (row 41): the runner cut the turn
 *  short to ask — a tell, a switch, an alert, the CLI's turn cap — and the vendor's CLI ends the call it cut in the
 *  user's name (`workers/report.ts CUT_SHORT`). Said at the ask, and again here: the session reads its own transcript,
 *  and a switched-to worker reads a checkpoint written right after that refusal. A checkpoint the worker wrote on its
 *  own cut nothing, and says nothing of it. */
export const cutShort = (paused: Paused): string => (paused.asked === true ? `${CUT_SHORT}\n` : '');

export const parseCheckpoint = (text: string | null): Checkpoint | null => {
  const out = text === null ? null : parseWorkerOutput(text);
  return out?.kind === 'checkpoint' ? out : null;
};

export type Progress = {
  readonly prepared?: RequestBasis | undefined; readonly preparedLease?: Leased | undefined; readonly request?: string; readonly requestTold?: number; readonly requestLease?: Leased; readonly requestBrief?: string;
  readonly stopRevision?: number;
  readonly taskId: string;
  /** Its worker took up a silent one's conversation and has done nothing yet: silent or refused, the next starts anew. */ readonly retaken?: boolean;
  readonly lease: Leased;
  readonly line: string;
  readonly mode: Mode;
  readonly handoffText: string;
  readonly prev: Checkpoint | null;
  readonly rotations: number;
  /** The effort a switch chose for this task (row 50), over the dial's; undefined where the dial decides. */
  readonly effort?: string | undefined;
  readonly watch: TaskWatch;
  /** The declared check watching the worktree for the whole task (M11.4). */
  readonly progress: ProgressWatch;
  /** What keeps this task's branch on the worker's latest commit, and says the last word when it stops
   *  (1.40, `workers/head.ts`). */
  readonly head: { readonly stop: () => Promise<void> };
  /** This task's signed identity (§5): what the worker names back in its report, and what the verifier checks
   *  the claim against. '' for a task that reaches the runner without one, which carries no claim to make. */
  readonly briefId: string;
  /** **Which leg this is**, on every ledger row it writes (the drive's row 6): `builder`, or the task's own
   *  mode where that is the work. It rides the Progress because that is what a rotation carries. */
  readonly role: string;
};

export const requestLine = (p: Pick<Progress, 'line' | 'requestBrief'>): string => p.requestBrief ?? p.line;

/** The one spelling of a pause's outcome, written by the runner and read back here (R7): `paused <who>; /resume to
 *  continue`. `pausedBy` reads who out of it, or null for anything that is not a pause. */
const PAUSED = new RegExp(`^paused (.+?); (?:${PAUSE_ENDS.map((end) => end.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')).join('|')})$`, 'u');
export const pausedOutcome = (why: string): string => `paused ${why}; ${PAUSE_END}`;
export const pausedBy = (error: string): string | null => PAUSED.exec(error)?.[1] ?? null;
/** The user's pause of a row no worker is on: words, news and hold in one move. */ export const pausedOnRow = (o: TaskMoves, id: string, why: string): Result<void, Error> => moveTask(o, id, { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked'], summary: pausedOutcome(why), lastAction: '', heldBy: 'user' }, { type: 'task.paused', why, lift: resumeLift(id) });

/** What `/pause` says of a queued task: by the gate for one waiting on a slot, and by `pauseIdle` for one with no run. */
export const queuedPaused = (taskId: string): string => `task #${taskId} was queued; it is paused and starts only when you /resume ${taskId}`;

/** A queued task with no run under way, paused where it stands: the row says so, and only a `/resume` starts it. Null
 *  for any other row — a running one is the worker's to pause at its checkpoint. */
export const pauseIdle = (o: TaskRunnerOptions, row: TaskRow | undefined, why: string): Result<string, string> | null => {
  if (row?.state !== 'queued') return null;
  announce(o, row.id, err(pausedOutcome(why)), '');
  return ok(queuedPaused(row.id));
};

/** **One run of a task at a time** (row 41): a task is under way in `going` from the moment a run of it is asked for until
 *  that run ends, its wait for a slot included, and another asked for in that while is refused in `busy`'s words. */
export const oneRun = <T>(going: Map<string, Promise<Result<T, string>>>, taskId: string, busy: string, run: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  if (going.has(taskId)) return Promise.resolve(err(busy));
  const { promise, resolve, reject } = Promise.withResolvers<Result<T, string>>(); const pending = promise.finally(() => going.delete(taskId)); going.set(taskId, pending);
  // Own the run before admission, without deferring the slot queue beyond the repo's attach.
  try { resolve(run()); } catch (error) { reject(error); }
  return pending;
};

const announceFailure = (o: Pick<TaskRunnerOptions, 'store' | 'bus'> & { readonly ownerStop?: true }, taskId: string, message: string, fault: Fault | undefined): Result<void, Error> => {
    // The end of a task replaces whatever the row was saying: a parked reason under `failed` read as still parked.
    const pause = pausedBy(message);
    // A pause is not a failure, and it is said as itself (row 8): the row, the room and the notice all read the
    // event's name, and a pause that rode `task.failed` drew "failed" on every one of them.
    const saved = pause === null
      ? moveTask(o, taskId, { state: 'failed', fromStates: o.ownerStop === true ? ['queued', 'running', 'verifying', 'paused', 'blocked'] : ['queued', 'running', 'verifying'], summary: message, lastAction: '' }, { type: 'task.failed', message, ...withFault(fault), ...stopOn(o.store, taskId) })
      : moveTask(o, taskId, { state: 'paused', fromStates: ['queued', 'running', 'verifying'], summary: message, lastAction: '' }, { type: 'task.paused', why: pause, lift: resumeLift(taskId) });
    if (!rowSaved(o.bus, taskId, saved)) {
      const row = o.store.task(taskId);
      if (row.ok && row.value !== null && ['queued', 'running', 'verifying'].includes(row.value.state)) board(o, taskId, { lastAction: `completion blocked: ${message}` });
      return saved;
    }
    return ok(undefined);
};

/** The task really is over: its row and the news in one write (`task-row.ts`), its report or its reason on the row. */
export const announce = (o: Pick<TaskRunnerOptions, 'store' | 'bus' | 'curator' | 'repo'> & { readonly session?: Pick<TaskPatch, 'reopen'> | null; readonly completion?: CompletionRef; readonly ownerStop?: true }, taskId: string, outcome: Result<Report, string>, workerId: string): Result<void, Error> => {
  if (!outcome.ok) return announceFailure(o, taskId, outcome.error, faultIn(outcome));
  return announceDone(o, taskId, outcome.value, workerId);
};

/** **What streams between a worker's calls, said live** and never kept: its thought and the vendor's estimate of it, the call
 *  its model is writing, a running call's latest output. Its words are `speech`'s (`worker-speech.ts`). */
type Streamed = Extract<WorkerEvent, { type: 'thinking' | 'calling' | 'progress' | 'modelTime' }>;
const isStreamed = (ev: WorkerEvent): ev is Streamed => ev.type === 'thinking' || ev.type === 'calling' || ev.type === 'progress' || ev.type === 'modelTime';
const streamedOn = (bus: LegEnv['bus'], who: { readonly taskId: string; readonly workerId: string }, ev: Streamed): void => {
  if (ev.type === 'thinking') bus.emit({ type: 'worker.thinking', ...who, subject: ev.subject, ended: ev.ended, tokens: ev.tokens ?? 0 });
  else if (ev.type === 'calling') bus.emit({ type: 'worker.calling', ...who, callId: ev.id, name: ev.name, input: ev.input, lines: ev.lines });
  else if (ev.type === 'modelTime') bus.emit({ ...ev, type: 'worker.modelTime', ...who });
  else bus.emit({ type: 'worker.progress', ...who, id: ev.id, lines: [...ev.lines] });
};

const retrying = (o: LegEnv, p: Progress, ev: Extract<WorkerEvent, { type: 'retry' }>): void => {
  if (ev.cause?.kind === 'capacity') o.crowded?.(p, ev.reason);
  const model = p.lease.model ?? 'selected model', line = `${model}: ${ev.reason}`;
  if (ev.again === true) { board(o, p.taskId, { lastAction: line }); return; }
  // Typed: a wait of no kind on a running task is counted as one for a slot (`slot-waits.ts`).
  waiting(o, p.taskId, line, { wait: waitFor.vendor(model), dropped: vendorClosed(ev.reason) ? p.lease.adapter : undefined });
};
const relay = (o: LegEnv, p: Progress, ev: Exclude<WorkerEvent, { type: 'text' }>, said: Speech): void => { if (ev.type === 'error' && ev.diagnostic !== undefined) o.bus.emit({ type: 'task.worker-outcome', taskId: p.taskId, workerId: p.lease.worker.id, outcome: 'no-report', diagnostic: ev.diagnostic }); if (ev.type === 'retry') retrying(o, p, ev); else if (ev.type === 'unmodeled') o.bus.emit({ type: 'worker.unmodeled', taskId: p.taskId, workerId: p.lease.worker.id, kind: ev.kind, text: ev.text, ...(ev.known === true ? { known: true } : {}) }); else relayWork(o, p, ev, said); };

const relayWork = (o: LegEnv, p: Progress, ev: Exclude<WorkerEvent, { type: 'text' | 'retry' | 'unmodeled' }>, said: Speech): void => {
  const { taskId } = p;
  const workerId = p.lease.worker.id;
  if (isStreamed(ev)) {
    streamedOn(o.bus, { taskId, workerId }, ev);
    return;
  }
  switch (ev.type) {
    case 'tool':
      o.bus.emit({ type: 'worker.tool', taskId, workerId, name: ev.name, input: ev.input, parent: ev.parent, id: ev.id, ...said.after() });
      countTool(p);
      board(o, taskId, { lastAction: ev.name });
      return;
    case 'result':
      // Its test run too, where its output was one (design #286 slice 9).
      o.bus.emit({ ...ev, type: 'worker.result', taskId, workerId, lines: [...ev.lines] });
      return;
    case 'image':
      o.bus.emit({ type: 'worker.image', taskId, workerId, id: ev.id, png: ev.png, width: ev.width, height: ev.height });
      return;
    case 'usage':
    case 'context':
      relayUsage(o, p, ev);
      return;
    case 'quota':
      o.bus.emit({ ...ev, type: 'worker.quota', adapter: workerId.replace(/-\d+$/u, '') });
      return;
    case 'output': case 'error': return;
  }
};


/** Check the served model before a leg ends. */
const watched = (p: Progress, ev: WorkerEvent, onAlert: (a: Alert) => void): void => {
  const alert = ev.type === 'usage' ? p.watch.model(ev.model) : null;
  if (alert) onAlert(alert);
};

export type LegOptions = { readonly input: string; readonly onAlert: (a: Alert) => void; readonly reply?: ((event: WorkerEvent, basis?: RequestBasis, lease?: Leased) => void) | undefined; readonly checkpoint?: boolean };

const tuned = async (o: LegEnv, p: Progress): Promise<void> => {
  if (p.lease.worker.tune === undefined) return;
  // The task's own effort, else the one chosen here; with neither, no call at all, so the CLI keeps its own level.
  const chosen = o.effort?.() ?? null;
  if (p.effort !== undefined) await p.lease.worker.tune({ effort: p.effort });
  else if (chosen !== null) await p.lease.worker.tune({ effort: legEffort(chosen, p.lease.model) });
};

/** `reply`, and `delivered` told once, at the worker's first answer to its input: what a daemon killed mid-leg has heard. */
const firstAnswer = (reply: LegOptions['reply'], delivered?: () => void): LegOptions['reply'] => { let answered = false; return (ev, basis, lease) => { if (!answered && inputResponded(ev)) { answered = true; delivered?.(); } reply?.(ev, basis, lease); }; };
export const leg = async (o: LegEnv, p: Progress, options: LegOptions): Promise<Leg & { readonly on: Progress }> => {
  // Reopened conversations and checkpoint-fresh sessions may remember an earlier brief. The identity used
  // by the report boundary must reach the model on every leg, including verifier feedback and recovery.
  const turn = (on: Progress, input: string, delivered?: () => void): Promise<Leg> => { const request = turnRequest(o.store, on, input, options.checkpoint); return request.ok ? tunedLeg(o, on, { ...options, input: request.value.input, reply: firstAnswer(options.reply, delivered) }, request.value) : Promise.resolve(failedLeg(request.error.message)); };
  const ran = o.recover === undefined ? { p, leg: await turn(p, options.input) } : await o.recover(p, options.input, turn);
  return { ...await salvageLeg(o, ran.p, ran.leg, options), on: { ...progressAfterTurn(ran.p, ran.leg), ...(ran.leg.touched ? { retaken: false } : {}) } };
};

/** A turn at the task's effort: none on a worker that left, whose input goes to the next. */
const tunedLeg: typeof oneLeg = async (o, p, options, request) => { await unlessLeft(p.lease, () => tuned(o, p)); return hasLeft(p.lease) ? { ...failedLeg(LEFT), timedOut: true } : oneLeg(o, p, options, request); };
/** One worker turn: relay every event to the bus, the ledger and the board; keep the last output or error. */
const oneLeg = async (o: LegEnv, p: Progress, { input, onAlert, reply = () => undefined, checkpoint }: LegOptions, request: { readonly request: string; readonly brief: string; readonly told: number }): Promise<Leg> => {
  const dispatch = workerDispatch(p, paidRequest(o.store, p.taskId, request.request, checkpointFollows(checkpoint)));
  const stopped = workerDispatchHold(o, p, dispatch), room = callRoom(o, p, dispatch);
  if (stopped !== '') return { ...failedLeg(stopped), admission: stopped };
  let output: WorkerOutput | null = null, kept: string | null = null;
  let error: string | null = null, fault: Fault | undefined, cause: Cause | undefined;
  let contextTokens: number | null = null, window: number | null = null;
  let touched = false, received = false;
  let spent = NOTHING_SPENT; const answered = (): boolean => output !== null;
  const turnMs = o.turnMs ?? WORKER.turnTimeoutMs;
  const quiet = legWatch(p.lease.worker, { limitMs: turnMs, bus: o.bus }, () => (o.asker?.waitedOn(p.taskId).length ?? 0) > 0 || p.lease.worker.waitsTurn?.() === true, (model, reason) => { waiting(o, p.taskId, vendorLine(p.lease.model ?? model, reason), { wait: waitFor.vendor(p.lease.model ?? model) }); o.unreachable?.(p, reason); });
  const said = speech(o.bus, { taskId: p.taskId, workerId: p.lease.worker.id });
  const ran = await tryCatch(async () => {
    for await (const ev of reportingEvents(p.lease.worker, input, { signal: orLeaves(p.lease, quiet.signal), tree: p.lease.worktree, forkedAt: async () => { const base = await taskDiffBase(p.lease, taskIn(o.store, p.taskId)); return base.ok ? base.value : ''; }, answersOnly: answersOnly({ mode: p.mode, answer: p.lease.answer }), beforeReport: async (report) => { const saved = await keepReported(o, p, report, quiet.signal); if (saved.ok) kept = saved.value; return saved; }, salvage: salvageOn(p, { checkpoint }), nativeUsage: nativeUsageFor(o, p), invocation: workerInvocation(o, p, dispatch), ...(p.lease.worker.capability.controls.spendCap === 'hard' ? { callRoom: room.check } : {}), nativeRequest: nativeRequestAuthority(o.store, p.taskId, request.request) })) {
      quiet.seen(ev);
      received = inputResponded(ev) || received; reply(ev, request, p.lease);
      touched = hasWorked(ev) || touched;
      if (ev.type === 'output') output = ev.output;
      else if (ev.type === 'error') ({ message: error, fault, cause } = ev);
      else if (ev.type === 'usage') {
        contextTokens = ev.contextTokens;
        // A turn cut short, as a push cuts one, can name no window: the one named earlier in the leg still holds, so
        // the checkpoint is measured against the window the push was.
        window = ev.window ?? window;
        // The served model's discount when the vendor names one, the spawned model's when it does not (the row
        // carries the same two, in the same order), the table's typical one for a model it has never priced.
        spent = addSpent(spent, spentOf(ev.usage, cachedInputRatio(ev.model ?? p.lease.model)));
      }
      // Words are said whole sentences at a time — never a stored delta on the bus — and a thought between the pieces
      // of a sentence does not end it.
      relaySpeech(said, ev, (event) => { relay(o, p, event, said); });
      watched(p, ev, onAlert);
    }
  });
  said.end();
  quiet.stop(); dispatchEnded(o, p, dispatch);
  const cut = answered() ? silent(quiet, turnMs) : leftSaid(p) ?? silent(quiet, turnMs);
  if (cut !== null) [error, fault, cause] = [cut, undefined, undefined];
  else if (!ran.ok) [error, fault, cause] = [`worker threw: ${ran.error.message}`, tryAgain('The agent’s program stopped', `It quit in the middle of the task (${ran.error.message}).`), undefined];
  return { ...cleanupOf(ran), requestDelivered: received, request: request.request, requestBrief: request.brief, requestTold: request.told, kept, output, error, contextTokens, window, touched, spent, ...(cut === null ? {} : { timedOut: true }), ...withFault(fault), ...withCause(cause), ...room.refused() };
};

/** Said only where the person set a lower limit than Briefy's own. */
const fanOutRule = (fanOut: number): readonly string[] => fanOut >= KILL.fanOut ? [] : [`You may start at most ${plural(fanOut, 'subagent')}; one more is refused.`];

/** What the worker hands back: a review's findings, else the report — with the facts it used where its brief cites any. */
const contractFor = (mode: Mode, brief: { readonly cites: boolean }): string => mode === 'review' ? REVIEW_PROMPT : brief.cites ? `${REPORT_PROMPT} ${FACTS_PROMPT}` : REPORT_PROMPT;

const generatedContext = async (o: TaskRunnerOptions, p: Progress): Promise<{ readonly siblings: readonly string[]; readonly checks: readonly string[]; readonly separate: boolean }> => {
  const { repo, base, path } = p.lease.worktree;
  await lapseChanged(o.store, { repo: o.repo, cwd: repo, base });
  // Asked for and not overridden: only then is it a fact of how this work lands.
  const separate = p.mode === 'implement' && commitsSeparate(o.store, p.taskId).separate && (await wayFor(o.repo, { kind: 'task', separate: true })) !== 'squash';
  return { separate, siblings: siblingsOf(o.store, p.taskId, p.lease.open === true || o.ownContext?.(p.taskId) === true ? (id) => o.traced?.(id) === true : undefined), checks: (await declaredChecks(path, base)).checks.map(checkSaid) };
};
/** A declared check as the worker reads it: its command, and the files it covers where the repo says. */
const checkSaid = (c: DeclaredCheck): string => `- ${c.name}: \`${c.run}\`${c.covers === undefined ? '' : ` · covers ${c.covers.join(', ')}`}`;

/** The whole brief for a leg that starts a session: memory, siblings, handoff, the user's word above the task, the
 *  task, and the output contract for the mode. A fact about a file somebody changed since is lapsed first, in one git
 *  call (`file-facts.ts`). `queued`: the tells this leg hands over in `## from the user` instead, read once the
 *  brief is built — a tell said while it was being built is queued too — so a tell to the run reaches its worker once,
 *  never in a brief as well. */
export const briefFor = async (o: TaskRunnerOptions, p: Progress, queued: () => readonly string[] = () => []): Promise<string> => {
  const context = await generatedContext(o, p); sayLeftOut(o, p.taskId);
  const brief = buildBrief(toldFor(o, p.taskId, p.lease), { ...context, line: p.line, handoff: p.handoffText, mode: p.mode, repo: o.repo, taskId: p.taskId, queued: queued(), host: hostOf(p.lease), rulesLoaded: p.lease.worker.capability.rulesLoaded === true });
  // A rule that did not fit the cap never reaches the worker, and until this said so it was indistinguishable
  // from one the worker read and obeyed — the oldest dropping first, silently (A3). This is the moment it is
  // true: the brief is being handed over. The names travel with the event, not just the count (R29).
  const lost = brief.droppedItems['rules'] ?? [];
  if (lost.length > 0) o.bus.emit({ type: 'memory.dropped', taskId: p.taskId, rules: lost.map((t) => t.replace(/^- /u, '')) });
  // Structure travels; the adapter says it (A12). The task's own clauses come back off the assembled brief with
  // the same parser every other reader uses, so the intent the worker is given is the intent everyone else sees.
  const parts = split(sectionsOf(brief.text));
  const structured: StructuredBrief = {
    // From the task's own line, not the assembled text whose line 0 is the `## task` heading; without the spec,
    // which `buildBrief` already gave its own segment.
    intent: { ...parseBriefLine(splitSpec(p.line).line), mode: p.mode },
    ...parts,
    // After the task: the brief id differs for every task, and the bytes in front of the ask are what a vendor's cache hits.
    context: [...parts.context, ...(await leftOutSaid(p.lease.jail.scratch, brief.left, p)), ...(p.briefId === '' ? [] : [{ name: 'brief', text: briefLabel(p.briefId) }])],
    rules: [...linesOfRules(brief.text), ...fanOutRule(o.limits().fanOut)],
    contract: contractFor(p.mode, brief),
  };
  return (p.lease.worker.capability.render ?? asMarkdown)(structured);
};

/** The assembled brief's segments, in the order it wrote them. `assembleBrief` writes `## name` headings, so
 *  this reads back exactly what it wrote (R7 — one grammar, not two). */
const sectionsOf = (text: string): readonly Section[] =>
  text.split(/^## /mu).slice(1)
    .map((block) => {
      const [name = '', ...rest] = block.split('\n');
      return { name: name.trim(), text: rest.join('\n').trim() };
    })
    .filter((s) => s.text !== '');

const RULES_SEGMENT = 'rules';
const TASK_SEGMENT = 'task';

/** The house rules as lines, so they join the standing rules in one `## Rules` section rather than arriving as
 *  a second heading that differs from it only in case. */
const linesOfRules = (text: string): readonly string[] => (sectionsOf(text).find((s) => s.name === RULES_SEGMENT)?.text ?? '').split('\n').filter((l) => l.trim() !== '');

/** Where the stable head ends: `assembleBrief` puts every stable segment in front of the task (M17 E6), so the
 *  sections above `task` are the prefix and the ones below it are this task's own context. The task section
 *  itself is dropped — the intent already carries it, in the shape `parseBriefLine` exists for. */
const split = (sections: readonly Section[]): { readonly prefix: readonly Section[]; readonly context: readonly Section[] } => {
  const at = sections.findIndex((s) => s.name === TASK_SEGMENT);
  const end = at < 0 ? sections.length : at;
  return { prefix: sections.slice(0, end).filter((s) => s.name !== RULES_SEGMENT), context: sections.slice(end).filter((s) => s.name !== TASK_SEGMENT) };
};
