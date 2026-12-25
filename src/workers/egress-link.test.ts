// The jail's proxy and the login forwarders on the egress thread (scale step 2): a room's call goes through a forwarder
// that runs there, carried on with the real token the daemon lends it — kept on the thread until a key changes — and its
// use is counted where `/room keys` reads it; a lease cut on the daemon's side is cut there too. The proxy there asks
// the daemon about a host off the list, as the worker that asked, and never for a process that names that worker
// without its password. Should the thread be lost, the daemon runs both itself, on the ports its rooms were told.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { createLoginMask, egressThrough, everyLease, forwarderPorts, revokeLeases, staleTokens, useEgressThread } from './egress-link.js';
import type { Egress, EgressAsk } from './egress.js';
import { heldDoors, loseEgressThread } from './egress-fixture.js';
import { tempDir, until } from './fixture.js';
import type { Masked, RealToken } from './login-mask.js';
import { callThrough, connectVia, unresolvable, vendorStandIn } from './mask-fixture.js';
import { DOORS, doorsFull, spawnEnv } from './env.js';
import { hostBackend, insideJail, onHost, sandboxBuilt } from './jail-fixture.js';
import { jailFor } from './jail.js';
import { egressFor, proxyOf } from './pool-room.js';

await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

const WAIT_MS = 5000;
/** A walk of the whole block and `lsof` on a loaded machine: a backstop, never a deadline. */
const FULL_MS = 60_000;
const CALL = '/v1/messages';

useEgressThread({ thread: true });

/** A room `who` masked before a stand-in for the vendor, its forwarder listening, its real token read from `real`. */
const roomBefore = async (who: string, real: RealToken): Promise<{ readonly api: Awaited<ReturnType<typeof vendorStandIn>>; readonly m: Masked }> => {
  const api = await vendorStandIn();
  const forwarder = createLoginMask({ upstream: { host: '127.0.0.1', port: api.port, secure: false }, paths: { allow: ['/v1/'] } });
  await forwarder.ready();
  const m = forwarder.mask(real, { who, source: 'a test' });
  if (m === null) throw new Error('the forwarder is not listening');
  return { api, m };
};

/** Everything told to the thread so far, done there: a revoke or a key's change takes hold on the thread as it reads it,
 *  and the thread reads what it is told in order — so a proxy made after them listens only once they are done. */
const settled = async (): Promise<void> => {
  const egress = egressThrough(() => Promise.resolve(false), { tokens: true, tunnels: 1 });
  await egress.listening?.();
  egress.close?.();
};

/** A proxy whose policy answers `said` — refuses every host, unless told — each ask kept; listening, and `who`'s
 *  `name:password`, known on the thread. */
const proxyFor = async (who: string, said: () => Promise<boolean | null> = () => Promise.resolve(false), strict = false): Promise<{ readonly egress: Egress; readonly asks: EgressAsk[]; readonly port: number; readonly user: string }> => {
  const asks: EgressAsk[] = [];
  const egress = egressThrough(
    (ask) => {
      asks.push(ask);
      return said();
    },
    { tokens: true, tunnels: 4, strict },
  );
  const port = (await egress.listening?.()) ?? 0;
  const via = new URL(egress.env(who)['HTTPS_PROXY'] ?? '');
  expect(via.port).toBe(String(port));
  // `env` tells the thread this worker's password by message and does not wait (`egress-link.ts`): a connection made at
  // once can be read there first, as no one's — asked for its password off the list, with no card (Linux, 2026-12-09).
  await settled();
  return { egress, asks, port, user: `${via.username}:${via.password}` };
};

/** A proxy that refuses every host and holds each jail to its doors, listening. */
const pinningProxy = async (): Promise<Egress> => {
  const egress = egressThrough(() => Promise.resolve(false), { tokens: true, tunnels: 4, pin: true });
  await egress.listening?.();
  return egress;
};

const statusOf = async (m: Masked): Promise<number> => (await callThrough(m, m.placeholder, CALL)).status;

/** Every rejection nothing handled while `run` ran: one ends the daemon (`core/crash.ts`). */
const unhandledIn = async (run: () => Promise<void>): Promise<readonly unknown[]> => {
  const unhandled: unknown[] = [];
  const heard = (cause: unknown): void => { unhandled.push(cause); };
  process.on('unhandledRejection', heard);
  try {
    await run();
  } finally {
    process.off('unhandledRejection', heard);
  }
  return unhandled;
};

