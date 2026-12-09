// Post-task filming takes the task's parked checkout back through its existing pool. The CLI receives the
// BrowserAccess already wired at spawn; the filmer borrows that access's continuation on the original card.
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import type { EventBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Semaphore } from '../core/semaphore.js';
import { driveInSession, type DriveRoute, type WorkerDrive } from '../drive/worker.js';
import type { Store } from '../memory/store.js';
import { taskIn } from '../memory/store.js';
import { taskRequest } from '../memory/task-completion.js';
import { denialOf, type NativeRequestAuthority, type SpawnOptions, type WorkerAdapter, type WorkerEvent, type WorkerRef } from '../workers/adapter.js';
import type { Browsers } from '../workers/browsers.js';
import type { Leased, Pool } from '../workers/pool.js';
import { gitIn } from '../workers/worktree.js';
import type { Assign, Placement } from './assign.js';
import { filmRefusal, filmer, type FilmDeps, type Filmer, type FilmSession } from './pr-video.js';
import { ownedChatBrowse, type ChatTurn } from './chat-browse-owner.js';
import { nativeRequestAuthority } from './native-authority.js';
import { legEffort, type Effort } from './effort.js';

type FilmWorkers = {
  readonly pool: Pick<Pool, 'acquire' | 'park' | 'release'>;
  readonly slots: Pick<Semaphore, 'take' | 'release' | 'cancel'>;
  readonly browsers: Pick<Browsers, 'accessFor' | 'close' | 'bind'>;
  readonly assign: Pick<Assign, 'rank'>;
  readonly adapters: () => readonly WorkerAdapter[];
  readonly bus: EventBus;
  readonly profile: ReturnType<FilmSession['permissions']>['profile'];
  readonly channels: (ref: WorkerRef) => Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
};

type FilmJob = Parameters<Filmer['take']>[0];
type FilmEvent = { readonly taskId: string; readonly workerId: string; tools: number };
/** The existing review caller names its card this way; it has no completed task row to reclaim. */
const reviewFilm = (w: FilmJob): boolean => /^pr-[1-9]\d*$/u.test(w.id);

const relayFilm = (d: FilmDeps, o: FilmWorkers, on: FilmEvent, event: WorkerEvent): void => {
  const { taskId, workerId } = on;
  if (event.type === 'tool') {
    on.tools += 1;
    o.bus.emit({ ...event, type: 'worker.tool', taskId, workerId });
  } else if (event.type === 'result') o.bus.emit({ ...event, type: 'worker.result', taskId, workerId, lines: [...event.lines] });
  else if (event.type === 'image') o.bus.emit({ ...event, type: 'worker.image', taskId, workerId });
  else if (event.type === 'usage') {
    o.bus.emit({ ...event, type: 'worker.usage', taskId, workerId, contextTokens: event.contextTokens ?? 0 });
    const saved = d.store.addUsage({ taskId, workerId, path: 'worker', role: 'pr-video', ...event.usage, ...(event.sourceKey === undefined ? {} : { sourceKey: event.sourceKey }), ...(event.settlement === undefined ? {} : { settlement: event.settlement }), costUsd: event.costUsd, model: event.model ?? '', toolCalls: on.tools });
    if (!saved.ok) throw new Error(`cannot count worker usage: ${saved.error.message}`);
    on.tools = 0;
  }
};

/** The worker's real send receives the film's deadline, so timing out stops the CLI, not only the waiter.
 *  Usage belongs to this task's existing ledger, without restarting or grading the completed task. */
const filmTurn = async (d: FilmDeps, o: FilmWorkers, turn: { readonly lease: Leased; readonly input: string; readonly signal: AbortSignal }): Promise<Result<void, string>> => {
  const { lease, input, signal } = turn;
  if (signal.aborted) return err('the film ran out of time');
  const on: FilmEvent = { taskId: lease.taskId ?? '', workerId: lease.worker.id, tools: 0 };
  const sent = await tryCatch(async () => {
    for await (const event of lease.worker.send(input, signal)) {
      if (event.type === 'error') return err(event.message);
      relayFilm(d, o, on, event);
    }
    return signal.aborted ? err('the film ran out of time') : ok(undefined);
  });
  return sent.ok ? sent.value : err(sent.error.message);
};

