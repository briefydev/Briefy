// The TLS door (keyless rooms, task row 26, P2): a room's CONNECT to one of its login's hosts, through the jail's proxy,
// is met by the door on a certificate of the room's own authority — trusted with that certificate alone — and its call
// goes on with the real token in the placeholder's place, to a stand-in for the vendor here. A path the host's rules
// leave out is refused, so is every call once the room's lease is revoked, and a WebSocket is refused by closing it —
// unless its host names paths for one, where its handshake goes on with the real token and its frames are relayed.
// Another room, or another host, is not the door's.
import { createServer, request, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { connect, createSecureContext, type TLSSocket } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createEgress, type Egress } from './egress.js';
import { until } from './fixture.js';
import { revokeLeases } from './egress-link.js';
import { doorFor, type Masked, type Profile, type Upstream } from './login-mask.js';
import { maskedRoom, portOf, proxyStandIn, renewingLogin } from './mask-fixture.js';
import { onwardOf, sendOnward } from './onward.js';
import { roomAuthority } from './room-authority.js';
import { insideJail } from './jail-fixture.js';

const REAL = 'gho_the-real-token';
const HOST = 'api.github.com';
const WAIT_MS = 2000;
/** Authorities made to find a bad serial: one in 256 certificates was, so a bad encoder fails here ~9 runs in 10. */
const SERIALS = 300;

/** A stand-in for the vendor, a room masked before it behind the door — GitHub's, with a WebSocket path where
 *  `withWs`, or the one `profileOf` makes — and the jail's proxy. With a `login` that renews, the vendor turns a
 *  revoked token's handshake away. */
const doorFixture = async (who: string, o: { readonly withWs?: boolean; readonly vendorAt?: string; readonly profileOf?: (reach: () => Upstream) => Profile; readonly login?: ReturnType<typeof renewingLogin> } = {}): Promise<{ readonly seen: string[]; readonly m: Masked; readonly proxy: Egress; readonly port: number }> => {
  const seen: string[] = [];
  const api = createServer((req, res) => {
    seen.push(`${req.url ?? ''} ${req.headers.authorization ?? ''}`);
    res.writeHead(200).end('answered');
  });
  // A WebSocket the vendor takes: it echoes every frame back.
  api.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    seen.push(`ws ${req.url ?? ''} ${req.headers.authorization ?? ''}`);
    if (o.login?.revoked(req.headers.authorization) === true) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  const port = await portOf(api);
  const reach = (): Upstream => ({ host: o.vendorAt ?? '127.0.0.1', port, secure: false });
  const door = { hosts: [{ host: /^api\.github\.com$/u, paths: { allow: ['/copilot_internal/user'] }, ...(o.withWs === true ? { upgrades: { allow: ['/ws'] } } : {}) }], permitted: ['github.com'], reach };
  const m = await maskedRoom(o.profileOf?.(reach) ?? { upstream: { host: HOST, port: 443, secure: true }, paths: { allow: [] }, door }, o.login?.real ?? REAL, { who, source: 'a test' });
  const egress = createEgress(() => Promise.resolve(true));
  await until(() => egress.port() > 0, WAIT_MS);
  return { seen, m, proxy: egress, port };
};

/** A TLS connection to `HOST` through the proxy as `who` — with the address the proxy tells it — trusting `ca` alone. */
const tunnel = (proxy: Egress, who: string, ca: string, host = HOST): Promise<TLSSocket> =>
  new Promise((resolve, reject) => {
    const via = new URL(proxy.env(who)['HTTPS_PROXY'] ?? '');
    const asked = request({ host: via.hostname, port: via.port, method: 'CONNECT', path: `${host}:443`, headers: { 'proxy-authorization': `Basic ${Buffer.from(`${via.username}:${via.password}`).toString('base64')}` } });
    asked.once('connect', (_res: IncomingMessage, socket) => {
      const secured = connect({ socket, servername: host, ca, ALPNProtocols: ['http/1.1'] }, () => {
        resolve(secured);
      });
      secured.once('error', reject);
    });
    asked.end();
  });