describe('the egress thread', () => {
  onHost('carries a room’s call with the real token the daemon lends, read again once a key changes, and counts it', async () => {
    let token = 'real-1';
    let reads = 0;
    const { api, m } = await roomBefore('w-thread-1', () => {
      reads += 1;
      return Promise.resolve(token);
    });
    expect([await statusOf(m), await statusOf(m)]).toEqual([200, 200]);
    // Kept on the thread: one read for two calls.
    expect(reads).toBe(1);
    token = 'real-2';
    staleTokens();
    await settled();
    expect(await statusOf(m)).toBe(200);
    expect([reads, api.seen]).toEqual([2, ['Bearer real-1', 'Bearer real-1', 'Bearer real-2']]);
    expect(await until(() => everyLease().find((l) => l.who === 'w-thread-1')?.calls === 3, WAIT_MS)).toBe(true);
    expect(revokeLeases(['w-thread-1'])).toBe(1);
    await settled();
    expect(await statusOf(m)).toBe(403);
    expect(api.seen).toHaveLength(3);
  });

  onHost('tells a worker that nobody answered apart from a no', async () => {
    const p = await proxyFor('w-thread-5', () => Promise.resolve(null));
    expect(await connectVia(p.port, 'example.test:443', p.user)).toContain('403 Nobody answered');
  });

  onHost('asks the daemon about a host off the list as the worker that asked — and never for one without its password', async () => {
    const p = await proxyFor('w-thread-2');
    expect(await connectVia(p.port, 'example.test:443', p.user)).toContain('403');
    expect(p.asks).toEqual([{ host: 'example.test', workerId: 'w-thread-2' }]);
    expect(await connectVia(p.port, 'example.test:443', 'w-thread-2:x')).toContain('407');
    expect(p.asks).toHaveLength(1);
  });

  // Not refused, not unrecorded: the list is the thread's to let through — whatever the policy says — and each reach of
  // it still the daemon's to record, from the worker that asked or from a caller without its password.
  onHost('tells the daemon of each reach of a listed host, as the worker or as no one, and never waits on its answer', async () => {
    const p = await proxyFor('w-thread-7');
    const host = unresolvable('npmjs.org');
    for (const [user, workerId] of [[p.user, 'w-thread-7'], ['w-thread-7:x', '']] as const) {
      expect(await connectVia(p.port, `${host}:443`, user)).not.toContain('403');
      expect(await until(() => p.asks.some((a) => a.workerId === workerId), WAIT_MS)).toBe(true);
    }
    expect(p.asks).toEqual([{ host, workerId: 'w-thread-7' }, { host, workerId: '' }]);
  });

  onHost('waits for the daemon’s answer on every host where the proxy is strict, a listed one too', async () => {
    const p = await proxyFor('w-thread-strict', () => Promise.resolve(false), true), host = unresolvable('npmjs.org');
    expect(await connectVia(p.port, `${host}:443`, p.user)).toContain('403');
    expect(p.asks).toEqual([{ host, workerId: 'w-thread-strict' }]);
  });

  onHost('lets a host through a strict proxy on the daemon’s yes, a listed one and one off the list alike', async () => {
    const p = await proxyFor('w-thread-strict-yes', () => Promise.resolve(true), true), hosts = [unresolvable('npmjs.org'), unresolvable('example.test')];
    for (const host of hosts) expect(await connectVia(p.port, `${host}:443`, p.user), host).not.toContain('403');
    expect(p.asks).toEqual(hosts.map((host) => ({ host, workerId: 'w-thread-strict-yes' })));
  });

  // A rejection nothing handles ends the daemon (`core/crash.ts`): a policy that fails is answered no, so the thread's
  // question ends too — and a host on the list is let through all the same.
  onHost('answers a policy that fails as a no off the list, lets the list through, and leaves no rejection unhandled', async () => {
    const p = await proxyFor('w-thread-8', () => Promise.reject(new Error('database is locked')));
    try {
      const unhandled = await unhandledIn(async () => {
        expect(await connectVia(p.port, `${unresolvable('npmjs.org')}:443`, p.user)).not.toContain('403');
        expect(await connectVia(p.port, 'example.test:443', p.user)).toContain('403');
      });
      expect(p.asks).toHaveLength(2);
      expect(unhandled).toEqual([]);
    } finally {
      p.egress.close?.();
    }
  });

  onHost('refuses a call whose path does not parse on the thread, and answers the next one there', async () => {
    const { api, m } = await roomBefore('w-thread-unparsed', () => Promise.resolve('real'));
    const unhandled = await unhandledIn(async () => {
      expect([(await callThrough(m, m.placeholder, '//[')).status, await statusOf(m)]).toEqual([403, 200]);
    });
    expect(unhandled).toEqual([]);
    expect(api.seen).toEqual(['Bearer real']);
  });

  // The same for a real token that cannot be read — a locked store, a renewal that throws: the thread's question is
  // answered with no token, so the call is refused as one with no login behind it, never left waiting for good.
  onHost('refuses a call whose real token cannot be read, reaches no vendor with it, and leaves no rejection unhandled', async () => {
    const locked = (): never => { throw new Error('database is locked'); };
    const rejecting = await roomBefore('w-thread-9', () => Promise.reject(new Error('database is locked')));
    const throwing = await roomBefore('w-thread-10', locked);
    const unhandled = await unhandledIn(async () => {
      expect([await statusOf(rejecting.m), await statusOf(throwing.m)]).toEqual([403, 403]);
    });
    expect(unhandled).toEqual([]);
    expect([rejecting.api.seen, throwing.api.seen]).toEqual([[], []]);
    expect(await until(() => ['w-thread-9', 'w-thread-10'].every((who) => everyLease().some((l) => l.who === who && l.unsigned === 1)), WAIT_MS)).toBe(true);
  });

  // Dependable part 16: the proxy and the forwarders walk the block on the thread, so a full block is the daemon's to say
  // and to hold starts on (`gate.ts`) only once the thread tells it. Before the thread is lost below.
  onHost('tells the daemon who holds a full block of doors as the thread’s proxy waits, and that it freed as it listens', async () => {
    const doors = await heldDoors();
    const egress = egressThrough(() => Promise.resolve(false), { tokens: true, tunnels: 1 });
    try {
      expect(await until(() => doorsFull() !== null, FULL_MS)).toBe(true);
      expect(doorsFull()).toMatch(/pid \d+/u);
    } finally {
      await doors.free();
    }
    // A block held whole by others frees no door for the proxy to take.
    if (doors.taken > 0) {
      await egress.listening?.();
      expect(doorsFull()).toBeNull();
      expect(egress.port()).toBeGreaterThanOrEqual(DOORS.first);
      expect(egress.port()).toBeLessThanOrEqual(DOORS.last);
    }
    egress.close?.();
  });

  onHost('runs the proxy and the forwarder in the daemon once the thread is lost, each on the port it was told', async () => {
    const { api, m } = await roomBefore('w-thread-3', () => Promise.resolve('real-kept'));
    const p = await proxyFor('w-thread-3');
    expect(await statusOf(m)).toBe(200);
    await loseEgressThread();
    let after = 0;
    for (let tries = 0; tries < 200 && after !== 200; tries += 1) after = await statusOf(m).catch(() => 0);
    expect(after).toBe(200);
    expect(p.egress.port()).toBe(p.port);
    expect(await connectVia(p.port, 'example.test:443', p.user)).toContain('403');
    expect(p.asks).toEqual([{ host: 'example.test', workerId: 'w-thread-3' }]);
    expect(api.seen).toEqual(['Bearer real-kept', 'Bearer real-kept']);
  });

  // A login forwarder is on the machine's loopback, and on Linux a proxied jail has a loopback of its own.
  it.skipIf(insideJail() || !sandboxBuilt())('is reached by a worker in this machine’s own sandbox, its call carried on with the real token', async () => {
    const who = 'w-jailed-1', { api, m } = await roomBefore(who, () => Promise.resolve('real-jailed'));
    const egress = await pinningProxy();
    const worktree = await tempDir();
    const jail = jailFor({ backend: hostBackend(), worktree, writable: [worktree], net: 'proxied', home: homedir(), denied: [], guarded: [], vendor: [], ...proxyOf(egress, 'proxied', who) });
    const asked = jail.wrapWorker('/usr/bin/curl', ['-sS', '-m', '20', '-w', ' %{http_code}', '-X', 'POST', '-H', `authorization: Bearer ${m.placeholder}`, '-d', '{}', `${m.url}${CALL}`]);
    const said = await new Promise<string>((resolve) => {
      execFile(asked.file, [...asked.args], { cwd: worktree, env: spawnEnv({ port: 0, jail, ...egressFor(egress, 'proxied', who) }), timeout: FULL_MS }, (_error, stdout, stderr) => { resolve(`${stdout}${stderr}`); });
    });
    expect(said).toMatch(/ 200$/u);
    expect(api.seen).toEqual(['Bearer real-jailed']);
  });

  it.skipIf(insideJail() || process.platform === 'linux')('gives each proxied worker a port of its own at once, and its doors: that port and the forwarders', async () => {
    const { m } = await roomBefore('w-thread-4', () => Promise.resolve('real'));
    const egress = await pinningProxy();
    // Each takes a spare once one listens: a block another run holds full (`heldDoors`) holds the spares back a while.
    const given = async (who: string): Promise<boolean> => until(() => (egress.portFor?.(who) ?? 0) !== egress.port(), FULL_MS);
    expect([await given('w-thread-5'), await given('w-thread-6')]).toEqual([true, true]);
    const own = egress.portFor?.('w-thread-5') ?? 0;
    const other = egress.portFor?.('w-thread-6') ?? 0;
    expect(new Set([own, other, egress.port()]).size).toBe(3);
    expect(egress.doors?.('w-thread-5')).toEqual([own, ...forwarderPorts()]);
    expect(forwarderPorts()).toContain(Number(new URL(m.url).port));
    expect(new URL(egress.env('w-thread-5')['HTTPS_PROXY'] ?? '').port).toBe(String(own));
  });
});
