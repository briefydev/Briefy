// The control token of Briefy's native Codex, as the pinned release itself holds to it.
import { randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { onPath } from './cli-bins.js';
import * as sockets from './codex-socket.js';
import { nativeOwner, stopNativeOwner } from './native-owner.js';
import { nativePolicy } from './native-policy.js';
import { NATIVE_RUNTIME_IDENTITY } from './native-runtime.js';
import { ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { needs, onHost } from '../workers/jail-fixture.js';
import * as fences from '../workers/keeper-lock.js';

const PINNED = `codex-${NATIVE_RUNTIME_IDENTITY.version}`;
const LIVE_MS = 90_000;
const SWITCHED = '101';
const UNAUTHORIZED = '401';

/** The HTTP status `url` answers a WebSocket upgrade with. */
const upgradeStatus = (url: string, authorization: readonly string[]): Promise<string | undefined> => new Promise((resolve, reject) => {
  const { host, hostname, port } = new URL(url);
  const socket = connect(Number(port), hostname);
  socket.once('connect', () => {
    socket.write([
      'GET / HTTP/1.1', `Host: ${host}`, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, ...authorization, '', '',
    ].join('\r\n'));
  });
  socket.once('data', (bytes) => {
    socket.destroy();
    resolve(bytes.toString('latin1').split(' ')[1]);
  });
  socket.once('error', reject);
  socket.once('close', () => { reject(new Error('the server closed the connection without an answer')); });
});

/** The lifetime lock is macOS's alone. Elsewhere a plain open file takes its place: this case is about the token. */
const lockHere = (profile: string): void => {
  if (process.platform === 'darwin') return;
  const fd = openSync(join(profile, 'briefy-owner.lock'), 'w');
  vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(ok({ fd, close: () => { closeSync(fd); } }));
};

onHost('the pinned Codex opens its socket to the token whose digest it was started with, and to no other', { timeout: LIVE_MS }, async (ctx) => {
  const bin = onPath(PINNED);
  needs(ctx, { [`Codex ${NATIVE_RUNTIME_IDENTITY.version} on the PATH as ${PINNED}`]: bin !== null });
  if (bin === null) return;
  const profile = await tempDir();
  vi.stubEnv('HOME', await tempDir());
  lockHere(profile);
  const dialled = vi.spyOn(sockets, 'codexSocket');
  const policy = await nativePolicy(bin, profile);
  if (!policy.ok) throw new Error(policy.error);
  const owner = await nativeOwner({ profile, bin, generation: PINNED, config: policy.value.config });
  if (!owner.ok) throw new Error(owner.error);
  try {
    const [url, token] = dialled.mock.lastCall ?? [];
    if (url === undefined || token === undefined) throw new Error('Briefy did not connect to the server it started');
    const wrong = randomBytes(32).toString('hex');
    expect(await upgradeStatus(url, [`Authorization: Bearer ${token}`])).toBe(SWITCHED);
    expect(await upgradeStatus(url, [`Authorization: Bearer ${wrong}`])).toBe(UNAUTHORIZED);
    expect(await upgradeStatus(url, [])).toBe(UNAUTHORIZED);
    expect(owner.value.alive()).toBe(true);
  } finally {
    expect(await stopNativeOwner(owner.value)).toEqual(ok(undefined));
  }
});
