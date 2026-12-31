// **A daemon nobody uses goes** (goal brief, 2026-10-18: "exit when idle (no clients, no work, no goal)"). A daemon
// started by a client outlived it for days: its store, its watchers and its browser door held, for nothing. Once the
// last client has left and the daemon has stayed idle for `IDLE_MS` it shuts down as a stop would, and the next
// `briefy` starts it again. Only the brief's three hold it, each counted only while it is so: a client (one on the
// socket — the Slack door's seat is one — a connected browser, a phone watching through the relay), work (a task or a
// room at work, a task waiting for a slot, a schedule due before the next check, a learning pass running) and a goal
// running. A door merely open, a schedule set for tonight, learning switched on or a supervisor installed holds nothing:
// a schedule the daemon was down for runs once at its next start (`every.ts`), and launchd and systemd start again only
// a daemon that failed, never one that went on purpose (`launchd.ts`, `systemd.ts`).
import { err, ok, tryCatch, type Result } from '../core/result.js';

export const MINUTE_MS = 60_000;
export const IDLE_MINUTES = 15;

/** How long a daemon with nothing to do waits before it goes. */
export const IDLE_MS = IDLE_MINUTES * MINUTE_MS;

/** What a daemon with no client may still be holding: each a count, or whether it is so. */
export type Holds = {
  readonly clients: number;
  /** A goal running, a task's worker or a room's CLI at work, or a start promised for a named hour (`awake.ts holding`). */
  readonly working: boolean;
  /** Tasks queued for a slot (`semaphore.ts state`). */
  readonly waiting: number;
  /** Schedules due before the next idle check, or due and not yet run (`every.ts dueWithin`). */
  readonly schedules: number;
  /** A phone watches through the relay, or a call of its runs (`relay-dial.ts Dial.phone`). */
  readonly phone: boolean;
  readonly browser: boolean;
  /** An idle learning pass is running (`learn.ts learning`). */
  readonly learning: boolean;
  /** A chat's one-shot reminder due within the hour, or a few minutes late (`timers-said.ts timersHolding`). */
  readonly timers: number;
};

/** Why each hold keeps the daemon, in the words of its log line, in the order they are asked. */
const WHY: readonly (readonly [keyof Holds, string])[] = [
  ['clients', 'a client is connected'],
  ['working', 'planned work, a task or a room is at work'],
  ['waiting', 'a task waits for a slot'],
  ['schedules', 'a schedule is due'],
  ['timers', 'a chat reminder is due within the hour'],
  ['phone', 'a phone is watching'],
  ['browser', 'a browser is connected'],
  ['learning', 'a learning pass is running'],
];

/** Why the daemon stays, or null where nothing holds it. */
export const stayingFor = (h: Holds): string | null => {
  const held = WHY.find(([k]) => { const v = h[k]; return v === true || (typeof v === 'number' && v > 0); });
  return held === undefined ? null : held[1];
};

/** A timer: `fn` once `ms` has passed, and how to cancel it. A test's clock, or the real one. */
export type After = (ms: number, fn: () => void) => () => void;

export const realAfter: After = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => { clearTimeout(timer); };
};

export type IdleOptions = {
  readonly afterMs: number;
  /** Why the daemon stays now, or null. One that throws keeps it, and is said. */
  readonly stays: () => string | null | Promise<string | null>;
  /** The daemon's own shutdown. */
  readonly exit: () => void;
  readonly log: (line: string) => void;
  readonly after?: After;
  /** What its log line names: the daemon when nothing is said, a repo's folder for that repo's clock. */
  readonly what?: string;
};

export type IdleExit = { readonly clients: (n: number) => void; readonly stop: () => void };

/** Why a wait cannot be a clock, or null: it must be a positive number of ms. */
const refusedWait = (ms: number): string | null => (Number.isFinite(ms) && ms > 0 ? null : `an idle wait must be a positive number of ms, not ${String(ms)}`);

/** Told the client count each time it changes: at none the idle clock starts, at one it stops. When it runs out it
 *  asks again, and either goes or starts the clock over; a client that came while it asked keeps it. A wait that is
 *  not a positive number of ms is refused. */
export const idleExit = (o: IdleOptions): Result<IdleExit, string> => {
  const refused = refusedWait(o.afterMs);
  if (refused !== null) return err(refused);
  const after = o.after ?? realAfter;
  let cancel: (() => void) | null = null;
  /** Bumped on every arm and disarm: a check whose clock was since stopped or started again has no say. */
  let epoch = 0;
  const disarm = (): void => {
    epoch += 1;
    cancel?.();
    cancel = null;
  };
  const arm = (): void => {
    disarm();
    const mine = epoch;
    cancel = after(o.afterMs, () => { void fire(mine); });
  };
  const fire = async (mine: number): Promise<void> => {
    const read = await tryCatch(async () => o.stays());
    if (mine !== epoch) return;
    if (!read.ok) o.log(`idle check: what holds ${o.what ?? 'the daemon'} could not be read (${read.error.message}) — staying`);
    if (!read.ok || read.value !== null) {
      arm();
      return;
    }
    cancel = null;
    const idleFor = `idle for ${String(Math.round(o.afterMs / MINUTE_MS))} min: no client, no work, no planned work`;
    o.log(o.what === undefined ? `${idleFor} — shutting down` : `${o.what}: ${idleFor} — stopping its attachment until it is attached again`);
    o.exit();
  };
  return ok({ clients: (n) => { if (n === 0) arm(); else disarm(); }, stop: disarm });
};

