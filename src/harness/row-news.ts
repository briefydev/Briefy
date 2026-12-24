// Every row change, said (scale step 6b, design §4.6 "every row change emits"): the store tells each write of a task's
// row from the one place every write passes (`store-tasks.ts onRow`), and here it becomes one `task.row` on that repo's
// bus — the row as the board answers it, its saved report's body never in it (`board.report` reads that). A step writes a row several times in one go (its action, its tokens, its
// state), so the writes of one turn of the loop are said once each, after it: the newest row, never a write's own
// stack. Live, as a worker's words are: a client that was away reads the board again, and only the connections that said they read rows hear these (`serve.ts forThisClient`).
//
// From the same place, each row's facts beside its words (board data, 2026-10-24): how much its work changed, counted
// off git at a report or after its writes settle — never when a listing reads it — and how far its worker's plan has got. Both are written
// on the row, so `board.list` and the `task.row` above read them off the kept row (`task-state.ts keep`): no body
// parsed and no git asked, on a board of any length.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { resumeTaskRow } from './task-stop.js';
import type { RowPlan } from '../core/board-row.js';
import type { EventBus, Stamped } from '../core/events.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { characters } from '../core/retained.js'; import { plural } from '../core/words.js';
import { oneAtATime } from '../core/serialize.js';
import { handedPlan, planCounts, planned, type Plans } from '../core/worker-plan.js';
import { taskIn, type Store } from '../memory/store.js';
import type { TaskPatch, TaskRow } from '../memory/store-tasks.js';
import { keptBefore, notTold } from '../memory/keep.js';
import { liveBeside } from './brief.js';
import { boardRowOf, hands } from './board-list.js';
import { changeOf } from './branch-diff.js';
import { parseCheckpoint, type TaskRunnerOptions } from './legs.js';
import type { WorkerRef } from '../workers/adapter.js';
import type { ExecutorExit } from '../workers/native-executor.js';

/** What a row says while it is still waiting, said to both readers: the board seeds the next client to attach,
 *  the bus reaches the one already open (R16, R29). The gate learnt this about its own two waits — `queued`,
 *  then `starting`; this is the third, the boot a warm pool could not hide (P14), which wrote the row alone. The
 *  compile's spec and a goal's `after #N` say theirs through it too (row 59), so it asks only for the two readers. */
export const waiting = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: EventBus }, taskId: string, line: string, more: { readonly wait?: Extract<Stamped, { type: 'task.alert' }>['wait'] | undefined; readonly why?: string | undefined; readonly dropped?: string | undefined; readonly routeHold?: Extract<Stamped, { type: 'task.alert' }>['routeHold'] } = {}): void => {
  o.store.updateTask(taskId, { lastAction: line });
  o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: line, ...(more.wait === undefined ? {} : { wait: more.wait }), ...(more.why === undefined ? {} : { why: more.why }), ...(more.dropped === undefined ? {} : { dropped: more.dropped }), ...(more.routeHold === undefined ? {} : { routeHold: more.routeHold }) });
};

/** **A resume taken is work about to start again, from that moment**: `queued` on the row and on the bus, or the board and
 *  every client that waits on it read it as paused until a worker takes it. */
export const requeue = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, taskId: string, permittedStopRevision?: number, expectedRevision?: number): Result<void, Error> => resumeTaskRow(o, taskId, permittedStopRevision, expectedRevision);

const bridgeEnd = (exit: ExecutorExit): string =>
  exit.bridge === undefined ? '' : ` · bridge closed by ${exit.bridge.by === 'server' ? 'Briefy' : 'the owner'} (${exit.bridge.code === null ? 'no code' : `code ${String(exit.bridge.code)}`})`;

