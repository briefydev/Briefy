// The process that owns resident rooms: terminals, hooks and login forwarders all outlive a lost daemon.
// The daemon remains the authority for rules and browser actions. Its absence refuses those actions.
import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { z } from 'zod';
import { onPlanLimit } from '../providers/plan-limits.js';
import { createBus } from '../core/events.js';
import { guardCrashes } from '../core/crash.js';
import { logInto } from '../core/log.js';
import { makeHome, OWNER_ONLY, paths, socketAnswers, writeOwnerOnly } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { RoomDoor, SpawnOptions, WorkerAdapter } from './adapter.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { createEgress, onList, sameSecret, type Egress } from './egress.js';
import { forwarderPorts } from './egress-link.js';
import { loginMasksReady, roomOnlyAdapters } from './index.js';
import { keeperLock } from './keeper-lock.js';
import { snapshotOf } from './keeper-snapshot.js';
import { newToken, placeOf, PROTOCOL } from './keeper-place.js';
import { jailFor } from './jail.js';
import { seeInstalled } from './jail-home.js';
import { keeperPeer, type KeeperPeer } from './keeper-peer.js';
import { keeperOperations, type HeldRoom } from './keeper-operations.js';
import { keeperRoom } from './keeper-packet.js';
import { BOUNDARY_CHANGED, keeperLimit, type KeeperOpen } from './keeper-wire.js';
import { roomHome } from './room-home.js';

