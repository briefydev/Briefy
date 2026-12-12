import { nativeRequestAuthority } from './native-authority.js';
import { workerInvocation, workerDispatch } from './worker-invocation.js';
// One leg of a task (§3 task path): the brief or a continuation in, every worker event relayed to the bus,
// the ledger and the board, the last output or error out. The runner in tasks.ts sequences legs.
import { checkpointLimit, WORKER } from '../core/budgets.js';
import { PAUSE_ENDS, pauseEnd, pauseLift, plural, ranLong } from '../core/words.js';
import type { Limits } from '../core/limits.js';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import type { CompletionRef } from '../core/completion.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { faulted, faultIn, tryAgain, withFault, type Fault } from '../core/fault.js';
import { board, rowSaved, waiting } from './row-news.js';
export { board, waiting, requeue } from './row-news.js';
import type { Semaphore } from '../core/semaphore.js';
import type { Curator } from '../memory/curator.js';
import type { Store, TaskPatch, TaskRow } from '../memory/store.js';
import { cachedInputRatio } from '../providers/models.js';
import { vendorClosed } from '../providers/retry.js';
import { checkpointFollows, type Capability, type WorkerEvent } from '../workers/adapter.js';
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
import { CUT_SHORT, emptyCheckpoint, parseWorkerOutput, reportingEvents, REPORT_PROMPT, REVIEW_PROMPT, type Checkpoint, type Report, type WorkerOutput } from '../workers/report.js';
import type { Answerer } from './answers.js';
import type { Asker } from './ask.js';
import { buildBrief, hostOf, siblingsOf } from './brief.js';
import { lapseChanged } from './file-facts.js';
import { repoMap } from './repo-map.js';
import { briefLabel } from './identity.js';
import { splitSpec } from './spec.js';
import { legEffort, type Effort } from './effort.js';
import type { Compiler } from './spec-expand.js';
import type { Arbiter } from './arbiter.js';
import { asMarkdown, type Section, type StructuredBrief } from '../workers/render.js';
import { hasWorked, legWatch, vendorLine } from './silence.js';
import type { ProgressWatch } from './progress.js';
import type { Alert, Spent, TaskWatch } from './watch.js';
import type { Check } from './verify.js';
import { speech, relaySpeech } from './worker-speech.js';
import type { DriveTurn } from '../drive/worker.js';
import { waitFor } from '../core/wait.js';
import { announceDone, turnRequest, inputResponded, progressAfterTurn, type RequestBasis } from './task-completion.js';
import { paidRequest } from '../memory/task-completion.js';
import { nativeUsageFor } from './native-usage.js';
import { cleanupOf } from '../workers/cleanup.js';

/** `holds`, `slowed` and `doors` are the gate's, which the runner is handed whole (`gate.ts`): what a queued row names
 *  when the machine, the plan's pace or the machine's load, or the door block is what holds it (P14). */
