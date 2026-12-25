// The masked login's HTTP/2 lane (keyless rooms, task row 26): a CLI speaking HTTP/2 with prior knowledge to the
// forwarder's port — as Cursor's agent does — has its placeholder swapped as an HTTP/1.1 call does, and the vendor's
// answer comes back whole, trailers too. A stream with no placeholder of a room's is refused.
import { connect, constants, createServer, type ClientHttp2Session, type ClientHttp2Stream, type Http2Server, type Http2Stream, type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import type { Socket } from 'node:net';
import { describe, expect, vi } from 'vitest';
import { onHost } from './jail-fixture.js';
import type { Masked } from './login-mask.js';
import { maskedRoom, portOf, proxyStandIn, renewingLogin } from './mask-fixture.js';
import { onwardOf, sendOnward } from './onward.js';

const REAL = 'the-real-token';
const isServer = (s: Http2Stream): s is ServerHttp2Stream => 'respond' in s;

/** A stand-in for the vendor, speaking HTTP/2 in the clear: the login each stream arrived with. A login `revoked`
 *  says is answered 401. */
const vendor = async (revoked: (header: string | undefined) => boolean = () => false): Promise<{ readonly port: number; readonly logins: string[] }> => {
  const logins: string[] = [];
  const server = createServer();
  server.on('stream', (stream, headers) => {
    if (!isServer(stream)) return;
    logins.push(headers.authorization ?? '');
    stream.respond({ ':status': revoked(headers.authorization) ? 401 : 200, 'content-type': 'application/connect+proto' }, { waitForTrailers: true });
    stream.once('wantTrailers', () => {
      stream.sendTrailers({ 'x-end': 'ok' });
    });
    stream.end('answered');
  });
  return { port: await portOf(server), logins };
};

/** One stream through the forwarder over HTTP/2 with prior knowledge: its status, body and trailers. */
const stream = (m: Masked, bearer: string, path = '/agent.v1.AgentService/Run'): Promise<{ readonly status: number; readonly body: string; readonly trailers: IncomingHttpHeaders }> =>
  new Promise((resolve) => {
    const client = connect(m.url);
    const req = client.request({ ':method': 'POST', ':path': path, authorization: `Bearer ${bearer}` });
    let status = 0;
    let body = '';
    let trailers: IncomingHttpHeaders = {};
    req.once('response', (h) => {
      status = h[':status'] ?? 0;
    });
    req.once('trailers', (t) => {
      trailers = t;
    });
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.once('close', () => {
      client.close();
      resolve({ status, body, trailers });
    });
    req.end('{}');
  });

/** A room's stream left open, for a test to end or cancel as it likes. */
const opened = (m: Masked, path = '/agent.v1.AgentService/Run'): { readonly client: ClientHttp2Session; readonly req: ClientHttp2Stream } => {
  const client = connect(m.url);
  return { client, req: client.request({ ':method': 'POST', ':path': path, authorization: `Bearer ${m.placeholder}` }) };
};

/** A vendor that begins an answer to every stream, which `each` then carries on. */
const beginning = (each: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => void): Http2Server => {
  const server = createServer();
  server.on('stream', (s, headers) => {
    if (!isServer(s)) return;
    s.on('error', () => undefined);
    s.respond({ ':status': 200 });
    each(s, headers);
  });
  return server;
};

/** A vendor that hangs up without an error partway through its answer. */
const cutVendor = async (): Promise<number> => {
  const sockets = new Set<Socket>(), server = beginning((s) => { s.write('part', () => { for (const socket of sockets) socket.end(); }); });
  server.on('connection', (socket: Socket) => { sockets.add(socket); });
  return portOf(server);
};

/** A vendor that answers only once `answer` is called, after the room may have cancelled. */
const lateVendor = async (): Promise<{ readonly port: number; readonly got: Promise<void>; readonly answer: () => void }> => {
  let got = (): void => undefined, answer = (): void => undefined;
  const arrived = new Promise<void>((resolve) => { got = resolve; });
  const server = createServer();
  server.on('stream', (s) => {
    if (!isServer(s)) return;
    answer = () => { s.respond({ ':status': 200 }); s.end('late'); };
    got();
  });
  return { port: await portOf(server), got: arrived, answer: () => { answer(); } };
};

describe('the HTTP/2 lane', () => {
  onHost('sends an open session’s streams on through its own proxy over one connection of its own', async () => {
    const api = await vendor(), at = `vendor.test:${String(api.port)}`, user = await proxyStandIn({ [at]: api.port });
    const m = await maskedRoom({ upstream: { host: 'vendor.test', port: api.port, secure: false } }, REAL, { who: 'w-h2-open', source: 'a test' });
    const stop = sendOnward('w-h2-open', onwardOf({ HTTPS_PROXY: `127.0.0.1:${String(user.port)}` }));
    try {
      const answers = [await stream(m, m.placeholder), await stream(m, m.placeholder)];
      expect(answers.map(({ status, body }) => [status, body])).toEqual([[200, 'answered'], [200, 'answered']]);
      expect([api.logins, user.asked]).toEqual([[`Bearer ${REAL}`, `Bearer ${REAL}`], [`CONNECT ${at}`]]);
    } finally { stop(); }
  });

  onHost('sends an open session’s next stream over a new connection where its vendor said the last one takes no more', async () => {
    const at = await portOf(beginning((s, headers) => {
      // The connection takes no new stream from here on, and is held open by this one.
      if (headers[':path'] === '/last') { s.write('part'); s.session?.goaway(); } else s.end('answered');
    }));
    const user = await proxyStandIn({ [`vendor.test:${String(at)}`]: at });
    const m = await maskedRoom({ upstream: { host: 'vendor.test', port: at, secure: false } }, REAL, { who: 'w-h2-away', source: 'a test' });
    const stop = sendOnward('w-h2-away', onwardOf({ HTTPS_PROXY: `127.0.0.1:${String(user.port)}` })), { client, req } = opened(m, '/last');
    req.on('error', () => undefined);
    try {
      await new Promise((resolve) => { req.once('data', resolve); });
      await vi.waitFor(async () => { expect((await stream(m, m.placeholder)).status).toBe(200); });
      expect([req.closed, user.asked.length]).toEqual([false, 2]);
    } finally { stop(); client.destroy(); }
  });

  onHost('survives a room that cancels before its vendor answers, and carries the next stream', async () => {
    const late = await lateVendor();
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: late.port, secure: false } }, REAL);
    const { client, req } = opened(m);
    req.on('error', () => undefined);
    req.end('{}');
    await late.got;
    const closed = new Promise((resolve) => { req.once('close', resolve); });
    req.close(constants.NGHTTP2_CANCEL);
    await closed;
    late.answer();
    client.close();
    const api = await vendor();
    const next = await maskedRoom({ upstream: { host: '127.0.0.1', port: api.port, secure: false } }, REAL);
    expect((await stream(next, next.placeholder)).status).toBe(200);
  });

  onHost('ends a stream its vendor cut short with an error, never as a whole answer', async () => {
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: await cutVendor(), secure: false } }, REAL);
    const { client, req } = opened(m);
    const ended = new Promise<string>((resolve) => {
      req.once('error', () => { resolve('cut'); });
      req.once('close', () => { resolve('whole'); });
    });
    req.resume();
    req.end('{}');
    expect(await ended).toBe('cut');
    client.close();
  });

  onHost('refuses a stream whose path does not parse, and carries the next stream', async () => {
    const api = await vendor(), m = await maskedRoom({ upstream: { host: '127.0.0.1', port: api.port, secure: false } }, REAL);
    const [refused, carried] = [await stream(m, m.placeholder, '//['), await stream(m, m.placeholder)];
    expect([refused.status, refused.body, carried.status, api.logins]).toEqual([403, expect.stringContaining('a path that does not parse'), 200, [`Bearer ${REAL}`]]);
  });

  onHost('swaps the placeholder on a stream as on a call, and carries the answer back whole', async () => {
    const api = await vendor();
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: api.port, secure: false } }, REAL);
    const answered = await stream(m, m.placeholder);
    expect([answered.status, answered.body, answered.trailers['x-end']]).toEqual([200, 'answered', 'ok']);
    expect(api.logins).toEqual([`Bearer ${REAL}`]);
    expect((await stream(m, 'someone-else')).status).toBe(403);
    expect(api.logins).toHaveLength(1);
  });

  onHost('reads your login again when its vendor turns a stream’s token away (task row 49)', async () => {
    const login = renewingLogin('token-1');
    const api = await vendor(login.revoked);
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: api.port, secure: false } }, login.real);
    expect((await stream(m, m.placeholder)).status).toBe(200);
    login.renew('token-2');
    expect([(await stream(m, m.placeholder)).status, (await stream(m, m.placeholder)).status]).toEqual([401, 200]);
    expect(api.logins).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);
  });
});
