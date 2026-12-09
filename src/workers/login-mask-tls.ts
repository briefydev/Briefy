// The masked login's TLS door (keyless rooms, task row 26, P2 — "Door B"). Copilot's CLI cannot be pointed at a plain
// address: it reaches GitHub's API and Copilot's own over https, through the proxy it is told (`HTTPS_PROXY`). So the
// jail's proxy (`egress.ts`), asked by a room that holds such a login for one of the hosts its login rides to, hands
// the connection here instead of opening a tunnel. The door answers TLS as that host, on a certificate the room's own
// authority signs (`room-authority.ts`) — the room trusts it, and only it, through `NODE_EXTRA_CA_CERTS` — and every
// call inside is vetted as the plain forwarder's are: its placeholder found, its path checked against that host's
// rules, its use counted on the lease; then it goes on to the real host over TLS with the real token in the
// placeholder's place. Proven on Copilot 1.0.89 by E1 (2026-10-01): the placeholder rides `authorization` alone, and
// every call a turn makes answered through it.
//
// A WebSocket is refused, its connection closed, on a host that names no paths for one: Copilot asks one for
// `/responses` first and, refused, streams the same answer over a plain call 2 ms later (E1's log) — left unanswered it
// hangs to its timeout. Where a host names them (Codex's `/backend-api/codex/responses`, relayed in E2 and answered
// 101, 2026-10-01), the handshake is vetted as a call is and its frames relayed (`login-mask-ws.ts`).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createSecureContext, TLSSocket } from 'node:tls';
import type { Authority } from './room-authority.js';
import type { Paths, Upstream } from './login-mask.js';

/** A host the door answers as, the paths a login may reach on it, and those it may open a WebSocket on — none where
 *  it names none. */
type DoorHost = { readonly host: RegExp; readonly paths: Paths; readonly upgrades?: Paths };

/** What a TLS door serves: the hosts it answers as — every other the proxy tunnels as it would — the domains its rooms'
 *  authorities may sign for, and where a host's calls go (the host itself; a stand-in in a test). */
export type Door = { readonly hosts: readonly DoorHost[]; readonly permitted: readonly string[]; readonly reach?: (host: string) => Upstream };

/** How the forwarder carries one vetted call: to this upstream, under these path rules. */
export type Carry = (req: IncomingMessage, res: ServerResponse, upstream: Upstream, paths: Paths) => void;

/** Where a WebSocket goes, and the path rules it opens under. */
export type Bound = { readonly upstream: Upstream; readonly paths: Paths };

/** How the forwarder relays one vetted WebSocket. */
export type Lift = (req: IncomingMessage, socket: Duplex, head: Buffer, to: Bound) => void;

/** What the proxy does with a connection the door takes: hand it the socket, its `CONNECT` answered. */
export type Entry = (socket: Duplex) => void;

const HTTPS = 443;

/** The path rules a host is reached under, or undefined where the door does not answer as it. */
const rulesOf = (door: Door, host: string): Paths | undefined => door.hosts.find((h) => h.host.test(host))?.paths;

/** The door: an HTTP/1.1 server that never listens — the proxy hands it each connection, made TLS here — knowing for
 *  each connection which host it answers as, and relaying a WebSocket where `lift` is given and the host names paths
 *  for one. */
export const tlsDoor = (door: Door, carry: Carry, lift?: Lift): ((host: string, authority: Authority) => Entry | null) => {
  const reach = door.reach ?? ((host: string): Upstream => ({ host, port: HTTPS, secure: true }));
  const hostOf = new WeakMap<object, string>();
  const server = createServer((req, res) => {
    const host = hostOf.get(req.socket) ?? '';
    const paths = rulesOf(door, host);
    if (paths === undefined) {
      res.destroy();
      return;
    }
    carry(req, res, reach(host), paths);
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const host = hostOf.get(req.socket) ?? '';
    const paths = door.hosts.find((h) => h.host.test(host))?.upgrades;
    if (paths === undefined || lift === undefined) socket.destroy();
    else lift(req, socket, head, { upstream: reach(host), paths });
  });
  return (host, authority) => {
    if (rulesOf(door, host) === undefined) return null;
    return (socket) => {
      const secured = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(authority.leaf(host)), ALPNProtocols: ['http/1.1'] });
      secured.once('error', () => secured.destroy());
      hostOf.set(secured, host);
      server.emit('connection', secured);
    };
  };
};
