// A chat's browser goal, on a leased worker and the continuation its CLI was given at spawn (`BrowserAccess`).
import { randomUUID } from 'node:crypto';
import { freeWhileAsked } from '../core/card-slot.js';
import type { EventBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Semaphore } from '../core/semaphore.js';
import type { Start } from '../core/pressure.js'; import { takeAloud } from '../core/slot-wait.js';
import { TOO_LATE } from '../drive/person-wait.js';
import { driveInSession, turnEnd, type DriveRoute, type TurnEnd, type WorkerDrive } from '../drive/worker.js';
import type { Store } from '../memory/store.js';
import { taskRequest } from '../memory/task-completion.js';
import type { Capability, NativeRequestAuthority, SpawnOptions, WorkerAdapter, WorkerEvent, WorkerRef } from '../workers/adapter.js';
import { EMPTY_USAGE } from '../providers/types.js';
import type { Browsers } from '../workers/browsers.js';
import type { Leased, Pool } from '../workers/pool.js'; import type { GoalSessions } from '../workers/goal-session.js';
import { dropMergedBranch } from '../workers/slots.js';
import type { Assign, Placement } from './assign.js';
import { ownedChatBrowse, type ChatTurn } from './chat-browse-owner.js';
import { nativeRequestAuthority } from './native-authority.js';
import { legEffort, type Effort } from './effort.js';
import type { Fleet } from './limits.js';

export type BrowseWorkers = {
  readonly pool: Pick<Pool, 'acquire' | 'release'>;
  readonly slots: Pick<Semaphore, 'take' | 'release' | 'cancel' | 'stepAside' | 'stepBack' | 'state' | 'here' | 'positionOf' | 'blockedBy'>;
  readonly limits: Pick<Fleet, 'holds' | 'slowed'>;
  readonly browsers: Pick<Browsers, 'accessFor' | 'close' | 'bind'>;
  readonly assign: Pick<Assign, 'rank' | 'onKey'>;
  readonly adapters: () => readonly WorkerAdapter[];
  readonly bus: EventBus; /** Holds a browser goal in a session of its own, with no worker. */ readonly sessions?: GoalSessions;
  readonly channels: (ref: WorkerRef) => Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
};

/** Why this CLI cannot take a chat's browser goal, or null: it must read inline images and resume the drive. */
export const browseRefusal = (c: Pick<Capability, 'id' | 'hostsTools' | 'roomOnly'>): string | null => {
  if (c.roomOnly === true) return `cannot browse in ${c.id}: this CLI is yours to drive in a room and cannot take a browser goal by itself`;
  return c.hostsTools === true || c.id === 'codex' || c.id === 'codex-native' ? null : `cannot browse in ${c.id}: its tool loop cannot receive screenshots and answer drive continuations; use a worker CLI with those tools`;
};

type UsageEvent = Extract<WorkerEvent, { type: 'usage' }>;
type ChatDeps = { readonly repo: string; readonly store: Store; readonly effort?: () => Effort | null };
const chatStopped = (turn: ChatTurn): boolean => turn.signal?.aborted === true, stopLine = 'the originating turn stopped';

/** One model chosen by the existing browse role, limited to those that can see images, or why there is none. */
const chatPick = (o: BrowseWorkers, id: string, talks: true | undefined): Result<Placement, string> => {
  const pick = o.assign.rank({ taskId: id, mode: 'browse' }).find((p) => o.adapters().some((a) => a.capability.id === p.adapter && (browseRefusal(a.capability) === null || (talks === true && o.sessions?.takes(p.adapter, p.model) === true))));
  if (pick === undefined) return err('no browse worker that can receive screenshots and drive continuations is available');
  const paid = o.assign.onKey?.({ taskId: id, mode: 'browse' }, pick.adapter) ?? null;
  return paid === null ? ok(pick) : err(`${paid.why}: \`/role ${paid.role} ${pick.adapter}\` chooses it`);
};

const tuneChat = async (d: ChatDeps, lease: Leased): Promise<void> => {
  const chosen = d.effort?.() ?? null;
  if (chosen !== null) await lease.worker.tune?.({ effort: legEffort(chosen, lease.model) });
};