const IDLE_MS = 30_000;
const PRIVATE_DIR = 0o700;
const LISTEN_MS = 5000;
const STEP_MS = 10;
const OFFLINE = 'the daemon is reconnecting; this call is refused until its current rules can be checked';
type Ask = (method: string, value: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;
const claimShape = z.object({ protocol: z.literal(PROTOCOL), token: z.string(), generation: z.number() });
const tokenShape = z.object({ token: z.string().nullable(), held: z.boolean(), lapsed: z.boolean() });

/** A held room's jail: its way out through this holder's own proxy for it — and, where the daemon holds its jails to their
 *  doors (scale step 2), this holder's: that proxy's port and its own forwarders'. */
const heldJail = (spec: KeeperOpen['jail'], proxy: number): KeeperOpen['jail'] => ({ ...spec, proxy, ...(spec.doors === undefined ? {} : { doors: [proxy, ...forwarderPorts()] }) });

const tokensOn = (ask: Ask): Parameters<typeof loginMasksReady>[0] => {
  let latest: z.infer<typeof tokenShape> | null = null;
  return {
    authoritative: true,
    token: async (turnedAway) => {
      if (turnedAway !== undefined) latest = null;
      const answer = await ask('token', { turnedAway: turnedAway ?? null });
      const read = answer.ok ? tokenShape.safeParse(answer.value) : null;
      if (answer.ok) latest = read?.success === true ? read.data : null;
      return latest?.token ?? null;
    },
    held: () => latest?.held === true,
    lapsed: () => latest?.lapsed === true,
  };
};

const choicesOf = (s: KeeperOpen): Pick<SpawnOptions, 'model' | 'ground' | 'fast' | 'context'> => ({
  ...(s.model === null ? {} : { model: s.model }), ...(s.ground === null ? {} : { ground: s.ground }),
  ...(s.fast ? { fast: true } : {}), context: s.context,
});

// A live OS profile cannot be weakened or tightened in place. A changed boundary closes its old process. The ports a
// jail is held to are this holder's own (`heldJail`), so only whether the daemon holds jails to their doors counts:
// the daemon's own numbers differ every life, and a restart that read them as a new boundary closed every room. A CLI
// that updated itself lies in another package, which closes none.
const containment = (s: KeeperOpen): string => {
  const kept = Object.entries(s.jail).filter(([key]) => key !== 'proxy' && key !== 'port' && key !== 'programs').map(([key, value]): [string, unknown] => (key === 'doors' ? [key, true] : [key, value]));
  return JSON.stringify([kept, s.profile, s.context]);
};
const proxyListening = async (proxy: Egress): Promise<boolean> => {
  const until = Date.now() + LISTEN_MS;
  while (proxy.port() === 0 && Date.now() < until) await sleep(STEP_MS);
  if (proxy.port() > 0) return true;
  proxy.close?.(); return false;
};

export const serveKeeper = async (): Promise<void> => {
  // Its own output goes nowhere, so a crash is said in the daemon's log, then it ends to be started again (`core/crash.ts`).
  guardCrashes('the room holder', (line) => { logInto(paths.log, line); });
  await makeHome();
  chmodSync(paths.home, PRIVATE_DIR);
  const place = placeOf(PROTOCOL);
  const lock = await keeperLock(place, (line) => { logInto(paths.log, line); });
  if (lock === null) return;
  const socket = place.socket;
  if ((await socketAnswers(socket)).answering) { await lock.release(); return; }
  await writeOwnerOnly(place.pid, String(process.pid));
  rmSync(socket, { force: true });
  const rooms = new Map<string, HeldRoom>();
  const peers = new Set<KeeperPeer>();
  let stopping = false;
  const isStopping = (): boolean => stopping;
  let owner: KeeperPeer | null = null;
  // Only a daemon that read this holder's token takes it, and never from a newer daemon still holding it (scale step 3).
  const token = newToken();
  let ownerGeneration = 0;
  const limits = new Map<string, z.infer<typeof keeperLimit>>();
  onPlanLimit((limit) => { limits.set(limit.adapter, limit); owner?.tell('limit', limit); });
  const ask: Ask = (method, value, signal) => owner?.call(method, value, signal) ?? Promise.resolve(err(OFFLINE));
  const tokens = tokensOn(ask);
  let ready: Promise<void> | null = null;
  const readyMasks = (): Promise<void> => ready ??= (async () => {
    await tokens?.token();
    await loginMasksReady(tokens);
  })();
  const adapters: WorkerAdapter[] = [claudeCodeAdapter, claudeCodeKeyAdapter, codexAdapterFor(null), ...roomOnlyAdapters()];
  const status = (h: HeldRoom): unknown => ({ size: h.worker.screen?.size, live: h.worker.screen?.live() === true, news: [...h.news.values()] });
  const previousRoom = async (s: KeeperOpen): Promise<Result<HeldRoom | null, string>> => {
    const before = rooms.get(s.workerId);
    if (before === undefined) return ok(null);
    if (before.worker.screen?.live() === true) {
      const identity = (d: KeeperOpen): string => JSON.stringify([d.adapter, d.cwd, d.room.session]);
      if (identity(before.data) !== identity(s)) return err('a different live session already owns this room');
      if (containment(before.data) === containment(s) && before.data.room.token === s.room.token) return ok(before);
      await before.worker.close(); before.closeProxy(); rooms.delete(s.workerId);
      return err(`${BOUNDARY_CHANGED}; its old process was closed — reopen it on the current settings`);
    }
    await before.worker.close(); before.closeProxy(); rooms.delete(s.workerId);
    return ok(null);
  };
  /** The room's home made ready before its CLI starts. What that left out is kept with the room's news: a daemon reads
   *  it with every answer to an open, so one that attaches later says it on the row again. */
  const prepared = async (door: RoomDoor, room: { readonly home: string; readonly reads: (path: string) => boolean }, news: HeldRoom['news']): Promise<void> => {
    const left = (await door.prepare?.(room)) ?? [];
    if (left.length > 0) news.set('setup', { kind: 'setup', said: left.join(' · ') });
  };
  const openRoom = async (s: KeeperOpen): Promise<Result<unknown, string>> => {
    if (isStopping()) return err('the holder is stopping');
    const before = await previousRoom(s);
    if (!before.ok) return before;
    if (before.value !== null) return ok(status(before.value));
    await Promise.all([readyMasks(), seeInstalled()]);
    const door = adapters.find((a) => a.capability.id === s.adapter)?.room;
    if (door === undefined) return err('this adapter has no resident room');
    const egress = createEgress(async (at) => {
      if (onList(at.host, at.port)) return true;
      const result = await ask('egress', { ...at, workerId: s.workerId });
      return result.ok && result.value === true;
    });
    if (!(await proxyListening(egress))) return err('the resident room proxy did not listen');
    // Bubblewrap binds existing homes when its profile is built, before the CLI writes its CA and hooks.
    const { home } = roomHome({ workerId: s.workerId, vendorHome: s.vendorHome }), jail = jailFor(heldJail(s.jail, egress.port()));
    const news: HeldRoom['news'] = new Map();
    await prepared(door, { home, reads: jail.rules.reads }, news);
    if (isStopping()) { egress.close?.(); return err('the holder is stopping'); }
    const bus = createBus();
    bus.subscribe((event) => owner?.tell('event', { workerId: s.workerId, event }));
    const worker = door.open({
      workerId: s.workerId, cwd: s.cwd, mode: s.mode, vendorHome: s.vendorHome, port: s.port, profile: s.profile,
      jail, bus, ...choicesOf(s), egress: egress.env(s.workerId),
      forbid: () => OFFLINE, onPermission: () => Promise.resolve('deny'), onAsk: () => Promise.resolve(OFFLINE),
      judge: async (tool, input) => {
        const result = await ask('judge', { workerId: s.workerId, tool, input });
        return result.ok && (result.value === null || typeof result.value === 'string') ? ok(result.value) : err(OFFLINE);
      },
      answerBrowser: async (value, signal) => {
        const result = await ask('browser', { workerId: s.workerId, ask: value }, signal);
        return result.ok && typeof result.value === 'string' ? result.value : OFFLINE;
      },
    }, { ...keeperRoom(s.room, async (value) => {
      if (value.kind !== 'asked' && value.kind !== 'ended' && value.kind !== 'claimed') news.set(value.kind, value);
      const result = await ask('news', { workerId: s.workerId, news: value });
      return result.ok && typeof result.value === 'string' ? result.value : undefined;
    }),
    // Its CLI's permission dialog, put to the daemon as a card (`room-terminal.ts permitted`): only a plain allow or deny
    // answers it; a daemon that cannot ask — an older one, or none — leaves the dialog to the Mac.
    permit: async (req, signal) => {
      const result = await ask('permission', { workerId: s.workerId, req }, signal);
      return result.ok && (result.value === 'allow' || result.value === 'deny') ? result.value : null;
    } });
    const held: HeldRoom = { worker, data: s, news, closeProxy: () => egress.close?.() };
    rooms.set(s.workerId, held);
    return ok(status(held));
  };
  const operations = keeperOperations(rooms, openRoom);
  let working = 0;
  const operate = async (method: string, value: unknown): Promise<Result<unknown, string>> => {
    working += 1;
    try { return await operations(method, value); } finally { working -= 1; }
  };
  const stop = async (value: unknown): Promise<Result<unknown, string>> => {
    const request = z.object({ force: z.boolean() }).parse(value);
    if (!request.force && [...rooms.values()].some((h) => h.worker.screen?.live() === true)) return err('rooms still run on the holder — `briefy stop --force` closes them');
    stopping = true;
    owner?.close(); owner = null;
    while (working > 0) await sleep(STEP_MS);
    for (const [workerId, h] of rooms) { await h.worker.close(); h.closeProxy(); rooms.delete(workerId); }
    setTimeout(() => { for (const peer of peers) peer.finish(); server.close(cleanup); clearInterval(idle); }, STEP_MS);
    return ok('stopped');
  };
  const refusal = (value: unknown, peer: KeeperPeer): string | null => {
    if (isStopping()) return 'the holder is stopping';
    const claim = claimShape.parse(value);
    if (!sameSecret(claim.token, token)) return 'this claim does not carry the holder’s token';
    return owner !== null && owner !== peer && claim.generation < ownerGeneration ? 'a newer daemon holds the room holder' : null;
  };
  const server = createServer((connection) => {
    const peer = keeperPeer(connection, async (method, value) => {
      if (method === 'identity') return ok({ protocol: PROTOCOL, pid: process.pid, from: snapshotOf() });
      if (method === 'stop') return stop(value);
      if (method === 'claim') {
        const refused = refusal(value, peer);
        if (refused !== null) return err(refused);
        owner?.close(); owner = peer; ownerGeneration = claimShape.parse(value).generation;
        for (const limit of limits.values()) peer.tell('limit', limit);
        return ok('claimed');
      }
      return owner === peer ? operate(method, value) : err('claim the holder before operating it');
    }, () => { peers.delete(peer); if (owner === peer) owner = null; });
    peers.add(peer);
  });
  const cleanup = (): void => { for (const file of [socket, place.pid, place.token]) rmSync(file, { force: true }); void lock.release(); };
  const idle = setInterval(() => {
    if (owner !== null || rooms.size > 0 || working > 0) return;
    clearInterval(idle);
    server.close(cleanup);
  }, IDLE_MS);
  idle.unref();
  // The token is on disk before anyone can connect, readable by its owner alone, in a home its jails never see.
  await writeOwnerOnly(place.token, token);
  server.listen(socket, () => { chmodSync(socket, OWNER_ONLY); });
};
