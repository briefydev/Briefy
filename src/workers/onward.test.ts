// What Briefy sends on for an open session goes the way the user's own terminal would send it: through their proxy, and
// trusting their certificate authorities.
import { symlinkSync, writeFileSync } from 'node:fs';
import { createServer as rawServer } from 'node:net';
import { createServer as secureServer } from 'node:https';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEgress, EGRESS_RULES, type EgressAsk } from './egress.js';
import { tempDir, until } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { callThrough, connectVia, maskedRoom, portOf, proxyStandIn, tunnelVia } from './mask-fixture.js';
import { authoritiesOf, besideProxy, dialSecure, onwardOf, sendOnward } from './onward.js';
import { LOGIN_PASSES_PROXY, PASSES_PROXY, startOf } from './keeper-start.js';
import { TerminalEnvironment } from './terminal-env.js';
import { roomAuthority } from './room-authority.js';

const WAIT_MS = 2000;
const HTTPS = 443;
const proxied = (env: Readonly<Record<string, string>>, host: string, port = HTTPS, plain?: 'http'): string | null => onwardOf(env).proxyFor({ host, port }, plain)?.host ?? null;

/** A plain request through the proxy at `port`, as `who`: its status and body. */
const plainVia = (port: number, who: string): Promise<string> => new Promise((resolve) => {
  request({ host: '127.0.0.1', port, path: 'http://site.test:8080/a?b=1', headers: { host: 'site.test:8080', 'proxy-authorization': `Basic ${Buffer.from(who).toString('base64')}` } }, (res) => {
    let said = '';
    res.setEncoding('utf8').on('data', (chunk: string) => { said += chunk; }).once('end', () => { resolve(`${String(res.statusCode)} ${said}`); });
  }).once('error', (e) => { resolve(e.message); }).end();
});

describe('the proxy an environment names', () => {
  it('is read as the user’s tools read it: lowercase first, a bare address as HTTP, one for each kind of call', () => {
    expect(proxied({ HTTPS_PROXY: 'http://upper.test:1', https_proxy: 'lower.test:2' }, 'a.test')).toBe('lower.test:2');
    expect([proxied({ HTTP_PROXY: 'plain.test:3' }, 'a.test'), proxied({ HTTP_PROXY: 'plain.test:3' }, 'a.test', 80, 'http')]).toEqual([null, 'plain.test:3']);
    expect([proxied({ ALL_PROXY: 'http://all.test:4' }, 'a.test'), proxied({ HTTPS_PROXY: '' }, 'a.test'), proxied({}, 'a.test')]).toEqual(['all.test:4', null, null]);
  });

  it.each([
    ['*', 'a.test', true], ['corp.test', 'corp.test', true], ['corp.test', 'git.corp.test', true], ['.corp.test', 'git.corp.test', true], ['*.corp.test', 'git.corp.test', true],
    ['corp.test', 'notcorp.test', false], ['a.test, 10.0.0.0/8', '10.1.2.3', true], ['10.0.0.0/8', '11.1.2.3', false], ['a.test:8443', 'a.test', false], ['a.test:443', 'a.test', true],
    ['', '127.0.0.1', true], ['', 'localhost', true], ['fd00::/8', 'fd00::1', true],
  ] as const)('is passed by where NO_PROXY is "%s", for %s: %s', (list, host, direct) => {
    expect(proxied({ HTTPS_PROXY: 'http://p.test:1', NO_PROXY: list }, host) === null).toBe(direct);
  });

  it.each(['socks5h://p.test:1080', 'http://'])('is not used where it is %s, which is said', (HTTPS_PROXY) => {
    const way = onwardOf({ HTTPS_PROXY });
    expect([way.unused, way.proxyFor({ host: 'a.test', port: HTTPS })]).toEqual([true, null]);
    expect(onwardOf({ HTTPS_PROXY: 'http://p.test:1', ALL_PROXY: HTTPS_PROXY, HTTP_PROXY: 'p.test:1' }).unused).toBe(false);
  });

  it('is kept from Briefy’s own forwarders on loopback, beside what the user keeps from it', () => {
    expect(besideProxy({ HTTPS_PROXY: 'http://p.test:1', NO_PROXY: 'corp.test' })).toEqual({ NO_PROXY: 'corp.test,localhost,127.0.0.1,::1', no_proxy: 'corp.test,localhost,127.0.0.1,::1' });
    expect(besideProxy({ PATH: '/bin' })).toEqual({});
  });
});