export type TaskRunnerOptions = Pick<GateOptions, 'holds' | 'slowed' | 'doors'> & {
  /** The same per-role sign-in doctor, supplied by boot; synthetic workers need no host login. */
  readonly login?: (pick: Placement, role: Role) => Promise<LoginRow>;
  readonly loginEvents?: EventBus;
  /** The same live config the compiler reads, for an enabled worker's no-change refusal. */
  readonly config?: () => Pick<Config, 'ownCalls'> & Partial<Pick<Config, 'modelFallback'>>;
  /** Where the owner's model-fallback answer is kept (`capacity.ts`); absent — a test — it holds for this runner only. */
  readonly save?: (patch: Pick<Config, 'modelFallback'>) => Promise<void>;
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
  /** This repo's limits as they stand (P14): what the fan-out line promises, how many legs a task may take, and
   *  what a day may cost. Read at every use, so a number the owner changes holds from the next spawn. */
  readonly limits: () => Limits;
  /** One task line → a spec of six parts, once, before the first leg (M17 E1). Absent in an eval and on a
   *  machine with no login; then the line travels as it always did and the verifier has no acceptance to run. */
  readonly compile?: Compiler;
  /** The judge a refused report goes to (fix 3, `recourse.ts`). Absent — an eval, a test — the gate answers what
   *  the loop answered: back until the retries are spent, and never a third round on the same failure. */
  readonly judge?: Arbiter;
  /** Whether nobody is asked here — the dial at full-auto, or `never ask me` kept (`never.ts nobodyAskedFor`) — so
   *  the judge's `ask` is not on offer and no card goes up that nobody would answer. Absent reads as somebody is.
   *  `dial` and `publishes`: the main watch's own gate for a heal, the repo's dial and whether the repo publishes
   *  (`pr-auto.ts publishes`); a task's probe files one only where both say so (`main-watch.ts healHeld`). */
  readonly nobodyAsked?: () => boolean; readonly dial?: () => import('./modes.js').Profile; readonly publishes?: () => Promise<boolean>;
  /** A run task's checks in the paired Chrome at its report (T5, `browse-run.ts`), on the task's port and brief.
   *  Absent — an eval, a test — and a run task verifies as it always did. */
  readonly browse?: (p: { readonly taskId: string; readonly port: number; readonly brief: string; readonly cwd: string; readonly mode: Mode; readonly drive?: Result<DriveTurn, string> }) => Promise<readonly Check[]>;
  /** **The repo's effort dial** (2026-09-25), read as every leg starts: how hard that leg's model thinks. Absent — an
   *  eval, a test — and a leg runs on whatever its spawn chose, as every leg did before the dial. */
  readonly effort?: () => Effort;
  /** How long a turn may go silent before its session is replaced from its checkout (`WORKER.turnTimeoutMs`); a test seam. */
  readonly turnMs?: number | undefined;
  /** Current worker allowance, reread after tuning and immediately before dispatch. */
  readonly spendAllowed?: ((p: Progress, dispatch: SpendDispatch) => string) | undefined;
  /** A closed consumer triggers exact durable source reconciliation, never an EOF refund. */
  readonly spendSettled?: ((p: Progress, dispatch: SpendDispatch) => void) | undefined;
  /** How the network is asked after a leg ended offline (`offline.ts`); a test seam — absent, the vendor's API is. */
  readonly net?: Net | undefined;
  /** Every harness turn, including tester and checkpoint asks, shares the task's model recovery policy. */
  readonly recover?: ReturnType<typeof createCapacity<Progress>>['run'];
  /** A turn's vendor is retrying or waiting: its model is down, for the fallback card and the next session (`capacity.ts down`). */
  readonly unreachable?: ReturnType<typeof createCapacity<Progress>>['down'];
};

type LegEnv = Pick<TaskRunnerOptions, 'store' | 'bus' | 'effort' | 'turnMs' | 'recover' | 'unreachable' | 'spendAllowed' | 'spendSettled'> & Partial<Pick<TaskRunnerOptions, 'asker'>>;

/** `touched`: this worker did something for the task. An interrupted turn ends with no output and no usage —
 *  a terminal worker's stop hook does not fire for an interrupt (workers/pty-worker.ts) — so the runner, which
 *  read "did work" off those two fields, took a leg that had made two tool calls and written a file for an
 *  adapter that never started: it announced a no-start, handed the task to the other vendor on a fresh
 *  worktree, and abandoned the work already done. Work leaves its own trace on the way past (2026-09-05, R29). */
export type Leg = { readonly kept?: string | null; readonly cleanup?: string; readonly admission?: string; readonly requestDelivered?: boolean; readonly request?: string; readonly requestBrief?: string; readonly requestTold?: number; readonly output: WorkerOutput | null; readonly error: string | null; readonly contextTokens: number | null; readonly window: number | null; readonly touched: boolean; /** Inactivity expired: replace the session from its checkout without asking it for a checkpoint. */ readonly timedOut?: boolean; /** What its error's maker said it in, beside the error's words (`core/fault.ts`). */ readonly fault?: Fault | undefined; /** What this leg **spent** (`spentOf`), which the task's token budget sums — never `contextTokens`, the size of one request. */ readonly spent: Spent };

