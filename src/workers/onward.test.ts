// What Briefy sends on for an open session goes the way the user's own terminal would send it: through their proxy, and
// trusting their certificate authorities.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer as rawServer } from 'node:net';
import { createServer as secureServer } from 'node:https';
import { createServer as plainServer, request } from 'node:http';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEgress, EGRESS_RULES, type EgressAsk } from './egress.js';
import { tempDir, until } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { callThrough, connectVia, joined, maskedRoom, portOf, proxyStandIn, tunnelVia } from './mask-fixture.js';
import { tryCatch } from '../core/result.js';
import { authoritiesOf, besideProxy, dial, dialSecure, onwardOf, sendOnward, type Address } from './onward.js';
import { SESSIONS_HELD } from './keeper-fixture.js';
import { LOGIN_PASSES_PROXY, PASSES_PROXY, startOf } from './keeper-start.js';
import { lastAsked } from './session-calls.js';
import { unjailed } from './jail.js';
import { egressFor } from './pool-room.js';
import { TerminalEnvironment } from './terminal-env.js';
import { roomAuthority } from './room-authority.js';

const WAIT_MS = 2000;
const HTTPS = 443;
const proxied = (env: Readonly<Record<string, string>>, host: string, port = HTTPS, plain?: 'http'): string | null => onwardOf(env).proxyFor({ host, port }, plain)?.host ?? null;

const socksLength = (got: Buffer): number => 5 + (got[3] === 3 ? 1 + (got[4] ?? 0) : got[3] === 4 ? 16 : 4) + 1;
/** A user's own SOCKS5 proxy, reaching each address `to` names at a stand-in's port on loopback: what it was
 *  asked for, with `ip` before what was sent as an address. It wants `login` where that is given. */
