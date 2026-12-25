import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { createServer as httpServer, IncomingMessage, request } from 'node:http';
import { connect, createServer, Socket, type Server } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { freePort } from './env.js';
import { tempDir } from './fixture.js';
import { bridgeFor, egressBridgeFor, egressOutside, egressScript, forwardsOn, insideScript, loginsOf, type Bridge } from './forward.js';
import { onHost } from './jail-fixture.js';

const waitFor = async (ready: () => boolean, ms = 5000): Promise<boolean> => {
  const until = Date.now() + ms;
  while (!ready() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  return ready();
};

/** One line sent over the host's port, and what came back — or the error's code. */
const roundTrip = (port: number, line: string): Promise<string> =>
  new Promise((resolve) => {
    const c = connect(port, '127.0.0.1');
    c.on('error', (e: NodeJS.ErrnoException) => { resolve(`error ${e.code ?? e.message}`); });
    c.on('data', (d: Buffer) => { resolve(d.toString()); c.destroy(); });
    c.on('connect', () => c.write(line));
  });

const listening = (s: Server, where: string | number): Promise<void> => new Promise((r) => { s.listen(typeof where === 'number' ? { port: where, host: '127.0.0.1' } : where, () => { r(); }); });

/** A bridge by hand, its socket in a directory of the test's own, for a port the test chose. */
const bridgeAt = async (port: number): Promise<Bridge> => {
  const dir = join(await tempDir(), 'b');
  mkdirSync(dir);
  return { port, dir, socket: join(dir, 's') };
};

describe('the forward (T12)', () => {
  it('makes a bridge for a port: its directory under Briefy\'s home, made, the socket inside it', () => {
    const b = bridgeFor(47999);
    expect(b).toEqual({ port: 47999, dir: join(paths.bridges, '47999'), socket: join(paths.bridges, '47999', 's') });
    expect(existsSync(b.dir)).toBe(true);
  });

  onHost('the forwarder inside: the worker\'s runtime runs the script as it is, and a caller on the socket reaches 127.0.0.1:<port>', async () => {
    const port = await freePort();
    const app = httpServer((_q, res) => { res.end(`hello from :${String(port)}`); });
    await listening(app, port);
    const b = await bridgeAt(port);
    const inside: ChildProcess = spawn(process.execPath, ['-e', insideScript(b)], { stdio: 'ignore' });
    expect(await waitFor(() => existsSync(b.socket))).toBe(true);
    const body = await new Promise<string>((resolve) => {
      const req = request({ socketPath: b.socket, path: '/', method: 'GET' }, (res) => {
        let text = '';
        res.on('data', (d: Buffer) => (text += d.toString()));
        res.on('end', () => { resolve(text); });
      });
      req.on('error', (e) => { resolve(`error ${e.message}`); });
      req.end();
    });
    expect(body).toBe(`hello from :${String(port)}`);
    inside.kill();
    app.close();
  });

  onHost('the way out of a proxied jail: one runtime joins each port it is told of to that port\'s own socket', async () => {
    const bridges = [await bridgeAt(await freePort()), await bridgeAt(await freePort())];
    // What stands in for the daemon's ends: each answers with its own name.
    const ends = await Promise.all(bridges.map(async (b, i) => {
      const end = createServer((c) => { c.on('data', () => c.write(`end ${String(i)}`)); });
      await listening(end, b.socket);
      return end;
    }));
    const inside: ChildProcess = spawn(process.execPath, ['-e', egressScript(bridges)], { stdio: 'ignore' });
    try {
      for (const [i, b] of bridges.entries()) await expect.poll(() => roundTrip(b.port, 'who'), { timeout: 5000 }).toBe(`end ${String(i)}`);
    } finally {
      inside.kill();
      for (const end of ends) end.close();
    }
  });

  it('keeps the first login of a connection out of a jail for that connection alone', () => {
    const logins = loginsOf(), login = 'Basic first';
    const of = (from: { readonly remoteAddress?: string; readonly remotePort?: number }, said?: string): string => {
      const req = new IncomingMessage(new Socket());
      for (const [name, value] of Object.entries({ remoteAddress: undefined, remotePort: undefined, ...from })) Object.defineProperty(req.socket, name, { value });
      if (said !== undefined) req.headers['proxy-authorization'] = said;
      return logins.of(req);
    };
    const own = { remoteAddress: '127.0.0.1', remotePort: 5000 };
    logins.opened(5000);
    expect([of(own), of(own, login), of(own), of(own, 'Basic other'), of(own)]).toEqual(['', login, login, 'Basic other', login]);
    expect([of({ ...own, remoteAddress: '127.0.0.2' }), of({ remoteAddress: '127.0.0.1' }), of({ remotePort: 5000 }), of({ ...own, remotePort: 5001 })]).toEqual(['', '', '', '']);
    logins.closed(5000);
    expect(of(own)).toBe('');
  });

  describe('the login a proxied jail\'s forwarder gives', () => {
    const PASSWORD = 'pa:s%s', LOGIN = `Proxy-Authorization: Basic ${Buffer.from(`w-1:${PASSWORD}`).toString('base64')}\r\n`;
    /** What an end that answers with what it was sent makes of `pieces`, sent apart: until `size` bytes are back, or no more come. */
    const back = (port: number, pieces: readonly string[], size: number, hangsUp = false): Promise<string> => new Promise((resolve, reject) => {
      let got = '';
      const c = connect({ port, host: '127.0.0.1', allowHalfOpen: true }), done = (): void => { c.destroy(); resolve(got); };
      c.setTimeout(3000, done).on('error', reject).on('end', done).on('data', (d: Buffer) => { got += d.toString('latin1'); if (got.length >= size) done(); });
      void (async () => {
        for (const piece of pieces) { c.write(piece, 'latin1'); await new Promise((r) => setTimeout(r, 50)); }
        if (hangsUp) c.end();
      })();
    });
    /** `work` with the forwarder of a proxy's way and of another, whose ends answer with what they are sent. */
    const between = async (work: (proxy: number, other: number, received: readonly string[]) => Promise<void>, password = encodeURIComponent(PASSWORD)): Promise<void> => {
      const received: string[] = [], bridges = [await bridgeAt(await freePort()), await bridgeAt(await freePort())] as const, [proxy, other] = bridges;
      const ends = await Promise.all(bridges.map(async (b) => { const end = createServer({ allowHalfOpen: true }, (c) => { let got = ''; c.on('data', (d: Buffer) => { got += d.toString('latin1'); }).on('end', () => { received.push(got); }).pipe(c); }); await listening(end, b.socket); return end; }));
      const inside = spawn(process.execPath, ['-e', egressScript(bridges)], { stdio: 'ignore', env: { PATH: process.env['PATH'] ?? '', HTTPS_PROXY: `http://w-1:${password}@127.0.0.1:${String(proxy.port)}` } });
      try {
        for (const b of bridges) await expect.poll(() => roundTrip(b.port, 'who'), { timeout: 5000 }).toBe('who');
        await work(proxy.port, other.port, received);
      } finally { inside.kill(); for (const end of ends) end.close(); }
    };

    onHost('goes after the first line of a request that has none, whole or in pieces, and touches no byte after it', () => between(async (proxy) => {
      const line = 'CONNECT a.test:443 HTTP/1.1\r\n', rest = 'Host: a.test\r\n\r\n', after = '\u0016\u0003\u0001 GET / HTTP/1.1\r\n\r\n', whole = line + LOGIN + rest + after;
      for (const pieces of [[line + rest + after], [line.slice(0, 4), line.slice(4) + rest.slice(0, -1), rest.slice(-1) + after], [line + rest, after]]) expect(await back(proxy, pieces, whole.length)).toBe(whole);
      const each = Array.from({ length: 12 }, (_, i) => `CONNECT h${String(i)}.test:443 HTTP/1.1\r\n`);
      expect(await Promise.all(each.map((first) => back(proxy, [`${first}\r\n`], first.length + LOGIN.length + 2)))).toEqual(each.map((first) => `${first}${LOGIN}\r\n`));
    }));

    onHost('is left out where the proxy\'s address cannot be read, and every program keeps its way out', () => between(async (proxy) => {
      const bare = 'CONNECT a.test:443 HTTP/1.1\r\n\r\n';
      for (const sent of [bare, bare]) expect(await back(proxy, [sent], sent.length)).toBe(sent);
    }, '%zz'));

    onHost('leaves a login a program sends, a head it cannot read and what is no request as they came, and gives another way none', () => between(async (proxy, other, received) => {
      const own = `GET http://a.test/ HTTP/1.1\r\nproxy-authorization: Basic ${Buffer.from('w-1:wrong').toString('base64')}\r\n\r\n`;
      for (const sent of [own, '\u0005\u0001\u0000', 'EHLO me\r\n', 'GET / HTTP/2.0\r\n\r\n', `GET /${'a'.repeat(70_000)}`]) expect(await back(proxy, [sent], sent.length)).toBe(sent);
      await back(proxy, ['GET /cut'], Number.POSITIVE_INFINITY, true).catch(() => '');
      await expect.poll(() => received, { timeout: 5000 }).toContain('GET /cut');
      const bare = 'CONNECT a.test:443 HTTP/1.1\r\n\r\n';
      expect(await back(other, [bare], bare.length)).toBe(bare);
    }));
  });

  onHost('the host\'s end: one listener per port however many workers hold it, the callers ended and the directory gone with the last', async () => {
    const port = await freePort();
    const b = await bridgeAt(port);
    // What stands in for the namespace: a unix server on the socket that answers with what it was sent.
    const echo = createServer((c) => { c.on('data', (d: Buffer) => c.write(d)); });
    await listening(echo, b.socket);
    const f = forwardsOn();
    f.open('w-none', null);
    f.open('w1', b);
    await new Promise((r) => setTimeout(r, 50));
    expect(await roundTrip(port, 'ping')).toBe('ping');
    f.open('w2', b);
    f.drop('w1');
    expect(await roundTrip(port, 'still')).toBe('still');
    f.drop('w-none');
    f.drop('w2');
    expect(await waitFor(() => !existsSync(b.dir))).toBe(true);
    expect(await roundTrip(port, 'gone')).toMatch(/^error ECONNREFUSED/u);
    f.drop('w2');
    echo.close();
  });

  it('a port opened again before the last drop\'s close has ended keeps its directory (a rotation\'s next worker)', async () => {
    const port = await freePort();
    const b = await bridgeAt(port);
    const f = forwardsOn();
    f.open('old', b);
    f.drop('old');
    f.open('next', b);
    await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(b.dir)).toBe(true);
    f.drop('next');
    expect(await waitFor(() => !existsSync(b.dir))).toBe(true);
  });

  onHost('a door closed with a caller on it leaves the next door of its port its own way in', async () => {
    const door = createServer((c) => { c.pipe(c); }), port = await freePort();
    await listening(door, port);
    const at = egressBridgeFor(port), shut = egressOutside(port);
    expect(await waitFor(() => existsSync(at.socket))).toBe(true);
    const held = connect(at.socket);
    await new Promise((r) => { held.once('connect', r); });
    shut();
    const shutNext = egressOutside(port);
    try {
      held.destroy();
      await new Promise((r) => setTimeout(r, 200));
      expect(existsSync(at.socket)).toBe(true);
    } finally { shutNext(); door.close(); }
    expect(existsSync(at.dir)).toBe(false);
  });

  onHost('a door whose folder cannot be made or removed fails nobody', async () => {
    const port = await freePort(), next = await freePort(), at = egressBridgeFor(port), shut = egressOutside(port);
    expect(await waitFor(() => existsSync(at.socket))).toBe(true);
    chmodSync(paths.bridges, 0o555);
    try {
      expect(shut).not.toThrow();
      expect(() => { egressOutside(next)(); }).not.toThrow();
    } finally { chmodSync(paths.bridges, 0o755); }
  });
});
