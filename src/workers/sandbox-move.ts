// **Work somebody else spoke to goes on in the sandbox.** A worker that started open (`sandbox-for.ts`) is closed the
// moment its task is no longer the user's own alone, before what was said is passed on; the runner starts the next one,
// which `sandbox-for.ts` puts in the sandbox.
import { onAbort } from '../core/abort.js';
import type { EventBus } from '../core/events.js';
import { workLabel } from '../core/goal.js';
import { log } from '../core/log.js';
import { attempt } from '../core/result.js';
import { ownWorkOpens } from '../core/setting.js';
import { MOVED_CALL } from '../core/words.js';
import type { TaskRow } from '../memory/store.js';
import { filedForSandbox, type RanAs } from '../memory/work-origin.js';
import type { Forbid, RoomSpawn, SpawnOptions } from './adapter.js';
import type { Jail, JailBackend } from './jail.js';
import type { Leased } from './pool.js';
import type { TerminalEnvironment } from './terminal-env.js';
import { leftBy, mayHaveLeft, type LeftRunning } from './session-left.js';
import type { Checking, Opened } from './sandbox-for.js';

/** Whether what is closed goes on in the sandbox, or ran there and starts again. */
type Moves = 'on' | 'again';
/** Closes each open worker whose task is not known to be the user's own, and answers the tasks that rest on the work `on`, whose
 *  rows say `why`. Any other was closed as its own origin could not be read, and its row says that. */
type CloseOpen = (on: string, why: (taskId: string, how: Moves) => string) => readonly string[];
/** `input`: `open` where input from another sender is on its way to that work, which starts a sandboxed program of it again too while
 *  an open session before it may have left something running. `left`: stops that, once the input is recorded. */
export type MoveOpen = { readonly open: CloseOpen; readonly input: CloseOpen; readonly left: (on: string) => void };
/** One pool's part of a move: its open workers closed, the sandboxed programs that `input` to that work waits for ended,
 *  and each row still to be told: what `own` says, where the setting moved it. A repository's chat has a part too, which ends its own session where the setting puts it in the sandbox, and tells no row. */
export type Mover = LeftRunning & { readonly open: (input?: string) => readonly { readonly taskId: string; readonly how: Moves; readonly own?: string; readonly restsOn: (on: string) => boolean; readonly say: (detail: string, o?: Parameters<EventBus['emit']>[1]) => void }[] };
const SET_OFF = 'your tasks now run in the sandbox (/settings own-work), so this goes on there';
const UNCONFIRMED = 'this work could not be confirmed as yours, so it goes on in the sandbox';
/** The move of every attached repository's pool: work of one can be spoken to, or joined, from another. Every worker is
 *  closed before a row is told: a row that cannot be saved is still shown, leaves none open, and stops nothing that asked for the move. */
export const moveAll = (movers: ReadonlySet<Mover>): MoveOpen => ({ open: closeAll(movers), input: closeAll(movers, (mover, on) => mover.open(on)), left: leftBy(movers) });
/** Asks once more whose work an open task is, for what may have changed as it started. */
const confirmOwn = (mover: Mover, taskId: string): void => { closeAll(new Set([mover]))(taskId, () => UNCONFIRMED); };
const closeAll = (movers: ReadonlySet<Mover>, close: (mover: Mover, on: string) => ReturnType<Mover['open']> = (mover) => mover.open()): CloseOpen => (on, why) => {
  const moved = [...movers].flatMap((mover) => close(mover, on)).map((each) => ({ ...each, rests: each.restsOn(on) }));
  for (const { taskId, how, own, rests, say } of moved) {
    const detail = own ?? (rests ? why(taskId, how) : UNCONFIRMED), saved = attempt(() => { say(detail); });
    if (saved.ok) continue;
    log(`${workLabel(taskId)}: could not save its row "${detail}": ${saved.error.message}`);
    say(detail, { onPersistError: 'deliver' });
  }
  return moved.flatMap(({ taskId, rests }) => (rests ? [taskId] : []));
};
/** What the open tasks of a goal are told where a task joined it that is not the user's own alone, or is theirs and was filed
 *  where their work does not open. */