const socksStandIn = async (to: Readonly<Record<string, number>>, login?: string): Promise<{ readonly port: number; readonly asked: string[] }> => {
  const asked: string[] = [];
  const server = rawServer((client) => {
    let got = Buffer.alloc(0), step: 'hello' | 'login' | 'connect' = 'hello';
    client.on('error', () => undefined);
    const taken = (length: number): Buffer | null => {
      if (got.length < length) return null;
      const bytes = got.subarray(0, length);
      got = got.subarray(length);
      return bytes;
    };
    const steps = {
      hello: () => {
        const said = taken(2 + (got[1] ?? 0));
        if (said === null) return;
        const method = login === undefined ? 0 : said.subarray(2).includes(2) ? 2 : 255;
        step = method === 2 ? 'login' : 'connect';
        client.write(Buffer.from([5, method]));
      },
      login: () => {
        const user = got[1] ?? 0, said = taken(3 + user + (got[2 + user] ?? 0));
        if (said === null) return;
        const right = `${said.subarray(2, 2 + user).toString()}:${said.subarray(3 + user).toString()}` === login;
        step = 'connect';
        client.write(Buffer.from([1, right ? 0 : 1]));
      },
      connect: () => {
        const said = got.length < 5 ? null : taken(socksLength(got));
        if (said === null) return;
        client.off('data', read);
        const address = said.subarray(4, -2), host = said[3] === 3 ? address.subarray(1).toString() : `ip ${said[3] === 4 ? address.toString('hex') : address.join('.')}`;
        const at = `${host}:${String(said.readUInt16BE(said.length - 2))}`, port = to[at];
        asked.push(at);
        if (port === undefined) { client.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const upstream = connect(port, '127.0.0.1', () => {
          // Its own address as a name, whose length the answer gives.
          client.write(Buffer.from([5, 0, 0, 3, 2, 104, 105, 0, 80]));
          joined(upstream, client);
        });
      },
    };
    const read = (bytes: Buffer): void => { got = Buffer.concat([got, bytes]); steps[step](); };
    client.on('data', read);
  });
  return { port: await portOf(server), asked };
};

/** A plain request through the proxy at `port`, as `who`: its status and body. */
const plainVia = (port: number, who: string): Promise<string> => new Promise((resolve) => {
  request({ host: '127.0.0.1', port, path: 'http://site.test:8080/a?b=1', headers: { host: 'site.test:8080', 'proxy-authorization': `Basic ${Buffer.from(who).toString('base64')}` } }, (res) => {
    let said = '';
    res.setEncoding('utf8').on('data', (chunk: string) => { said += chunk; }).once('end', () => { resolve(`${String(res.statusCode)} ${said}`); });
  }).once('error', (e) => { resolve(e.message); }).end();
});

/** A session of the user's own, started in this environment. */
const openFor = (workerId: string, environment: TerminalEnvironment | undefined): ReturnType<typeof startOf> =>
  startOf({ workerId, cwd: '/', open: { environment, own: null, joins: false } }, { environment, joins: false, held: SESSIONS_HELD, push: () => Promise.resolve(null), left: { keep: () => undefined }, reads: undefined, last: lastAsked() });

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

  it('is an HTTP or a SOCKS5 proxy: any other kind, or an address that cannot be read, is not used, which is said', () => {
    const read = (HTTPS_PROXY: string): unknown => { const way = onwardOf({ HTTPS_PROXY }); return [way.unused, way.proxyFor({ host: 'a.test', port: HTTPS })?.protocol]; };
    expect(['socks5://p.test:1080', 'socks5h://p.test', 'https://p.test'].map(read)).toEqual([[false, 'socks5:'], [false, 'socks5h:'], [false, 'https:']]);
    expect(['socks4://p.test:1080', 'socks4a://p.test:1080', 'socks://p.test:1080', 'http://'].map(read)).toEqual([[true, undefined], [true, undefined], [true, undefined], [true, undefined]]);
    expect(onwardOf({ HTTPS_PROXY: 'http://p.test:1', ALL_PROXY: 'socks4://p.test:1080', HTTP_PROXY: 'p.test:1' }).unused).toBe(false);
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

  onHost('is all a JVM is told besides the user’s own certificates, and a worker with no sandbox is told of none', async () => {
    const trust = '-Djavax.net.ssl.trustStore=/corp/trust.jks', yours = { JAVA_TOOL_OPTIONS: trust, SSL_CERT_FILE: '/corp/roots.pem', NODE_EXTRA_CA_CERTS: '/corp/roots.pem' };
    const environment = TerminalEnvironment.from(yours), start = await openFor('w-open', environment);
    const { egress } = await openProxy({});
    try {
      const { HTTPS_PROXY, JAVA_TOOL_OPTIONS = '' } = egress.env('w-open'), told = { ...yours, ...start.told(egress, { through: true }) };
      expect(JAVA_TOOL_OPTIONS).toContain('-Dhttps.proxyPort=');
      expect(told).toMatchObject({ ...yours, HTTPS_PROXY, JAVA_TOOL_OPTIONS: `${trust} ${JAVA_TOOL_OPTIONS}` });
      expect(told.JAVA_TOOL_OPTIONS.split('trustStore=')).toHaveLength(2);
      expect(start.told(egress, { through: false })).toEqual({});
      expect(egressFor(egress, unjailed().net, 'w-open')).toEqual({});
    } finally { start.end(); egress.close?.(); }
  });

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

  onHost('carries on through a SOCKS5 proxy: a name left to it or found here, an address of either kind, and what it refuses', async () => {
    const hello = await portOf(rawServer((socket) => { socket.on('error', () => undefined).on('data', () => { socket.write('hello'); }); }));
    const user = await socksStandIn({ 'git.test:22': hello, 'ip 192.0.2.7:22': hello, 'ip 20010db8000000000000000000000001:22': hello }, 'me:p w');
    const on = async (proxy: string, to: Address): Promise<string> => {
      const made = await tryCatch(() => dial(onwardOf({ ALL_PROXY: proxy }), to));
      if (!made.ok) return made.error.message;
      const said = new Promise<string>((resolve) => { made.value.once('data', (bytes: Buffer) => { resolve(bytes.toString()); }); });
      made.value.write('?');
      try { return await said; } finally { made.value.destroy(); }
    };
    const at = `127.0.0.1:${String(user.port)}`, mine = `socks5h://me:p%20w@${at}`;
    expect(await on(mine, { host: 'git.test', port: 22 })).toBe('hello');
    expect(await on(mine.replace('socks5h', 'socks5'), { host: '192.0.2.7', port: 22 })).toBe('hello');
    expect(await on(mine, { host: '2001:db8::1', port: 22 })).toBe('hello');
    expect(user.asked).toEqual(['git.test:22', 'ip 192.0.2.7:22', 'ip 20010db8000000000000000000000001:22']);
    expect(await on(mine, { host: 'else.test', port: 22 })).toBe('your proxy answered SOCKS error 4');
    expect(await on(`socks5h://me:wrong@${at}`, { host: 'git.test', port: 22 })).toBe('your proxy refused its login');
    expect(await on(`socks5h://${at}`, { host: 'git.test', port: 22 })).toBe('your proxy wants a login its address does not give');
    // `socks5` finds the address here, so a name that has none never reaches the proxy.
    expect(await on(mine.replace('socks5h', 'socks5'), { host: 'nowhere.invalid', port: 22 })).toContain('nowhere.invalid');
    expect(user.asked).toHaveLength(4);
  });

  onHost('carries a plain request on in a SOCKS5 proxy’s tunnel, as its server reads it', async () => {
    const seen: string[] = [], site = await portOf(plainServer((req, res) => { seen.push(req.url ?? ''); res.end('by the site'); })), user = await socksStandIn({ 'site.test:8080': site });
    const { egress, user: who } = await openProxy({ HTTP_PROXY: `socks5h://127.0.0.1:${String(user.port)}` });
    try { expect([await plainVia(egress.port(), who), seen, user.asked]).toEqual(['200 by the site', ['/a?b=1'], ['site.test:8080']]); } finally { egress.close?.(); }
  });

  onHost('sends a plain request to the user’s proxy by its whole address, and not the session’s own proxy login', async () => {
    const user = await proxyStandIn({}), { egress, user: who } = await openProxy({ HTTP_PROXY: `127.0.0.1:${String(user.port)}` });
    try {
      expect([await plainVia(egress.port(), who), user.asked]).toEqual(['200 by the proxy', ['GET http://site.test:8080/a?b=1']]);
    } finally { egress.close?.(); }
  });

  onHost.each(['', 'socks5h://'])('answers a plain request with the reason where the user’s proxy at %s127.0.0.1 cannot be reached, as it does a tunnel', async (kind) => {
    const gone = rawServer(), port = await portOf(gone);
    await new Promise((resolve) => { gone.close(resolve); });
    const { egress, user: who } = await openProxy({ ALL_PROXY: `${kind}127.0.0.1:${String(port)}` });
    try {
      expect(await plainVia(egress.port(), who)).toMatch(/^502 .+/u);
      expect(await connectVia(egress.port(), 'site.test:443', who)).toBe('HTTP/1.1 502 Bad Gateway');
    } finally { egress.close?.(); }
  });

  onHost('reaches a caller without its password on the list alone, as every session’s does', async () => {
    const { egress, asks } = await openProxy({});
    try {
      expect(await connectVia(egress.port(), 'git.test:22', 'w-open:wrong')).toContain('HTTP/1.1 407 Proxy Authentication Required');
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

  onHost('goes through the user’s SOCKS5 proxy, and one session’s proxy carries no other’s', async () => {
    const api = await vendor(), at = `vendor.test:${String(api.port)}`, one = await socksStandIn({ [at]: api.port }), other = await socksStandIn({ [at]: api.port }, 'me:p w');
    const opened = await Promise.all([['w-socks-1', `socks5h://127.0.0.1:${String(one.port)}`], ['w-socks-2', `socks5h://me:p%20w@127.0.0.1:${String(other.port)}`]].map(async ([who = '', ALL_PROXY = '']) => {
      const m = await maskedRoom({ upstream: { host: 'vendor.test', port: api.port, secure: true } }, `token-of-${who}`, { who, source: 'a test' });
      return { m, stop: sendOnward(who, onwardOf({ ALL_PROXY }, await authoritiesOf({ SSL_CERT_FILE: api.file }, '/'))) };
    }));
    try {
      for (const { m } of opened) expect(await callThrough(m, m.placeholder, '/v1/messages')).toEqual({ status: 200, body: 'answered' });
      expect([api.seen, one.asked, other.asked]).toEqual([['Bearer token-of-w-socks-1', 'Bearer token-of-w-socks-2'], [at], [at]]);
    } finally { for (const { m, stop } of opened) { stop(); m.forget(); } }
  });

  it('gives a JVM the user’s own options, and Briefy’s proxy after them', async () => {
    const environment = TerminalEnvironment.from({ JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8' }), start = await openFor('w-java', environment);
    try { expect(start.told({ port: () => 1, env: () => ({ JAVA_TOOL_OPTIONS: '-Dhttps.proxyPort=1' }) }, { through: true })).toEqual({ JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8 -Dhttps.proxyPort=1' }); } finally { start.end(); }
  });

  onHost('is not sent through a SOCKS4 proxy, which the session’s row says, and only where a login is sent on for it', async () => {
    const environment = TerminalEnvironment.from({ ALL_PROXY: 'socks4://127.0.0.1:1080' }), start = await openFor('w-socks4', environment);
    expect([start.notes({ through: false }), start.notes({ through: true })]).toEqual([[], [PASSES_PROXY]]);
    const m = await maskedRoom({ upstream: { host: 'vendor.test', port: HTTPS, secure: true } }, 'the-real-token', { who: 'w-socks4', source: 'a test' });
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
    // A folder of them too, whatever else lies in it, and beside one that is not there.
    mkdirSync(join(dirname(api.file), 'folder'));
    const fromFolder = await dialSecure(onwardOf({ HTTPS_PROXY }, await authoritiesOf({ SSL_CERT_DIR: `/no/such/folder:${dirname(api.file)}` }, '/')), to, 'http/1.1');
    expect(fromFolder.authorized).toBe(true);
    fromFolder.destroy();
  });
});
