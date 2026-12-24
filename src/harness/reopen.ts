import { leftOut } from '../core/left-out.js';
import { trustedBasis, inputResponded, type RequestBasis } from './task-completion.js';
import { taskStopRevision } from './task-stop.js';
// **A resumed task reopens its own session** (5a, 2026-10-29). Every resume started a cold session that read its way
// back into the code from a written checkpoint: over the 48 h to 2026-10-29, resumed tasks spent 1.7B of 2.66B tokens,
// and the turn after an update's resume read 1.67M cached tokens against 0.91M for an average turn. Most resumes follow
// an update (each merge-queue landing restarts the daemon, and `safe-update.ts` pauses every running task for it).
//
// The leading agent CLIs take a stopped conversation up again by its id (`--resume`), and so does a task here, where
// the session is still its own. What reopening needs is kept on the task's row when a leg stops short
// of the task's end (`keptAt`), and the resume that follows takes it up (`reopenOf`) when the attempt is on the CLI that
// wrote it and the checkout is the one it ran in — a rotation's fresh session is on purpose, and is kept. A long
// context is no reason to start fresh: the CLI compacts its own session. The vendor's adapter carries the transcript into the next
// worker's own home (`session-carry.ts takenUp`). Anything else starts fresh from the checkpoint, as before; the start
// says once which way it went.
//
// **And a finished task keeps its session for its review** (decision 22, 2026-11-16): a review's findings go back into
// the session that wrote the work, warm and with its context, where it can still be reopened (`fix-line.ts
// fixInSession`); a new fix task only where it cannot.
import { err, ok, type Result } from '../core/result.js';
import { asMode } from '../core/intent.js';
import { queuedReview } from '../core/limits.js';
import type { Rank } from '../core/semaphore.js';
import type { TaskRunner } from './tasks.js';
import { CLAIM_HELD, FOR_AN_UPDATE, pausedLine, resumeLift } from '../core/words.js';
import type { EventBus } from '../core/events.js';
import { taskRows, type Store, type TaskPatch, type TaskRow } from '../memory/store.js';
import type { KeptSession, WorkerEvent } from '../workers/adapter.js';
import { handedOn } from '../workers/handoff.js';
import type { Leased } from '../workers/pool.js';
import { detectJailBackend } from '../workers/jail-backend.js';
import { unfaithfulNotice } from '../workers/unfaithful.js'; import { lackedNotice } from '../workers/lacked-below.js'; import { lateLooks } from '../workers/unreached.js';
import type { Checkpoint } from '../workers/report.js';
import { announce, parseCheckpoint, pausedBy, pausedOutcome, requeue, waiting, type TaskRunnerOptions } from './legs.js';
import { unstartedFiled } from './fix-line.js';
import { resumableRow, startsFrom } from './goal-waits.js';
import { takeBackClaim } from '../memory/task-owner.js';
import { answerStart } from './worker-answer.js';
import { ownsWork } from './work-owner.js';
import { moveTask, rowSaved } from './task-row.js';
import { heldForUpdate, requestIn } from './job-request.js';
import { AWAITING_FEEDBACK, keptOn, type Kept } from './kept-session.js';
export type { Kept } from './kept-session.js';

type ResumeStart = { readonly row: TaskRow; readonly from: string | undefined; readonly against: string | undefined; readonly session: Reopen };
type ResumeState = Pick<TaskRunner, 'run'> & {
  readonly going: ReadonlyMap<string, ReturnType<TaskRunner['run']>>;
  readonly active: ReadonlyMap<string, Leased>;
  readonly rowOf: (taskId: string) => TaskRow | undefined;
  readonly held: (taskId: string) => Checkpoint | undefined;
  readonly busy: (taskId: string) => string;
};
export const againstOf = (options: { readonly against?: string }): { readonly against?: string } => options.against === undefined ? {} : { against: options.against };
/** The rank a resume waits in: the one it was asked in, else a review's where a restart or an update caught the task
 *  waiting as one — a repair in a saved session is a build by its row, and only its queue line kept its rank. */
