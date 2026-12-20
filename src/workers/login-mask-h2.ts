// The masked login's HTTP/2 lane (keyless rooms, task row 26). A CLI that speaks HTTP/2 to a plain URL with prior
// knowledge — Cursor's agent does (h2c; read from 2026.09.28-64d2043, proven 2026-10-01), and its server can force it at
// any time — gets the same swap the HTTP/1.1 forwarder makes: the placeholder in a carrier header becomes the real
// token, and the stream goes on to the vendor over HTTP/2, one pooled session per forwarder. A stream with no
// placeholder of a room's is refused, as a call is.
import { connect, constants, createServer, type ClientHttp2Session, type Http2Server, type Http2Stream, type IncomingHttpHeaders, type OutgoingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import type { Upstream } from './login-mask.js';

/** A room's placeholder found in a call's headers, the real token it stands for now, what reads the login again where
 *  the vendor turns that token away (`refusesLogin`), and what tells the room its vendor said it is out of quota. */
export type Found = { readonly placeholder: string; readonly token: string; readonly again: () => void; readonly outOfQuota: (words: string) => void };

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

/** Why a call whose path hides a separator in an escape is refused. */
const ESCAPED = 'an escaped separator in its path';

/** The path a call goes on with, its dot segments resolved as the vendor's server would resolve them — so the path a
 *  rule checks is the path the vendor is sent — or null for one that hides a slash, a backslash or a dot in an escape,
 *  which no CLI sends. */
const onwardPath = (url: string): string | null => {
  if (/%(?:2f|5c|2e)/iu.test(pathOf(url))) return null;
  const at = new URL(url, 'http://forwarder.invalid');
  return `${at.pathname}${at.search}`;
};

/** A call let through: what it is, the path it goes on with, and its placeholder and real token. */
export type Passed = { readonly said: Said; readonly path: string; readonly found: Found };

/** A call vetted, on either lane: let through, or refused — and why, said to the witness too. */
export const vetted = async (o: { readonly vet: Vet; readonly witness: Witness }, call: { readonly method: string; readonly url: string; readonly headers: IncomingHttpHeaders }): Promise<Passed | Refused> => {
  const path = onwardPath(call.url);
  const said = { method: call.method, path: pathOf(path ?? call.url) };
  if (path === null) {
    o.witness({ ...said, outcome: ESCAPED });
    return { refused: ESCAPED };
  }
  const found = await o.vet(said, call.headers);
  return 'refused' in found ? found : { said, path, found };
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
  const vendor = (): ClientHttp2Session => {
    if (session === null || session.closed || session.destroyed) {
      const made = connect(`${o.upstream.secure ? 'https' : 'http'}://${o.upstream.host}:${String(o.upstream.port)}`);
      made.on('error', () => {
        made.destroy();
      });
      made.unref();
      session = made;
    }
    return session;
  };
  const carry = async (stream: ServerHttp2Stream, headers: IncomingHttpHeaders): Promise<void> => {
    const passed = await vetted(o, { method: headers[':method'] ?? '', url: headers[':path'] ?? '/', headers });
    // A room may cancel while its stream is vetted or answered; writing to it then throws and ends the thread.
    if (stream.closed || stream.destroyed) return;
    if ('refused' in passed) {
      stream.respond({ ':status': FORBIDDEN, 'content-type': JSON_TYPE });
      stream.end(refusalBody(o.words(passed.refused)));
      return;
    }
    const { said, path, found } = passed;
    const up = vendor().request({ ...onward(headers, o.carriers, found), ':path': path });
    stream.once('close', () => { if (!up.closed) up.close(constants.NGHTTP2_CANCEL); });
    let trailers: IncomingHttpHeaders = {};
    // The vendor's answer untouched, its trailers too: a streaming reply may end in them.
    up.once('response', (h) => {
      const status = h[':status'] ?? BAD_GATEWAY;
      if (turnedAway(status)) o.witness({ ...said, outcome: `${String(status)} from ${o.upstream.host}` });
      if (refusesLogin(status)) found.again();
      if (!stream.closed && !stream.destroyed) stream.respond(answered(h), { waitForTrailers: true });
    });
    up.once('trailers', (t) => {
      trailers = t;
    });
    stream.once('wantTrailers', () => {
      stream.sendTrailers(plain(trailers));
    });
    up.on('error', () => stream.destroy());
    stream.on('error', () => up.destroy());
    stream.pipe(up);
    up.pipe(stream);
  };
  const server = createServer();
  server.on('stream', (stream, headers) => {
    if (isServerStream(stream)) void carry(stream, headers);
  });
  return server;
};
