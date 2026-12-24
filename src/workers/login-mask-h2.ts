// The masked login's HTTP/2 lane (keyless rooms, task row 26). A CLI that speaks HTTP/2 to a plain URL with prior
// knowledge — Cursor's agent does (h2c; read from 2026.09.28-64d2043, proven 2026-10-01), and its server can force it at
// any time — gets the same swap the HTTP/1.1 forwarder makes: the placeholder in a carrier header becomes the real
// token, and the stream goes on to the vendor over HTTP/2, one pooled session per forwarder. A stream with no
// placeholder of a room's is refused, as a call is.
import { connect, constants, createServer, type ClientHttp2Session, type Http2Server, type Http2Stream, type IncomingHttpHeaders, type OutgoingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import { attempt } from '../core/result.js';
import type { Upstream } from './login-mask.js';
import { dial, dialSecure, onwardFor, type Onward } from './onward.js';

/** A room's placeholder found in a call's headers, the real token it stands for now, what reads the login again where
 *  the vendor turns that token away (`refusesLogin`), and what tells the room its vendor said it is out of quota. */
export type Found = { /** The worker or session the placeholder is for. */ readonly who: string; readonly placeholder: string; readonly token: string; readonly again: () => void; readonly outOfQuota: (words: string) => void };

/** Why a call is refused, as the witness says it. */
export type Refused = { readonly refused: string };

/** What a call's headers come to: its placeholder and the real token, or why it is refused. */
export type Lookup = Found | Refused;

/** What the forwarder says of a call it refused, or one its vendor turned away: the method and path, never a value. */
export type Witness = (call: { readonly method: string; readonly path: string; readonly outcome: string }) => void;

/** A call as the forwarder vets it: its method, and its path without the query, whose values may be anyone's. */
export type Said = { readonly method: string; readonly path: string };

/** What vets a call: its placeholder found, its path checked against the login's rules, its use counted. */
export type Vet = (said: Said, headers: IncomingHttpHeaders) => Promise<Lookup>;

/** A call's path without its query. */
const pathOf = (url: string): string => url.split('?')[0] ?? '';

/** Why a call whose path hides a separator in an escape is refused, and one whose path is no path at all. */
const ESCAPED = 'an escaped separator in its path';
const UNPARSED = 'a path that does not parse';
const BASE = 'http://forwarder.invalid';

/** The path a call goes on with, its dot segments resolved as the vendor's server would resolve them — so the path a
 *  rule checks is the path the vendor is sent — or why it goes nowhere: it hides a slash, a backslash or a dot in an
 *  escape, which no CLI sends, or it does not parse as a path. */
const onwardPath = (url: string): string | Refused => {
  if (/%(?:2f|5c|2e)/iu.test(pathOf(url))) return { refused: ESCAPED };
  if (!URL.canParse(url, BASE)) return { refused: UNPARSED };
  const at = new URL(url, BASE);
  return `${at.pathname}${at.search}`;
};

/** A call let through: what it is, the path it goes on with, and its placeholder and real token. */
export type Passed = { readonly said: Said; readonly path: string; readonly found: Found };

/** A call vetted, on either lane: let through, or refused — and why, said to the witness too. */
export const vetted = async (o: { readonly vet: Vet; readonly witness: Witness }, call: { readonly method: string; readonly url: string; readonly headers: IncomingHttpHeaders }): Promise<Passed | Refused> => {
  const path = onwardPath(call.url);
  if (typeof path !== 'string') {
    o.witness({ method: call.method, path: pathOf(call.url), outcome: path.refused });
    return path;
  }
  const said = { method: call.method, path: pathOf(path) };
  const found = await o.vet(said, call.headers);
  return 'refused' in found ? found : { said, path, found };
};

/** What a failure is named by: its code, else its kind. Never its message, which may quote a header's value. */
const namedBy = (cause: unknown): string => {
  if (!(cause instanceof Error)) return 'unknown';
  return 'code' in cause && typeof cause.code === 'string' ? cause.code : cause.name;
};

/** **A lane's own failure on one call ends that call, never the thread**: the call is closed and said once. Every lane
 *  starts its work on a call without waiting on it, so a rejection nothing caught would be the whole process's. */
export const closedOn = (witness: Witness, call: { readonly method: string; readonly url: string }, close: () => void) => (cause: unknown): void => {
  close();
  witness({ method: call.method, path: pathOf(call.url), outcome: `closed, the forwarder failed on it (${namedBy(cause)})` });
};

/** **A refused call says why** (task row 113): the words in the error every vendor's client reads its message from —
 *  `error.message`, with OpenAI's and Anthropic's `type` and Google's numeric `code` and `status` beside it — and never
 *  a top-level `type`, which kept Codex 0.160 waiting on the call for good (measured 2026-10-09). An empty 403, as it
 *  was, Codex printed as "Unknown error". */
export const refusalBody = (words: string): string => JSON.stringify({ error: { message: `Briefy: ${words}`, type: 'permission_error', code: FORBIDDEN, status: 'PERMISSION_DENIED' } });

/** A vendor's answer worth saying: one that turned the call away. */
const TURNED_AWAY = 400;
export const turnedAway = (status: number): boolean => status >= TURNED_AWAY;

/** A vendor's answer that turns the login itself away: the first CLI is told a revoked token by a 401 or a 403 (2.1.287
 *  reads both as "token has been revoked"), and every vendor here says a lapsed one with a 401. */
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
export const refusesLogin = (status: number): boolean => status === UNAUTHORIZED || status === FORBIDDEN;

const BAD_GATEWAY = 502;
const JSON_TYPE = 'application/json';
/** The request's own pseudo-headers the upstream session writes itself, for the vendor's host. */
const OWN_PSEUDO: ReadonlySet<string> = new Set([':authority', ':scheme']);

/** The headers a stream goes on with: the session's own pseudo-headers left to it, the placeholder swapped. */
const onward = (headers: IncomingHttpHeaders, carriers: readonly string[], found: Found): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || OWN_PSEUDO.has(name)) continue;
    out[name] = typeof value === 'string' && carriers.includes(name) ? value.replace(found.placeholder, found.token) : value;
  }
  return out;
};