export const joinedBy = (goalId: string, { id, origin }: Pick<TaskRow, 'id' | 'origin'>) => (): string =>
  `${workLabel(id)} joined ${goalId} ${filedForSandbox(origin) ? 'and was filed while your own work ran in the sandbox' : 'and is not yours alone'}, so this goes on in the sandbox too`;

/** The reason given where the worker had already given its process back to wait for an answer: its card stays up. */
const PARKED = 'parked';

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
type Start = {
  /** What its lease says of it, and what the permission gate is told with each of its calls. */
  readonly run: Pick<Leased, 'open'>;
  /** Whether it is known to run in the sandbox: a session asked for open, once its holder has said that it was kept there. */
  readonly boxed: () => boolean;
  readonly leaves: Pick<Leased, 'leaves' | 'stays' | 'again'>;
  /** What a session is asked for with. */
  readonly session: Pick<RoomSpawn, 'open' | 'leaves'>;
  /** `opened`: what the checks of an open one run with. */
  readonly jail: (on: (backend: JailBackend) => Jail, opened: Checking) => Jail;
  readonly ask: (channels: Channels) => Channels;
  /** Around what the worker is handed, so an answer kept from before a park is not given to one that left. */
  readonly gate: (channels: Channels) => Channels;
  readonly forbid: (rule: Forbid) => Forbid;
};

/** Whether that a session is asked for open could be recorded; one that could not is kept as sandboxed. */
const recorded = (session: AskedSession | undefined): boolean => {
  if (session === undefined || session.records()) return true;
  session.ran('sandboxed');
  return false;
};

/** One start of a pool confined by `backend`: open, or in the sandbox, where nothing here changes anything but for a session
 *  or a task one was `opened` for. The calls and cards of one that `leaves` end, and an open one's checks go into the sandbox. */
export const startOf = ({ open, opened = false, backend, session }: { readonly open: boolean; /** Whether an open session of its task may have left something running. */ readonly opened?: boolean; readonly backend: JailBackend; /** Where it is a session. */ readonly session?: AskedSession | undefined }): Start => {
  const opens = open && recorded(session);
  if (!opens && !opened && session === undefined) return { run: {}, boxed: () => true, leaves: {}, session: {}, jail: (on) => on(backend), ask: (channels) => channels, gate: (channels) => channels, forbid: (rule) => rule };
  const leaves = new AbortController(), cards = new AbortController(), left = (): boolean => leaves.signal.aborted;
  leaves.signal.addEventListener('abort', () => { if (leaves.signal.reason !== PARKED) cards.abort(); }, { once: true });
  const until = (signal: AbortSignal | undefined, stop = cards.signal): AbortSignal => (signal === undefined ? stop : AbortSignal.any([signal, stop]));
  return {
    ...(!opens ? sandboxedOf(session, { leaves, backend }) : session === undefined ? { run: { open: true }, boxed: () => false, leaves: { leaves }, session: {}, jail: (on, opened) => checksFollow(on('off'), { kept: 'open', other: () => on(backend), opened, isOpen: () => !left() }) } : sessionOf(session, { leaves, backend })),
    ask: ({ onPermission, onAsk }) => ({
      onPermission: async (req, signal) => {
        const said = await onPermission(req, until(signal));
        return cards.signal.aborted ? { refused: MOVED_CALL } : said;
      },
      // A question the call no longer waits on is the task's: its answer is a message, which the next worker reads.
      onAsk: async (question, options, signal, whose) => {
        const call = new AbortController(), detach = onAbort(cards.signal, () => { call.abort(); });
        try { return await onAsk(question, options, until(signal, call.signal), whose); } finally { detach(); }
      },
    }),
    gate: ({ onPermission, onAsk }) => ({
      onPermission: (req, signal) => (left() ? Promise.resolve({ refused: MOVED_CALL }) : onPermission(req, signal)),
      onAsk: (question, options, signal, whose) => (left() ? Promise.resolve(MOVED_CALL) : onAsk(question, options, signal, whose)),
    }),
    forbid: (rule) => (tool, input, id) => (left() ? MOVED_CALL : rule(tool, input, id)),
  };
};

