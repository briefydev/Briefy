// How the holder opens a session: on the live program where that goes on as it is, else on a new one, with the way out,
// the sandbox and the home it is started with. A start that fails leaves nothing of itself behind.
import { createBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { RoomDoor, SpawnOptions, Worker } from './adapter.js';
import { forSandbox, storeTo } from './checkout-common.js';
import { createEgress, onList, type Egress, type EgressPolicy } from './egress.js';
import { forwarderPorts } from './egress-link.js';
import { jailFor } from './jail.js';
import type { LeftAsking } from './keeper-left.js';
import { endOf, endRoom, type HeldRoom } from './keeper-operations.js';
import { keeperRoom } from './keeper-packet.js';
import { pushOver } from './keeper-push.js';
import { NOT_TAKEN_IN, startOf, STAYS_SANDBOXED, type Environments, type SessionsHeld, type Start } from './keeper-start.js';
import { BOUNDARY_CHANGED, NOT_STARTED, type KeeperOpen } from './keeper-wire.js';
import { sessionMark } from './owned.js';
import type { OwnStart } from './own-start.js';
import { roomHome } from './room-home.js';
import { lastAsked, sessionCalls } from './session-calls.js';

const LISTEN_MS = 5000;
const STEP_MS = 10;
const STOPPING = 'the holder is stopping';
export const OFFLINE = 'the daemon is reconnecting; this call is refused until its current rules can be checked';
export type Ask = (method: string, value: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;

/** A held room's jail: its way out through this holder's own proxy for it — and, where the daemon holds its jails to their
 *  doors (scale step 2), this holder's: that proxy's port and its own forwarders'. An open session is confined by none. */
const heldJail = ({ jail: spec }: KeeperOpen, { open }: Pick<Start, 'open'>, proxy: number): KeeperOpen['jail'] => ({ ...spec, ...(open ? { backend: 'off' as const } : {}), proxy, ...(spec.doors === undefined ? {} : { doors: [proxy, ...forwarderPorts()] }) });

const choicesOf = (s: KeeperOpen): Pick<SpawnOptions, 'model' | 'ground' | 'fast' | 'context'> => ({
  ...(s.model === null ? {} : { model: s.model }), ...(s.ground === null ? {} : { ground: s.ground }),
  ...(s.fast ? { fast: true } : {}), context: s.context,
});

// A live OS profile cannot be weakened or tightened in place. A changed boundary closes its old process. The ports a
// jail is held to are this holder's own (`heldJail`), so only whether the daemon holds jails to their doors counts:
// the daemon's own numbers differ every life, and a restart that read them as a new boundary closed every room. A CLI
// that updated itself lies in another package, which closes none. An open session is confined by no jail, so none counts.
const containment = (s: KeeperOpen, runs: Pick<HeldRoom, 'open'>): string => {
  if (runs.open) return JSON.stringify([s.profile, s.context]);
  const kept = Object.entries(s.jail).filter(([key]) => key !== 'proxy' && key !== 'port' && key !== 'programs').map(([key, value]): [string, unknown] => (key === 'doors' ? [key, true] : [key, value]));
  return JSON.stringify([kept, s.profile, s.context]);
};
/** Whether a live session goes on as it is for this open. One with no sandbox that is asked for in one does not; one in
 *  its sandbox that is asked for without does. */
const goesOn = (before: HeldRoom, s: KeeperOpen): boolean =>
  (!before.open || s.open !== null) && containment(before.data, before) === containment(s, before) && before.data.room.token === s.room.token;
const proxyListening = async (proxy: Egress): Promise<boolean> => {
  const until = Date.now() + LISTEN_MS;
  while (proxy.port() === 0 && Date.now() < until) await sleep(STEP_MS);
  return proxy.port() > 0;
};

/** What an open is answered: `notes` are said on the row with what its setup left out, and only by this answer. */
const status = (h: HeldRoom, notes: readonly string[] = []): unknown => {
  const setup = h.news.get('setup'), said = [...(setup?.kind === 'setup' ? [setup.said] : []), ...notes];
  const news = [...h.news.values()].filter((n) => n.kind !== 'setup');
  return { size: h.worker.screen?.size, live: h.worker.screen?.live() === true, open: h.open, news: [...news, ...(said.length === 0 ? [] : [{ kind: 'setup', said: said.join(' · ') }])] };
};
/** The room's home made ready before its CLI starts. What that left out is kept with the room's news: a daemon reads
 *  it with every answer to an open, so one that attaches later says it on the row again. */
const prepared = async (door: RoomDoor, room: Parameters<NonNullable<RoomDoor['prepare']>>[0], { news, stands }: Pick<HeldRoom, 'news'> & Pick<Start, 'stands'>): Promise<void> => {
  const left = [...stands, ...((await door.prepare?.(room)) ?? [])];
  if (left.length > 0) news.set('setup', { kind: 'setup', said: left.join(' · ') });
};

/** What comes before the program. A throw of it is answered as a start that left none running. */
const beforeStart = async <T>(step: () => Promise<T>): Promise<Result<T, string>> => {
  const made = await tryCatch(step);
  return made.ok ? made : err(`${NOT_STARTED}: ${made.error.message}`);
};

type Holder = {
  readonly rooms: Map<string, HeldRoom>;
  readonly environments: Environments;
  /** Asks the daemon, and tells it an event. */
  readonly ask: Ask;
  readonly tell: (method: string, value: unknown) => void;
  readonly attached: () => boolean;
  readonly stopping: () => boolean;
  /** What every session waits for, once. */
  readonly ready: () => Promise<unknown>;
  readonly held: SessionsHeld;
  readonly left: Pick<LeftAsking, 'keep' | 'closing'>;
  readonly doorOf: (adapter: string) => RoomDoor | undefined;
};
type Starting = { readonly door: RoomDoor; readonly start: Start; readonly egress: Egress; readonly environment: SpawnOptions['environment']; readonly last: ReturnType<typeof lastAsked> };

export const sessionOpener = (o: Holder): ((s: KeeperOpen) => Promise<Result<unknown, string>>) => {
  const { rooms, environments, ask } = o;
  const keptOn = (h: HeldRoom, s: KeeperOpen): unknown => {
    if (h.open) environments.keep(s.workerId, s.open?.environment);
    if (h.open || s.open === null || h.told.has(STAYS_SANDBOXED)) return status(h);
    h.told.add(STAYS_SANDBOXED);
    return status(h, [STAYS_SANDBOXED]);
  };
  const previousRoom = async (s: KeeperOpen): Promise<Result<HeldRoom | null, string>> => {
    const before = rooms.get(s.workerId);
    if (before === undefined) return ok(null);
    if (before.worker.screen?.live() === true && !before.ending()) {
      const identity = (d: KeeperOpen): string => JSON.stringify([d.adapter, d.cwd, d.room.session]);
      if (identity(before.data) !== identity(s)) return err('a different live session already owns this room');
      if (goesOn(before, s)) return ok(before);
      await endRoom(rooms, s.workerId, before, o.left.closing);
      return err(`${BOUNDARY_CHANGED}; its old process was closed — reopen it on the current settings`);
    }
    await endRoom(rooms, s.workerId, before, o.left.closing);
    return ok(null);
  };
  const policyOf = (workerId: string): EgressPolicy => async (at) => {
    if (onList(at.host, at.port, at.tunnel)) return true;
    const result = await ask('egress', { ...at, workerId });
    return result.ok && result.value === true;
  };
  const roomOf = (s: KeeperOpen, news: HeldRoom['news']): Parameters<RoomDoor['open']>[1] => ({
    ...keeperRoom(s.room, async (value) => {
      if (value.kind !== 'asked' && value.kind !== 'ended' && value.kind !== 'claimed') news.set(value.kind, value);
      const result = await ask('news', { workerId: s.workerId, news: value });
      return result.ok && typeof result.value === 'string' ? result.value : undefined;
    }),
    // Its CLI's permission dialog, put to the daemon as a card (`room-terminal.ts permitted`): only a plain allow or deny
    // answers it; a daemon that cannot ask — an older one, or none — leaves the dialog to the Mac.
    permit: async (req, signal) => {
      const result = await ask('permission', { workerId: s.workerId, req }, signal);
      return result.ok && (result.value === 'allow' || result.value === 'deny') ? result.value : null;
    },
  });
  const openOptions = (s: KeeperOpen, { start, door, environment, last }: Starting): Pick<SpawnOptions, 'environment' | 'session' | 'pushes' | 'asksIn' | 'calls'> => (!start.open ? {} : {
    environment, session: sessionMark(s.workerId), pushes: start.pushes, asksIn: start.asksIn,
    ...(door.reads === undefined ? {} : { calls: sessionCalls({ workerId: s.workerId, ask, reads: door.reads, weigh: o.held.weigh(s.cwd), asks: last.asks }) }),
  });
  const optionsOf = (s: KeeperOpen, by: Starting, at: Pick<SpawnOptions, 'jail' | 'egress'>): SpawnOptions => {
    const bus = createBus();
    bus.subscribe((event) => { o.tell('event', { workerId: s.workerId, event }); });
    return {
      workerId: s.workerId, cwd: s.cwd, mode: s.mode, vendorHome: s.vendorHome, port: s.port, profile: s.profile,
      ...at, bus, ...openOptions(s, by), ...choicesOf(s),
      forbid: () => OFFLINE, onPermission: () => Promise.resolve('deny'), onAsk: () => Promise.resolve(OFFLINE),
      judge: async (tool, input) => {
        const result = await ask('judge', { workerId: s.workerId, tool, input });
        return result.ok && (result.value === null || typeof result.value === 'string') ? ok(result.value) : err(OFFLINE);
      },
      answerBrowser: async (value, signal) => {
        const result = await ask('browser', { workerId: s.workerId, ask: value }, signal);
        return result.ok && typeof result.value === 'string' ? result.value : OFFLINE;
      },
    };
  };
  type Ready = { readonly jail: SpawnOptions['jail']; readonly news: HeldRoom['news'] };
  const readied = async (s: KeeperOpen, { door, start, egress }: Starting, { own, through }: { readonly own: OwnStart | undefined; readonly through: boolean }): Promise<Ready> => {
    if (!(await proxyListening(egress))) throw new Error('the resident room proxy did not listen');
    // Bubblewrap binds existing homes when its profile is built, before the CLI writes its CA and hooks.
    const { home } = roomHome({ workerId: s.workerId, vendorHome: s.vendorHome }), jail = jailFor(heldJail(s, start, egress.port()));
    const news: HeldRoom['news'] = new Map(), early = [...start.stands, ...start.notes({ through }), ...(start.open && s.store?.takenIn === false ? [NOT_TAKEN_IN] : [])];
    await prepared(door, { home, cwd: s.cwd, file: s.room.cli.file, jail, reads: jail.rules.reads, own }, { news, stands: start.stands });
    if (s.store !== null) await (start.open ? storeTo(s.store, s.store.takenIn ? 'yours' : 'own') : forSandbox(s.store));
    // Said before the program starts: its first call may go out before its open is answered.
    if (early.length > 0) await ask('news', { workerId: s.workerId, news: { kind: 'setup', said: early.join(' · ') } });
    if (o.stopping()) throw new Error(STOPPING);
    return { jail, news };
  };
  const begun = async (s: KeeperOpen, by: Starting): Promise<Result<{ readonly worker: Worker; readonly news: HeldRoom['news']; readonly notes: readonly string[] }, string>> => {
    const { door, start, egress } = by, through = door.masks === true && s.room.token !== null, own = start.open ? s.open?.own ?? undefined : undefined;
    const ready = await beforeStart(() => readied(s, by, { own, through }));
    if (!ready.ok) return ready;
    const { jail, news } = ready.value, worker = door.open(optionsOf(s, by, { jail, egress: start.told(egress, { through }) }), { ...roomOf(s, news), ...(own === undefined ? {} : { own }) });
    return ok({ worker, news, notes: start.notes({ through }) });
  };
  const started = async (s: KeeperOpen, { environment, joins }: { readonly environment: SpawnOptions['environment']; readonly joins: boolean }): Promise<Result<unknown, string>> => {
    await o.ready();
    const door = o.doorOf(s.adapter);
    if (door === undefined) return err(`${NOT_STARTED}: this adapter has no resident room`);
    const last = lastAsked(), setup = await beforeStart(() => startOf(s, { environment, joins, held: o.held, left: o.left, reads: door.reads, last, push: pushOver(ask, s.workerId, { allowed: last.allowed, connected: o.attached }) }));
    if (!setup.ok) return setup;
    const start = setup.value, egress = createEgress(start.policy(policyOf(s.workerId)), undefined, start.rules);
    const closeProxy = (): void => { egress.close?.(); start.end(); };
    const made = await tryCatch(() => begun(s, { door, start, egress, environment, last }));
    if (!made.ok || !made.value.ok) closeProxy();
    if (!made.ok) throw made.error;
    if (!made.value.ok) return made.value;
    const { worker, news, notes } = made.value.value;
    const held: HeldRoom = { worker, data: s, news, open: start.open, told: new Set(), ...endOf(worker, closeProxy) };
    rooms.set(s.workerId, held);
    environments.keep(s.workerId, environment);
    return ok(status(held, notes));
  };
  return async (s) => {
    if (o.stopping()) return err(STOPPING);
    const environment = environments.asked(s), before = await previousRoom(s);
    if (!before.ok) return before;
    if (before.value !== null) return ok(keptOn(before.value, s));
    // Asked for only as it ran, and it no longer runs: a new one is sandboxed.
    return s.open?.joins === true ? started({ ...s, open: null }, { environment: undefined, joins: true }) : started(s, { environment, joins: false });
  };
};
