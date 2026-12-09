import { createConnection, type Socket } from 'node:net';
import { request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { bodyOf, CLOSE, listenChannel, type Channel, type Peer, type PeerEnd } from './channel.js';
import { fromExtension, readWire } from './protocol.js';
import { createCalls } from './calls.js';

const KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const ACCEPT = 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=';
const WIDE = 70_000;
const MEDIUM = 200;
const CLOSE_AT = 2;
const OVERSIZE_HEAD = 10;
const NEXT = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

type Stood = { readonly channel: Channel; readonly peers: Peer[]; readonly heard: string[]; readonly url: (door: string) => string };

/** A channel on a free port that echoes every text back with `echo:` in front, keeping what it heard. */
const stand = async (o: { readonly admit?: boolean } = {}): Promise<Stood> => {
  const peers: Peer[] = [];
  const heard: string[] = [];
  const channel = await listenChannel({
    port: 0,
    admit: (url) => o.admit !== false && url.pathname === '/browser' && url.searchParams.get('token') === 't',
    onPeer: (peer) => {
      peers.push(peer);
      peer.onText((text) => {
        heard.push(text);
        peer.send(`echo:${text}`);
      });
    },
    onRequest: (req, res) => {
      void bodyOf(req, MEDIUM).then((body) => {
        res.writeHead(req.method === 'POST' ? 200 : 404, { 'content-type': 'text/plain' }).end(`${req.url ?? ''}|${body}`);
      });
    },
  });
  if (!channel.ok) throw new Error(channel.error);
  return { channel: channel.value, peers, heard, url: (door) => `ws://127.0.0.1:${String(channel.value.port)}${door}` };
};

const opened = (ws: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      resolve();
    });
    ws.addEventListener('error', () => {
      reject(new Error('refused'));
    });
  });

/** The browser's own client, through the door with the token. */
const client = async (s: Stood): Promise<WebSocket> => {
  const ws = new WebSocket(s.url('/browser?token=t'));
  await opened(ws);
  return ws;
};

const next = (ws: WebSocket): Promise<string> =>
  new Promise((resolve) => {
    ws.addEventListener('message', (m) => {
      resolve(String(m.data));
    }, { once: true });
  });

const closedWith = (ws: WebSocket): Promise<number> =>
  new Promise((resolve) => {
    ws.addEventListener('close', (e) => {
      resolve(e.code);
    });
  });

/** A masked client frame, by hand (§5.2, §5.3): what node's own client will not send — fragments, controls, binary. */
const masked = (op: number, payload: Buffer, o: { readonly fin?: boolean; readonly mask?: boolean } = {}): Buffer => {
  const fin = o.fin === false ? 0 : 0x80;
  const mask = Buffer.from([1, 2, 3, 4]);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([fin | op, (o.mask === false ? 0 : 0x80) | len]) : Buffer.from([fin | op, 0x80 | 126, len >>> 8, len & 0xff]);
  const body = Buffer.from(payload.map((b, i) => b ^ (mask[i % 4] ?? 0)));
  return Buffer.concat([head, ...(o.mask === false ? [] : [mask]), body]);
};

