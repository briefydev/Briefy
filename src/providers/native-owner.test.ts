// The control token of Briefy's native Codex, as the pinned release itself holds to it.
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { expect, vi } from 'vitest';
import * as sockets from './codex-socket.js';
import { stopNativeOwner } from './native-owner.js';
import { pinnedOwner } from './pinned-codex-fixture.js';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';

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

onHost('the pinned Codex opens its socket to the token whose digest it was started with, and to no other', { timeout: LIVE_MS }, async (ctx) => {
  const dialled = vi.spyOn(sockets, 'codexSocket');
  const server = await pinnedOwner(ctx);
  try {
    const [url, token] = dialled.mock.lastCall ?? [];
    if (url === undefined || token === undefined) throw new Error('Briefy did not connect to the server it started');
    const wrong = randomBytes(32).toString('hex');
    expect(await upgradeStatus(url, [`Authorization: Bearer ${token}`])).toBe(SWITCHED);
    expect(await upgradeStatus(url, [`Authorization: Bearer ${wrong}`])).toBe(UNAUTHORIZED);
    expect(await upgradeStatus(url, [])).toBe(UNAUTHORIZED);
    expect(server.alive()).toBe(true);
  } finally {
    expect(await stopNativeOwner(server)).toEqual(ok(undefined));
  }
});