/** A leg before its first usage event: nothing read, at the table's typical discount rather than a 1 nobody chose. */
const NOTHING_SPENT: Spent = { raw: 0, weighted: 0, cacheRatio: cachedInputRatio(null) };
const failedLeg = (error: string): Leg => ({ output: null, error, contextTokens: null, window: null, touched: false, spent: NOTHING_SPENT });

/** Two readings summed. The newest weight stands: a leg's usage events are one served model's, and a change under
 *  the task is the watch's `model-mismatch`, which rotates. */
const addSpent = (a: Spent, b: Spent): Spent => ({ raw: a.raw + b.raw, weighted: a.weighted + b.weighted, cacheRatio: b.cacheRatio });

/** What a leg's output *means*, for the runner that sequences them. These live beside `Leg` rather than in the
 *  runner because that is what they are about — and because `tasks.ts` sits at its 300-line cap (R6), so the
 *  room a new responsibility needs is paid for by putting an old one where it belonged (the same trade
 *  `gate.ts` made). Nothing about any of them changed in the move. */
export type Paused = { readonly cp: Checkpoint; readonly contextTokens: number | null; readonly window: number | null; /** A silent session is replaced from its checkout, without a checkpoint ask (`rotation.ts silenced` counts them). */ readonly fresh?: true; /** The runner cut the turn short to ask for this checkpoint (`parking.ts checkpoint`). */ readonly asked?: true };

/** Git is durable even when the vendor cannot answer a checkpoint request. */
const CHECKOUT_RECOVERY = 'Read git status, git diff and the commits in this checkout; preserve completed work and continue the task. The previous session stopped responding.';
export const fromCheckout = (p: Progress, r: Leg): { readonly p: Progress; readonly paused: Paused; readonly leg: Leg } => {
  const remaining = (p.prev?.remaining ?? [splitSpec(p.line).line]).filter((line) => line !== CHECKOUT_RECOVERY);
  const cp = { ...(p.prev ?? emptyCheckpoint({ goal: splitSpec(p.line).line })), open_questions: [], remaining: [CHECKOUT_RECOVERY, ...remaining] };
  return { p, paused: { cp, contextTokens: r.contextTokens, window: r.window, fresh: true }, leg: { ...r, output: cp, error: null, touched: true } };
};
/** A silent leg's spend is charged as an ask's, never as a leg: a vendor stall is no step toward the leg cap. */
export const charged = (p: Progress, r: Leg): Alert | null => (r.timedOut === true ? p.watch.ask(r.spent) : p.watch.leg(r.spent));

/** A leg that ended on `report` and spent nothing: what checks cut by an update read again (`update-leave.ts`). */
export const reportLeg = (report: Report): Leg => ({ output: report, error: null, contextTokens: null, window: null, touched: false, spent: NOTHING_SPENT });

export const settled = (r: Leg): Result<Report, string> => (r.output?.kind === 'report' ? ok(r.output) : faulted(r.error ?? 'no output', r.fault));

export const pausedOf = (r: Leg): Paused | null => (r.error === null && r.output?.kind === 'checkpoint' ? { cp: r.output, contextTokens: r.contextTokens, window: r.window } : null);

/** **What the run that goes on reads first after a checkpoint the runner asked for** (row 41): the runner cut the turn
 *  short to ask — a tell, a switch, an alert, the CLI's turn cap — and the vendor's CLI ends the call it cut in the
 *  user's name (`workers/report.ts CUT_SHORT`). Said at the ask, and again here: the session reads its own transcript,
 *  and a switched-to worker reads a checkpoint written right after that refusal. A checkpoint the worker wrote on its
 *  own cut nothing, and says nothing of it. */
export const cutShort = (paused: Paused): string => (paused.asked === true ? `${CUT_SHORT}\n` : '');

/** What failed in this leg: the error, or the newest attempt the checkpoint added to the don't-repeat list (the
 *  list itself persists by design; only an addition counts as a new failure). */