const NOT_TOLD = 'This work is not told of ';
const saidLeftOut = (store: Store, taskId: string): boolean => {
  const read = store.events(taskId, Number.MAX_SAFE_INTEGER, ['task.alert']);
  return read.ok && read.value.some((e) => e.type === 'task.alert' && e.detail.startsWith(NOT_TOLD));
};
/** What this work is not told of, and what changes that; '' where it is told everything. */
const leftOutOf = (o: Pick<TaskRunnerOptions, 'store' | 'repo' | 'traced'>, row: TaskRow): string => {
  const rows = notTold(o.store, o.repo, row.goalId), old = new Set(keptBefore(o.store, o.repo).map(({ id }) => id)), before = rows.filter(({ id }) => old.has(id)).length;
  const others = liveBeside(o.store, row.id, (id) => o.traced?.(id) !== true).map(({ id }) => `#${id}`);
  const what = [...(rows.length === 0 ? [] : [`${plural(rows.length, 'line')} of memory not recorded as yours`]), ...(others.length === 0 ? [] : [`${others.join(', ')}, running beside it for others, which may change the same files`])];
  const then = [...(before === 0 ? [] : [`\`/import\` at this machine’s own terminal makes ${String(before)} of the lines yours`]), ...(rows.length === before ? [] : ['a line you say at this machine is used'])];
  return [...(what.length === 0 ? [] : [what.join(', nor of ')]), ...(then.length === 0 ? [] : [then.join('; ')])].join('. ');
};
/** What the user's own work is not told, said once for a task, or for all of a goal's; a review is told by the work it reads. */
export const sayLeftOut = (o: Pick<TaskRunnerOptions, 'store' | 'bus' | 'repo' | 'ownContext' | 'traced'>, taskId: string): void => {
  const row = o.ownContext?.(taskId) === true ? taskIn(o.store, taskId) : undefined;
  if (row?.reviewOf !== null) return;
  const beside = row.goalId === null ? ok([row]) : o.store.goalTasks(row.goalId), left = leftOutOf(o, row);
  if (left === '' || (beside.ok ? beside.value : [row]).some(({ id }) => saidLeftOut(o.store, id))) return;
  o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: `${NOT_TOLD}${left}` });
};

/** Ends Briefy or the owner asked for: a parked lease, the owner's end, its own caller. Kept on the row only, never a
 *  chat line: every parked worker ends this way, minutes after its task is done (never noisier). */
const MEANT: ReadonlySet<ExecutorExit['closedBy']> = new Set(['caller', 'lease-retired', 'owner-ended']);

/** Process ends are independent of turn streams: keep clean retirements and idle losses without failing the task. */
export const recordExecutorExit = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: EventBus }, ref: WorkerRef, exit: ExecutorExit): void => {
  if (ref.taskId === null) return;
  const evidence = JSON.stringify({ at: Date.now(), workerId: ref.workerId, ...exit });
  const kept = o.store.updateTask(ref.taskId, { executorExit: evidence });
  if (MEANT.has(exit.closedBy)) return;
  o.bus.emit({
    type: 'task.alert', taskId: ref.taskId, kind: 'declared',
    detail: kept.ok ? `Executor ended · ${exit.closedBy} · code ${String(exit.code)} · signal ${exit.signal ?? 'none'}${bridgeEnd(exit)}` : `Executor exit evidence could not be saved: ${kept.error.message}`,
    why: evidence,
  }, { onPersistError: 'deliver' });
};

/** Delivered whatever the store: a row already written, kept nowhere as an event. Refused in `say`, it left the rows behind it unsaid. */
const rowTold = (bus: EventBus, row: TaskRow): void => {
  bus.forRepo(row.repo ?? '').emit({ type: 'task.row', taskId: row.id, row: { ...boardRowOf(row, undefined), report: null } }, { onPersistError: 'deliver' });
};

/** A row said again though nothing on it was written: its review has let go of it, after the verdict's own write
 *  (`review-flight.ts`), and a wait on the task reads the board on it (`review-out.ts`); or Briefy took it in hand or let
 *  go of it (`holding`). Only a finished row shows either. */
export const rowAgain = (store: Store, bus: EventBus, taskId: string): void => {
  const row = taskIn(store, taskId);
  if (row?.state === 'done') rowTold(bus, row);
};

type Said = { readonly store: Store; readonly bus: EventBus };
/** The run of `holding` under way here: the key its tasks are held by, its own, so two runs on one task hold it apart. */
const run = new AsyncLocalStorage<object>();
/** Lets go of these before their run is over, and says each row nothing holds any more. */
export const letGo = (o: Said, ids: readonly string[], key: unknown = run.getStore()): void => {
  for (const id of ids.filter((held) => hands.drop(held, key))) rowAgain(o.store, o.bus, id);
};
/** Holds these finished tasks in Briefy's hands for as long as `work` runs, however it ends. */
export const holding = async <T>(o: Said, ids: readonly string[], work: () => Promise<T>): Promise<T> => {
  const key = {};
  try {
    for (const id of ids.filter((free) => hands.take(free, key))) rowAgain(o.store, o.bus, id);
    return await run.run(key, work);
  } finally { letGo(o, ids, key); }
};

/** Says each changed row once per turn of the loop while `on` holds; returns the store listener's removal. */
export const rowNews = (store: Pick<Store, 'onRow'>, bus: EventBus, on: () => boolean): (() => void) => {
  const due = new Map<string, TaskRow | null>();
  const say = (): void => {
    for (const [taskId, row] of due) {
      if (row === null) bus.emit({ type: 'task.row', taskId, row }, { onPersistError: 'deliver' });
      else rowTold(bus, row);
    }
    due.clear();
  };
  return store.onRow((id, row) => {
    if (!on()) return;
    if (due.size === 0) queueMicrotask(say);
    due.set(id, row);
  });
};

