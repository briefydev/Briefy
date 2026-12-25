// Test-only: a stand-in's port, and a room masked before it (keyless rooms, task row 26) — the lines every forwarder
// test would otherwise write out (R7) — and a CONNECT sent to the jail's proxy, as its own tests and the egress
// thread's send one (scale step 2).
import { createServer, request, type IncomingMessage, type RequestOptions } from 'node:http';
import { connect, createServer as rawServer, type Server, type Socket } from 'node:net';
import { listenLocal } from './env.js';
import { createLoginMask } from './egress-link.js';
import { readSparingly, type Holder, type Masked, type Profile, type RealToken } from './login-mask.js';

/** A stand-in listening on loopback, and its port once it does; it never holds a test open. */
export const portOf = (server: Server): Promise<number> => {
  server.unref();
  return listenLocal(server);
};

/** A call through a forwarder, as a room's CLI makes one with `bearer` — its path sent as written — its status and body. */
export const callThrough = (m: Pick<Masked, 'url'>, bearer: string, path: string): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve) => {
    const at = new URL(m.url);
    const req = request({ host: at.hostname, port: at.port, path, method: 'POST', headers: { authorization: `Bearer ${bearer}` } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.end('{}');
  });

/** A host that answers every connection with `bytes` as written and hangs up without an error: its port. */
const sayingHost = (bytes: string): Promise<number> =>
  portOf(rawServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', () => { socket.end(bytes); });
  }));

/** How one call's answer ended for its caller: whole or cut, and the body it had by then. */
const endingOf = (o: RequestOptions): Promise<string> =>
  new Promise((resolve) => {
    let body = '';
    request({ host: '127.0.0.1', ...o }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.once('error', () => { resolve(`cut: ${body}`); });
      res.once('end', () => { resolve(`whole: ${body}`); });
    }).once('error', () => { resolve('unanswered'); }).end();
  });

/** How each kind of answer ends through a proxy, `through` naming the call that reaches the host at a port by it. */
export const endingsThrough = async (through: (port: number) => RequestOptions | Promise<RequestOptions>): Promise<Readonly<Record<string, string>>> => {
  const answers = {
    'short of its length': 'Content-Length: 1000\r\n\r\npart',
    'short of its last chunk': 'Transfer-Encoding: chunked\r\n\r\n4\r\npart\r\n',
    'its whole length': 'Content-Length: 3\r\n\r\nall',
    'no length, streamed until it closes': 'Connection: close\r\n\r\nall',
  };
  const ended: Record<string, string> = {};
  for (const [kind, answer] of Object.entries(answers)) ended[kind] = await endingOf(await through(await sayingHost(`HTTP/1.1 200 OK\r\n${answer}`)));
  return ended;
};
/** What `endingsThrough` finds of a proxy that passes on a cut as a cut, and touches no whole answer. */
export const HONEST_ENDINGS = { 'short of its length': 'cut: part', 'short of its last chunk': 'cut: part', 'its whole length': 'whole: all', 'no length, streamed until it closes': 'whole: all' };

/** A room masked before `profile`'s upstream, the forwarder listening, the real token `real` (or as it reads it), held
 *  by `holder`. */
export const maskedRoom = async (profile: Profile, real: string | RealToken, holder: Holder = { who: 'w-1', source: 'a test' }): Promise<Masked> => {
  const masks = createLoginMask(profile);
  await masks.ready();
  const m = masks.mask(typeof real === 'string' ? () => Promise.resolve(real) : real, holder);
  if (m === null) throw new Error('the forwarder is not listening');
  return m;
};

/** Your own sign-in as a masked login reads it (`readSparingly`): `renew` is your CLI renewing it, which revokes the
 *  token before at the vendor (task row 49) — what a stand-in vendor asks `revoked` — and `reads` counts the reads. */
export const renewingLogin = (first: string): { readonly real: RealToken; readonly renew: (token: string) => void; readonly revoked: (header: string | undefined) => boolean; readonly reads: () => number } => {
  let token = first;
  let reads = 0;
  const gone = new Set<string>();
  return {
    real: readSparingly(() => {
      reads += 1;
      return Promise.resolve(token);
    }),
    renew: (next) => {
      gone.add(token);
      token = next;
    },
    revoked: (header) => [...gone].some((old) => header?.endsWith(old) === true),
    reads: () => reads,
  };
};

/** Two ends of a stand-in proxy's tunnel, each ending with the other. */
export const joined = (upstream: Socket, client: Socket): void => {
  for (const [end, other] of [[upstream, client], [client, upstream]] as const) end.on('error', () => undefined).once('close', () => { other.destroy(); });
  upstream.pipe(client);
  client.pipe(upstream);
};
/** A user's own HTTP proxy, reaching each address `to` names at a stand-in's port on loopback, and answering 407 for any
 *  other: what it was asked, with the login it was asked with. */
export const proxyStandIn = async (to: Readonly<Record<string, number>>): Promise<{ readonly port: number; readonly asked: string[] }> => {
  const asked: string[] = [];
  const said = (req: IncomingMessage): string => `${req.method ?? ''} ${req.url ?? ''} ${Buffer.from((req.headers['proxy-authorization'] ?? '').split(' ')[1] ?? '', 'base64').toString()}`.trim();
  const server = createServer((req, res) => { asked.push(said(req)); req.resume(); res.end('by the proxy'); });
  server.on('connect', (req: IncomingMessage, client: Socket) => {
    asked.push(said(req));
    const port = to[req.url ?? ''];
    if (port === undefined) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
    const upstream = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      joined(upstream, client);
    });
    client.on('error', () => undefined);
  });
  return { port: await portOf(server), asked };
};

const OK = 200;
const LONGEST_LABEL = 63;

/** A stand-in for the vendor's API: what login each call arrived with. */
export const vendorStandIn = async (): Promise<{ readonly port: number; readonly seen: string[] }> => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization ?? '');
    res.writeHead(OK, { 'content-type': 'text/plain' }).end('answered');
  });
  return { port: await portOf(server), seen };
};

/** A host of `site` no resolver is asked for: its first label is longer than a name may hold, so a tunnel let through to
 *  it ends at once, off the network. */
export const unresolvable = (site: string): string => `${'x'.repeat(LONGEST_LABEL + 1)}.${site}`;

/** One CONNECT to the proxy at `port`, sent with `user` (`name:password`): its first answer line — none where the proxy
 *  hung up unanswered, as it does on a host it let through and could not reach — and the socket, left open. */
export const tunnelVia = (port: number, authority: string, user: string): Promise<{ readonly line: string; readonly socket: Socket }> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Basic ${Buffer.from(user).toString('base64')}\r\n\r\n`);
    });
    socket.once('data', (bytes) => {
      resolve({ line: bytes.toString('utf8').split('\r\n')[0] ?? '', socket });
    });
    socket.once('close', () => { resolve({ line: '', socket }); });
  });

/** The proxy's first answer line to one CONNECT, sent with `user`. */
export const connectVia = async (port: number, authority: string, user: string): Promise<string> => {
  const { line, socket } = await tunnelVia(port, authority, user);
  socket.destroy();
  return line;
};

/** The rejections nothing handled while `work` ran: one of those ends the daemon (`core/crash.ts`). */
export const unheardIn = async (work: () => Promise<void>): Promise<readonly unknown[]> => {
  const unheard: unknown[] = [], hear = (e: unknown): void => { unheard.push(e); };
  process.on('unhandledRejection', hear);
  try { await work(); } finally { process.off('unhandledRejection', hear); }
  return unheard;
};