/** A raw socket through the handshake, so a test can write frames node's client cannot. */
const raw = (port: number): Promise<{ readonly socket: Socket; readonly frames: () => Buffer }> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const socket = createConnection(port, '127.0.0.1', () => {
      socket.write(`GET /browser?token=t HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).toString('latin1').includes(ACCEPT)) resolve({ socket, frames: () => Buffer.concat(chunks).subarray(Buffer.concat(chunks).indexOf('\r\n\r\n') + 4) });
    });
  });

describe('listenChannel', () => {
  it('shakes hands with the browser client and carries text both ways, at every frame length', async () => {
    const s = await stand();
    const ws = await client(s);
    for (const text of ['hi', 'x'.repeat(MEDIUM), 'y'.repeat(WIDE)]) {
      const reply = next(ws);
      ws.send(text);
      expect(await reply).toBe(`echo:${text}`);
    }
    expect(s.heard.map((h) => h.length)).toEqual([2, MEDIUM, WIDE]);
    // E97 facts (T4, D4; g113 audit 2026-10-22): statuses travel as structured facts through the real wire,
    // including the failed request's 404. The page-world test covers the page's own fact producer.
    const calls = createCalls();
    const heard: unknown[] = [];
    const delivered = Promise.withResolvers<undefined>();
    calls.onFact((tabId, fact) => { heard.push({ tabId, fact }); if (heard.length === 2) delivered.resolve(undefined); });
    const peer = s.peers[0];
    if (peer === undefined) throw new Error('the browser peer did not connect');
    peer.onText((text) => {
      const m = readWire(fromExtension, text);
      if (m?.type === 'fact') calls.pushed(m.tabId, m.fact);
    });
    ws.send(JSON.stringify({ type: 'fact', tabId: 4, fact: { kind: 'network', data: { url: '/api/missing', status: '404' } } }));
    for (const [url, status] of [['/api/slow', 200], ['/api/missing', 404]]) ws.send(JSON.stringify({ type: 'fact', tabId: 4, fact: { kind: 'network', data: { url, status } } }));
    await delivered.promise;
    expect(heard).toEqual([
      { tabId: 4, fact: { kind: 'network', data: { url: '/api/slow', status: 200 } } },
      { tabId: 4, fact: { kind: 'network', data: { url: '/api/missing', status: 404 } } },
    ]);
    ws.close();
    await s.channel.close();
  });

  it('refuses the door a token it does not know, and any other path', async () => {
    const s = await stand();
    await expect(opened(new WebSocket(s.url('/browser?token=wrong')))).rejects.toThrow('refused');
    await expect(opened(new WebSocket(s.url('/elsewhere?token=t')))).rejects.toThrow('refused');
    expect(s.peers).toHaveLength(0);
    await s.channel.close();
  });

  it('reassembles a fragmented message and answers a ping with its payload', async () => {
    const s = await stand();
    const { socket, frames } = await raw(s.channel.port);
    socket.write(masked(0x1, Buffer.from('hel'), { fin: false }));
    socket.write(masked(0x0, Buffer.from('lo')));
    socket.write(masked(0x9, Buffer.from('beat')));
    await NEXT();
    expect(s.heard).toEqual(['hello']);
    // The pong is a control frame with the ping's own bytes, right after the echo text frame.
    const got = frames();
    expect(got.subarray(0, 2)).toEqual(Buffer.from([0x81, 'echo:hello'.length]));
    const pongAt = 2 + 'echo:hello'.length;
    expect(got.subarray(pongAt, pongAt + 2 + 4)).toEqual(Buffer.concat([Buffer.from([0x8a, 4]), Buffer.from('beat')]));
    socket.destroy();
    await s.channel.close();
  });

  it('closes on an unmasked frame, a binary frame and an oversize message, each with its own code', async () => {
    const s = await stand();
    const cases: readonly (readonly [Buffer, number])[] = [
      [masked(0x1, Buffer.from('bare'), { mask: false }), CLOSE.protocol],
      [masked(0x2, Buffer.from([1, 2, 3])), CLOSE.unsupported],
      // A sixty-four-bit length one byte past sixteen megabytes: refused on the length alone, before any payload.
      [Buffer.from([0x81, 0x80 | 127, 0, 0, 0, 0, 0x01, 0, 0, 0x01]), CLOSE.tooBig],
    ];
    for (const [bytes, code] of cases) {
      const { socket, frames } = await raw(s.channel.port);
      socket.write(bytes);
      await NEXT();
      const got = frames();
      expect(got.subarray(0, CLOSE_AT)).toEqual(Buffer.from([0x88, 2]));
      expect(got.readUInt16BE(CLOSE_AT)).toBe(code);
      socket.destroy();
    }
    expect(cases.map(([b]) => b.length)).toContain(OVERSIZE_HEAD);
    await s.channel.close();
  });

  it('a peer the server closes tells the client the code, and the close is heard on both sides', async () => {
    const s = await stand();
    const ws = await client(s);
    const code = closedWith(ws);
    let gone: PeerEnd | null = null;
    s.peers[0]?.onClose((end) => {
      gone = end;
    });
    s.peers[0]?.close(CLOSE.tooBig);
    expect(await code).toBe(CLOSE.tooBig);
    await NEXT();
    // Which side closed first and why: an executor's bridge refusal is told apart from its owner hanging up.
    expect(gone).toEqual({ by: 'server', code: CLOSE.tooBig });
    await s.channel.close();
  });

  it('a peer knows the door it came in by, and closing the channel ends a session nobody closed', async () => {
    const s = await stand();
    const ws = await client(s);
    expect(s.peers[0]?.path).toBe('/browser');
    // The door closed with the session still open: the close does not wait on it — and the client hears the end.
    const gone = closedWith(ws);
    await s.channel.close();
    expect(typeof (await gone)).toBe('number');
  });

  it('answers a plain request on the same port with its body, bounded', async () => {
    const s = await stand();
    const post = (body: string): Promise<string> =>
      new Promise((resolve) => {
        const req = request({ host: '127.0.0.1', port: s.channel.port, method: 'POST', path: '/pair', headers: { 'content-type': 'application/json' } }, (res) => {
          void bodyOf(res, WIDE).then(resolve);
        });
        req.end(body);
      });
    expect(await post('{"code":"1"}')).toBe('/pair|{"code":"1"}');
    expect(await post('z'.repeat(MEDIUM + 1))).toBe('/pair|');
    await s.channel.close();
  });
});
