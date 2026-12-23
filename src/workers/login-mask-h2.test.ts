// The masked login's HTTP/2 lane (keyless rooms, task row 26): a CLI speaking HTTP/2 with prior knowledge to the
// forwarder's port — as Cursor's agent does — has its placeholder swapped as an HTTP/1.1 call does, and the vendor's
// answer comes back whole, trailers too. A stream with no placeholder of a room's is refused.
import { connect, constants, createServer, type ClientHttp2Session, type ClientHttp2Stream, type Http2Stream, type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import type { Socket } from 'node:net';
import { describe, expect } from 'vitest';
import { onHost } from './jail-fixture.js';
import type { Masked } from './login-mask.js';
import { maskedRoom, portOf, renewingLogin } from './mask-fixture.js';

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
const opened = (m: Masked): { readonly client: ClientHttp2Session; readonly req: ClientHttp2Stream } => {
  const client = connect(m.url);
  return { client, req: client.request({ ':method': 'POST', ':path': '/agent.v1.AgentService/Run', authorization: `Bearer ${m.placeholder}` }) };
};

/** A vendor that hangs up without an error partway through its answer. */
const cutVendor = async (): Promise<number> => {
  const server = createServer(), sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => { sockets.add(socket); });
  server.on('stream', (s) => {
    if (!isServer(s)) return;
    s.on('error', () => undefined);
    s.respond({ ':status': 200 });
    s.write('part', () => { for (const socket of sockets) socket.end(); });
  });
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
