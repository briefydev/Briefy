// A chat's browser goal, on a worker: it borrows a lease from the folder's own pool and the continuation the CLI
// was given at spawn (`BrowserAccess`), while the chat call owns the result.
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import type { EventBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Semaphore } from '../core/semaphore.js';
import { waitAloud } from '../core/slot-wait.js';
import { startsInTime, type Unstarted } from '../drive/allowance.js';
import { driveInSession, type DriveRoute, type WorkerDrive } from '../drive/worker.js';
import type { Store } from '../memory/store.js';
import { taskRequest } from '../memory/task-completion.js';
import type { Capability, NativeRequestAuthority, SpawnOptions, WorkerAdapter, WorkerRef } from '../workers/adapter.js';
import type { Browsers } from '../workers/browsers.js';
import type { Leased, Pool } from '../workers/pool.js';
import { gitIn } from '../workers/worktree.js';
import type { Assign, Placement } from './assign.js';
import { ownedChatBrowse, type ChatTurn } from './chat-browse-owner.js';
import { nativeRequestAuthority } from './native-authority.js';
import { legEffort, type Effort } from './effort.js';
import type { Fleet } from './limits.js';

export type BrowseWorkers = {
  readonly pool: Pick<Pool, 'acquire' | 'release'>;
  readonly slots: Pick<Semaphore, 'take' | 'release' | 'cancel' | 'state' | 'here' | 'positionOf' | 'blockedBy'>;
  readonly limits: Pick<Fleet, 'holds' | 'slowed'>;
  readonly browsers: Pick<Browsers, 'accessFor' | 'close' | 'bind'>;
  readonly assign: Pick<Assign, 'rank'>;
  readonly adapters: () => readonly WorkerAdapter[];
  readonly bus: EventBus;
  readonly channels: (ref: WorkerRef) => Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
};

/** Why this CLI cannot take a chat's browser goal, or null: only the MCP and file-relay task workers read the inline
 *  images and resume the drive. A room-only CLI belongs to its person; a raw tool loop can do neither. */
export const browseRefusal = (c: Pick<Capability, 'id' | 'hostsTools' | 'roomOnly'>): string | null => {
  if (c.roomOnly === true) return `cannot browse in ${c.id}: this CLI is yours to drive in a room and cannot take a browser goal by itself`;
  return c.hostsTools === true || c.id === 'codex' || c.id === 'codex-native' ? null : `cannot browse in ${c.id}: its tool loop cannot receive screenshots and answer drive continuations; use a worker CLI with those tools`;
};

type ChatDeps = { readonly repo: string; readonly store: Store; readonly effort?: () => Effort | null };
const chatStopped = (turn: ChatTurn): boolean => turn.signal?.aborted === true;
const stopLine = 'the originating turn stopped';

/** One model chosen by the existing browse role, limited to worker transports that can see images. */
const chatPick = (o: BrowseWorkers, id: string): Placement | undefined =>
  o.assign.rank({ taskId: id, mode: 'browse' }).find((p) => {
    const adapter = o.adapters().find((a) => a.capability.id === p.adapter);
    return adapter !== undefined && browseRefusal(adapter.capability) === null;
  });

const tuneChat = async (d: ChatDeps, lease: Leased): Promise<void> => {
  const chosen = d.effort?.() ?? null;
  if (chosen !== null) await lease.worker.tune?.({ effort: legEffort(chosen, lease.model) });
};

