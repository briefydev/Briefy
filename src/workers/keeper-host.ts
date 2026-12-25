// The process that owns resident rooms: terminals, hooks and login forwarders all outlive a lost daemon.
// The daemon remains the authority for rules and browser actions. Its absence refuses those actions.
import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { z } from 'zod';
import { onPlanLimit } from '../providers/plan-limits.js';
import { guardCrashes } from '../core/crash.js';
import { logInto } from '../core/log.js';
import { makeHome, OWNER_ONLY, paths, socketAnswers, writeOwnerOnly } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { sessionsHeld } from '../tools/session-held.js';
import type { WorkerAdapter } from './adapter.js';
import { leftAsking } from './keeper-left.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { sameSecret } from './egress.js';
import { loginMasksReady, roomOnlyAdapters } from './index.js';
import { keeperLock } from './keeper-lock.js';
import { snapshotOf } from './keeper-snapshot.js';
import { newToken, placeOf, PROTOCOL } from './keeper-place.js';
import { seeInstalled } from './jail-home.js';
import { readyTurns } from './jail-turn.js';
import { keeperPeer, type KeeperPeer } from './keeper-peer.js';
import { OFFLINE, sessionOpener, type Ask } from './keeper-opening.js';
import { keeperOperations, type HeldRoom } from './keeper-operations.js';
import { environmentsHeld } from './keeper-start.js';
import { holderEnd } from './keeper-stop.js';
import { KNOWN, knownHeld } from './keeper-known.js';
import { keeperLimit } from './keeper-wire.js';

const IDLE_MS = 30_000;
const PRIVATE_DIR = 0o700;
const STEP_MS = 10;
const claimShape = z.object({ protocol: z.literal(PROTOCOL), token: z.string(), generation: z.number() });
const tokenShape = z.object({ token: z.string().nullable(), held: z.boolean(), lapsed: z.boolean() });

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

export const serveKeeper = async (): Promise<void> => {
  // Its own output goes nowhere, so a crash is said in the daemon's log, then it ends to be started again (`core/crash.ts`).
  guardCrashes('the room holder', (line) => { logInto(paths.log, line); });
  await Promise.all([makeHome(), readyTurns()]);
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
  const environments = environmentsHeld(), left = leftAsking();
  const openRoom = sessionOpener({
    rooms, environments, held: sessionsHeld, left, ask, tell: (method, value) => owner?.tell(method, value), attached: () => owner !== null, stopping: () => end.stopping(),
    ready: () => Promise.all([readyMasks(), seeInstalled()]), doorOf: (adapter) => adapters.find((a) => a.capability.id === adapter)?.room,
  });
  const operations = keeperOperations(rooms, openRoom, { closed: environments.drop, moved: left.drop, closing: left.closing });
  const known = knownHeld(() => left.any() || [...rooms.values()].some((h) => h.open));
  let working = 0;
  const operate = async (method: string, value: unknown): Promise<Result<unknown, string>> => {
    working += 1;
    try { return await (method === KNOWN ? known.take(value) : operations(method, value)); } finally { working -= 1; }
  };
  const end = holderEnd({
    rooms, left, forget: environments.clear, over: () => { setTimeout(over, STEP_MS); },
    quiet: async () => { owner?.close(); owner = null; while (working > 0) await sleep(STEP_MS); },
  });
  const refusal = (value: unknown, peer: KeeperPeer): string | null => {
    if (end.stopping()) return 'the holder is stopping';
    const claim = claimShape.parse(value);
    if (!sameSecret(claim.token, token)) return 'this claim does not carry the holder’s token';
    return owner !== null && owner !== peer && claim.generation < ownerGeneration ? 'a newer daemon holds the room holder' : null;
  };
  const server = createServer((connection) => {
    const peer = keeperPeer(connection, async (method, value) => {
      if (method === 'identity') return ok({ protocol: PROTOCOL, pid: process.pid, from: snapshotOf() });
      if (method === 'stop') return end.stop(value);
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
  const over = (): void => { for (const peer of peers) peer.finish(); server.close(cleanup); clearInterval(idle); };
  const idle = setInterval(() => {
    void left.look([...rooms].flatMap(([workerId, h]) => (h.open ? [workerId] : []))).then(known.look);
    if ((owner !== null && !end.wanted()) || rooms.size > 0 || working > 0 || left.any()) return;
    over();
  }, IDLE_MS);
  idle.unref();
  // The token is on disk before anyone can connect, readable by its owner alone, in a home its jails never see.
  await writeOwnerOnly(place.token, token);
  server.listen(socket, () => { chmodSync(socket, OWNER_ONLY); });
};
