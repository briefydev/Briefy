// How the holder opens a session: on the live program where that goes on as it is, else on a new one, with the way out,
// the sandbox and the home it is started with. A start that fails leaves nothing of itself behind.
import { randomUUID } from 'node:crypto';
import { createBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { MAYBE_UNREAD, SLOW } from '../core/words.js';
import { cliFace } from '../providers/index.js';
import type { RoomDoor, RoomNews, SpawnOptions, Worker } from './adapter.js';
import { forSandbox, storeTo } from './checkout-common.js';
import { createEgress, onList, type Egress, type EgressPolicy } from './egress.js';
import { forwarderPorts } from './egress-link.js';
import { CLOSED, heardElsewhere, heardFirst, UNHEARD, Unheard, type Underway } from './first-hook.js';
import { jailFor } from './jail.js';
import type { LeftAsking } from './keeper-left.js';
import { endOf, endRoom, type HeldRoom } from './keeper-operations.js';
import type { TabNote } from '../core/board-row.js';
import { hookOff, type HookOff } from './hook-off.js';
import { keeperRoom } from './keeper-packet.js';
import { pushOver } from './keeper-push.js';
import { BOXED, NOT_TAKEN_IN, startOf, STAYS_SANDBOXED, type Environments, type SessionsHeld, type Start } from './keeper-start.js';
import { BOUNDARY_CHANGED, NOT_STARTED, type KeeperOpen } from './keeper-wire.js';
import { sessionMark } from './owned.js';
import { keepsOwnKeys, loginMissing } from './own-login.js';
import { NeedsSandbox, type OwnStart } from './own-start.js';
import { roomHome } from './room-home.js';
import { lastAsked, sessionCalls, readsAt, type SessionCalls } from './session-calls.js';
import { TEXT_WAITS, trustAsked } from './trust-asked.js';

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

const offOf = (off: HookOff | undefined): readonly string[] => { const line = off?.line() ?? null; return line === null ? [] : [line]; };
/** A session's setup news as its row shows it: with Briefy's hook said to be off for as long as it is. */
const withOff = (told: RoomNews, off: HookOff | undefined): RoomNews => (told.kind !== 'setup' || offOf(off).length === 0 ? told : { kind: 'setup', said: [told.said, ...offOf(off)].filter((line) => line !== '').join(' · '), tab: 'hook-off' });
/** What an open is answered: `notes` are said on the row with what its setup left out, and only by this answer. */
const status = (h: HeldRoom, notes: readonly string[] = []): unknown => {
  const setup = h.news.get('setup'), said = [...(setup?.kind === 'setup' ? [setup.said] : []), ...notes].join(' · '), shown = withOff({ kind: 'setup', said }, h.off);
  const news = [...h.news.values()].filter((n) => n.kind !== 'setup');
  return { size: h.worker.screen?.size, live: h.worker.screen?.live() === true, open: h.open, asks: h.trust?.waits.undecided() === true, news: [...news, ...(shown.kind === 'setup' && shown.said === '' ? [] : [shown])] };
};
/** News that a session's setup falls short, with what its start said of it: its row shows the last such news alone. */
const withSetup = (news: HeldRoom['news'], told: RoomNews): RoomNews => {
  const before = news.get('setup');
  return told.kind === 'setup' && before?.kind === 'setup' ? { kind: 'setup', said: `${before.said} · ${told.said}` } : told;
};
/** The room's home made ready before its CLI starts. What that left out is kept with the room's news: a daemon reads
 *  it with every answer to an open, so one that attaches later says it on the row again. */
const prepared = async (door: RoomDoor, room: Parameters<NonNullable<RoomDoor['prepare']>>[0], { news, stands }: Pick<HeldRoom, 'news'> & Pick<Start, 'stands'>): Promise<void> => {
  const left = [...stands, ...((await door.prepare?.(room)) ?? [])];
  if (left.length > 0) news.set('setup', { kind: 'setup', said: left.join(' · ') });
};

/** What comes before the program. A throw of it is answered as a start that left none running, but for one that asks for
 *  the sandbox, which the opening hears. */
const beforeStart = async <T>(step: () => Promise<T>): Promise<Result<T, string>> => {
  const made = await tryCatch(step);
  if (!made.ok && made.error instanceof NeedsSandbox) throw made.error;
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
/** What a start of the session now takes longer for, or null. */
type Longer = () => ReturnType<NonNullable<RoomDoor['slowStart']>>;
const longerIn = ({ cwd }: Pick<KeeperOpen, 'cwd'>, { door: { slowStart }, environment }: Pick<Starting, 'door' | 'environment'>): Longer | undefined =>
  (slowStart === undefined ? undefined : () => slowStart({ cwd, env: environment?.variables() ?? process.env }));
type Given = { readonly options: SpawnOptions; readonly room: Parameters<RoomDoor['open']>[1]; readonly say: () => Promise<unknown>; readonly waits: () => Promise<unknown>; readonly stopping: () => boolean; readonly at: Underway; readonly undecided: boolean; readonly slow: Longer | undefined };
/** A session's program. Its row is told first, for its first call may go out before its open is answered; where its hook has to
 *  be heard, once it was, as its row is the sandbox's until then. */
const programOf = async (door: RoomDoor, waitMs: number | undefined, { options, room, say, waits, stopping, at, undecided, slow }: Given): Promise<Worker> => {
  if (waitMs !== undefined) {
    await waits();
    const heard = undecided && door.hooksAwaitTrust === true ? heardElsewhere : heardFirst;
    const worker = await heard({ door, waitMs, options, at, ...(slow === undefined ? {} : { slow }) }, room);
    if (stopping()) { await worker.close(); throw new Error(STOPPING); }
    await say();
    return worker;
  }
  await say();
  return door.open(options, room);
};
type Starting = { readonly door: RoomDoor; readonly reads: RoomDoor['reads']; readonly start: Start; readonly egress: Egress; readonly environment: SpawnOptions['environment']; readonly last: ReturnType<typeof lastAsked>; /** The calls its CLI's hook told of, by id. */ readonly heard: Set<string>; readonly askedAs?: string | undefined; readonly unheard?: After | undefined };
/** What the user reads while a CLI's hook is waited for. */
const waitsFor = (adapter: string, { undecided, door }: Pick<Given, 'undecided'> & { readonly door: Pick<RoomDoor, 'hooksAwaitTrust'> }): string => {
  const { name } = cliFace(adapter);
  if (undecided) return `Briefy checks its hook with ${name} first; what you type now is not sent`;
  return `waiting for ${name} to start; what you type is ${door.hooksAwaitTrust === true ? 'sent once it has started' : 'kept'}`;
};
/** Whether a CLI that was not heard in the checkout may have a question open there that comes before its hook. */
const mayAsk = (door: RoomDoor | undefined, made: NeedsSandbox): boolean => door?.hooksAwaitTrust === true && door.heardHere === undefined && made instanceof Unheard && made.where === 'checkout';
type After = { readonly s: KeeperOpen; readonly askedAs?: string; readonly unread: string | null };
const unreadOf = (after: After | undefined): readonly string[] => (after === undefined || after.unread === null ? [] : [after.unread]);
const helpOf = (heardHere: RoomDoor['heardHere'], why?: NeedsSandbox): readonly string[] => (heardHere?.unheard === undefined || (why !== undefined && !(why instanceof Unheard)) ? [] : [heardHere.unheard]);
/** What a session goes on with after a program was not heard: where that one ran on the session's id, a new
 *  one, as a CLI refuses an id it has written under; and none of the words it was given, which it may have read. */
const afterUnheard = (s: KeeperOpen, { ran, gave }: Pick<Unheard, 'ran' | 'gave'>, { brought }: { readonly brought: boolean }): After => {
  const { first, resume, session } = s.room, renamed = ran && !resume && !brought;
  const room = { ...s.room, first: gave ? null : first, session: renamed ? randomUUID() : session };
  return { s: { ...s, room }, unread: gave && first !== null ? `${MAYBE_UNREAD}: ${first}` : null, ...(renamed ? { askedAs: session } : {}) };
};

/** The calls answered as before, each noted as heard. */
const hearing = (heard: Set<string>, calls: SessionCalls): SessionCalls => (call, waiting) => { heard.add(call.id); return calls(call, waiting); };

export const sessionOpener = (o: Holder): ((s: KeeperOpen, at: Underway) => Promise<Result<unknown, string>>) => {
  const { rooms, environments, ask } = o;
  /** Sessions that go into the sandbox at their next opening, as their own start was not heard after the user's answer, with what their row then says. */
  const unheardHere = new Map<string, readonly string[]>();
  /** The daemon closes it and opens it again. Until then it takes no line. */
  const again = (workerId: string, unsent: readonly string[]): void => { unheardHere.set(workerId, unsent); void ask('news', { workerId, news: { kind: 'move' } }); };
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
      const { data } = before, same = data.adapter === s.adapter && data.cwd === s.cwd && [data.room.session, before.askedAs].includes(s.room.session);
      if (!same) return err('a different live session already owns this room');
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
  const roomOf = (s: KeeperOpen, { news, trust, off }: Pick<HeldRoom, 'news' | 'trust' | 'off'>): Parameters<RoomDoor['open']>[1] => ({
    ...keeperRoom(s.room, async (told) => {
      const value = withSetup(news, told);
      if (value.kind === 'session') trust?.waits.started();
      if (value.kind === 'exit') trust?.waits.ended();
      if (value.kind !== 'asked' && value.kind !== 'ended' && value.kind !== 'claimed') news.set(value.kind, value);
      const result = await ask('news', { workerId: s.workerId, news: withOff(value, off) });
      return result.ok && typeof result.value === 'string' ? result.value : undefined;
    }),
    // Its CLI's permission dialog, put to the daemon as a card (`room-terminal.ts permitted`): only a plain allow or deny
    // answers it; a daemon that cannot ask — an older one, or none — leaves the dialog to the Mac.
    permit: async (req, signal) => {
      const result = await ask('permission', { workerId: s.workerId, req }, signal);
      return result.ok && (result.value === 'allow' || result.value === 'deny') ? result.value : null;
    },
  });
  /** Says it on the row, with what the row says already, and to a daemon that attaches later. */
  const slowIn = (s: KeeperOpen): void => {
    const h = rooms.get(s.workerId);
    if (h === undefined) return;
    const told = withSetup(h.news, { kind: 'setup', said: SLOW });
    h.news.set('setup', told);
    void ask('news', { workerId: s.workerId, news: withOff(told, h.off) });
  };
  const readsIn = (door: RoomDoor, { cwd }: KeeperOpen, environment: SpawnOptions['environment']): Promise<RoomDoor['reads']> => readsAt(door.reads, { cwd, env: environment?.variables() ?? process.env });
  const openOptions = (s: KeeperOpen, { start, reads, environment, last, heard }: Starting): Pick<SpawnOptions, 'environment' | 'session' | 'pushes' | 'asksIn' | 'calls'> => (!start.open ? {} : {
    environment, session: sessionMark(s.workerId), pushes: start.pushes, asksIn: start.asksIn,
    ...(reads === undefined ? {} : { calls: hearing(heard, sessionCalls({ workerId: s.workerId, ask, reads, at: { cwd: s.cwd, env: environment?.variables() ?? process.env }, weigh: o.held.weigh(s.cwd), whole: o.held.whole, slow: () => { slowIn(s); }, asks: last.asks })) }),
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
  type Ready = { readonly jail: SpawnOptions['jail']; readonly home: string; readonly news: HeldRoom['news']; /** Has its row say what it starts with, and `more`. */ readonly say: (more?: string, tab?: TabNote) => Promise<unknown> };
  const setup = (s: KeeperOpen, said: readonly string[], tab?: TabNote): Promise<unknown> => (said.length === 0 ? Promise.resolve() : ask('news', { workerId: s.workerId, news: { kind: 'setup', said: said.join(' · '), tab } }));
  const readied = async (s: KeeperOpen, { door, start, egress, environment, askedAs, unheard }: Starting, { own, through }: { readonly own: OwnStart | undefined; readonly through: boolean }): Promise<Ready> => {
    if (!(await proxyListening(egress))) throw new Error('the resident room proxy did not listen');
    // Bubblewrap binds existing homes when its profile is built, before the CLI writes its CA and hooks.
    const { home } = roomHome({ workerId: s.workerId, vendorHome: s.vendorHome }), jail = jailFor(heldJail(s, start, egress.port()));
    const news: HeldRoom['news'] = new Map(askedAs === undefined ? [] : [['session', { kind: 'session', id: s.room.session }]]), early = [...start.stands, ...start.notes({ through }), ...(start.open && s.store?.takenIn === false ? [NOT_TAKEN_IN] : []), ...unreadOf(unheard)];
    await prepared(door, { home, cwd: s.cwd, file: s.room.cli.file, version: s.room.cli.version, jail, reads: jail.rules.reads, environment, own, opening: s.room }, { news, stands: start.stands });
    if (s.store !== null) await (start.open ? storeTo(s.store, s.store.takenIn ? 'yours' : 'own') : forSandbox(s.store));
    if (o.stopping()) throw new Error(STOPPING);
    return { jail, home, news, say: (more, tab) => setup(s, more === undefined ? early : [...early, more], tab) };
  };
  /** What waits for the user's answer, in a session whose CLI may ask about trust, or more, as it starts. */
  const trustIn = async (s: KeeperOpen, { door: { trust, signedOut, hooksAwaitTrust, firstHookMs, heardHere, goesOnTrusted }, environment, unheard }: Starting, { own, home, say, worker }: Pick<Ready, 'home' | 'say'> & { readonly own: OwnStart | undefined; readonly worker: () => Worker | null }): Promise<HeldRoom['trust']> => {
    if (own === undefined || trust === undefined) return undefined;
    const env = environment?.variables() ?? process.env, tell = (line?: string): void => { void say(line); }, now = signedOut === undefined ? undefined : () => signedOut({ env, keyed: s.room.token !== null });
    return { say: tell, waits: trustAsked({ answers: hooksAwaitTrust, goesOn: goesOnTrusted, unheard: unheard !== undefined, waitMs: firstHookMs, said: () => trust({ home, cwd: s.cwd, own, env }), signIn: now === undefined ? undefined : { out: await now(), now }, say: tell, draft: (text) => worker()?.draft?.(text) ?? false, ...(heardHere === undefined ? {} : { heardHere: { ...heardHere, type: (keys) => { worker()?.screen?.type(Buffer.from(keys)); }, again: (unsent) => { again(s.workerId, [...helpOf(heardHere), ...unsent]); } } }) }) };
  };
  /** Its first words, where they wait for the user's answer about trust: a CLI that starts itself again after a yes would be
   *  given them twice. */
  const keptFirst = ({ room: { first } }: KeeperOpen, trust: HeldRoom['trust'], { hooksAwaitTrust, heardHere }: RoomDoor): string | null => {
    // A CLI that runs no hook before the answer goes on in the program it asked in, and gives it its words then.
    if (first === null || (hooksAwaitTrust === true && heardHere === undefined) || trust?.waits.undecided() !== true) return null;
    trust.waits.keep(first);
    return first;
  };
  type Row = { readonly say: Ready['say']; readonly hook: Pick<HeldRoom, 'off'> };
  /** A session's row with what the CLI's own start says on it and, while it is so, that Briefy's hook is switched off. */
  const rowOf = (s: KeeperOpen, { door, environment, heard }: Starting, { say, own, home, news }: Pick<Ready, 'say' | 'home' | 'news'> & { readonly own: OwnStart | undefined }): Row => {
    const { hookOff: now } = door, env = environment?.variables() ?? process.env;
    if (own === undefined || now === undefined) return { say, hook: {} };
    let last: string | undefined;
    const session = (): string => { const named = news.get('session'); return named?.kind === 'session' ? named.id : s.room.session; };
    const off: HookOff = hookOff(() => now({ env, home, heard, session }), () => { void says(last); }), says: Ready['say'] = (more) => {
      last = more;
      const lines = [...(more === undefined ? [] : [more]), ...offOf(off)];
      return say(lines.length === 0 ? undefined : lines.join(' · '), offOf(off).length === 0 ? undefined : 'hook-off');
    };
    return { say: says, hook: { off } };
  };
  type Running = Pick<HeldRoom, 'worker' | 'news' | 'trust' | 'off'> & { readonly notes: readonly string[] };
  const programIn = async (s: KeeperOpen, by: Starting, { home, news, say, hook, options, own, at }: Ready & Row & { readonly options: SpawnOptions; readonly own: OwnStart | undefined; readonly at: Underway }): Promise<Running> => {
    const { door, start } = by;
    let worker: Worker | null = null;
    const trust = await trustIn(s, by, { own, home, say, worker: () => worker }), held = { news, ...hook, ...(trust === undefined ? {} : { trust }) };
    const kept = keptFirst(s, trust, door), room = { ...roomOf(kept === null ? s : { ...s, room: { ...s.room, first: null } }, held), ...(own === undefined ? {} : { own }) };
    const undecided = trust?.waits.undecided() === true, slow = longerIn(s, by);
    const waits = async (): Promise<unknown> => { const longer = await slow?.() ?? null; return setup(s, [waitsFor(s.adapter, { undecided, door }), ...(longer === null ? [] : [longer.said])], longer === null ? 'starting' : 'installing'); };
    const began = await tryCatch(() => programOf(door, start.open ? door.firstHookMs : undefined, { options, room, say: () => say(), waits, stopping: o.stopping, at, undecided, slow }));
    if (!began.ok) { trust?.waits.forget(); throw began.error; }
    worker = began.value;
    return { ...held, worker, notes: kept === null ? [] : [trust?.waits.line() ?? TEXT_WAITS] };
  };
  const withRow = async (s: KeeperOpen, by: Starting, ready: Omit<Parameters<typeof programIn>[2], 'hook'>): Promise<Running> => {
    const row = rowOf(s, by, ready), ran = await tryCatch(() => programIn(s, by, { ...ready, ...row }));
    if (ran.ok) return ran.value;
    row.hook.off?.close();
    throw ran.error;
  };
  const begun = async (asked: KeeperOpen, by: Starting, at: Underway): Promise<Result<Running, string>> => {
    const { door, start, egress } = by, s = start.open && keepsOwnKeys(door) ? { ...asked, room: { ...asked.room, token: null } } : asked, through = door.masks === true && s.room.token !== null, own = start.open ? s.open?.own ?? undefined : undefined;
    const ready = await beforeStart(() => readied(s, by, { own, through }));
    if (!ready.ok) return ready;
    const { jail } = ready.value, options = optionsOf(s, by, { jail, egress: start.told(egress, { through }) });
    const runs = await withRow(s, by, { ...ready.value, options, own, at });
    runs.trust?.waits.opened();
    return ok({ ...runs, notes: [...start.notes({ through }), ...unreadOf(by.unheard), ...runs.notes] });
  };
  const started = async (s: KeeperOpen, { environment, boxed, askedAs, unheard, at }: { readonly environment?: SpawnOptions['environment']; readonly boxed?: string; readonly askedAs?: string | undefined; readonly unheard?: After; readonly at: Underway }): Promise<Result<unknown, string>> => {
    await o.ready();
    const door = o.doorOf(s.adapter);
    if (door === undefined) return err(`${NOT_STARTED}: this adapter has no resident room`);
    const last = lastAsked(), reads = await readsIn(door, s, environment);
    const setup = await beforeStart(() => startOf(s, { environment, boxed, held: o.held, left: o.left, reads, last, push: pushOver(ask, s.workerId, { allowed: last.allowed, connected: o.attached }) }));
    if (!setup.ok) return setup;
    const start = setup.value, missing = loginMissing(door, { ...s.room, cli: s.adapter, open: start.open, notes: start.notes({ through: false }) });
    if (missing !== null) { start.end(); return err(missing); }
    const egress = createEgress(start.policy(policyOf(s.workerId)), undefined, start.rules);
    const closeProxy = (): void => { egress.close?.(); start.end(); };
    const made = await tryCatch(() => begun(s, { door, reads, start, egress, environment, last, heard: new Set(), askedAs, unheard }, at));
    if (!made.ok || !made.value.ok) closeProxy();
    if (!made.ok) throw made.error;
    if (!made.value.ok) return made.value;
    const { notes, ...runs } = made.value.value;
    const held: HeldRoom = { ...runs, data: s, open: start.open, told: new Set(), ...(askedAs === undefined ? {} : { askedAs }), ...endOf(runs.worker, () => { runs.trust?.waits.forget(); runs.off?.close(); closeProxy(); }) };
    rooms.set(s.workerId, held);
    environments.keep(s.workerId, environment);
    return ok(status(held, notes));
  };
  const inSandbox = (s: KeeperOpen, by: { readonly boxed: string; readonly askedAs?: string; readonly at: Underway }): ReturnType<typeof started> => started({ ...s, open: null }, by);
  /** A start, or what asked for the sandbox in it. */
  const tried = async (s: KeeperOpen, by: Parameters<typeof started>[1]): Promise<Result<unknown, string> | NeedsSandbox> => {
    const made = await tryCatch(() => started(s, by));
    if (made.ok) return made.value;
    if (!(made.error instanceof NeedsSandbox)) throw made.error;
    if (by.at.closes.aborted) throw new Error(CLOSED);
    return made.error;
  };
  /** One asked for without a sandbox whose door asks for one has it from this opening on, once a CLI that may only have a
   *  question open was not heard elsewhere either. */
  const startedOrBoxed = async (s: KeeperOpen, environment: SpawnOptions['environment'], at: Underway): ReturnType<typeof started> => {
    const door = o.doorOf(s.adapter), made = await tried(s, { environment, at });
    if (!(made instanceof NeedsSandbox)) return made;
    const after = afterUnheard(s, made instanceof Unheard ? made : { ran: false, gave: false }, { brought: door?.brought?.(s.vendorHome ?? '') === true });
    const { s: next, askedAs } = after, ids = askedAs === undefined ? {} : { askedAs };
    const again = mayAsk(door, made) ? await tried(next, { environment, ...ids, unheard: after, at }) : made;
    if (!(again instanceof NeedsSandbox)) return again;
    return inSandbox(next, { boxed: [`runs in the sandbox: ${again.message}`, ...helpOf(door?.heardHere, again), ...unreadOf(after)].join(' · '), ...ids, at });
  };
  return async (s, at) => {
    if (o.stopping()) return err(STOPPING);
    const environment = environments.asked(s), before = await previousRoom(s);
    if (!before.ok) return before;
    if (before.value !== null) return ok(keptOn(before.value, s));
    const unsent = unheardHere.get(s.workerId);
    unheardHere.delete(s.workerId);
    if (unsent !== undefined && s.open !== null) return inSandbox(s, { boxed: [`runs in the sandbox: ${UNHEARD}`, ...unsent].join(' · '), at });
    // Asked for only as it ran, and it no longer runs: a new one is sandboxed.
    return s.open?.joins === true ? inSandbox(s, { boxed: BOXED, at }) : startedOrBoxed(s, environment, at);
  };
};