const resumeRank = (row: TaskRow, rank: Rank | undefined): Rank | undefined => rank ?? (queuedReview(row.lastAction) ? 'review' : undefined);
const resumeArgs = (start: ResumeStart, carry: string | undefined, rank: Rank | undefined): Parameters<TaskRunner['run']>[3] => ({
  ...(start.from === undefined ? {} : { from: start.from }),
  ...(start.against === undefined ? {} : { against: start.against }),
  ...(carry === undefined ? {} : { carry }),
  ...(rank === undefined ? {} : { rank }),
});

/** Owner resume queues a paused close with its pause summary intact and its action cleared. A usage wait also
 *  queues a held worker, but writes its waiting action; that run must still refuse another resume as busy. */
const pausedEnding = (o: Pick<ResumeState, 'going' | 'active' | 'rowOf'>, taskId: string): ReturnType<TaskRunner['run']> | undefined => {
  const row = o.rowOf(taskId);
  const closing = row?.state === 'queued' && row.lastAction === '' && pausedBy(row.summary) !== null && o.active.has(taskId);
  return row?.state === 'paused' || closing ? o.going.get(taskId) : undefined;
};

const resumeTask = (o: Omit<ResumeState, 'busy'> & {
  readonly bus: EventBus;
  readonly startOf: (taskId: string, at: { readonly rotating: boolean }) => Result<ResumeStart, string>;
  readonly requeue: (taskId: string, permittedStopRevision?: number, expectedRevision?: number) => Result<void, Error>;
}): TaskRunner['resume'] => async (taskId, carry, rank, permittedStopRevision) => {
  const expectedRevision = taskStopRevision(o.rowOf(taskId), permittedStopRevision);
  const ending = pausedEnding(o, taskId);
  if (ending !== undefined) await ending;
  const held = o.held(taskId);
  const start = o.startOf(taskId, { rotating: held !== undefined });
  if (!start.ok) return err(start.error);
  const { row } = start.value;
  const off = resumedUpdate(o.bus, row);
  // Read before the requeue clears the line.
  const waits = resumeRank(row, rank);
  const queued = o.requeue(taskId, permittedStopRevision, expectedRevision);
  if (!queued.ok) { off(); return err(queued.error.message); }
  const answer = row.operation === 'answer' ? answerStart(requestIn(row)) : null;
  try {
    return await o.run(taskId, answer?.brief ?? row.brief, asMode(row.mode), {
      ...answer?.options,
      recovery: row, stopRevision: permittedStopRevision === undefined ? expectedRevision : permittedStopRevision + 1,
      checkpoint: held ?? parseCheckpoint(row.checkpoint),
      ...start.value.session,
      ...resumeArgs(start.value, carry, waits),
    });
  } finally { off(); }
};

/** Say how update recovery actually started, once: a rejected reopen may start again from its checkpoint. */
const updateStart = (row: TaskRow, reason: string): string =>
  reason.includes(REOPENED) ? REOPENED : parseCheckpoint(row.checkpoint) === null ? 'started a fresh session' : FRESH;

export const resumedUpdate = (bus: EventBus, row: TaskRow): (() => void) => {
  if (!heldForUpdate(row)) return () => undefined;
  let started: { readonly workerId: string; readonly how: string } | undefined;
  const off = bus.subscribe((e) => {
    if (!('taskId' in e) || e.taskId !== row.id) return;
    if (e.type === 'task.started') {
      started = { workerId: e.workerId, how: updateStart(row, e.reason) };
      return;
    }
    if (started === undefined) return;
    const working = 'workerId' in e && e.workerId === started.workerId && ['worker.text', 'worker.delta', 'worker.thinking', 'worker.tool', 'worker.calling', 'worker.progress'].includes(e.type);
    if (!working && e.type !== 'task.done') return;
    off();
    bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `resumed after an update · ${started.how}` });
  });
  return off;
};