export const failureOf = (r: Leg, prev: Checkpoint | null): string | null => {
  if (r.error !== null) return r.error;
  if (r.output?.kind !== 'checkpoint') return null;
  const before = new Set(prev?.failed_attempts ?? []);
  return r.output.failed_attempts.filter((a) => !before.has(a)).at(-1) ?? null;
};

export const parseCheckpoint = (text: string | null): Checkpoint | null => {
  const out = text === null ? null : parseWorkerOutput(text);
  return out?.kind === 'checkpoint' ? out : null;
};

export type Progress = {
  readonly prepared?: RequestBasis | undefined; readonly preparedLease?: Leased | undefined; readonly request?: string; readonly requestTold?: number; readonly requestLease?: Leased; readonly requestBrief?: string;
  readonly stopRevision?: number;
  readonly taskId: string;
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
  /** **Which leg this is**, on every ledger row it writes (the drive's row 6): `builder`, `tester`, or the task's
   *  own mode where that is the work. It rides the Progress because that is what a rotation carries — the tester's
   *  session is a Progress of its own (`tester.ts handTo`), and the hand-back is another. */
  readonly role: string;
};

export const requestLine = (p: Pick<Progress, 'line' | 'requestBrief'>): string => p.requestBrief ?? p.line;

/** The one spelling of a pause's outcome, written by the runner and read back here (R7): `paused <who>; /resume to
 *  continue`, or what a hold no resume lifts says instead (`words.ts pauseEnd`). `pausedBy` reads who out of it, or null for anything that is not a pause. */
const PAUSED = new RegExp(`^paused (.+?); (?:${PAUSE_ENDS.map((end) => end.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')).join('|')})$`, 'u');
export const pausedOutcome = (why: string): string => `paused ${why}; ${pauseEnd(why)}`;
export const pausedBy = (error: string): string | null => PAUSED.exec(error)?.[1] ?? null;

/** What `/pause` says of a task that was queued (S197): it was refused as "not running", so a queued task could not be
 *  kept from starting at all. Said by the gate for one waiting on a slot, and by `pauseIdle` for one with no run. */
export const queuedPaused = (taskId: string): string => `task #${taskId} was queued; it is paused and starts only when you /resume ${taskId}`;

/** A queued task with no run under way, paused where it stands: the row says so, and only a `/resume` starts it. Null
 *  for any other row — a running one is the worker's to pause at its checkpoint. */
export const pauseIdle = (o: TaskRunnerOptions, row: TaskRow | undefined, why: string): Result<string, string> | null => {
  if (row?.state !== 'queued') return null;
  announce(o, row.id, err(pausedOutcome(why)), '');
  return ok(queuedPaused(row.id));
};

/** **One run of a task at a time** (row 41). A task is under way in `going` from the moment a run of it is asked for
 *  until that run ends — through its slot, its compile and its worker's boot, where no lease says so yet — and a run
 *  asked for in that while is refused in `busy`'s words. The runner knew a task was running only once a worker held
 *  it, so a second `/resume`, a board drag or a plan card answered `start` in that while started a second run on the
 *  same task and its checkout. Beside `requeue`, its first step, for the cap `tasks.ts` is at. */
export const oneRun = <T>(going: Map<string, Promise<Result<T, string>>>, taskId: string, busy: string, run: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  if (going.has(taskId)) return Promise.resolve(err(busy));
  const { promise, resolve, reject } = Promise.withResolvers<Result<T, string>>(); const pending = promise.finally(() => going.delete(taskId)); going.set(taskId, pending);
  // Own the run before admission, without deferring the slot queue beyond the repo's attach.
  try { resolve(run()); } catch (error) { reject(error); }
  return pending;
};

