// An answer that comes after the egress thread is lost: it was for a question of an engine that is gone, and the engine
// the daemon runs in its place numbers its own from the start, so it must answer none of them (`egress-link.ts`). And
// the ports of each worker's own: the lost thread's spares went with it, so the daemon's engine is asked for its own.
import { connect } from 'node:net';
import { beforeAll, expect, it, vi } from 'vitest';
import { egressThrough, useEgressThread } from './egress-link.js';
import { loseEgressThread } from './egress-fixture.js';
import { until } from './fixture.js';
import { insideJail, onHost } from './jail-fixture.js';
import { connectVia } from './mask-fixture.js';

await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

const WAIT_MS = 5000;
/** A walk of the block on a loaded machine: a backstop, never a deadline. */
const OWN_MS = 60_000;
const TRIES = 200;
const TICK_MS = 25;

useEgressThread({ thread: true });

/** Whether anything listens at `port` now. */
const listens = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => { resolve(false); });
  });

/** Whether `port` listens, looked at until it does: the daemon's engine takes a port once the thread has let it go. */
const listensSoon = async (port: number): Promise<boolean> => {
  for (let tries = 0; tries < TRIES && !(await listens(port)); tries += 1) await new Promise((resolve) => { setTimeout(resolve, TICK_MS); });
  return listens(port);
};

/** A proxy that holds each worker to a port of its own, where one does (`egress-link.ts pins`): made on the thread
 *  before any test here loses it, and `w-own-before` given its port there. */
const pinned = insideJail() || process.platform === 'linux' ? null : egressThrough(() => Promise.resolve(false), { tokens: true, tunnels: 4, pin: true });
const ownPort = (who: string): number => pinned?.portFor?.(who) ?? 0;
/** Whether `who` has a port of its own by now: a spare is given once one listens. */
const givenOwn = (who: string): Promise<boolean> => until(() => ownPort(who) !== (pinned?.port() ?? 0), OWN_MS);

beforeAll(async () => {
  await pinned?.listening?.();
  if (pinned !== null) expect(await givenOwn('w-own-before')).toBe(true);
});

onHost('answers no other host’s question with a yes to one the lost thread asked', async () => {
  const yes = new Map<string, (allowed: boolean) => void>();
  const egress = egressThrough((ask) => new Promise((resolve) => { yes.set(ask.host, resolve); }), { tokens: true, tunnels: 4 });
  const port = (await egress.listening?.()) ?? 0;
  const via = new URL(egress.env('w-lost')['HTTPS_PROXY'] ?? '');
  const reach = (host: string): Promise<string> => connectVia(port, `${host}:443`, `${via.username}:${via.password}`);
  void reach('first.test');
  expect(await until(() => yes.has('first.test'), WAIT_MS)).toBe(true);
  await loseEgressThread();
  // The daemon's engine listens on the port the workers were told, once the thread has let it go.
  await listensSoon(port);
  const line = reach('second.test');
  expect(await until(() => yes.has('second.test'), WAIT_MS)).toBe(true);
  yes.get('first.test')?.(true);
  await new Promise((resolve) => { setImmediate(resolve); });
  yes.get('second.test')?.(false);
  expect(await line).toContain('403');
  egress.close?.();
});

// Left without spares, the proxy told every worker started after its one port — which each of their jails may then
// reach (`scale.pinLocal`) — for as long as the daemon ran.
it.skipIf(insideJail() || process.platform === 'linux')('gives a worker started after the thread is lost a port of its own, and leaves the one before its', async () => {
  const before = ownPort('w-own-before');
  await loseEgressThread();
  expect(await listensSoon(before)).toBe(true);
  expect(await givenOwn('w-own-after')).toBe(true);
  const after = ownPort('w-own-after');
  expect(new Set([before, after, pinned?.port() ?? 0]).size).toBe(3);
  expect(ownPort('w-own-before')).toBe(before);
  expect(await listens(after)).toBe(true);
  expect(new URL(pinned?.env('w-own-after')['HTTPS_PROXY'] ?? '').port).toBe(String(after));
  pinned?.close?.();
});
