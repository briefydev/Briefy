// The masked login's WebSocket lane (keyless rooms, task row 26). Codex opens its Responses stream as a WebSocket on
// `/backend-api/codex/responses`, and falls back to plain calls only when it cannot (E2, 0.157.1, 2026-10-01: relayed,
// the vendor answered 101). The TLS door hands the lane each upgrade on a host that names paths for one
// (`login-mask-tls.ts`): the handshake is vetted as a call is — its placeholder found, its path checked, its use
// counted on the lease — and goes on to the vendor with the real token in the placeholder's place; from the vendor's
// answer on, the frames go both ways untouched, until the lease is cut (`hold`). A handshake with no placeholder of a room's, or on a path left out,
// is refused, as a call is.
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { connect as tcpConnect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import { refusalBody, refusesLogin, vetted, type Found, type Lookup, type Said, type Witness } from './login-mask-h2.js';
import type { Paths } from './login-mask.js';
import type { Bound } from './login-mask-tls.js';
import { dial, dialSecure, onwardFor } from './onward.js';

/** `rawHeaders` holds each header as a name and then its value. */
const PAIR = 2;

/** How much of the vendor's first bytes holds its status line's status (`HTTP/1.1 401 `). */
const STATUS_LINE = 16;
/** The status the vendor's answer to a handshake opens with, or 0 where it opens with none. */
const statusOf = (first: Buffer): number => Number(/^HTTP\/1\.[01] (\d{3}) /u.exec(first.toString('latin1', 0, STATUS_LINE))?.[1] ?? 0);

/** The handshake as the vendor is sent it: the vetted path, each header as the room sent it, the placeholder swapped
 *  in a carrier, and the vendor's host. */
const handshake = (req: IncomingMessage, path: string, o: { readonly carriers: readonly string[]; readonly found: Found; readonly host: string }): string => {
  const lines = [`${req.method ?? 'GET'} ${path} HTTP/1.1`];
  for (let i = 0; i + 1 < req.rawHeaders.length; i += PAIR) {
    const name = req.rawHeaders[i] ?? '';
    const value = req.rawHeaders[i + 1] ?? '';
    const lower = name.toLowerCase();
    lines.push(lower === 'host' ? `Host: ${o.host}` : `${name}: ${o.carriers.includes(lower) ? value.replace(o.found.placeholder, o.found.token) : value}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
};

/** The lane: what the door does with a request to upgrade its connection, under the host's paths for one. */
export const wsLane =
  (o: { readonly carriers: readonly string[]; readonly vet: (said: Said, headers: IncomingHttpHeaders, paths: Paths) => Promise<Lookup>; readonly witness: Witness; readonly hold: (placeholder: string, close: () => void) => () => void; readonly words: (why: string) => string }) =>
  async (req: IncomingMessage, socket: Duplex, head: Buffer, { upstream, paths }: Bound): Promise<void> => {
    const passed = await vetted({ vet: async (said, headers) => o.vet(said, headers, paths), witness: o.witness }, { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers });
    if ('refused' in passed) {
      const body = refusalBody(o.words(passed.refused));
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\n\r\n${body}`);
      return;
    }
    const { host, port, secure } = upstream;
    const way = onwardFor(passed.found.who);
    let up: Socket | null = null;
    const close = (): void => {
      release();
      up?.destroy();
      socket.destroy();
    };
    const release = o.hold(passed.found.placeholder, close);
    socket.once('error', close).once('close', close);
    const carried = (to: Socket): void => {
      up = to;
      to.once('error', close).once('close', close);
      if (socket.destroyed) to.destroy();
    };
    const go = (to: Socket) => (): void => {
      to.write(handshake(req, passed.path, { carriers: o.carriers, found: passed.found, host }));
      if (head.length > 0) to.write(head);
      // A handshake whose login the vendor turned away has that login read again, as a call's has (task row 49).
      to.once('data', (first: Buffer) => {
        if (refusesLogin(statusOf(first))) passed.found.again();
      });
      to.pipe(socket);
      socket.pipe(to);
    };
    if (way === null) {
      const to = secure ? tlsConnect({ host, port, servername: host, ALPNProtocols: ['http/1.1'] }) : tcpConnect({ host, port });
      carried(to);
      to.once(secure ? 'secureConnect' : 'connect', go(to));
      return;
    }
    const to = await (secure ? dialSecure(way, upstream, 'http/1.1') : dial(way, upstream));
    carried(to);
    if (!to.destroyed) go(to)();
  };