/** `records`: whether that it is asked for open could be recorded, without which it is not. `ran`: keeps with its task how it runs.
 *  `joins`: only a program that runs open now is taken up so. `again`: starts it again, which ends the program it has. `confirm`: asks once more whose work it is.
 *  `answered`: given what ends once its holder has said how it runs. */
type AskedSession = { readonly environment: TerminalEnvironment | undefined; readonly records: () => boolean; readonly ran: (as: RanAs) => void; readonly joins: boolean; readonly again: () => void; readonly confirm: () => void; readonly answered: (until: Promise<unknown>) => void };
/** What a pool's start of a session is asked for open with; undefined for a start that is none. */
export const sessionsOn = (o: { readonly terminalOf: ((taskIds: readonly string[]) => TerminalEnvironment | undefined) | undefined; readonly asks: (taskId: string) => boolean; readonly mover: () => Mover; readonly started?: ((taskId: string, as: RanAs) => void) | undefined; readonly answering: (taskId: string, until: Promise<unknown>) => void }) =>
  (room: { readonly spawn: Pick<RoomSpawn, 'told' | 'cut'> } | undefined, taskId: string | null, { branch, joins }: { readonly branch: string; readonly joins: boolean }): AskedSession | undefined => (room === undefined || taskId === null ? undefined : {
    environment: o.terminalOf?.([taskId]), records: () => o.asks(taskId) && (room.spawn.cut?.(branch) ?? true), ran: (as) => o.started?.(taskId, as), joins,
    again: () => { void room.spawn.told({ kind: 'move' }); }, confirm: () => { confirmOwn(o.mover(), taskId); }, answered: (until) => { o.answering(taskId, until); },
  });
type Leaving = Pick<Start, 'run' | 'boxed' | 'leaves' | 'session' | 'jail'>;
/** A program in the sandbox, which leaves only for a start that waits until what an open session left running is stopped. */
const sandboxedOf = (session: AskedSession | undefined, { leaves, backend }: { readonly leaves: AbortController; readonly backend: JailBackend }): Leaving =>
  ({ run: {}, boxed: () => true, leaves: { leaves, stays: () => true, ...(session === undefined ? {} : { again: session.again }) }, session: { leaves: leaves.signal }, jail: (on) => on(backend) });
/** A session asked for open. Its holder says how it runs, so it counts as sandboxed until then and is sent the sandbox it has otherwise. */
const sessionOf = ({ environment, ran, joins, again, confirm, answered }: AskedSession, { leaves, backend }: { readonly leaves: AbortController; readonly backend: JailBackend }): Leaving => {
  let said: boolean | undefined;
  const boxed = (): boolean => said === false;
  return {
    run: {}, boxed, leaves: { leaves, stays: boxed, again },
    session: { open: { environment, joins, runs: (open) => { said = open; ran(open ? 'open' : 'sandboxed'); if (open) confirm(); }, unsent: () => { ran('open'); }, answered }, leaves: leaves.signal },
    jail: (on, opened) => checksFollow(on(backend), { kept: 'sandboxed', other: () => on('off'), opened, isOpen: () => said === true && !leaves.signal.aborted }),
  };
};

/** The checks run on its checkout: each command asks as it starts whether its work `isOpen`, for one gate runs many, and an
 *  open one runs with what the work's own commands do. The jail itself, which holds while it is `kept`, stays the one the pool
 *  knows by identity (`jail.ts jailSpecOf`); the `other` holds the rest of the time. */