/** Book worker usage against the chat; native supervision retains its separate request evidence. A turn ended early that
 *  says no usage is booked as unknown: its cache not known, which the usage report says of the whole. */
const chatTurn = (d: ChatDeps, turn: ChatTurn, lease: Leased, o: { readonly over: TurnEnd; readonly nativeRequest: NativeRequestAuthority | undefined }): ((input: string) => Promise<Result<void, string>>) => {
  let tools = 0, whole = false, kept: Result<void, string> = ok(undefined);
  const { over, nativeRequest } = o, signal = turn.signal === undefined ? over.signal : AbortSignal.any([turn.signal, over.signal]);
  const book = (event: Pick<UsageEvent, 'usage' | 'costUsd' | 'model'> & Partial<Pick<UsageEvent, 'sourceKey' | 'settlement'>>): Result<void, string> => {
    const saved = d.store.addUsage({ taskId: null, workerId: lease.worker.id, path: `chat-browse:${turn.turnId}`, role: 'chat', ...event.usage, ...(event.sourceKey === undefined ? {} : { sourceKey: event.sourceKey }), ...(event.settlement === undefined ? {} : { settlement: event.settlement }), costUsd: event.costUsd, model: event.model ?? '', askedModel: lease.model, toolCalls: tools });
    tools = 0; whole = event.settlement?.final !== false;
    return kept = saved.ok ? kept : err(`cannot count chat browse usage: ${saved.error.message}`);
  };
  return async (input) => {
    const ran = await tryCatch(async () => {
      await tuneChat(d, lease);
      for await (const event of lease.worker.send(input, signal, undefined, nativeRequest === undefined ? undefined : { nativeRequest })) {
        if (event.type === 'error' && !over.ended()) return err(event.message);
        if (event.type === 'tool') tools += 1;
        const saved = event.type === 'usage' ? book(event) : ok(undefined);
        if (!saved.ok) return saved;
      }
      return chatStopped(turn) ? err(stopLine) : ok(undefined);
    });
    if (over.ended()) return whole ? kept : book({ usage: { ...EMPTY_USAGE, cacheKnown: false }, costUsd: 0, model: null });
    return ran.ok ? ran.value : err(ran.error.message);
  };
};

const releaseChat = async (o: BrowseWorkers, id: string, lease: Leased | null, policy: { readonly native: boolean }): Promise<void> => {
  const ended = await tryCatch(async () => {
    try {
      await o.browsers.close(id);
    } finally {
      if (lease !== null) {
        // The side worker never had a task start, so no task's end retires it.
        try {
          await o.pool.release(lease);
        } finally {
          o.bus.emit({ type: 'worker.ended', taskId: id, workerId: lease.worker.id });
        }
        if (lease.worktree.branch === `briefy/${id}`) await dropMergedBranch(lease.worktree);
      }
    }
  });
  if (!ended.ok) {
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'reclaim', detail: `chat browse cleanup failed: ${ended.error.message}` });
    if (policy.native) throw ended.error;
  }
};

type ChatClaim = { readonly o: BrowseWorkers; readonly turn: ChatTurn; readonly id: string; readonly pick: Placement };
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
    const asked = performance.now(), acquired = await claimChat({ o, turn, id, pick }), borrowedMs = performance.now() - asked;
    if (!acquired.ok) return acquired;
    lease = acquired.value;
    if (chatStopped(turn)) return err(stopLine);
    const channels = o.channels({ workerId: lease.worker.id, taskId: id, mode: 'browse' });
    const drive = o.browsers.accessFor(() => id, channels).worker?.();
    if (drive === null || drive === undefined) return err('this browse worker cannot receive drive continuations');
    const request = requestForChat(d.store, id, lease);
    if (!request.ok) return request;
    const { worker } = lease, over = turnEnd(() => worker.interrupt());
    try {
      const result = await driveInSession(drive, () => work({ ...drive, borrowedMs }), chatTurn(d, turn, lease, { over, nativeRequest: request.value }), { signal: turn.signal, ...(worker.capability.interruptedUsage === true ? { end: over.end } : {}) });
      return result.ok ? result.value : result;
    } finally { over.close(); }
  } finally {
    await releaseChat(o, id, lease, { native: pick.adapter === 'codex-native' });
  }
};

