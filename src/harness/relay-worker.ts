// The relay in production (M14.1; hosted, 2026-10-01): one Durable Object per daemon id on Cloudflare Workers,
// running the same core and the same HTTP surface as `briefy relay`. The daemon holds one WebSocket the object
// accepts with hibernation, so between messages it sleeps and costs nothing — its pings are answered by the runtime
// without waking it. The first daemon to dial an id claims it; the claim is the object's storage. Nothing here can
// open what it carries (`core/seal.ts`). Deploy with wrangler from `relay/` (`relay/README.md`).
//
// With `PASS_KEY` set (relay cost, 2026-10-04), a phone's request carries a pass the Worker checks before any object
// is reached (`relay-pass.ts`): traffic without Briefy Pro never wakes one. The daemon's socket needs none.
import { parseRelayPath, WIRE_HEADER, wireOf } from '../core/relay.js';
import { createRelayCore, type RelayCore } from './relay-core.js';
import { ERASE, erasedId } from './relay-erase.js';
import { PASS_HEADER, passRefusal } from './relay-pass.js';
import { claimFor, fromDaemon, handleRelay, knockOf, toDaemon, type Claim, type RelayRequest, type RelayResponse } from './relay-http.js';

/** The little of the Workers runtime this file touches, declared here rather than pulled in as a dependency (R3). */
type Socket = { readonly send: (message: string) => void; readonly close: (code?: number) => void };
type Storage = { readonly get: (key: string) => Promise<unknown>; readonly put: (key: string, value: unknown) => Promise<void>; readonly delete: (key: string) => Promise<unknown> };
type ObjectState = {
  readonly storage: Storage;
  readonly acceptWebSocket: (socket: Socket, tags: readonly string[]) => void;
  readonly getWebSockets: (tag: string) => readonly Socket[];
  readonly getTags: (socket: Socket) => readonly string[];
  readonly setWebSocketAutoResponse: (pair: unknown) => void;
  readonly getWebSocketAutoResponseTimestamp: (socket: Socket) => Date | null;
};
type ObjectStub = { readonly fetch: (request: Request) => Promise<Response> };
type ObjectNamespace = { readonly idFromName: (name: string) => unknown; readonly get: (id: unknown) => ObjectStub };
export type RelayEnv = { readonly RELAY: ObjectNamespace; readonly PASS_KEY?: string; readonly ERASE_KEY?: string };
declare const WebSocketPair: new () => Readonly<Record<0 | 1, Socket>>;
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

const NOT_FOUND = 404;
const UNAUTHORIZED = 401;
const PAYMENT_REQUIRED = 402;
const SWITCHING = 101;
const DAEMON = 'daemon';
const CLAIM = 'claim';
/** The tag a daemon's socket carries its wire in: a socket woken from hibernation is handed back with no request. */
const WIRE_TAG = 'wire:';
const wireTagged = (tags: readonly string[]): number => wireOf(tags.find((t) => t.startsWith(WIRE_TAG))?.slice(WIRE_TAG.length) ?? null);

const requestOf = (request: Request): RelayRequest => {
  const url = new URL(request.url);
  return {
    method: request.method,
    path: url.pathname,
    query: (name) => url.searchParams.get(name),
    header: (name) => request.headers.get(name),
    body: () => request.text(),
  };
};

const responseOf = (answer: RelayResponse): Response => {
  if (!('stream' in answer)) return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.type } });
  const encoder = new TextEncoder();
  let closed: () => void = () => undefined;
  const gone = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      answer.stream((chunk) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed();
        }
      }, gone);
    },
    cancel: () => {
      closed();
    },
  });
  return new Response(body, { status: answer.status, headers: { 'content-type': answer.type, 'cache-control': 'no-cache' } });
};

const isClaim = (v: unknown): v is Claim => typeof v === 'object' && v !== null && 'daemon' in v && 'phone' in v && typeof v.daemon === 'string' && typeof v.phone === 'string';

/** One object, one daemon: its mailbox lives while the object is awake; its claim lives in its storage. */
export class RelayDaemon {
  private core: RelayCore = createRelayCore();
  private readonly state: ObjectState;
  private claim: Claim | null | undefined;
  /** Each daemon socket's close on the core, run when the runtime says it went. */
  private readonly detach = new Map<Socket, () => void>();