/** Book worker usage against the chat; native supervision retains its separate request evidence. */
const chatTurn = (d: ChatDeps, turn: ChatTurn, lease: Leased, nativeRequest?: NativeRequestAuthority): ((input: string) => Promise<Result<void, string>>) => {
  let tools = 0;
  const options = nativeRequest === undefined ? undefined : { nativeRequest };
  return async (input) => {
    const ran = await tryCatch(async () => {
      await tuneChat(d, lease);
      for await (const event of lease.worker.send(input, turn.signal, undefined, options)) {
        if (event.type === 'error') return err(event.message);
        if (event.type === 'tool') tools += 1;
        if (event.type === 'usage') {
          const booked = d.store.addUsage({ taskId: null, workerId: lease.worker.id, path: `chat-browse:${turn.turnId}`, role: 'chat', ...event.usage, ...(event.sourceKey === undefined ? {} : { sourceKey: event.sourceKey }), ...(event.settlement === undefined ? {} : { settlement: event.settlement }), costUsd: event.costUsd, model: event.model ?? '', askedModel: lease.model, toolCalls: tools });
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

const releaseChat = async (o: BrowseWorkers, id: string, lease: Leased | null, policy: { readonly native: boolean }): Promise<void> => {
  const ended = await tryCatch(async () => {
    try {
      await o.browsers.close(id);
    } finally {
      if (lease !== null) {
        // The side worker never had a task start, so no task's end retires it: it leaves the crew here, once, whatever
        // ended it — one read `working` for ever (the owner, 2026-10-28).
        try {
          await o.pool.release(lease);
        } finally {
          o.bus.emit({ type: 'worker.ended', taskId: id, workerId: lease.worker.id });
        }
        await dropChatBranch(lease, id);
      }
    }
  });
  if (!ended.ok) {
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'reclaim', detail: `chat browse cleanup failed: ${ended.error.message}` });
    if (policy.native) throw ended.error;
  }
};

type ChatClaim = { readonly o: BrowseWorkers; readonly turn: ChatTurn; readonly id: string; readonly pick: Placement };
type ChatJob<T> = ChatClaim & { readonly d: ChatDeps; readonly goal: Unstarted; readonly work: (drive: WorkerDrive) => Promise<Result<T, string>> };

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

const chatOnLease = async <T>({ d, o, turn, id, pick, goal, work }: ChatJob<T>): Promise<Result<T, string>> => {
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
    goal.begun();
    const result = await driveInSession(drive, () => work({ ...drive, asked: goal.asked }), chatTurn(d, turn, lease, request.value), turn.signal);
    return result.ok ? result.value : result;
  } finally {
    await releaseChat(o, id, lease, { native: pick.adapter === 'codex-native' });
  }
};

/** A chat goal borrows the browse pool and a worker's continuation while the chat call owns its result. */
const runChat = async <T>({ d, o, turn, goal, work }: Omit<ChatJob<T>, 'id' | 'pick'>, tell: (text: string) => void): Promise<Result<T, string>> => {
  if (chatStopped(turn)) return err(stopLine);
  const id = `chat-${randomUUID()}`;
  const pick = chatPick(o, id);
  if (pick === undefined) return err('no browse worker that can receive screenshots and drive continuations is available');
  const slot = `chat-browse:${id}`;
  const stopWaiting = (): void => { o.slots.cancel(slot); };
  turn.signal?.addEventListener('abort', stopWaiting, { once: true });
  try {
    if (chatStopped(turn)) return err(stopLine);
    await waitAloud(o, { id: slot, group: d.repo, taken: o.slots.take(slot, d.repo, 'review') }, (line) => { goal.waits(line); tell(line); });
  } catch (error) {
    return err(chatStopped(turn) ? stopLine : `cannot start a chat drive: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    turn.signal?.removeEventListener('abort', stopWaiting);
  }
  try {
    const run = () => chatOnLease({ d, o, turn, id, pick, goal, work });
    return await (pick.adapter === 'codex-native' ? ownedChatBrowse({ ...d, bus: o.bus }, id, turn, run) : run());
  } finally {
    o.slots.release(d.repo, slot);
  }
};

export const chatBrowseOn = (d: ChatDeps, o: BrowseWorkers): ((turn: ChatTurn) => DriveRoute) =>
  (turn) => (work, tell = () => undefined) => startsInTime((goal) =>
    runChat({ d, o, goal, work, turn: { ...turn, signal: turn.signal === undefined ? goal.signal : AbortSignal.any([turn.signal, goal.signal]) } }, tell));

export const chatBrowseOption = (d: ChatDeps, o?: BrowseWorkers): { readonly chatDrive?: (turn: ChatTurn) => DriveRoute } =>
  o === undefined ? {} : { chatDrive: chatBrowseOn(d, o) };