/** The filed assignment and saved session form one validated resume, shared by both doors. */
const resumeStart = (o: TaskRunnerOptions, row: TaskRow, at: { readonly from: string | undefined; readonly rotating: boolean }): Result<ResumeStart, string> => {
  const filed = o.assign.filed?.(row.id) ?? unstartedFiled(() => taskRows(o.store), row);
  return ok({ row, from: at.from ?? filed?.from, against: filed?.against, session: reopenOf(row, { rotating: at.rotating }) });
};

/** Why this task's saved session cannot take more work now, or null where it can, asked before a review's findings are
 *  sent to it (decision 22): the reading a resume makes, and the CLI and model that wrote it still the ones this task is
 *  placed on — anything else is a new fix task. No disk read here, on the daemon's loop (`daemon-loop.json`): a checkout
 *  Briefy gave back is off the row (`results.ts cleared`, so `notAgain` refuses), and one removed behind its back is met
 *  at the resume, where the pool cuts a new one, `sessionLease` refuses it cold and `orFresh` goes on fresh, same task. */
const reopensNow = (o: Pick<TaskRunnerOptions, 'assign'>, row: TaskRow): string | null => {
  const { reopen: kept, anew } = reopenOf(row, { rotating: false });
  if (kept === undefined) return anew ?? 'no session of it was kept';
  const pick = o.assign.rank({ taskId: row.id, mode: asMode(row.mode), spec: row.brief }).find((p) => p.adapter === kept.adapter);
  if (pick === undefined) return `${kept.adapter}, which wrote it, is not offered for it now`;
  return pick.model === kept.model ? null : `it would run on ${pick.model ?? `${kept.adapter}'s own model`}, not the ${kept.model ?? `${kept.adapter} default`} that wrote it`;
};

/** **A claim no run here holds** (`task-owner.ts`): an agent run of it was never confirmed ended, so another could do its
 *  work twice. Paused in those words rather than left `queued` with nothing said, and asked before any row is queued. */