/** What `idleServer` listens on: a server's connections, each closing once — `net.Server`, or a test's emitter. */
type Sockets = { readonly on: (event: 'connection', listener: (socket: { readonly once: (event: 'close', listener: () => void) => unknown }) => void) => unknown };

/** The daemon's idle exit on its socket server: each client that comes stops the clock and the last that goes starts
 *  it. The clock starts at once, as the client that started the daemon is moments from connecting. A refused wait is
 *  said, and the daemon then stays. */
export const idleServer = (server: Sockets, o: Omit<IdleOptions, 'stays'> & { readonly holds: () => Omit<Holds, 'clients'> | Promise<Omit<Holds, 'clients'>> }): Pick<IdleExit, 'stop'> => {
  let open = 0;
  const made = idleExit({ ...o, stays: async () => stayingFor({ ...(await o.holds()), clients: open }) });
  if (!made.ok) {
    o.log(made.error);
    return { stop: () => undefined };
  }
  const idle = made.value;
  server.on('connection', (socket) => {
    open += 1;
    idle.clients(open);
    socket.once('close', () => {
      open -= 1;
      idle.clients(open);
    });
  });
  idle.clients(open);
  return idle;
};

/** What holds one attached repo: the daemon's holds a repo has, each read for that repo alone. A phone, a browser and a
 *  learning pass are the daemon's: a phone's next call attaches its repo again, as a client's does. */
export type RepoHolds = Pick<Holds, 'clients' | 'working' | 'waiting' | 'schedules' | 'timers'>;

const NO_DAEMON_HOLDS = { phone: false, browser: false, learning: false } as const;

export type IdleRepos = {
  /** Something happened in this attached folder — it was attached, a client left it, its work started or ended: its
   *  clock starts over, and what holds it is asked when the clock runs out. */
  readonly touch: (folder: string) => void;
  /** The folder's attachment went another way (dropped as stale, released): its clock goes with it. */
  readonly forget: (folder: string) => void;
  readonly stop: () => void;
};

/** A released folder's own wake: whether it is `due` again — `true` boots it now, `false` asks again after the wait,
 *  `null` has nothing to wake it for — and how it is booted. */
export type Wake = { readonly due: (folder: string) => Promise<boolean | null>; readonly boot: (folder: string) => Promise<void> };

/** **A repo nobody uses lets go of what it keeps**, as an editor stops an idle language server and starts it on demand.
 *  Each attached repo runs the daemon's own clock over the holds a repo has; run out, its attachment is released — its
 *  front finishes its turn and stops, its looks with it (`repos.ts drop`) — and the next `repo.attach` boots it again.
 *  A stop that fails is said.
 *  **What its looks would have done still happens**: a released folder is asked each wait whether it is due again
 *  (`wake`, a schedule of its), and booted once it is, so its own look runs what is due; a wake that fails is said, and
 *  asked again after the wait: a git that could not answer once is no reason for a line never to run. */
export const idleRepos = (o: Omit<IdleOptions, 'stays' | 'exit' | 'what'> & { readonly holds: (folder: string) => RepoHolds | Promise<RepoHolds>; readonly release: (folder: string) => Promise<void>; readonly wake?: Wake }): Result<IdleRepos, string> => {
  const refused = refusedWait(o.afterMs);
  if (refused !== null) return err(refused);
  const clocks = new Map<string, IdleExit>();
  // A released folder's wait for its wake, until it is due, attached again or has nothing left to wake it for.
  const sleeping = new Map<string, () => void>();
  let stopped = false;
  const awake = (folder: string): void => {
    sleeping.get(folder)?.();
    sleeping.delete(folder);
  };
  /** Whether the folder is to be asked again: booted or with nothing to wake it for, it is not. */
  const wakes = async (wake: Wake, folder: string): Promise<boolean> => {
    const due = await wake.due(folder);
    if (due !== true || stopped) return due === false;
    await wake.boot(folder);
    return false;
  };
  const asleep = async (folder: string): Promise<void> => {
    const { wake } = o;
    if (wake === undefined) return;
    const asked = await tryCatch(() => wakes(wake, folder));
    if (!asked.ok) o.log(`${folder}: its idle attachment could not be woken for what is due — ${String(asked.error)}`);
    if (stopped || (asked.ok && !asked.value)) return;
    awake(folder);
    sleeping.set(folder, (o.after ?? realAfter)(o.afterMs, () => { sleeping.delete(folder); void asleep(folder); }));
  };
  const released = (folder: string): void => {
    clocks.delete(folder);
    void o.release(folder).then(() => asleep(folder), (cause: unknown) => { o.log(`${folder}: its idle attachment could not be stopped — ${String(cause)}`); });
  };
  const clockOf = (folder: string): IdleExit | null => {
    const had = clocks.get(folder);
    if (had !== undefined) return had;
    const made = idleExit({ ...o, what: folder, stays: async () => stayingFor({ ...NO_DAEMON_HOLDS, ...(await o.holds(folder)) }), exit: () => { released(folder); } });
    if (made.ok) clocks.set(folder, made.value);
    return made.ok ? made.value : null;
  };
  return ok({
    // At none the clock starts over (`idleExit`); a client standing in the folder is one of the holds it asks.
    touch: (folder) => {
      awake(folder);
      clockOf(folder)?.clients(0);
    },
    forget: (folder) => {
      clocks.get(folder)?.stop();
      clocks.delete(folder);
    },
    stop: () => {
      stopped = true;
      for (const clock of clocks.values()) clock.stop();
      clocks.clear();
      for (const folder of [...sleeping.keys()]) awake(folder);
    },
  });
};