const announceFailure = (o: Pick<TaskRunnerOptions, 'store' | 'bus'> & { readonly ownerStop?: true }, taskId: string, message: string, fault: Fault | undefined): Result<void, Error> => {
    // The end of a task replaces whatever the row was saying: a parked reason left standing under `failed` read as
    // "still parked" and drew two more kills on a row already killed (the owner's screenshot, 2026-09-02).
    const pause = pausedBy(message);
    const row = o.store.task(taskId);
    const repo = row.ok ? row.value?.repo ?? '' : '';
    // A pause is not a failure, and it is said as itself (row 8): the row, the room and the notice all read the
    // event's name, and a pause that rode `task.failed` drew "failed" on every one of them.
    const saved = pause === null
      ? o.store.writeRowEvent({ kind: 'task', id: taskId, patch: { state: 'failed', fromStates: o.ownerStop === true ? ['queued', 'running', 'verifying', 'paused', 'blocked'] : ['queued', 'running', 'verifying'], summary: message, lastAction: '' } }, { type: 'task.failed', taskId, message, ...withFault(fault), repo, at: Date.now() }, o.bus.inject)
      : o.store.writeRowEvent({ kind: 'task', id: taskId, patch: { state: 'paused', fromStates: ['queued', 'running', 'verifying'], summary: message, lastAction: '' } }, { type: 'task.paused', taskId, why: pause, lift: pauseLift(pause, taskId), repo, at: Date.now() }, o.bus.inject);
    if (!rowSaved(o.bus, taskId, saved)) {
      if (row.ok && row.value !== null && ['queued', 'running', 'verifying'].includes(row.value.state)) board(o, taskId, { lastAction: `completion blocked: ${message}` });
      return saved;
    }
    return ok(undefined);
};

/** The task really is over: the row first, then the news — whoever reacts to it (a goal, the review loop) reads
 *  the report from the board, and a row that lags its event is a bug nobody can see (E27 caught that). Beside
 *  `board` and `waiting` because it is the third of the same act — one fact, said to the board and to the bus
 *  (R29) — and moved here from the runner on the trade this file's helpers above were (2026-09-16). */
export const announce = (o: Pick<TaskRunnerOptions, 'store' | 'bus' | 'curator' | 'repo'> & { readonly session?: Pick<TaskPatch, 'reopen'> | null; readonly completion?: CompletionRef; readonly ownerStop?: true }, taskId: string, outcome: Result<Report, string>, workerId: string): Result<void, Error> => {
  if (!outcome.ok) return announceFailure(o, taskId, outcome.error, faultIn(outcome));
  return announceDone(o, taskId, outcome.value, workerId);
};

/** Everything a worker says but its words, which `speech` says (`worker-speech.ts`). */
/** **What streams between a worker's calls, said live** (the owner, 2026-10-23: "everything should look alive"): its thought
 *  and the vendor's estimate of it, the call its model is writing, a running call's latest output — never kept. */
type Streamed = Extract<WorkerEvent, { type: 'thinking' | 'calling' | 'progress' | 'modelTime' }>;
const isStreamed = (ev: WorkerEvent): ev is Streamed => ev.type === 'thinking' || ev.type === 'calling' || ev.type === 'progress' || ev.type === 'modelTime';
const streamedOn = (bus: LegEnv['bus'], who: { readonly taskId: string; readonly workerId: string }, ev: Streamed): void => {
  if (ev.type === 'thinking') bus.emit({ type: 'worker.thinking', ...who, subject: ev.subject, ended: ev.ended, tokens: ev.tokens ?? 0 });
  else if (ev.type === 'calling') bus.emit({ type: 'worker.calling', ...who, callId: ev.id, name: ev.name, input: ev.input, lines: ev.lines });
  else if (ev.type === 'modelTime') bus.emit({ ...ev, type: 'worker.modelTime', ...who });
  else bus.emit({ type: 'worker.progress', ...who, id: ev.id, lines: [...ev.lines] });
};

const relay = (o: LegEnv, p: Progress, ev: Exclude<WorkerEvent, { type: 'text' }>): void => { if (ev.type === 'error' && ev.diagnostic !== undefined) o.bus.emit({ type: 'task.worker-outcome', taskId: p.taskId, workerId: p.lease.worker.id, outcome: 'no-report', diagnostic: ev.diagnostic }); if (ev.type === 'retry') waiting(o, p.taskId, `${p.lease.model ?? 'selected model'}: ${ev.reason}`, { why: ev.why, dropped: vendorClosed(ev.reason) ? p.lease.adapter : undefined }); else relayWork(o, p, ev); };