/** Held in a small session of its own where the worker's model has one: its effort is the user's choice, else low. */ const chatOnWorker = <T>(job: ChatJob<T>, talks: true | undefined): Promise<Result<T, string>> => job.pick.adapter === 'codex-native' ? ownedChatBrowse({ ...job.d, bus: job.o.bus }, job.id, job.turn, () => chatOnLease(job)) : talks !== true || job.o.sessions?.takes(job.pick.adapter, job.pick.model) !== true ? chatOnLease(job) : job.o.sessions.hold({ ...job.turn, adapter: job.pick.adapter, model: job.pick.model, effort: legEffort(job.d.effort?.() ?? 'low', job.pick.model) }, job.work);
/** The chat's own Codex, where it holds the goal: at the effort chosen, else its own. */
const ownChat = (d: ChatDeps, o: BrowseWorkers, talks: true | undefined) => { const own = talks === true ? o.sessions?.chats?.() ?? null : null, chosen = d.effort?.() ?? null; return own === null ? null : { ...own, effort: chosen === null ? null : legEffort(chosen, own.model) }; };

/** Waits for a worker's place as `id`: null once it has one, else why it never will. The wait ends at `by`, in ms. */
const placeFor = async ({ d, o, turn, id, start, by }: Omit<ChatClaim, 'pick'> & { readonly d: ChatDeps; readonly start: Start; readonly by: number | undefined }, tell: (text: string) => void): Promise<string | null> => {
  const late = new AbortController(), timer = by === undefined ? undefined : setTimeout(() => { late.abort(); }, Math.max(0, by - Date.now()));
  try {
    await takeAloud(o, { id, group: d.repo, start: (turn.line ?? '') === '' ? start : { ...start, asked: true }, signal: AbortSignal.any([late.signal, ...(turn.signal === undefined ? [] : [turn.signal])]) }, tell);
    return null;
  } catch (error) {
    if (chatStopped(turn)) return stopLine;
    return late.signal.aborted ? TOO_LATE : `cannot start a chat drive: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    clearTimeout(timer);
  }
};

/** A chat goal borrows the browse pool and a worker's continuation while the chat call owns its result. */
const runChat = async <T>({ d, o, turn, work, by, talks }: Omit<ChatJob<T>, 'id' | 'pick'> & { readonly by: number | undefined; readonly talks: true | undefined }, tell: (text: string) => void): Promise<Result<T, string>> => {
  if (chatStopped(turn)) return err(stopLine);
  const id = `chat-${randomUUID()}`, own = ownChat(d, o, talks), pick = chatPick(o, id, talks), start = own === null ? pick : ok(own);
  if (!start.ok) return start;
  const slot = `chat-browse:${id}`;
  const none = await placeFor({ d, o, turn, id: slot, start: start.value, by }, tell);
  if (none !== null) return err(none);
  const unwatch = freeWhileAsked(o, slot, (card) => card.taskId === id || (card.callId !== undefined && card.callId === turn.callId));
  try {
    const worker = (): Promise<Result<T, string>> => pick.ok ? chatOnWorker({ d, o, turn, id, pick: pick.value, work }, talks) : Promise.resolve(pick);
    return await (own === null ? worker() : own.hold(turn, own.effort, work, worker));
  } finally {
    unwatch();
    o.slots.release(d.repo, slot);
  }
};

export const chatBrowseOn = (d: ChatDeps, o: BrowseWorkers): ((turn: ChatTurn) => DriveRoute) =>
  (turn) => (work, tell = () => undefined, callId, { by, talks } = {}) => runChat({ d, o, turn: { ...turn, ...(callId === undefined ? {} : { callId }) }, work, by, talks }, tell);

export const chatBrowseOption = (d: ChatDeps, o?: BrowseWorkers): { readonly chatDrive?: (turn: ChatTurn) => DriveRoute } => o === undefined ? {} : { chatDrive: chatBrowseOn(d, o) };