export const checksFollow = (jail: Jail, { kept, other, opened, isOpen }: { readonly kept: 'open' | 'sandboxed'; readonly other: () => Jail; readonly opened: Checking; readonly isOpen: () => boolean }): Jail => {
  const { asYou, terminal } = opened, given: Opened | undefined = asYou === undefined ? undefined : { asYou, terminal };
  const own = jail.forChecks(), open = (checks: Jail, opened: Opened): Jail => ({ ...checks, opened, wrap: (file, args) => ({ ...checks.wrap(file, args), opened }) });
  const now = (): Jail => { const as = isOpen() ? given : undefined, checks = (as !== undefined) === (kept === 'open') ? own : other().forChecks(); return as === undefined ? checks : open(checks, as); };
  return Object.assign(jail, { forChecks: (): Jail => ({ ...own, get backend() { return now().backend; }, get opened() { return now().opened; }, wrap: (file, args) => ({ ...now().wrap(file, args), now: () => now().wrap(file, args) }) }) });
};

export const hasLeft = ({ leaves }: Pick<Leased, 'leaves'>): boolean => leaves?.signal.aborted === true;

/** `signal` for a turn on this worker, which its leaving ends too. */
export const orLeaves = ({ leaves }: Pick<Leased, 'leaves'>, signal: AbortSignal): AbortSignal => (leaves === undefined ? signal : AbortSignal.any([signal, leaves.signal]));

/** `work` on a worker, given up as soon as it leaves: a closing one may never answer. */
export const unlessLeft = async (lease: Pick<Leased, 'leaves'>, work: () => Promise<void>): Promise<void> => {
  if (lease.leaves === undefined) return work();
  if (hasLeft(lease)) return;
  const { promise, resolve } = Promise.withResolvers<undefined>(), detach = onAbort(lease.leaves.signal, () => { resolve(undefined); });
  try { await Promise.race([work().catch((e: unknown) => { if (!hasLeft(lease)) throw e; }), promise]); } finally { detach(); }
};

/** The pool's own move. `ending`: leases it is closing already, whose calls stop as well. */
export const moverOf = (o: { readonly repo: string; readonly active: ReadonlySet<Leased>; readonly ending: ReadonlySet<Leased>; readonly traced: ((taskId: string) => boolean) | undefined; readonly shared: ((taskId: string) => boolean) | undefined; readonly sessions: LeftRunning['sessions']; readonly restsOn: ((taskId: string, on: string) => boolean) | undefined; readonly parked: (workerId: string) => boolean; readonly close: (l: Leased) => void; /** Waits for that close. */ readonly closed: (l: Leased) => Promise<unknown>; /** Ends the open session its holder still runs for a task. */ readonly ends: (taskId: string) => Promise<void>; readonly bus: EventBus }): Mover => ({
  restsOn: (taskId, on) => o.restsOn?.(taskId, on) === true, say: (taskId, detail) => { o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }, { onPersistError: 'deliver' }); },
  shared: (taskId) => o.shared?.(taskId) === true, sessions: o.sessions,
  closed: async (taskId) => { await Promise.all([...o.active, ...o.ending].filter((l) => l.taskId === taskId && hasLeft(l)).map(o.closed)); await o.ends(taskId); },
  open: (input) => {
    const opens = ownWorkOpens('worker', o.repo), stays = (taskId: string): boolean => opens && o.traced?.(taskId) === true;
    const waits = (taskId: string): boolean => input !== undefined && o.restsOn?.(taskId, input) === true && mayHaveLeft(o, taskId);
    const sandboxed = (l: Leased): boolean => l.stays?.() === true, goes = (l: Leased, taskId: string): boolean => !hasLeft(l) && (sandboxed(l) ? waits(taskId) : !stays(taskId)), own = (l: Leased): { readonly own?: string } => (opens || sandboxed(l) ? {} : { own: SET_OFF });
    return [...o.active, ...o.ending].flatMap((l) => {
      const { taskId } = l;
      if (l.leaves === undefined || taskId === null || !goes(l, taskId)) return [];
      const parked = o.parked(l.worker.id);
      l.leaves.abort(parked ? PARKED : undefined);
      if (!o.active.has(l)) return [];
      if (l.again !== undefined) l.again(); else if (!parked) o.close(l);
      return [{ taskId, how: sandboxed(l) ? 'again' : 'on', ...own(l), restsOn: (on: string) => o.restsOn?.(taskId, on) === true, say: (detail, how) => { o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }, how); } }];
    });
  },
});