const relayWork = (o: LegEnv, p: Progress, ev: Exclude<WorkerEvent, { type: 'text' | 'retry' }>): void => {
  const { taskId } = p;
  const workerId = p.lease.worker.id;
  if (isStreamed(ev)) {
    streamedOn(o.bus, { taskId, workerId }, ev);
    return;
  }
  switch (ev.type) {
    case 'tool':
      o.bus.emit({ type: 'worker.tool', taskId, workerId, name: ev.name, input: ev.input, parent: ev.parent, id: ev.id });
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
      o.bus.emit({ type: 'worker.quota', adapter: workerId.replace(/-\d+$/u, ''), status: ev.status, utilization: ev.utilization, resetsAt: ev.resetsAt, window: ev.window });
      return;
    case 'output':
    case 'error':
      return;
  }
};

const READINGS: ReadonlySet<WorkerEvent['type']> = new Set(['context', 'usage', 'tool']);

/** Every reading of the worker's context this leg produces: the gauge mid-turn, the served request at the end
 *  of one, and — for an adapter that reports no context at all — the tool call itself, which the watch counts
 *  in its place. This is the whole of the push: without it the 60% rule was evaluated only *after* a checkpoint
 *  the worker chose to write, so a worker that never checkpointed grew until the vendor refused the prompt. */
const reading = (p: Progress, ev: WorkerEvent, limit: number): Alert | null => {
  if (!READINGS.has(ev.type)) return null;
  return p.watch.context(ev.type === 'context' || ev.type === 'usage' ? ev.contextTokens : null, limit);
};

/** **A leg's ceiling, the one owner of it** (R7): the push mid-leg and `proceed` at the checkpoint both read it, so
 *  the two can never disagree. The window the adapter named this leg — a window that is no positive number names
 *  none — or the capability's until it names one, under `checkpointTokens`: 200k on a million-token window. */
export const ceilingOf = (named: number | null, fallback: number): number => checkpointLimit(named !== null && Number.isFinite(named) && named > 0 ? named : fallback);

/** The window a leg falls back to while none of its turns has named one: the model's known window, else the adapter's. */
export const knownWindow = (c: Pick<Capability, 'window' | 'windowOf'>, model: string | null): number => (model === null ? null : c.windowOf?.(model)) ?? c.window;

/** Check streaming text, served models and context before a leg ends. */
const watched = (p: Progress, ev: WorkerEvent, { limit }: { readonly limit: number }, onAlert: (a: Alert) => void): void => {
  const prose = ev.type === 'text' ? p.watch.text(ev.text) : null;
  const served = ev.type === 'usage' ? p.watch.model(ev.model) : null;
  const alert = prose ?? served ?? reading(p, ev, limit);
  if (alert) onAlert(alert);
};

export type LegOptions = { readonly input: string; readonly onAlert: (a: Alert) => void; readonly reply?: ((event: WorkerEvent, basis?: RequestBasis, lease?: Leased) => void) | undefined; readonly checkpoint?: boolean };

const tuned = async (o: LegEnv, p: Progress): Promise<void> => {
  if (p.lease.worker.tune === undefined) return;
  if (p.effort !== undefined) await p.lease.worker.tune({ effort: p.effort });
  else if (o.effort !== undefined) await p.lease.worker.tune({ effort: legEffort(o.effort(), { role: p.role, mode: p.mode, line: p.line, model: p.lease.model }) });
};

export const leg = async (o: LegEnv, p: Progress, options: LegOptions): Promise<Leg & { readonly on: Progress }> => {
  // Reopened conversations and checkpoint-fresh sessions may remember an earlier brief. The identity used
  // by the report boundary must reach the model on every leg, including verifier feedback and recovery.
  const turn = (on: Progress, input: string): Promise<Leg> => { const request = turnRequest(o.store, on, input, options.checkpoint); return request.ok ? oneLeg(o, on, { ...options, input: request.value.input }, request.value) : Promise.resolve(failedLeg(request.error.message)); };
  const ran = o.recover === undefined ? { p, leg: await turn(p, options.input) } : await o.recover(p, options.input, turn);
  return { ...await salvageLeg(o, ran.p, ran.leg, options), on: progressAfterTurn(ran.p, ran.leg) };
};

