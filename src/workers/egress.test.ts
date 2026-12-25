// The jail's one way out (rooms task row 6): the proxy opens a tunnel only where the policy says
// yes, and it tells the policy which worker asks — the user a jailed process was given in its HTTPS_PROXY, known by the
// password given with it (scale step 2). A worker holds so many tunnels open at once, and no more.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, request, ServerResponse } from 'node:http';
import { connect, Socket, type Server } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Asker } from '../harness/ask.js';
import { egressPolicy } from '../harness/egress-policy.js';
import { createBus } from '../core/events.js';
import { openStore } from '../memory/store.js';
import * as env from './env.js';
import { createEgress, onList, type DoorOf, type Egress, type EgressAsk, type EgressRules } from './egress.js';
import { tempDir, until } from './fixture.js';
import { egressBridgeFor, egressScript } from './forward.js';
import { insideJail, onHost } from './jail-fixture.js';
import { connectVia, endingsThrough, HONEST_ENDINGS, tunnelVia, unheardIn, unresolvable } from './mask-fixture.js';

// Real proxy listeners use the existing isolated test block, outside the jail's production-door denies.
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

const WAIT_MS = 2000, CLIENT_MS = 60_000;

/** The user and password a client told `env` sends: the userinfo of its HTTPS_PROXY. */
const userOf = (egress: Egress, workerId: string): string => {
  const url = new URL(egress.env(workerId)['HTTPS_PROXY'] ?? '');
  return `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
};

const proxyOn = async (allow: (ask: EgressAsk) => boolean | null, doorOf?: DoorOf, rules?: EgressRules): Promise<{ readonly port: number; readonly asks: EgressAsk[]; readonly egress: Egress }> => {
  const asks: EgressAsk[] = [];
  const egress = createEgress(
    (ask) => {
      asks.push(ask);
      return Promise.resolve(allow(ask));
    },
    doorOf,
    rules,
  );
  await until(() => egress.port() > 0, WAIT_MS);
  return { port: egress.port(), asks, egress };
};

/** A door that holds every connection open and answers nothing — a tunnel that stays — until its client hangs up. */
const holdingDoor: DoorOf = (host) =>
  host === 'door.test'
    ? (socket) => {
        socket.once('end', () => socket.destroy());
      }
    : null;

/** A proxy that listens nowhere (`doorAgain` held), on the real policy over a store of its own, every card answered no:
 *  each request is handed to its server as a client's would be, and `hand` settles once the proxy ends it — with its status line or code, and its body. */
const handedTo = (door?: DoorOf) => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw opened.error;
  const ask = vi.fn<Asker['ask']>(() => Promise.resolve('no'));
  const bus = createBus();
  const policy = vi.fn(egressPolicy({ store: opened.value, asker: { ask, withdraw: () => 0 }, bus, repo: '/repo' }));
  let server: Server | undefined;
  const listen = vi.spyOn(env, 'doorAgain').mockImplementation((given) => {
    server = given;
    return { first: Promise.resolve(0), bound: Promise.resolve(0) };
  });
  const egress = createEgress(policy, door);
  const hand = (url: string, method: string, headers: IncomingMessage['headers']) => {
    const req = new IncomingMessage(new Socket());
    req.url = url;
    req.method = method;
    req.headers = headers;
    const res = new ServerResponse(req);
    const client = new Socket();
    return new Promise<{ readonly status: string | number | undefined; readonly body: string }>((resolve) => {
      if (method === 'CONNECT') {
        vi.spyOn(client, 'end').mockImplementation((chunk) => { const body = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(); resolve({ status: body.split('\r\n')[0], body }); return client; });
        server?.emit('connect', req, client, Buffer.alloc(0));
      } else {
        vi.spyOn(res, 'end').mockImplementation((chunk?: string) => { resolve({ status: res.statusCode, body: chunk ?? '' }); return res; });
        server?.emit('request', req, res);
      }
    });
  };
  return { ask, bus, policy, egress, hand, close: () => { egress.close?.(); listen.mockRestore(); opened.value.close(); } };
};

describe('a call to the proxy that fails where nobody waits on it', () => {
  onHost.each<[string, Parameters<typeof createEgress>]>([
    ['its policy rejects', [() => Promise.reject(new Error('gone'))]],
    ['its policy throws', [() => { throw new Error('gone'); }]],
    ['its door throws', [() => Promise.resolve(true), () => { throw new Error('gone'); }]],
  ])('is cut off, a tunnel or a plain request, and ends nothing else: %s', async (_how, made) => {
    const egress = createEgress(...made);
    const unheard = await unheardIn(async () => {
      await until(() => egress.port() > 0, WAIT_MS);
      const user = userOf(egress, 'w-1');
      // Cut off: closed with no line, or the socket's own error, and never opened.
      const tunnel = await connectVia(egress.port(), 'site.example:443', user).catch(() => '');
      const plain = await new Promise<string>((resolve) => {
        request({ host: '127.0.0.1', port: egress.port(), path: 'http://site.example/', headers: { host: 'site.example', 'proxy-authorization': `Basic ${Buffer.from(user).toString('base64')}` } }, (res) => { res.resume(); resolve(String(res.statusCode)); }).on('error', () => { resolve('cut off'); }).end();
      });
      expect([tunnel.includes('200'), plain]).toEqual([false, 'cut off']);
    }).finally(() => { egress.close?.(); });
    expect(unheard).toEqual([]);
  });
});

describe('the egress proxy', () => {
  it('reads request authorities before asking, and refuses unreadable hosts without a card', async () => {
    const door = vi.fn<DoorOf>((host) => host === 'registry.npmjs.org' ? () => undefined : null);
    const { ask, policy, egress, hand, close } = handedTo(door);
    const headers = { 'proxy-authorization': `Basic ${Buffer.from(userOf(egress, 'w-authority')).toString('base64')}` };
    const send = (url: string, method = 'GET', authenticated = true) => hand(url, method, authenticated ? headers : {});
    try {
      expect((await send('http://example.com:8080/x')).status).toBe(403);
      expect((await send('example.net:443', 'CONNECT')).status).toBe('HTTP/1.1 403 Forbidden');
      expect((await send('example.com:22', 'CONNECT')).status).toBe('HTTP/1.1 403 Forbidden');
      // A door answers on 443 alone: its host's other ports are refused, with no card.
      expect((await send('registry.npmjs.org:22', 'CONNECT')).status).toBe('HTTP/1.1 403 Forbidden');
      expect((await send('http://registry.npmjs.org/@types%2fnode')).status).toBe(403);
      expect(door).toHaveBeenCalledWith('registry.npmjs.org', 'w-authority');
      // The root's trailing dot names the same host, and the same door meets it.
      expect((await send('http://registry.npmjs.org./x')).status).toBe(403);
      expect(door).toHaveBeenLastCalledWith('registry.npmjs.org', 'w-authority');
      expect((await send('http://example.com/x?mail=a@b.c')).status).toBe(403);
      expect((await send('http://github.com:8080/')).status).toBe(403);
      expect((await send('http://github.com:8080/', 'GET', false)).status).toBe(407);
      expect((await send('http://github.com:443/')).status).toBe(403);
      const malformed = [
        await send('http://:8080/x'),
        await send('http://example.org:0/x'),
        await send('http://example.org:99999/x'),
        await send('http:///example.org/x'),
        await send('/x'),
        await send('http://user@example.org/x'),
        await send('http://user%40example.org/x'),
        await send(':443', 'CONNECT'),
        await send('example.org:443/path', 'CONNECT'),
      ];
      expect(ask.mock.calls.map(([text, options]) => ({ text, options }))).toEqual([
        { text: 'a worker wants to reach example.com:8080', options: ['allow once', 'always for this repo', 'no'] },
        { text: 'a worker wants to reach example.net', options: ['allow once', 'always for this repo', 'no'] },
        { text: 'a worker wants to reach example.com:22/tcp', options: ['allow once', 'always for this repo', 'no'] },
        { text: 'a worker wants to reach example.com:80', options: ['allow once', 'always for this repo', 'no'] },
        { text: 'a worker wants to reach github.com:8080', options: ['allow once', 'always for this repo', 'no'] },
        { text: 'a worker wants to reach github.com:443', options: ['allow once', 'always for this repo', 'no'] },
      ]);
      const covers = {
        'allow once': "example.com and its hosts on port 8080 for this worker's life, and for the checks of its work",
        'always for this repo': 'example.com and its hosts on port 8080 for this repo’s workers and chat, for 7 days or until you revoke it',
        no: 'refused — its request fails',
      };
      // The same words before the answer is taken and after.
      expect(ask.mock.calls[0]?.[2]).toMatchObject({ consequences: covers, outcomes: covers });
      expect(policy.mock.calls.map(([asked]) => asked)).toEqual([
        { host: 'example.com', port: 8080, workerId: 'w-authority' },
        { host: 'example.net', workerId: 'w-authority' },
        { host: 'example.com', port: 22, tunnel: true, workerId: 'w-authority' },
        { host: 'example.com', port: 80, workerId: 'w-authority' },
        { host: 'github.com', port: 8080, workerId: 'w-authority' },
        { host: 'github.com', port: 443, workerId: 'w-authority' },
      ]);
      for (const refused of malformed) {
        expect(refused.body).toContain('Request refused: no readable host and port.');
        expect(String(refused.status)).toContain('403');
      }
    } finally {
      close();
    }
  });

  // Not refused, not unrecorded (the owner's call: refusing could break a tool): a caller without its worker's password
  // reaches the list, and each site and port it reaches is said once, as a worker's first reach is.
  it("records a listed host reached by a caller without its worker's password, once per site and port, and lets it through", async () => {
    const { ask, bus, egress, hand, close } = handedTo();
    const said: string[][] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') said.push([e.taskId, e.kind, e.detail, e.why ?? '']); });
    const borrowed = { 'proxy-authorization': `Basic ${Buffer.from('w-1:x').toString('base64')}` };
    let refused = 0;
    const reach = (authority: string, headers: IncomingMessage['headers'] = {}): void => { void hand(authority, 'CONNECT', headers).then(() => { refused += 1; }); };
    try {
      userOf(egress, 'w-1');
      for (const host of [unresolvable('npmjs.org'), unresolvable('npmjs.org'), `b.${unresolvable('npmjs.org')}`]) reach(`${host}:443`);
      reach(`${unresolvable('github.com')}:443`, borrowed);
      expect(await until(() => said.length >= 2, WAIT_MS)).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      expect(said).toEqual([
        ['', 'reached', "a caller without its worker's password reached npmjs.org:443 without asking — on Briefy's list of hosts", `${unresolvable('npmjs.org')}:443`],
        ['', 'reached', "a caller without its worker's password reached github.com:443 without asking — on Briefy's list of hosts", `${unresolvable('github.com')}:443`],
      ]);
      expect([refused, ask.mock.calls.length]).toEqual([0, 0]);
    } finally {
      close();
    }
  });

  it('refuses a host the policy refuses, and names the worker that asked', async () => {
    const p = await proxyOn(() => false);
    expect(await connectVia(p.port, 'example.com:443', userOf(p.egress, 'w-7'))).toContain('403');
    expect(p.asks).toEqual([{ host: 'example.com', workerId: 'w-7' }]);
  });

  it('lets nothing through where nobody answered, and says so rather than Forbidden', async () => {
    const p = await proxyOn(() => null);
    const said = await connectVia(p.port, 'example.com:443', userOf(p.egress, 'w-7'));
    expect(said).toContain('403 Nobody answered the prompt for this site');
    expect(said).not.toContain('Forbidden');
  });

  it('asks for a port but 443 by its number, a listed host’s too, and never lets one past a door', async () => {
    const p = await proxyOn(({ port }) => port === undefined, holdingDoor);
    for (const at of ['example.com:8443', 'github.com:8443', 'door.test:8443']) expect(await connectVia(p.port, at, userOf(p.egress, 'w-7'))).toContain('403');
    expect(p.asks).toEqual(['example.com', 'github.com'].map((host) => ({ host, port: 8443, tunnel: true, workerId: 'w-7' })));
  });

  it('tells a JVM the same proxy, by the properties Java reads', async () => {
    const { port, egress } = await proxyOn(() => true);
    const told = egress.env('w-3'), url = new URL(told['HTTPS_PROXY'] ?? ''), java = (told['JAVA_TOOL_OPTIONS'] ?? '').split(' ');
    for (const p of ['http', 'https']) expect(java).toEqual(expect.arrayContaining([`-D${p}.proxyHost=127.0.0.1`, `-D${p}.proxyPort=${String(port)}`, `-D${p}.proxyUser=w-3`, `-D${p}.proxyPassword=${url.password}`]));
    expect(java).toContain('-Djdk.http.auth.tunneling.disabledSchemes=');
    expect(told['ELECTRON_GET_USE_PROXY']).toBe('1');
  });

  it('tells a worker the proxy, with the worker as its user and a password of its own, the same each time', async () => {
    const egress = createEgress(() => Promise.resolve(true));
    await until(() => egress.port() > 0, WAIT_MS);
    const url = new URL(egress.env('w-3')['HTTPS_PROXY'] ?? '');
    expect([url.username, url.host]).toEqual(['w-3', `127.0.0.1:${String(egress.port())}`]);
    expect(url.password.length).toBeGreaterThan(20);
    expect(egress.env('w-3')['HTTPS_PROXY']).toBe(url.href.replace(/\/$/u, ''));
    expect(new URL(egress.env('w-4')['HTTPS_PROXY'] ?? '').password).not.toBe(url.password);
    expect(egress.env('w-3')['NO_PROXY']).toContain('127.0.0.1');
  });

  it("lends no worker's allow once to a process that names it without its password", async () => {
    // The policy says yes to w-1 alone, as an "allow once" answered for w-1 does.
    const p = await proxyOn(({ workerId }) => workerId === 'w-1', holdingDoor);
    const borrowed = ['w-1:x', `w-1:${userOf(p.egress, 'w-2').split(':')[1] ?? ''}`, 'w-1:', ''];
    const lines = await Promise.all(borrowed.map(async (user) => connectVia(p.port, 'door.test:443', user)));
    expect(lines.filter((line) => line.includes('407'))).toHaveLength(borrowed.length);
    // Never asked as w-1: no card for it, no answer of its lent.
    expect(p.asks).toEqual([]);
    expect(await connectVia(p.port, 'door.test:443', userOf(p.egress, 'w-1'))).toContain('200');
    expect(p.asks).toEqual([{ host: 'door.test', workerId: 'w-1' }]);
  });

  it('opens no tunnel past a worker\'s limit, and one again once one closes', async () => {
    const p = await proxyOn(() => true, holdingDoor, { tokens: true, tunnels: 2 });
    const user = userOf(p.egress, 'w-1');
    const held = await Promise.all([tunnelVia(p.port, 'door.test:443', user), tunnelVia(p.port, 'door.test:443', user)]);
    expect(held.map((t) => t.line.split(' ')[1])).toEqual(['200', '200']);
    expect(await connectVia(p.port, 'door.test:443', user)).toContain('429');
    // Another worker's are its own.
    expect(await connectVia(p.port, 'door.test:443', userOf(p.egress, 'w-2'))).toContain('200');
    held[0].socket.destroy();
    let again = '';
    for (let tries = 0; tries < 100 && !again.includes('200'); tries += 1) again = await connectVia(p.port, 'door.test:443', user);
    expect(again).toContain('200');
    for (const t of held) t.socket.destroy();
  });

  // git sends its proxy login only once challenged (`http.proxyAuthMethod` anyauth): refused outright, it reached nothing.
  it('asks a caller it does not know for its password where it is strict, and lets only the one it knows through', async () => {
    const p = await proxyOn(() => true, holdingDoor, { tokens: true, tunnels: 0, strict: true });
    const user = userOf(p.egress, 'chat');
    try {
      expect(await connectVia(p.port, 'door.test:443', '')).toBe('HTTP/1.1 407 Proxy Authentication Required (this program sent no password this proxy of Briefy knows)');
      expect(await connectVia(p.port, 'door.test:443', 'chat:wrong')).toContain('HTTP/1.1 407 Proxy Authentication Required');
      expect(await connectVia(p.port, 'door.test:443', user)).toContain('200');
      expect(p.asks).toEqual([{ host: 'door.test', workerId: 'chat' }]);
    } finally { p.egress.close?.(); }
  });

  // Out of a Linux sandbox alone a call comes over the socket (`forward.ts egressOutside`).
  it.skipIf(insideJail() || process.platform !== 'linux')('lets a program of a Linux sandbox that sends no login through a strict proxy as its worker, each request of a kept connection too, and one with a wrong login nowhere', async () => {
    const LISTED = 'repo.maven.apache.org', p = await proxyOn(() => true, (host) => (host === LISTED ? holdingDoor('door.test', '') : null), { tokens: true, tunnels: 0, strict: true });
    const site = createServer((_req, res) => { res.end('the site'); }).unref(), served = await env.listenLocal(site), way = await env.freePort(), told = new URL(p.egress.env('w-1')['HTTPS_PROXY'] ?? '');
    told.port = String(way);
    const { dir, socket } = egressBridgeFor(p.port), inside = spawn(process.execPath, ['-e', egressScript([{ port: way, dir, socket }])], { stdio: 'ignore', env: { PATH: process.env['PATH'] ?? '', HTTPS_PROXY: told.href } });
    /** The status of the answer to each of `requests`, one after another on one connection. */
    const statuses = (port: number, requests: readonly string[]): Promise<readonly string[]> => new Promise((resolve, reject) => {
      const got: string[] = [], left = [...requests], c = connect(port, '127.0.0.1');
      let text = '';
      const next = (): void => { const request = left.shift(); if (request === undefined) { c.destroy(); resolve(got); } else c.write(request); };
      c.on('error', reject).on('connect', next).on('data', (bytes: Buffer) => {
        text += bytes.toString('latin1');
        if (!/\r\n\r\n(?:.*the site.*)?$/su.test(text) || (text.includes(' 200 OK') && !text.includes('the site'))) return;
        got.push(text.split(' ')[1] ?? '');
        text = '';
        next();
      });
    });
    const tunnel = `CONNECT ${LISTED}:443 HTTP/1.1\r\nHost: ${LISTED}\r\n\r\n`, page = `GET http://127.0.0.1:${String(served)}/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`;
    try {
      const wrong = tunnel.replace('\r\n\r\n', `\r\nProxy-Authorization: Basic ${Buffer.from('w-1:wrong').toString('base64')}\r\n\r\n`);
      await expect.poll(() => statuses(way, [wrong]).catch(() => []), { timeout: CLIENT_MS }).toEqual(['407']);
      expect(p.asks).toEqual([]);
      expect(await Promise.all(Array.from({ length: 8 }, () => statuses(way, [tunnel])))).toEqual(Array.from({ length: 8 }, () => ['200']));
      expect(await statuses(way, [page, page, page])).toEqual(['200', '200', '200']);
      expect(new Set(p.asks.map((ask) => ask.workerId))).toEqual(new Set(['w-1']));
      // A caller outside the sandbox is asked for its password as before.
      expect(await statuses(p.port, [tunnel])).toEqual(['407']);
    } finally { inside.kill(); site.close(); p.egress.close?.(); }
  });

  /** `file` run with the proxy of `env` and none of this machine's own git settings: how it ended, and what it said. */
  const client = (file: string, args: readonly string[], told: Readonly<Record<string, string>>) => new Promise<{ readonly failed: boolean; readonly said: string }>((resolve) => {
    const own = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
    execFile(file, [...args], { env: { PATH: process.env['PATH'] ?? '', ...own, ...told }, timeout: CLIENT_MS }, (e, out, err) => { resolve({ failed: typeof e?.code === 'number', said: `${out}${err}` }); });
  });
  /** `told` with the proxy's address less its user and password. */
  const nameless = (told: Readonly<Record<string, string>>): Readonly<Record<string, string>> => { const { host } = new URL(told['HTTPS_PROXY'] ?? ''); return { HTTPS_PROXY: `http://${host}`, https_proxy: `http://${host}` }; };

  onHost('raises one card for a site off the list from git, which sends its password only once asked, and none without it', async () => {
    const p = await proxyOn(() => false), told = p.egress.env('w-git'), args = ['ls-remote', 'https://git.example/a.git'];
    const bare = await client('git', args, nameless(told));
    expect([bare.failed, p.asks]).toEqual([true, []]);
    const own = await client('git', args, told);
    expect([own.failed, p.asks]).toEqual([true, [{ host: 'git.example', workerId: 'w-git' }]]);
    expect(own.said).toContain('403');
  });

  // The JDK's own client is given the user and password by its program, as Gradle and Maven give them.
  it.skipIf(insideJail() || spawnSync('java', ['-version']).status !== 0)('raises one card for a site off the list from Java, which sends its password only once asked, and none without it', async () => {
    const p = await proxyOn(() => false), told = p.egress.env('w-java'), file = join(await tempDir(), 'Ask.java');
    writeFileSync(file, `import java.net.*;
public class Ask { public static void main(String[] args) throws Exception {
  if (args.length > 0) Authenticator.setDefault(new Authenticator() { protected PasswordAuthentication getPasswordAuthentication() {
    return new PasswordAuthentication(System.getProperty("https.proxyUser"), System.getProperty("https.proxyPassword").toCharArray()); } });
  URI.create("https://java.example/").toURL().openConnection().getInputStream(); } }`);
    const bare = await client('java', [file], told);
    expect([bare.failed, bare.said.includes('407'), p.asks]).toEqual([true, true, []]);
    const own = await client('java', [file, 'login'], told);
    expect([own.failed, own.said.includes('403'), p.asks]).toEqual([true, true, [{ host: 'java.example', workerId: 'w-java' }]]);
  });

  it('names the worker by its user alone, and limits nothing, where the config turns both off', async () => {
    const p = await proxyOn(() => true, holdingDoor, { tokens: false, tunnels: 0 });
    expect(new URL(p.egress.env('w-5')['HTTPS_PROXY'] ?? '').password).toBe('x');
    expect(await connectVia(p.port, 'door.test:443', 'w-5:anything')).toContain('200');
    expect(p.asks).toEqual([{ host: 'door.test', workerId: 'w-5' }]);
  });

  // The review of #93: told by no one, a push to a code host went straight out, past the door that reads it.
  it('hands a caller without its password to the door too, as no one', async () => {
    const seen: string[] = [];
    const { hand, close } = handedTo((host, who) => { seen.push(`${host} ${who}`); return holdingDoor('door.test', who); });
    try {
      void hand('github.com:443', 'CONNECT', { 'proxy-authorization': `Basic ${Buffer.from('w-1:x').toString('base64')}` });
      expect(await until(() => seen.length > 0, WAIT_MS)).toBe(true);
      expect(seen).toEqual(['github.com ']);
    } finally { close(); }
  });

  it('carries no plain http call to a host a door answers as: that host is reached over https alone', async () => {
    const p = await proxyOn(() => true, holdingDoor);
    const status = await new Promise<number>((resolve) => {
      request({ host: '127.0.0.1', port: p.port, path: 'http://door.test/v1/x', headers: { host: 'door.test', 'proxy-authorization': `Basic ${Buffer.from(userOf(p.egress, 'w-1')).toString('base64')}` } }, (res) => {
        resolve(res.statusCode ?? 0);
      }).end();
    });
    expect(status).toBe(403);
    expect(p.asks).toEqual([]);
  });

  onHost('ends its answer to a plain call as the host ended it: cut where it was cut, whole where it was whole', async () => {
    const p = await proxyOn(() => true);
    expect(await endingsThrough((port) => ({ port: p.port, path: `http://127.0.0.1:${String(port)}/x`, headers: { host: `127.0.0.1:${String(port)}`, 'proxy-authorization': `Basic ${Buffer.from(userOf(p.egress, 'w-1')).toString('base64')}` } }))).toEqual(HONEST_ENDINGS);
  });

  it('lets the list through by domain, never by a lookalike or a retired vendor', () => {
    expect(onList('registry.npmjs.org')).toBe(true);
    expect(onList('github.com')).toBe(true);
    expect(onList('evilgithub.com')).toBe(false);
    expect(onList('example.com')).toBe(false);
    // The film tool's fonts, by their exact hosts — never the rest of Google's APIs.
    expect([onList('fonts.googleapis.com'), onList('fonts.gstatic.com'), onList('storage.googleapis.com'), onList('googleapis.com')]).toEqual([true, true, false, false]);
    // What builds download from; never a storage host anyone may upload to, nor a registry's upload no door meets.
    expect(['services.gradle.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'repo.maven.apache.org', 'dl.google.com', 'cdn.cocoapods.org', 'cdn.jsdelivr.net', 'static.rust-lang.org', 'nodejs.org', 'artifacts.electronjs.org'].every((host) => onList(host))).toBe(true);
    expect(['google.com', 'gradle.org', 'pub.dev', 'trunk.cocoapods.org', 'jsdelivr.net', 'data.jsdelivr.net'].filter((host) => onList(host))).toEqual([]);
    for (const host of ['api.mistral.ai', 'chat.mistral.ai', 'console.mistral.ai']) {
      expect(onList(host)).toBe(false);
      expect(onList(`sub.${host}`)).toBe(false);
      expect(onList(host, 80)).toBe(false);
      expect(onList(`sub.${host}`, 80)).toBe(false);
    }
  });

  it("holds a worker to its own port: no other worker's password counts there, and a spare is no one's until given", async () => {
    const p = await proxyOn(() => true, holdingDoor);
    const own = (await p.egress.own?.('w-1')) ?? 0;
    const spare = (await p.egress.own?.(null)) ?? 0;
    expect(p.egress.portFor?.('w-1')).toBe(own);
    expect(new URL(p.egress.env('w-1')['HTTPS_PROXY'] ?? '').port).toBe(String(own));
    expect(await connectVia(own, 'door.test:443', userOf(p.egress, 'w-2'))).toContain('407');
    expect(await connectVia(spare, 'door.test:443', userOf(p.egress, 'w-2'))).toContain('407');
    expect(p.asks).toEqual([]);
    expect(await connectVia(own, 'door.test:443', userOf(p.egress, 'w-1'))).toContain('200');
    p.egress.bind?.(spare, 'w-2');
    expect(await connectVia(spare, 'door.test:443', userOf(p.egress, 'w-2'))).toContain('200');
    expect(p.asks).toEqual([{ host: 'door.test', workerId: 'w-1' }, { host: 'door.test', workerId: 'w-2' }]);
    p.egress.release?.('w-1');
    expect(p.egress.portFor?.('w-1')).toBe(p.port);
  });
});