/** One call on a door connection: its status, or 0 where the connection closed unanswered. */
const callOn = (secured: TLSSocket, path: string, bearer: string, o: { readonly upgrade?: boolean; readonly method?: string; readonly host?: string } = {}): Promise<number> =>
  new Promise((resolve) => {
    const req = request({ createConnection: () => secured, method: o.method ?? 'GET', path, headers: { host: o.host ?? HOST, authorization: `token ${bearer}`, ...(o.upgrade === true ? { connection: 'Upgrade', upgrade: 'websocket' } : {}) } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.once('error', () => {
      resolve(0);
    });
    req.end();
  });

/** A WebSocket opened on a door connection: what came back on it after a frame was sent, or a refusal's status. */
const wsOn = (secured: TLSSocket, path: string, bearer: string): Promise<string | number> =>
  new Promise((resolve) => {
    const req = request({ createConnection: () => secured, path, headers: { host: HOST, authorization: `Bearer ${bearer}`, connection: 'Upgrade', upgrade: 'websocket' } });
    req.once('upgrade', (_res, socket) => {
      socket.once('data', (chunk: Buffer) => {
        resolve(chunk.toString());
        socket.destroy();
      });
      socket.write('a frame');
    });
    req.once('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.end();
  });

describe.skipIf(insideJail())('the TLS door', () => {
  it('meets a room’s CONNECT on its own authority and carries the call on with the real token', async () => {
    const f = await doorFixture('w-door-1');
    if (f.m.ca === undefined) throw new Error('no authority');
    expect(f.m.placeholder).not.toContain(REAL);
    expect(await callOn(await tunnel(f.proxy, 'w-door-1', f.m.ca), '/copilot_internal/user', f.m.placeholder)).toBe(200);
    expect(f.seen).toEqual([`/copilot_internal/user token ${REAL}`]);
  });

  it('refuses a path its host’s rules leave out, and every call once the lease is revoked', async () => {
    const f = await doorFixture('w-door-2');
    const ca = f.m.ca ?? '';
    expect(await callOn(await tunnel(f.proxy, 'w-door-2', ca), '/user/repos', f.m.placeholder)).toBe(403);
    expect(revokeLeases(['w-door-2'])).toBe(1);
    expect(await callOn(await tunnel(f.proxy, 'w-door-2', ca), '/copilot_internal/user', f.m.placeholder)).toBe(403);
    expect(f.seen).toEqual([]);
  });

  it('sends an open session’s call and WebSocket on through its own proxy, and nobody else’s', async () => {
    const f = await doorFixture('w-door-open', { withWs: true, vendorAt: 'vendor.test' }), at = `vendor.test:${String(f.port)}`;
    const user = await proxyStandIn({ [at]: f.port });
    const stop = sendOnward('w-door-open', onwardOf({ HTTPS_PROXY: `http://me:pw@127.0.0.1:${String(user.port)}` }));
    const ca = f.m.ca ?? '';
    expect(await callOn(await tunnel(f.proxy, 'w-door-open', ca), '/copilot_internal/user', f.m.placeholder)).toBe(200);
    expect(await wsOn(await tunnel(f.proxy, 'w-door-open', ca), '/ws', f.m.placeholder)).toContain('a frame');
    expect(f.seen).toEqual([`/copilot_internal/user token ${REAL}`, `ws /ws Bearer ${REAL}`]);
    stop();
    // The vendor's name reaches nothing without that proxy.
    expect(await callOn(await tunnel(f.proxy, 'w-door-open', ca), '/copilot_internal/user', f.m.placeholder)).toBe(0);
    expect(user.asked).toEqual([`CONNECT ${at} me:pw`, `CONNECT ${at} me:pw`]);
  });

  it('refuses a WebSocket by closing it', async () => {
    const f = await doorFixture('w-door-3');
    expect(await callOn(await tunnel(f.proxy, 'w-door-3', f.m.ca ?? ''), '/copilot_internal/user', f.m.placeholder, { upgrade: true })).toBe(0);
    expect(f.seen).toEqual([]);
  });

  it('relays a WebSocket on a path its host names for one, the real token in its handshake, and refuses one elsewhere', async () => {
    const f = await doorFixture('w-door-5', { withWs: true });
    const ca = f.m.ca ?? '';
    expect(await wsOn(await tunnel(f.proxy, 'w-door-5', ca), '/ws', f.m.placeholder)).toBe('a frame');
    expect(await wsOn(await tunnel(f.proxy, 'w-door-5', ca), '/other', f.m.placeholder)).toBe(403);
    expect(await wsOn(await tunnel(f.proxy, 'w-door-5', ca), '/ws', 'someone-else')).toBe(403);
    expect(f.seen).toEqual([`ws /ws Bearer ${REAL}`]);
  });

  it('reads your login again when its vendor turns a WebSocket’s handshake away (task row 49)', async () => {
    const login = renewingLogin('token-1');
    const f = await doorFixture('w-door-renew', { withWs: true, login });
    const opened = async (): Promise<string | number> => wsOn(await tunnel(f.proxy, 'w-door-renew', f.m.ca ?? ''), '/ws', f.m.placeholder);
    expect(await opened()).toBe('a frame');
    login.renew('token-2');
    expect([await opened(), await opened()]).toEqual([401, 'a frame']);
    expect(f.seen).toEqual(['ws /ws Bearer token-1', 'ws /ws Bearer token-1', 'ws /ws Bearer token-2']);
  });

  it('closes a room’s open WebSocket when its lease is cut', async () => {
    const f = await doorFixture('w-door-6', { withWs: true });
    const secured = await tunnel(f.proxy, 'w-door-6', f.m.ca ?? '');
    const closed = new Promise<boolean>((resolve) => {
      const req = request({ createConnection: () => secured, path: '/ws', headers: { host: HOST, authorization: `Bearer ${f.m.placeholder}`, connection: 'Upgrade', upgrade: 'websocket' } });
      req.once('upgrade', (_res, socket) => {
        socket.once('close', () => {
          resolve(true);
        });
        expect(revokeLeases(['w-door-6'])).toBe(1);
      });
      req.end();
    });
    expect(await closed).toBe(true);
  });

  it('is not the door of another room, or of a host it does not answer as', async () => {
    const f = await doorFixture('w-door-4');
    expect(doorFor(HOST, 'w-door-4')).not.toBeNull();
    expect(doorFor(HOST, 'w-other')).toBeNull();
    expect(doorFor('telemetry.individual.githubcopilot.com', 'w-door-4')).toBeNull();
    f.m.forget();
    expect(doorFor(HOST, 'w-door-4')).toBeNull();
  });
});

describe('a room’s authority', () => {
  it('signs a host’s certificate with SHA-256 under its own, constrained to its domains', () => {
    const a = roomAuthority(['github.com'], 'w-1');
    const ca = new X509Certificate(a.pem);
    const leaf = new X509Certificate(a.leaf(HOST).cert);
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.checkHost(HOST)).toBe(HOST);
    expect(ca.ca).toBe(true);
    expect(ca.toLegacyObject().ext_key_usage ?? []).toEqual([]);
    expect(a.leaf(HOST)).toBe(a.leaf(HOST));
  });

  it('writes every serial as DER asks, so a handshake never fails on its certificate', () => {
    // One serial in about 128 opened with a zero byte DER does not allow; OpenSSL refused its certificate (2026-10-01).
    for (let i = 0; i < SERIALS; i += 1) {
      const a = roomAuthority(['github.com'], `w-${String(i)}`);
      expect(() => createSecureContext({ ...a.leaf(HOST), ca: a.pem })).not.toThrow();
    }
  });
});