/** The plan a saved checkpoint hands the next leg, as the worker's pane takes it (`live-worker.ts`): null where it
 *  names no step. */
const checkpointPlan = (checkpoint: string | null): RowPlan | null => {
  const cp = parseCheckpoint(checkpoint);
  const plan = cp === null ? null : planCounts(handedPlan(cp.done, cp.remaining));
  return plan !== null && plan.total > 0 ? plan : null;
};

/** Whether a count says other than the row's: an unchanged one is no write, and no `task.row`. */
const differs = (had: Readonly<Record<string, number>> | undefined, now: Readonly<Record<string, number>>): boolean => had === undefined || Object.entries(now).some(([key, n]) => had[key] !== n);

type CountAt = { readonly repo: string; readonly source: 'write' | 'report' };
type Reading = { readonly at: CountAt; revision: number; next: CountAt | null };
type Moment = { report: boolean; plan: boolean };
type Running = { plans: Plans; repo: string | null; branch: string | null; plan: RowPlan | undefined };
const reporting = (row: TaskRow): boolean => row.state === 'verifying' || row.state === 'done';
const countable = (row: TaskRow | undefined, at: CountAt): boolean => row?.repo === at.repo && (at.source === 'write' ? row.state === 'running' : reporting(row));
/** The writer names the moment, even for a same-length report replacement. No body is hashed or compared. */
const moved = (patch: TaskPatch): boolean => [patch.ownerRevision, patch.ownerToken, patch.repo, patch.state, patch.branch, patch.base, patch.landsOn, patch.worktree, patch.report].some((field) => field !== undefined && field !== null);

const ownerExpected = (row: TaskRow): Pick<TaskPatch, 'expectedOwnerRevision' | 'expectedOwnerToken'> => ({ expectedOwnerRevision: row.ownerRevision ?? 0, expectedOwnerToken: row.ownerToken ?? '' });

/** Counts reports once per turn and writes once per quiet moment. Only running tasks keep worker state; reporting
 *  tickets live until their read finishes. Pending moments hold ids and flags, never rows or report bodies. */