  public constructor(state: ObjectState) {
    this.state = state;
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // Woken from hibernation with the daemon's socket still open: it is the mailbox's way down again.
    for (const socket of state.getWebSockets(DAEMON)) this.attach(socket, wireTagged(state.getTags(socket)));
  }

  public async fetch(request: Request): Promise<Response> {
    const req = requestOf(request);
    if (req.path === ERASE) return this.erase();
    if (parseRelayPath(req.path)?.side === 'daemon') return this.daemon(req);
    return responseOf(await handleRelay(() => this.awake(), () => this.held(), req));
  }

  public webSocketMessage(socket: Socket, message: unknown): void {
    if (typeof message !== 'string' || !fromDaemon(this.core, message)) socket.close();
  }

  /** The daemon's socket went: a phone that opens now is not kept waiting on a replay nobody will send. */
  public webSocketClose(socket: Socket): void {
    this.detach.get(socket)?.();
    this.detach.delete(socket);
  }

  public webSocketError(socket: Socket): void {
    this.webSocketClose(socket);
  }

  private async daemon(req: RelayRequest): Promise<Response> {
    const knock = await knockOf(req);
    const claim = knock === null ? null : claimFor(await this.held(), knock.daemon, knock.phone);
    if (claim === null || req.header('upgrade')?.toLowerCase() !== 'websocket') return new Response('not for you', { status: UNAUTHORIZED });
    this.claim = claim;
    await this.state.storage.put(CLAIM, claim);
    for (const old of this.state.getWebSockets(DAEMON)) old.close();
    const pair = new WebSocketPair();
    const wire = wireOf(req.header(WIRE_HEADER));
    this.state.acceptWebSocket(pair[1], [DAEMON, `${WIRE_TAG}${String(wire)}`]);
    this.attach(pair[1], wire);
    const init: ResponseInit & { readonly webSocket: Socket } = { status: SWITCHING, webSocket: pair[0] };
    return new Response(null, init);
  }

  /** The claim goes, the messages held for a late phone with it, and the daemon's socket is closed. */
  private async erase(): Promise<Response> {
    await this.state.storage.delete(CLAIM);
    this.claim = null;
    for (const socket of this.state.getWebSockets(DAEMON)) {
      this.webSocketClose(socket);
      socket.close();
    }
    this.core = createRelayCore();
    return new Response('erased');
  }

  private attach(socket: Socket, wire: number): void {
    const detach = this.core.attach((down) => {
      // A socket closed under the runtime throws: the core hears it gone, and the stream that asked opens all the same.
      try {
        socket.send(toDaemon(down));
      } catch {
        this.webSocketClose(socket);
      }
    }, wire);
    this.detach.set(socket, detach);
  }

  /** The core, told the daemon was last heard at its last ping — which the runtime answered while this slept. */
  private awake(): RelayCore {
    const pinged = this.state.getWebSockets(DAEMON).map((s) => this.state.getWebSocketAutoResponseTimestamp(s)?.getTime() ?? 0);
    if (Math.max(0, ...pinged) > this.core.daemonSeenAt()) this.core.heard();
    return this.core;
  }

  private async held(): Promise<Claim | null> {
    if (this.claim !== undefined) return this.claim;
    const stored = await this.state.storage.get(CLAIM);
    this.claim = isClaim(stored) ? stored : null;
    return this.claim;
  }
}

/** The Worker: every relay path goes to the object named by the daemon id in it — a phone's only with its pass, where
 *  the relay checks one. */
export default {
  fetch: async (request: Request, env: RelayEnv): Promise<Response> => {
    const url = new URL(request.url);
    const gone = await erasedId(env.ERASE_KEY, request.method, url.pathname, request.headers.get('authorization'));
    if (gone !== null) return env.RELAY.get(env.RELAY.idFromName(gone)).fetch(new Request(new URL(ERASE, url), { method: 'POST' }));
    const at = parseRelayPath(url.pathname);
    if (at === null) return new Response('no such relay path', { status: NOT_FOUND });
    const refused = at.side === 'phone' ? await passRefusal(env.PASS_KEY, at.id, at.what, request.headers.get(PASS_HEADER)) : null;
    if (refused !== null) return new Response(refused, { status: PAYMENT_REQUIRED, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return env.RELAY.get(env.RELAY.idFromName(at.id)).fetch(request);
  },
};