/** One worker turn: relay every event to the bus, the ledger and the board; keep the last output or error. */
const oneLeg = async (o: LegEnv, p: Progress, { input, onAlert, reply = () => undefined, checkpoint }: LegOptions, request: { readonly request: string; readonly brief: string; readonly told: number }): Promise<Leg> => {
  await tuned(o, p);
  const dispatch = workerDispatch(p, paidRequest(o.store, p.taskId, request.request, checkpointFollows(p.lease.worker.capability.id, checkpoint)));
  const stopped = workerDispatchHold(o, p, dispatch), room = callRoom(o, p, dispatch);
  if (stopped !== '') return { ...failedLeg(stopped), admission: stopped };
  let output: WorkerOutput | null = null, kept: string | null = null;
  let error: string | null = null, fault: Fault | undefined;
  let contextTokens: number | null = null, window: number | null = null;
  let touched = false, received = false;
  let spent = NOTHING_SPENT;
  const turnMs = o.turnMs ?? WORKER.turnTimeoutMs;
  const quiet = legWatch(p.lease.worker, { limitMs: turnMs, bus: o.bus }, () => (o.asker?.waitedOn(p.taskId).length ?? 0) > 0, (model, reason) => { waiting(o, p.taskId, vendorLine(p.lease.model ?? model, reason), { wait: waitFor.vendor(p.lease.model ?? model) }); o.unreachable?.(p, reason); });
  const said = speech(o.bus, { taskId: p.taskId, workerId: p.lease.worker.id });
  const ran = await tryCatch(async () => {
    for await (const ev of reportingEvents(p.lease.worker, input, { signal: quiet.signal, tree: p.lease.worktree, beforeReport: async (report) => { const saved = await keepReported(o, p, report, quiet.signal); if (saved.ok) kept = saved.value; return saved; }, salvage: salvageOn(p, { checkpoint }), nativeUsage: nativeUsageFor(o, p), invocation: workerInvocation(o, p, dispatch), ...(p.lease.worker.capability.controls.spendCap === 'hard' ? { callRoom: room.check } : {}), nativeRequest: nativeRequestAuthority(o.store, p.taskId, request.request) })) {
      quiet.seen(ev);
      received = inputResponded(ev) || received; reply(ev, request, p.lease);
      touched = hasWorked(ev) || touched;
      if (ev.type === 'output') output = ev.output;
      else if (ev.type === 'error') ({ message: error, fault } = ev);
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
      relaySpeech(said, ev, (event) => { relay(o, p, event); });
      watched(p, ev, { limit: ceilingOf(window, knownWindow(p.lease.worker.capability, p.lease.model)) }, onAlert);
    }
  });
  said.end();
  quiet.stop(); dispatchEnded(o, p, dispatch);
  const timedOut = quiet.fired() || quiet.startupError() !== null;
  if (timedOut) [error, fault] = [ranLong(turnMs), undefined];
  else if (!ran.ok) [error, fault] = [`worker threw: ${ran.error.message}`, tryAgain('The agent’s program stopped', `It quit in the middle of the task (${ran.error.message}).`)];
  error = quiet.startupError() ?? error;
  return { ...cleanupOf(ran), requestDelivered: received, request: request.request, requestBrief: request.brief, requestTold: request.told, kept, output, error, contextTokens, window, touched, spent, ...(timedOut ? { timedOut } : {}), ...withFault(fault), ...room.refused() };
};

const fanOutRule = (fanOut: number): string => `You may start at most ${plural(fanOut, 'subagent')}; one more is refused.`;

/** **Say what you do, and keep a list** (the owner, 2026-10-22: check the reference CLIs' own way): the
 *  reference CLI's own words to its model — one sentence before the first call, a short update at the moments that matter —
 *  and its to-do rule for work of three steps or more. A worker's pane reads its words as the spine of the run and its list
 *  as the plan row and `Next:` (`worker-plan.ts`); a worker that said six sentences in 204 calls left a log. */