const readyFilm = (d: FilmDeps, o: FilmWorkers, w: FilmJob): Result<Placement, string> => {
  const row = taskIn(d.store, w.id);
  if (reviewFilm(w)) {
    if (o.browsers.bind === undefined) return err('cannot film this PR: the worker tools cannot bind its original card; no film ran');
  } else {
    if (row?.branch !== w.branch) return err('cannot film: the original task and branch are unavailable; no film ran');
    if (row.state !== 'done' && row.state !== 'merged') return err('cannot film: this task still holds its work session; finish it first; no film ran');
  }
  const pick = o.assign.rank({ taskId: w.id, mode: 'browse' })[0];
  const adapter = o.adapters().find((a) => a.capability.id === pick?.adapter);
  if (pick === undefined || adapter === undefined) return err('cannot film: no worker is available for this task; no film ran');
  const refused = filmRefusal(adapter.capability);
  return refused === null ? ok(pick) : err(refused);
};

/** Recheck after waiting for a slot; a PR temporarily supplies the brief that a task already keeps. */
/** The side worker's process goes back to the pool and the worker leaves the crew, once, whatever ended it: it
 *  never had a task start, so no task's end retires it, and a film's read `working` for ever (the owner, 2026-10-28). */
const givenBack = async (o: FilmWorkers, lease: Leased, taskId: string, back: (lease: Leased) => Promise<void>): Promise<void> => {
  try {
    await back(lease);
  } finally {
    o.bus.emit({ type: 'worker.ended', taskId, workerId: lease.worker.id });
  }
};

const bindFilm = (d: FilmDeps, o: FilmWorkers, w: FilmJob): Result<void, string> => {
  if (reviewFilm(w)) {
    return o.browsers.bind?.(w.id, w.line) ?? err('cannot bind this PR to its worker tools; no film ran');
  }
  const now = taskIn(d.store, w.id);
  return now?.branch === w.branch && (now.state === 'done' || now.state === 'merged') ? ok(undefined) : err('cannot film: the task changed while waiting for its worker slot; no film ran');
};

const filmOnLease = async (d: FilmDeps, o: FilmWorkers, job: { readonly w: FilmJob; readonly pick: Placement; readonly make: typeof filmer }): ReturnType<Filmer['take']> => {
  const { w, pick, make } = job;
  const bound = bindFilm(d, o, w);
  if (!bound.ok) return bound;
  let lease: Leased | null = null;
  try {
    const acquired = await o.pool.acquire({ adapter: pick.adapter, taskId: w.id, mode: 'browse', branch: w.branch, fresh: false, ...(reviewFilm(w) ? { from: w.branch } : {}), ...(pick.model === null ? {} : { model: pick.model }) });
    if (!acquired.ok) return acquired;
    const held = acquired.value;
    lease = held;
    const channels = o.channels({ workerId: held.worker.id, taskId: w.id, mode: 'browse' });
    const access = o.browsers.accessFor(() => w.id, channels);
    const worker: FilmSession = {
      access, capability: held.worker.capability,
      turn: (input, signal) => filmTurn(d, o, { lease: held, input, signal }),
      permissions: (signal) => ({ profile: o.profile, card: async (req) => denialOf(await channels.onPermission(req, signal)) === null, question: (what) => channels.onAsk(what, [], signal) }),
    };
    return await make({ ...d, ownCalls: () => true, worker }).take(w);
  } finally {
    try {
      await o.browsers.close(w.id);
    } finally {
      if (lease !== null) await givenBack(o, lease, w.id, (l) => o.pool.park(l));
    }
  }
};

/** The off path is the original filmer. On, one existing slot holds both sides and is always returned; no new
 *  task, transport, timer or background work is created. Queue under the job's name, keeping the original
 *  task's placement and cards intact. */