/** A server's stream, which can answer: what every stream a server is handed is, told apart without a cast. */
const isServerStream = (stream: Http2Stream): stream is ServerHttp2Stream => 'respond' in stream;

/** Headers as sent, their pseudo-headers left out: what trailers may carry. */
const plain = (headers: IncomingHttpHeaders): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined && !name.startsWith(':')) out[name] = value;
  return out;
};

/** The vendor's answer as the room is given it: its status first, the rest as sent. */
const answered = (headers: IncomingHttpHeaders): OutgoingHttpHeaders => ({ ':status': Number(headers[':status'] ?? BAD_GATEWAY), ...plain(headers) });

/** The lane: an HTTP/2 server that never listens — the forwarder's port hands it the connections that open with HTTP/2's
 *  preface — and the one session it keeps to the vendor. */
export const h2Lane = (o: { readonly upstream: Upstream; readonly carriers: readonly string[]; readonly vet: Vet; readonly witness: Witness; /** A refusal's reason as the room is told it. */ readonly words: (why: string) => string }): Http2Server => {
  let session: ClientHttp2Session | null = null;
  const address = `${o.upstream.secure ? 'https' : 'http'}://${o.upstream.host}:${String(o.upstream.port)}`;
  const kept = (made: ClientHttp2Session): ClientHttp2Session => {
    made.on('error', () => {
      made.destroy();
    });
    made.unref();
    return made;
  };
  const vendor = (): ClientHttp2Session => {
    if (session === null || session.closed || session.destroyed) session = kept(connect(address));
    return session;
  };
  // An open session's calls go out its own way, so its connection is no other session's.
  const own = new WeakMap<Onward, Promise<ClientHttp2Session>>();
  const vendorBy = async (way: Onward): Promise<ClientHttp2Session> => {
    const before = own.get(way), up = await before;
    if (up !== undefined && !up.closed && !up.destroyed) return up;
    // Another stream may have made the next one meanwhile.
    return own.get(way) === before ? madeBy(way) : vendorBy(way);
  };
  const madeBy = (way: Onward): Promise<ClientHttp2Session> => {
    const made = (o.upstream.secure ? dialSecure(way, o.upstream, 'h2') : dial(way, o.upstream)).then((socket) => {
      const up = kept(connect(address, { createConnection: () => socket }));
      up.once('close', forget);
      return up;
    });
    const forget = (): void => { if (own.get(way) === made) own.delete(way); };
    own.set(way, made);
    made.catch(forget);
    return made;
  };
  const carry = async (stream: ServerHttp2Stream, headers: IncomingHttpHeaders, failed: (cause: unknown) => void): Promise<void> => {
    const passed = await vetted(o, { method: headers[':method'] ?? '', url: headers[':path'] ?? '/', headers });
    // A room may cancel while its stream is vetted or answered; writing to it then throws.
    const gone = (): boolean => stream.closed || stream.destroyed;
    if (gone()) return;
    if ('refused' in passed) {
      stream.respond({ ':status': FORBIDDEN, 'content-type': JSON_TYPE });
      stream.end(refusalBody(o.words(passed.refused)));
      return;
    }
    const { said, path, found } = passed;
    const way = onwardFor(found.who), over = way === null ? vendor() : await vendorBy(way);
    if (gone()) return;
    const up = over.request({ ...onward(headers, o.carriers, found), ':path': path });
    stream.once('close', () => { if (!up.closed) up.close(constants.NGHTTP2_CANCEL); });
    /** A write to the room's stream from a listener, where a throw is no rejection of `carry`'s. */
    const written = (write: () => void): void => {
      const done = attempt(() => { if (!gone()) write(); });
      if (!done.ok) failed(done.error);
    };
    let trailers: IncomingHttpHeaders = {};
    // The vendor's answer untouched, its trailers too: a streaming reply may end in them.
    up.once('response', (h) => {
      const status = h[':status'] ?? BAD_GATEWAY;
      if (turnedAway(status)) o.witness({ ...said, outcome: `${String(status)} from ${o.upstream.host}` });
      if (refusesLogin(status)) found.again();
      written(() => { stream.respond(answered(h), { waitForTrailers: true }); });
    });
    up.once('trailers', (t) => {
      trailers = t;
    });
    stream.once('wantTrailers', () => {
      written(() => { stream.sendTrailers(plain(trailers)); });
    });
    // Only an error resets the room's stream: closed without one, an answer cut short reads as whole.
    const cut = (): void => { stream.destroy(new Error('the vendor’s answer was cut short')); };
    up.on('error', cut);
    // A vendor that hangs up mid-answer ends the stream here with no error, its code alone saying so.
    up.once('end', () => { if (up.rstCode !== constants.NGHTTP2_NO_ERROR) cut(); });
    stream.on('error', () => up.destroy());
    stream.pipe(up);
    up.pipe(stream);
  };
  const server = createServer();
  server.on('stream', (stream, headers) => {
    if (!isServerStream(stream)) return;
    const failed = closedOn(o.witness, { method: headers[':method'] ?? '', url: headers[':path'] ?? '/' }, () => { stream.destroy(); });
    carry(stream, headers, failed).catch(failed);
  });
  return server;
};