const NARRATE = 'Before your first tool call, say in one sentence what you are about to do. While working, give a short update when you find something, change direction or hit a blocker: one sentence each.';
const TODO = 'For work of three or more steps, keep a short to-do list (3 to 7 items) with your to-do tool: mark a step in progress before you start it and done when it is.';

const contractFor = (mode: Mode): string => mode === 'review' ? REVIEW_PROMPT : REPORT_PROMPT;

const generatedContext = async (o: TaskRunnerOptions, p: Progress): Promise<{ readonly map: readonly string[]; readonly siblings: readonly string[] }> => {
  const { repo, base } = p.lease.worktree;
  const [, map] = await Promise.all([lapseChanged(o.store, { repo: o.repo, cwd: repo, base }), repoMap({ repo, base, line: p.line })]);
  return { map, siblings: siblingsOf(o.store, p.taskId) };
};

/** The whole brief for a leg that starts a session: memory, siblings, handoff, the owner's word above the task (S97), the
 *  task, and the output contract for the mode. A fact about a file somebody changed since is lapsed first, in one git call (row 52, `file-facts.ts`); on its
 *  bench arm the brief also carries the repo map of the tree the task started from (`repo-map.ts`), none off it.
 *  `queued`: the tells this leg hands over in `## from the user` instead, read once the brief is built — a tell said
 *  while it was being built is queued too — so a tell to the run reaches its worker once, never in a brief as well. */
export const briefFor = async (o: TaskRunnerOptions, p: Progress, queued: () => readonly string[] = () => []): Promise<string> => {
  const context = await generatedContext(o, p);
  const brief = buildBrief(o.store, { ...context, line: p.line, handoff: p.handoffText, mode: p.mode, repo: o.repo, taskId: p.taskId, queued: queued(), host: hostOf(p.lease), rulesLoaded: p.lease.worker.capability.rulesLoaded === true });
  // A rule that did not fit the cap never reaches the worker, and until this said so it was indistinguishable
  // from one the worker read and obeyed — the oldest dropping first, silently (A3). This is the moment it is
  // true: the brief is being handed over. The names travel with the event, not just the count (R29).
  const lost = brief.droppedItems['rules'] ?? [];
  if (lost.length > 0) o.bus.emit({ type: 'memory.dropped', taskId: p.taskId, rules: lost.map((t) => t.replace(/^- /u, '')) });
  // Structure travels; the adapter says it (A12). The task's own clauses come back off the assembled brief with
  // the same parser every other reader uses, so the intent the worker is given is the intent everyone else sees.
  const parts = split(sectionsOf(brief.text));
  const structured: StructuredBrief = {
    // From the task's own line, not from the assembled text: `assembleBrief` writes a `## task` heading above
    // it, and `parseBriefLine` reads line 0 as the task — so parsing the assembled form produced a brief whose
    // task was the literal string "## task" and whose real ask had been dropped. `p.line` is the shape
    // `parseBriefLine` exists for, and it is what the row holds.
    // Without the spec on it: `buildBrief` has already given the spec its own segment, and `parseBriefLine`
    // would otherwise read a spec line as more task text on a brief that carries no clauses of its own.
    intent: brief.intent ?? { ...parseBriefLine(splitSpec(p.line).line), mode: p.mode },
    ...parts,
    // **After** the task, never in front of it. The brief id is the one line in this brief that is different for
    // every task, and the bytes in front of the ask are the ones a vendor's cache hits: putting it up with the
    // rules dropped the shared head of a repo's second brief from the whole of it to 18% (E79, measured here
    // before it ever ran on a vendor). The house rules stay where they are, because they are the same bytes for
    // every task of this repo in this mode.
    context: [...parts.context, ...(p.briefId === '' ? [] : [{ name: 'brief', text: briefLabel(p.briefId) }])],
    ...(brief.intent === undefined ? {
      rules: [...linesOfRules(brief.text), fanOutRule(o.limits().fanOut), NARRATE, TODO],
      contract: contractFor(p.mode),
    } : { rules: [], contract: '' }),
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