export const rowFacts = (store: Store, bus: EventBus): (() => void) & { readonly retainedCharacters: () => number } => {
  const due = new Map<string, Moment>();
  const running = new Map<string, Running>();
  /** One active read a task, with at most one newer moment behind it; removed as soon as the read finishes. */
  const counting = new Map<string, Reading>();
  const scope = randomUUID();
  let on = true;
  /** A worker already running when listeners attach can call before its next row write. */
  const liveOn = (id: string, row: TaskRow | undefined = taskIn(store, id)): Running | undefined => {
    if (row?.state !== 'running') return undefined;
    const live = running.get(id) ?? { plans: {}, plan: undefined, repo: null, branch: null };
    live.repo = row.repo; live.branch = row.branch; live.plan = row.plan;
    running.set(id, live);
    return live;
  };
  const keepPlan = (id: string, plan: RowPlan): void => {
    const row = taskIn(store, id);
    if (row === undefined || !differs(row.plan, plan)) return;
    const kept = store.updateTask(id, { plan, ...ownerExpected(row) });
    if (!kept.ok) bus.forRepo(row.repo ?? '').emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: `plan counts unavailable: ${kept.error.message}` });
  };
  const failed = (id: string, repo: string, why: string): void => {
    bus.forRepo(repo).emit({ type: 'task.change-unavailable', taskId: id, detail: `change counts unavailable: ${why}` });
  };
  // A failure keeps the last reading (unknown is never zero), and says why on the task's own trace.
  const count = (id: string, at: CountAt): void => {
    if (!on) return;
    if (!countable(taskIn(store, id), at)) return;
    const pending = counting.get(id);
    if (pending !== undefined) { pending.next = at; return; }
    const ticket: Reading = { at, revision: 0, next: null };
    counting.set(id, ticket);
    const current = (): boolean => on && counting.get(id) === ticket && ticket.revision === 0;
    // Row state can disappear immediately on pause/deletion. The shared operation lock still waits for an old
    // subprocess to finish, including across a restart of this task; an obsolete queued reading never asks git.
    void oneAtATime(`row-change:${scope}:${id}`, () => tryCatch(async () => {
      if (!current() || !countable(taskIn(store, id), at)) return;
      const read = await changeOf(store, at.repo, id);
      if (!current()) return;
      const now = taskIn(store, id);
      if (now === undefined) return;
      if (!read.ok) { failed(id, at.repo, read.error); return; }
      if (!differs(now.change, read.value)) return;
      const kept = store.updateTask(id, { change: read.value, ...ownerExpected(now) });
      if (!kept.ok) failed(id, at.repo, kept.error.message);
    })).then((read) => {
      if (counting.get(id) !== ticket) return;
      if (current() && !read.ok) failed(id, at.repo, read.error.message);
      counting.delete(id);
      if (ticket.next !== null) count(id, ticket.next);
    });
  };
  /** Only a checkpoint write parses it; streamed words and the count's own update never read a body. */
  const handOn = (id: string, row: TaskRow): void => {
    const plan = checkpointPlan(row.checkpoint);
    if (plan !== null) keepPlan(id, plan);
  };
  const handAfter = (id: string): void => {
    if (!on) return;
    const row = taskIn(store, id);
    if (row !== undefined) handOn(id, row);
  };
  const unqueue = (id: string): void => {
    const pending = counting.get(id);
    if (pending?.next?.source === 'write') pending.next = null;
  };
  const cancel = (id: string): void => {
    unqueue(id);
    running.delete(id);
  };
  const retire = (id: string, row: TaskRow | null): void => {
    if (row?.state === 'running') return;
    cancel(id);
    if (row === null || !reporting(row) || counting.get(id)?.at.source === 'write') counting.delete(id);
  };
  /** The checkout's shared watch owns write quietness, whatever events a front does or does not carry. */
  const wrote = (e: Extract<Stamped, { type: 'task.worktree' }>): void => {
    const live = running.get(e.taskId);
    if (!live?.repo || !live.branch || e.repo !== live.repo) return;
    if (e.quiet) count(e.taskId, { repo: live.repo, source: 'write' });
    else unqueue(e.taskId);
  };
  // After the turn's writes, never inside one: a write made inside another's listeners reached `rowNews` before that one.
  const settle = (): void => {
    const moments = on ? [...due] : [];
    due.clear();
    for (const [id, moment] of moments) {
      const row = taskIn(store, id);
      if (row === undefined) continue;
      if (moment.plan) handOn(id, row);
      if (moment.report && row.repo && row.branch) count(id, { repo: row.repo, source: 'report' });
    }
  };
  const stoppedPlan = (id: string, row: TaskRow, patch: TaskPatch): boolean => {
    if (row.state === 'running' || reporting(row)) return false;
    const plan = due.get(id)?.plan;
    due.delete(id);
    // A checkpoint saved just before pausing still hands its steps on. Keep only its id in the microtask,
    // rather than retaining a stopped row in any map; read its newest checkpoint after the writer unwinds.
    if (plan || patch.checkpoint) queueMicrotask(() => { handAfter(id); });
    return true;
  };
  const queue = (id: string, row: TaskRow, patch: TaskPatch): void => {
    if (stoppedPlan(id, row, patch)) return;
    const moment = due.get(id) ?? { report: false, plan: false };
    moment.report ||= moved(patch) && reporting(row);
    moment.plan ||= Boolean(patch.checkpoint);
    if (!moment.report && !moment.plan) return;
    if (due.size === 0) queueMicrotask(settle);
    due.set(id, moment);
  };
  const offRow = store.onRow((id, row, patch) => {
    retire(id, row);
    const ticket = counting.get(id);
    if (ticket !== undefined && (row === null || moved(patch))) {
      ticket.revision += 1;
      ticket.next = null;
    }
    if (row === null) { due.delete(id); return; }
    if (row.state === 'running') liveOn(id, row);
    queue(id, row, patch);
  });
  // A worker's own list, as its pane reads it (`worker-plan.ts planned`). A call that names no step where none was kept
  // here says nothing: a task's numbered update after a restart has no list to change.
  const listOn = (e: Extract<Stamped, { type: 'worker.tool' }>): void => {
    const live = running.get(e.taskId) ?? liveOn(e.taskId);
    if (live === undefined) return;
    const next = planned(live.plans, e);
    const items = next?.[e.taskId]?.items ?? [];
    if (next === null || (items.length === 0 && live.plans[e.taskId] === undefined)) return;
    live.plans = next;
    keepPlan(e.taskId, planCounts(items));
  };
  const offPlan = bus.subscribe((e) => {
    if (e.type === 'worker.tool') listOn(e);
    if (e.type === 'task.worktree') wrote(e);
  });
  return Object.assign(() => {
    on = false;
    offRow();
    offPlan();
    running.clear();
    counting.clear();
    due.clear();
  }, { retainedCharacters: () => characters([due, running, counting]) });
};