export const claimPause = (id: string): { readonly why: string; readonly lift: string } => ({ why: CLAIM_HELD, lift: resumeLift(id) });
const HELD: ReadonlySet<string> = new Set(['queued', 'running', 'verifying', 'paused']);
const claimHeld = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, row: TaskRow | undefined): string | null => {
  const { ownerRevision: expectedOwnerRevision = 0, ownerToken: expectedOwnerToken = '' } = row ?? {};
  if (row === undefined || expectedOwnerToken === '' || ownsWork(o.store, 'task', row.id)) return null;
  const { why, lift } = claimPause(row.id), summary = pausedLine(why, lift);
  if (row.summary !== summary && HELD.has(row.state)) rowSaved(o.bus, row.id, moveTask(o, row.id, { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused'], summary, lastAction: '', expectedOwnerRevision, expectedOwnerToken }, { type: 'task.paused', why, lift }));
  return `${why} — ${lift}`;
};
/** The same at a run asked for by any other door, before it is admitted: the pause it ends on, or null where it may start. */
export const heldRun = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, row: TaskRow | undefined): Promise<Result<never, string>> | null => {
  const held = claimHeld(o, row);
  return held === null ? null : Promise.resolve(err(pausedOutcome(held)));
};

/** Both resume doors read the same row, source branch and filed review assignment. */
export const resumeControls = (o: TaskRunnerOptions, state: ResumeState): Pick<TaskRunner, 'resume' | 'resumable' | 'reopens'> => {
  const startOf = (taskId: string, at: { readonly rotating: boolean }): Result<ResumeStart, string> => {
    const found = resumableRow(o, taskId, state.rowOf(taskId));
    if (!found.ok) return err(found.error);
    if (found.value.state !== 'paused' && state.going.has(taskId)) return err(state.busy(taskId));
    const row = found.value;
    const from = startsFrom(o.store, row);
    if (!from.ok) {
      waiting(o, taskId, from.error);
      return from;
    }
    return resumeStart(o, row, { from: from.value, rotating: at.rotating });
  };
  return {
    resumable: (taskId) => {
      const start = startOf(taskId, { rotating: false });
      return start.ok ? ok(start.value.row) : start;
    },
    resume: resumeTask({ ...state, bus: o.bus, startOf, requeue: (taskId, permittedStopRevision, expectedRevision) => { const row = state.rowOf(taskId), taken = ownsWork(o.store, 'task', taskId) ? ok(undefined) : takeBackClaim(o, row); return taken.ok ? requeue(o, taskId, permittedStopRevision, expectedRevision) : err(new Error(taken.error)); } }),
    reopens: (taskId) => { const row = state.rowOf(taskId); return row === undefined ? `no task #${taskId}` : reopensNow(o, row); },
  };
};

/** A run's session: the one it takes up again, or why it starts on a new one where a worker ran it before. */
export type Reopen = { readonly reopen?: Kept; readonly anew?: string; /** Try the saved session on its own adapter before falling back to the checkpoint. */ readonly sameSession?: true };

/** What the start says, beside why this worker took the task. */
export const REOPENED = 'reopened its session';
const FRESH = 'fresh session from its checkpoint';

/** The row patch that keeps this lease's session as its leg stops short of the task's end, on `why` — the outcome it
 *  stopped on — or null where its CLI keeps none another worker could take up. */
const previousBasis = (lease: Leased, row: TaskRow | undefined, at: KeptSession): RequestBasis | undefined => {
  const prior = keptOn(row?.reopen ?? '');
  return prior?.workerId === lease.worker.id && prior.session === at.session && prior.cwd === at.cwd ? prior.basis : undefined;
};
const sameSavedBasis = (row: TaskRow, basis: RequestBasis, lease: Leased): boolean => {
  const prior = keptOn(row.reopen ?? '');
  return prior?.basis?.request === basis.request && prior.workerId === lease.worker.id && prior.session === lease.worker.kept?.()?.session;
};
const needsSessionSave = (row: TaskRow, lease: Leased, basis?: RequestBasis): boolean => row.reopen === undefined || (basis !== undefined && !sameSavedBasis(row, basis, lease));
const keptAt = (lease: Leased, row: TaskRow | undefined, why: string, basis?: RequestBasis): TaskPatch | null => {
  const at = lease.worker.kept?.() ?? null;
  if (at === null) return null;
  const known = trustedBasis(basis) ?? previousBasis(lease, row, at), served = row?.model ?? '';
  const kept: Kept = { ...(known === undefined ? {} : { basis: known }), adapter: lease.adapter, model: lease.model ?? (served === '' ? null : served), workerId: lease.worker.id, ...at, why };
  return { reopen: JSON.stringify(kept) };
};

/** A completed session is retained too: its review's findings belong to this conversation (decision 22). */
export const keptAfter = (lease: Leased, row: TaskRow | undefined, end: { readonly outcome: Result<unknown, string>; readonly basis?: RequestBasis | undefined }): TaskPatch | null =>
  keptAt(lease, row, end.outcome.ok ? AWAITING_FEEDBACK : end.outcome.error, end.basis);

/** Model responses confirm input reached the session. Errors/retries/usage must not advance its request basis. Saved as
 *  the session answers, so a daemon that dies mid-leg still leaves the session its resume reopens. */
export const sessionReply = (o: Pick<TaskRunnerOptions, 'store'>, lease: Leased, rowOf: () => TaskRow | undefined): ((ev: WorkerEvent, basis?: RequestBasis, current?: Leased) => void) => (ev, basis, current = lease) => {
  const row = rowOf();
  const accepted = inputResponded(ev) ? trustedBasis(basis) : undefined;
  if (row !== undefined && needsSessionSave(row, current, accepted)) {
    const session = keptAt(current, row, 'daemon interrupted while running', accepted);
    if (session !== null) {
      const saved = o.store.updateTask(row.id, session);
      if (!saved.ok) throw new Error(`task #${row.id} could not save its session: ${saved.error.message}`);
    }
  }
};

/** A task left at an update's deadline or the daemon's stop (`update-leave.ts`), its worker cut mid-leg: its session kept
 *  the same way, written past the guard that keeps a left task's runner from saying anything more of it. */
export const leftKept = (store: Pick<Store, 'updateTask'>, lease: Leased | undefined, row: TaskRow | undefined, why = FOR_AN_UPDATE): void => {
  const kept = lease === undefined ? null : keptAt(lease, row, pausedOutcome(why));
  if (kept !== null && row !== undefined) store.updateTask(row.id, kept);
};

type Rotating = { readonly rotating: boolean };
/** Why the kept session is not taken up again, or null where it is: a rotation's checkpoint waits (the task was being
 *  handed over on purpose — `rotation.ts held`), or its checkout is not the task's one any more. */
const notAgain = (kept: Kept, row: TaskRow, { rotating }: Rotating): string | null => {
  if (rotating) return 'its context was being handed to a new session';
  // That the checkout is still there is the pool's to know (`pool.ts checkoutFor`): a session is handed only to a worker in it.
  return kept.cwd === row.worktree ? null : 'its checkout is not the one it ran in';
};

/** At a resume: the session to take up again — on the CLI that wrote it, never silently cold (`sameSession`) — or why
 *  the run starts fresh; nothing to say of a task no worker ran. */
const reopenOf = (row: TaskRow, at: Rotating): Reopen => {
  const kept = keptOn(row.reopen ?? '');
  if (kept === null) return row.workerId === null ? {} : { anew: 'no readable session was kept' };
  if ([kept.session, kept.home, kept.cwd].some((s) => s.trim() === '')) return { anew: 'the saved session data is incomplete' };
  const why = notAgain(kept, row, at);
  return why === null ? { reopen: kept, sameSession: true } : { anew: why };
};

/** What a claim asks of the pool: the kept session, where this attempt is on the CLI that wrote it. */
export const claimed = (r: Reopen, adapter: string): { readonly kept?: KeptSession } => (r.reopen?.adapter === adapter ? { kept: { home: r.reopen.home, cwd: r.reopen.cwd, session: r.reopen.session } } : {});

/** Whether the worker this attempt got was started on the kept session: the adapter carried it in, in that checkout. */
export const reopened = (r: Reopen, lease: Leased): boolean => r.reopen?.adapter === lease.adapter && lease.worker.resumed === r.reopen.session;

/** Prefer the saved session's adapter; an unavailable adapter leaves the normal checkpoint recovery order. */
export const sessionPlacements = <P extends { readonly adapter: string }>(r: Reopen, order: readonly P[]): readonly P[] => {
  const saved = r.sameSession === true ? order.find((p) => p.adapter === r.reopen?.adapter) : undefined;
  return saved === undefined ? order : [saved, ...order.filter((p) => p !== saved)];
};

/** Refuse a pool lease that silently started cold before it receives any task input. */
export const sessionLease = async (r: Reopen, lease: Result<Leased, string>, park: (held: Leased) => Promise<void>): Promise<Result<Leased, string>> => {
  if (r.sameSession !== true || !lease.ok || r.reopen?.adapter !== lease.value.adapter || reopened(r, lease.value)) return lease;
  await park(lease.value);
  return err(`saved session ${r.reopen.session} did not reopen; refusing a cold session`);
};

/** Answers carry checkpoints inline; ordinary fresh sessions receive the existing handoff. */
export const handedTo = (r: Reopen & { readonly answer?: true }, lease: Leased, cp: Checkpoint | null | undefined): Promise<string> => (r.answer === true || reopened(r, lease) ? Promise.resolve('') : handedOn(lease.worktree.path, cp));

/** One attempt's end, as the runner's loop reads it (`tasks.ts attempts`). */
type Tried = { readonly outcome: Result<unknown, string>; readonly touched: boolean };

/** **A kept session that did not reopen is never another CLI's task** (5a review): an attempt handed it that ended with
 *  nothing done — its CLI refused `--resume`, or never got going on it — goes once more on the same CLI, fresh from the
 *  checkpoint as before, told why (`fresh`, which drops the row's record first). Only that fresh one's own failure to
 *  start hands the task on, as any start does. A stop you asked for is not retried. */
export const orFresh = async <T extends Tried>(r: Reopen, adapter: string, run: { readonly kept: () => Promise<T>; readonly fresh: (why: string) => Promise<T>; readonly stopped: () => boolean }): Promise<T> => {
  const tried = await run.kept();
  if (claimed(r, adapter).kept === undefined || tried.touched || tried.outcome.ok || run.stopped()) return tried;
  return run.fresh(`the kept session did not reopen (${tried.outcome.error})`);
};

/** The run's options with the kept session dropped, and why its start is fresh instead. */
export const freshOf = <O extends Reopen>(o: O, why: string): Omit<O, 'reopen' | 'sameSession'> & { readonly anew: string } => {
  const { reopen: dropped, sameSession: required, ...rest } = o;
  leftOut(dropped, required);
  return { ...rest, anew: why };
};

/** How the start says it, on `task.started`'s reason (`tasks.ts begin`): the one line a developer reads about why this
 *  worker took the task now says which session it is on, once. */
const sessionSaid = (r: Reopen, lease: Leased): string => {
  if (reopened(r, lease)) return ` · ${REOPENED}`;
  if (r.reopen !== undefined) return ` · ${FRESH}: ${r.reopen.adapter === lease.adapter ? 'its session could not be taken up again' : `${lease.adapter} took it, not ${r.reopen.adapter} that wrote it`}`;
  return r.anew === undefined ? '' : ` · ${FRESH}: ${r.anew}`;
};
/** **A worker with no jail, said on its task** (plan S1): with `BRIEFY_JAIL=off` the boot alert names no task, so each
 *  start says it on the row's worker line, where the task is read — not only in the daemon log. The daemon's own
 *  setting, read as the delivery hold reads it (`own-delivery.ts mayBriefy`); or the user's own work, run open. */
export const UNCONFINED = 'no jail (BRIEFY_JAIL=off): this worker runs unconfined';
const unconfined = (): boolean => { const jail = detectJailBackend(); return jail.ok && jail.value === 'off'; };
/** So do files git could not write as the commit has them (`unfaithful.ts`), folders on other packages (`lacked-below.ts`), and a folder of yours that did not answer (`unreached.ts`). */
export const startSaid = (r: Reopen, lease: Leased): string => {
  const held = [unfaithfulNotice(lease.worktree.path), lackedNotice(lease.worktree.path), ...lateLooks()].filter((said) => said !== '').map((said) => ` · ${said}`);
  return `${sessionSaid(r, lease)}${unconfined() ? ` · ${UNCONFINED}` : lease.open === true ? ' · no sandbox: its work was typed at this machine, and the sites it reaches are not asked about' : ''}${held.join('')}`;
};
/** **A start held before its first turn** (`tasks.ts begin`): on a CLI its route was not tested on with nobody to ask
 *  (plan scenario 12, `route-versions.ts`), or on spend history lost after the gate admitted it (`spend.ts taskWatch`).
 *  Paused, its work kept, the row saying why and how to go on — a refused start writes no row of its own, so both stood
 *  `queued` with no reason (2026-11-16, `reopen.test.ts`). The outcome the run ends on. */
export const heldStart = (o: Parameters<typeof announce>[0], taskId: string, why: string): string => {
  const paused = pausedOutcome(why);
  announce(o, taskId, err(paused), '');
  return paused;
};

/** The first words a reopened session reads: why it stopped, and what now — the resume's own words, else go on. Never
 *  the brief again: the session holds it, and all it did since. */
export const reopenInput = (kept: Kept | undefined, carry: string): string => {
  if (kept === undefined) throw new Error('cannot reopen without a saved session');
  const pause = pausedBy(kept.why);
  const stopped = pause === null ? `stopped (${kept.why})` : `paused ${pause}`;
  return `Continue. You were ${stopped}; this is the same session, taken up again in the same checkout.\n${carry.trim() === '' ? 'Go on from where you stopped.' : carry}`;
};