export const workerFilmer = (d: FilmDeps, o: FilmWorkers, make: typeof filmer = filmer): Filmer => {
  const original = make(d);
  const filming = new Set<string>();
  return {
    why: original.why,
    take: async (w) => {
      if (d.ownCalls?.() !== true) return original.take(w);
      if (filming.has(w.id)) return err('this task is already being filmed; no second film ran');
      const ready = readyFilm(d, o, w);
      if (!ready.ok) return ready;
      filming.add(w.id);
      const slot = `pr-video:${w.id}`;
      try {
        await o.slots.take(slot, d.repo, 'review');
      } catch (error) {
        filming.delete(w.id);
        return err(`cannot film: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        return await filmOnLease(d, o, { w, pick: ready.value, make });
      } finally {
        filming.delete(w.id);
        o.slots.release(d.repo, slot);
      }
    },
  };
};

type ChatDeps = { readonly repo: string; readonly store: Store; readonly effort?: () => Effort };
const chatStopped = (turn: ChatTurn): boolean => turn.signal?.aborted === true;
const stopLine = 'the originating turn stopped';

/** One model chosen by the existing browse role, limited to worker transports that can see images. */
const chatPick = (o: FilmWorkers, id: string): Placement | undefined =>
  o.assign.rank({ taskId: id, mode: 'browse' }).find((p) => {
    const adapter = o.adapters().find((a) => a.capability.id === p.adapter);
    return adapter !== undefined && filmRefusal(adapter.capability) === null;
  });

const tuneChat = async (d: ChatDeps, turn: ChatTurn, lease: Leased): Promise<void> => {
  if (d.effort !== undefined) await lease.worker.tune?.({ effort: legEffort(d.effort(), { role: 'worker', mode: 'browse', line: turn.line ?? '', model: lease.model }) });
};

/** Book worker usage against the chat; native supervision retains its separate request evidence. */
const chatTurn = (d: ChatDeps, turn: ChatTurn, lease: Leased, nativeRequest?: NativeRequestAuthority): ((input: string) => Promise<Result<void, string>>) => {
  let tools = 0;
  const options = nativeRequest === undefined ? undefined : { nativeRequest };
  return async (input) => {
    const ran = await tryCatch(async () => {
      await tuneChat(d, turn, lease);
      for await (const event of lease.worker.send(input, turn.signal, undefined, options)) {
        if (event.type === 'error') return err(event.message);
        if (event.type === 'tool') tools += 1;
        if (event.type === 'usage') {
          const booked = d.store.addUsage({ taskId: null, workerId: lease.worker.id, path: `chat-browse:${turn.turnId}`, role: 'chat', ...event.usage, ...(event.sourceKey === undefined ? {} : { sourceKey: event.sourceKey }), ...(event.settlement === undefined ? {} : { settlement: event.settlement }), costUsd: event.costUsd, model: event.model ?? '', toolCalls: tools });
          if (!booked.ok) return err(`cannot count chat browse usage: ${booked.error.message}`);
          tools = 0;
        }
      }
      return chatStopped(turn) ? err(stopLine) : ok(undefined);
    });
    return ran.ok ? ran.value : err(ran.error.message);
  };
};

const dropChatBranch = async (lease: Leased, id: string): Promise<void> => {
  const branch = lease.worktree.branch;
  if (branch !== `briefy/${id}`) return;
  if (await access(lease.worktree.path).then(() => true, () => false)) throw new Error(`chat browse branch ${branch} remains: its checkout still holds work`);
  const removed = await gitIn(lease.worktree.repo, ['branch', '-d', branch]);
  if (!removed.ok) throw new Error(`chat browse branch ${branch} remains: ${removed.error.message}`);
};

const releaseChat = async (o: FilmWorkers, id: string, lease: Leased | null, policy: { readonly native: boolean }): Promise<void> => {
  const ended = await tryCatch(async () => {
    try {
      await o.browsers.close(id);
    } finally {
      if (lease !== null) {
        await givenBack(o, lease, id, (l) => o.pool.release(l));
        await dropChatBranch(lease, id);
      }
    }
  });
  if (!ended.ok) {
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'reclaim', detail: `chat browse cleanup failed: ${ended.error.message}` });
    if (policy.native) throw ended.error;
  }
};

type ChatClaim = { readonly o: FilmWorkers; readonly turn: ChatTurn; readonly id: string; readonly pick: Placement };
type ChatJob<T> = ChatClaim & { readonly d: ChatDeps; readonly work: (drive: WorkerDrive) => Promise<Result<T, string>> };

const claimChat = async ({ o, turn, id, pick }: ChatClaim): Promise<Result<Leased, string>> => {
  if (chatStopped(turn)) return err(stopLine);
  // Native chat already owns a persisted browse task, which the browser registry reads directly.
  const bound = pick.adapter === 'codex-native' ? ok(undefined) : o.browsers.bind?.(id, `Continue the ${turn.turnId} chat drive using browser decisions only`) ?? err('browser tools cannot bind this chat drive');
  if (!bound.ok) return bound;
  return o.pool.acquire({ adapter: pick.adapter, taskId: id, mode: 'browse', branch: `briefy/${id}`, ...(pick.model === null ? {} : { model: pick.model }) });
};

const requestForChat = (store: Store, id: string, lease: Leased): Result<NativeRequestAuthority | undefined, string> => {
  if (lease.adapter !== 'codex-native') return ok(undefined);
  const saved = store.updateTask(id, { workerId: lease.worker.id, adapter: lease.adapter, model: lease.model ?? '', worktree: lease.worktree.path, branch: lease.worktree.branch, base: lease.worktree.base });
  if (!saved.ok) return err(saved.error.message);
  const captured = taskRequest(store, id);
  return captured.ok ? ok(nativeRequestAuthority(store, id, captured.value)) : err(captured.error.message);
};

const chatOnLease = async <T>({ d, o, turn, id, pick, work }: ChatJob<T>): Promise<Result<T, string>> => {
  let lease: Leased | null = null;
  try {
    const acquired = await claimChat({ o, turn, id, pick });
    if (!acquired.ok) return acquired;
    lease = acquired.value;
    if (chatStopped(turn)) return err(stopLine);
    const channels = o.channels({ workerId: lease.worker.id, taskId: id, mode: 'browse' });
    const drive = o.browsers.accessFor(() => id, channels).worker?.();
    if (drive === null || drive === undefined) return err('this browse worker cannot receive drive continuations');
    const request = requestForChat(d.store, id, lease);
    if (!request.ok) return request;
    const result = await driveInSession(drive, () => work(drive), chatTurn(d, turn, lease, request.value), turn.signal);
    return result.ok ? result.value : result;
  } finally {
    await releaseChat(o, id, lease, { native: pick.adapter === 'codex-native' });
  }
};

/** A chat goal borrows the same browse pool and continuation as a film while the chat call owns its result. */
const runChat = async <T>(d: ChatDeps, o: FilmWorkers, turn: ChatTurn,
  work: (drive: WorkerDrive) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  if (chatStopped(turn)) return err(stopLine);
  const id = `chat-${randomUUID()}`;
  const pick = chatPick(o, id);
  if (pick === undefined) return err('no browse worker that can receive screenshots and drive continuations is available');
  const slot = `chat-browse:${id}`;
  const stopWaiting = (): void => { o.slots.cancel(slot); };
  turn.signal?.addEventListener('abort', stopWaiting, { once: true });
  try {
    if (chatStopped(turn)) return err(stopLine);
    await o.slots.take(slot, d.repo, 'review');
  } catch (error) {
    return err(chatStopped(turn) ? stopLine : `cannot start a chat drive: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    turn.signal?.removeEventListener('abort', stopWaiting);
  }
  try {
    const run = () => chatOnLease({ d, o, turn, id, pick, work });
    return await (pick.adapter === 'codex-native' ? ownedChatBrowse({ ...d, bus: o.bus }, id, turn, run) : run());
  } finally {
    o.slots.release(d.repo, slot);
  }
};

export const chatBrowseOn = (d: ChatDeps, o: FilmWorkers): ((turn: ChatTurn) => DriveRoute) =>
  (turn) => (work) => runChat(d, o, turn, work);

export const chatBrowseOption = (d: ChatDeps, o?: FilmWorkers): { readonly chatDrive?: (turn: ChatTurn) => DriveRoute } =>
  o === undefined ? {} : { chatDrive: chatBrowseOn(d, o) };