describe('an open session’s own proxy', () => {
  /** The proxy the holder gives an open session, on the environment `env`, and the addresses its policy was asked of. */
  const openProxy = async (env: Readonly<Record<string, string>>) => {
    const asks: EgressAsk[] = [], egress = createEgress((ask) => { asks.push(ask); return Promise.resolve(true); }, undefined, { ...EGRESS_RULES, tunnels: 0, open: { way: onwardOf(env) } });
    await until(() => egress.port() > 0, WAIT_MS);
    const via = new URL(egress.env('w-open')['HTTPS_PROXY'] ?? '');
    return { asks, egress, user: `${via.username}:${via.password}` };
  };

  onHost('carries any port on through the user’s proxy, with its login, and what the other end says first', async () => {
    const ssh = await portOf(rawServer((socket) => { socket.on('error', () => undefined); socket.write('SSH-2.0-stand-in'); socket.on('data', () => { socket.write('SSH-2.0-stand-in'); }); })), user = await proxyStandIn({ 'git.test:22': ssh });
    const { egress, user: who } = await openProxy({ HTTPS_PROXY: `http://me:p%20w@127.0.0.1:${String(user.port)}` });
    try {
      const { line, socket } = await tunnelVia(egress.port(), 'git.test:22', who);
      // The greeting may lie in the read the first line was taken from, so the tunnel is asked to say it again.
      const heard = new Promise<string>((resolve) => { socket.on('data', (bytes) => { resolve(bytes.toString()); }); });
      socket.write('again');
      expect(await heard).toContain('SSH-2.0-stand-in');
      expect(line).toBe('HTTP/1.1 200 Connection Established');
      socket.destroy();
      expect(await connectVia(egress.port(), 'else.test:443', who)).toBe('HTTP/1.1 502 Bad Gateway');
      expect(user.asked).toEqual(['CONNECT git.test:22 me:p w', 'CONNECT else.test:443 me:p w']);
    } finally { egress.close?.(); }
  });

  onHost('sends a plain request to the user’s proxy by its whole address, and not the session’s own proxy login', async () => {
    const user = await proxyStandIn({}), { egress, user: who } = await openProxy({ HTTP_PROXY: `127.0.0.1:${String(user.port)}` });
    try {
      expect([await plainVia(egress.port(), who), user.asked]).toEqual(['200 by the proxy', ['GET http://site.test:8080/a?b=1']]);
    } finally { egress.close?.(); }
  });

  onHost('answers a plain request with the reason where the user’s proxy cannot be reached, as it does a tunnel', async () => {
    const gone = rawServer(), port = await portOf(gone);
    await new Promise((resolve) => { gone.close(resolve); });
    const { egress, user: who } = await openProxy({ ALL_PROXY: `127.0.0.1:${String(port)}` });
    try {
      expect(await plainVia(egress.port(), who)).toMatch(/^502 .+/u);
      expect(await connectVia(egress.port(), 'site.test:443', who)).toBe('HTTP/1.1 502 Bad Gateway');
    } finally { egress.close?.(); }
  });

  onHost('reaches a caller without its password on the list alone, as every session’s does', async () => {
    const { egress, asks } = await openProxy({});
    try {
      expect(await connectVia(egress.port(), 'git.test:22', 'w-open:wrong')).toBe('HTTP/1.1 403 Forbidden');
      expect(asks).toEqual([]);
    } finally { egress.close?.(); }
  });
});

describe('a login call Briefy sends on for an open session', () => {
  /** A vendor on TLS under an authority only the user's own file names. */
  const vendor = async () => {
    const authority = roomAuthority(['vendor.test'], 'stand-in'), seen: string[] = [], file = join(await tempDir(), 'corp.pem');
    writeFileSync(file, `# the user's own\n${authority.pem}`);
    const port = await portOf(secureServer(authority.leaf('vendor.test'), (req, res) => { seen.push(req.headers.authorization ?? ''); req.resume(); res.end('answered'); }));
    return { port, seen, file, user: await proxyStandIn({ [`vendor.test:${String(port)}`]: port }) };
  };

  onHost('goes through the user’s proxy and trusts the user’s authority', async () => {
    const api = await vendor(), m = await maskedRoom({ upstream: { host: 'vendor.test', port: api.port, secure: true } }, 'the-real-token', { who: 'w-forward', source: 'a test' });
    const stop = sendOnward('w-forward', onwardOf({ HTTPS_PROXY: `127.0.0.1:${String(api.user.port)}` }, await authoritiesOf({ NODE_EXTRA_CA_CERTS: api.file }, '/')));
    try {
      expect(await callThrough(m, m.placeholder, '/v1/messages')).toEqual({ status: 200, body: 'answered' });
      expect([api.seen, api.user.asked]).toEqual([['Bearer the-real-token'], [`CONNECT vendor.test:${String(api.port)}`]]);
    } finally { stop(); m.forget(); }
  });

  onHost('is not sent through a SOCKS proxy, which the session’s row says, and only where a login is sent on for it', async () => {
    const environment = TerminalEnvironment.from({ ALL_PROXY: 'socks5://127.0.0.1:1080' }), start = await startOf({ workerId: 'w-socks', cwd: '/', open: { environment } }, environment);
    expect([start.notes({ through: false }), start.notes({ through: true })]).toEqual([[], [PASSES_PROXY]]);
    const m = await maskedRoom({ upstream: { host: 'vendor.test', port: HTTPS, secure: true } }, 'the-real-token', { who: 'w-socks', source: 'a test' });
    try { expect([start.notes({ through: false }), start.notes({ through: true })]).toEqual([[LOGIN_PASSES_PROXY], [PASSES_PROXY]]); } finally { start.end(); m.forget(); }
  });

  onHost('is refused where no file of the user’s names the vendor’s authority', async () => {
    const api = await vendor(), to = { host: 'vendor.test', port: api.port }, HTTPS_PROXY = `127.0.0.1:${String(api.user.port)}`;
    await expect(dialSecure(onwardOf({ HTTPS_PROXY }, await authoritiesOf({ NODE_EXTRA_CA_CERTS: '/no/such/file.pem' }, '/')), to, 'http/1.1')).rejects.toThrow();
    const trusted = await dialSecure(onwardOf({ HTTPS_PROXY }, await authoritiesOf({ SSL_CERT_FILE: api.file }, '/')), to, 'http/1.1');
    expect(trusted.authorized).toBe(true);
    trusted.destroy();
    const link = `${api.file}.link`;
    symlinkSync(api.file, link);
    expect(await authoritiesOf({ SSL_CERT_FILE: link }, '/')).toEqual(await authoritiesOf({ SSL_CERT_FILE: api.file }, '/'));
  });
});
