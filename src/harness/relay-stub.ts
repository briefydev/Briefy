// The relay on this machine (M14.1): the same core and the same HTTP surface the Durable Object runs, on the
// daemon's own WebSocket server (`browser/channel.ts`) — for E7r, for a phone on the LAN, and for a daemon that wants
// a relay without a cloud. Nothing here is cloud-specific; nothing in the Worker is node-specific.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { bodyOf, headerOf, listenChannel, type Peer } from '../browser/channel.js';
import { qrLines } from '../core/qr.js';
import { parseRelayPath, phoneLink, WIRE_HEADER, wireOf } from '../core/relay.js';
import { ok, type Result } from '../core/result.js';
import { createRelayCore, type RelayCore } from './relay-core.js';
import { claimFor, fromDaemon, handleRelay, toDaemon, type Claim, type RelayRequest, type RelayResponse } from './relay-http.js';

export type RelayStub = { readonly url: string; readonly close: () => Promise<void> };

/** A phone's call is a few sealed kilobytes; past this it is not one. */
const BODY_MAX = 1_048_576;

const BAD_REQUEST: RelayResponse = { status: 400, type: 'text/plain', body: 'bad request' };

const requestOf = (req: IncomingMessage): RelayRequest => {
  const url = new URL(req.url ?? '/', 'http://relay');
  return {
    method: req.method ?? 'GET',
    path: url.pathname,
    query: (name) => url.searchParams.get(name),
    header: headerOf(req),
    body: () => bodyOf(req, BODY_MAX),
  };
};

const respond = (res: ServerResponse, answer: RelayResponse): void => {
  if ('stream' in answer) {
    res.writeHead(answer.status, { 'content-type': answer.type, 'cache-control': 'no-cache', connection: 'keep-alive' });
    const closed = new Promise<void>((resolve) => {
      res.on('close', () => {
        resolve();
      });
    });
    answer.stream((chunk) => {
      res.write(chunk);
    }, closed);
    return;
  }
  res.writeHead(answer.status, { 'content-type': answer.type });
  res.end(answer.body);
};

/** The token's hash as `core/relay.ts tokenHash` makes it, at once: an upgrade is let in or not before it answers. */
const hashNow = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The daemon's socket, once let in: it is the mailbox's way down for calls and the watch, it pings, and it sends
 *  events and answers up. */
const daemonPeer = (core: RelayCore, peer: Peer, wire: number): void => {
  const detach = core.attach((down) => {
    peer.send(toDaemon(down));
  }, wire);
  peer.onText((message) => {
    core.heard();
    if (message === 'ping') peer.send('pong');
    else if (!fromDaemon(core, message)) peer.close();
  });
  peer.onClose(detach);
};

/** Listen on `port` (0 for any) on the given host; the URL is what a daemon dials and a phone opens. Claims live as
 *  long as the process does. */
export const startRelayStub = async (o: { readonly host: string; readonly port: number }): Promise<Result<RelayStub, string>> => {
  const cores = new Map<string, RelayCore>();
  const claims = new Map<string, Claim>();
  /** The wire each daemon said as it was let in, read as its socket opens (`core/relay.ts WIRE_HEADER`). */
  const wires = new Map<string, number>();
  const coreOf = (id: string): RelayCore => {
    const existing = cores.get(id);
    if (existing) return existing;
    const core = createRelayCore();
    cores.set(id, core);
    return core;
  };
  const channel = await listenChannel({
    port: o.port,
    host: o.host,
    admit: (url, _origin, header) => {
      const at = parseRelayPath(url.pathname);
      const bearer = (header('authorization') ?? '').replace(/^Bearer\s+/iu, '');
      const phone = header('x-briefy-phone') ?? '';
      if (at?.side !== 'daemon' || at.what !== 'socket' || bearer === '' || phone === '') return false;
      const claim = claimFor(claims.get(at.id) ?? null, hashNow(bearer), phone);
      if (claim === null) return false;
      claims.set(at.id, claim);
      wires.set(at.id, wireOf(header(WIRE_HEADER)));
      return true;
    },
    onPeer: (peer) => {
      const at = parseRelayPath(peer.path);
      if (at === null) peer.close();
      else daemonPeer(coreOf(at.id), peer, wires.get(at.id) ?? 0);
    },
    // Whatever one request throws is that request's 400: this listens on every interface, and an uncaught throw here
    // (`new URL('//')`) ended the process for everyone, token or none (security pass 2026-09-25).
    onRequest: (req, res) => {
      void Promise.resolve()
        .then(() => handleRelay(coreOf, (id) => Promise.resolve(claims.get(id) ?? null), requestOf(req)))
        .catch(() => BAD_REQUEST)
        .then((answer) => {
          respond(res, answer);
        });
    },
  });
  if (!channel.ok) return { ok: false, error: `relay could not listen on ${o.host}:${String(o.port)}: ${channel.error}` };
  return ok({ url: `http://${o.host}:${String(channel.value.port)}`, close: channel.value.close });
};

/** Where a phone can reach a relay listening on `host`. A listen on every interface is reached at each of this
 *  machine's IPv4 addresses — the Wi-Fi first, then loopback, which is how the iOS Simulator on this Mac reaches
 *  it. `0.0.0.0` itself reaches nothing from a phone, and it was the one host the printed link named (M14). */
export const reachableHosts = (host: string, interfaces: ReturnType<typeof networkInterfaces>): readonly string[] => {
  if (host !== EVERY_INTERFACE) return [host];
  const lan = Object.values(interfaces).flatMap((list) => list ?? []).filter((i) => i.family === 'IPv4' && !i.internal);
  return [...lan.map((i) => i.address), LOOPBACK];
};

const EVERY_INTERFACE = '0.0.0.0';
const LOOPBACK = '127.0.0.1';

/** `briefy relay`: the relay on the LAN, and one link per address a phone can open it at. The keys are the daemon's
 *  (its phone key and its seal key, from the config): plain http shows the link's query to the Wi-Fi, but never its
 *  fragment, so what crosses stays sealed. */
export const startLanRelay = async (o: { readonly host: string; readonly port: number; readonly id: string; readonly phoneToken: string; readonly sealKey: string }): Promise<Result<RelayStub & { readonly phones: readonly string[] }, string>> => {
  const started = await startRelayStub({ host: o.host, port: o.port });
  if (!started.ok) return started;
  const { port } = new URL(started.value.url);
  const phones = reachableHosts(o.host, networkInterfaces()).map((host) => phoneLink(`http://${host}:${port}`, o.id, o.phoneToken, o.sealKey));
  return ok({ ...started.value, phones });
};

/** The QR a phone scans, of the first link (the Wi-Fi one), with its line: QR first, the `phone:` lines kept for a
 *  paste (owner 2026-10-01). Empty when there is no link or it is too long for a code. */
export const scanText = (link: string | undefined): string => {
  const code = link === undefined ? null : qrLines(link);
  return code ? `scan this with Briefy on your iPhone:\n${code.join('\n')}\n` : '';
};
