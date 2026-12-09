// The relay's HTTP surface, transport-neutral (M14.1): from a request to a response for the phone, and the claim
// and the messages of the daemon's socket — driven by `briefy relay` on this machine and by a Durable Object in
// production. Two sides, two keys: the daemon's bearer and the phone's key, each kept only as its hash, and the first
// daemon to dial an id claims it (hosted relay, 2026-10-01). A wrong key is refused before any path is looked at
// (E7r: 0 unlisted senders). What the two ends say is sealed: the relay checks who speaks, never what is said.
import { RELAY, RELAY_WIRE, daemonUp, parseRelayPath, sealedCall, tokenHash, type DaemonDown } from '../core/relay.js';
import { attempt } from '../core/result.js';
import { relayPage } from './relay-page.js';
import type { RelayCore } from './relay-core.js';

export type RelayRequest = {
  readonly method: string;
  readonly path: string;
  readonly query: (name: string) => string | null;
  readonly header: (name: string) => string | null;
  readonly body: () => Promise<string>;
};

/** A plain answer, or a stream the transport keeps open and writes into until the client goes. */
export type RelayResponse =
  | { readonly status: number; readonly type: string; readonly body: string }
  | { readonly status: typeof OK; readonly type: 'text/event-stream'; readonly stream: (write: (chunk: string) => void, closed: Promise<void>) => void };

/** Who holds an id: the hashes of its daemon's token and of its phone's key. */
export type Claim = { readonly daemon: string; readonly phone: string };

const OK = 200;
const BAD = 400;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const UPGRADE_REQUIRED = 426;
const HEARTBEAT_MS = 15_000;
const JSON_TYPE = 'application/json';

const json = (status: number, value: unknown): RelayResponse => ({ status, type: JSON_TYPE, body: JSON.stringify(value) });
const text = (status: number, body: string): RelayResponse => ({ status, type: 'text/plain', body });

/** The claim after a daemon dials with these hashes: a new one, the same daemon's with its phone key as it is now
 *  (it may rotate it), or null where another daemon holds the id. */
export const claimFor = (held: Claim | null, daemon: string, phone: string): Claim | null => (held === null || held.daemon === daemon ? { daemon, phone } : null);

/** A daemon's knock, as hashes: its bearer, and the phone key it vouches for. Empty where either is missing. */
export const knockOf = async (req: RelayRequest): Promise<Claim | null> => {
  const bearer = (req.header('authorization') ?? '').replace(/^Bearer\s+/iu, '');
  const phone = req.header('x-briefy-phone') ?? '';
  return bearer === '' || phone === '' ? null : { daemon: await tokenHash(bearer), phone };
};

/** One message on the daemon's socket, applied; false for one that is not a message. */
export const fromDaemon = (core: RelayCore, message: string): boolean => {
  const read = attempt((): unknown => JSON.parse(message));
  const parsed = daemonUp.safeParse(read.ok ? read.value : null);
  if (!parsed.success) return false;
  if (parsed.data.t === 'events') core.pushEvents(parsed.data.events);
  else core.answer(parsed.data.answers);
  return true;
};

/** A call or a watch, as the daemon's socket carries it down. */
export const toDaemon = (down: DaemonDown): string => JSON.stringify(down);

/** SSE: the snapshot first, then every event as it comes, a comment every so often so proxies keep the line — and
 *  with it the watch's lease. A stream that begins a watch writes its snapshot once the daemon's replay is in (at most
 *  RELAY.replayWaitMs): an event that comes before is in the snapshot, never written ahead of it. */
const stream = (core: RelayCore): RelayResponse => ({
  status: OK,
  type: 'text/event-stream',
  stream: (write, closed) => {
    let open = false;
    let gone = false;
    const watch = core.subscribe((e) => {
      if (open) write(`data: ${JSON.stringify(e)}\n\n`);
    });
    const beat = setInterval(() => {
      write(': ping\n\n');
      core.lease();
    }, HEARTBEAT_MS);
    void closed.then(() => {
      gone = true;
      watch.off();
      clearInterval(beat);
    });
    void watch.ready.then(() => {
      if (gone) return;
      open = true;
      // `wire` joined in step 6a, which a phone built before it skips: the relay's wire and the daemon's (0: from before the
      // wire). Only a hint — the relay says it — and nothing of what the boxes hold: their version is in the seal.
      write(`event: snapshot\ndata: ${JSON.stringify({ events: core.recent(), seenAt: core.daemonSeenAt(), now: Date.now(), wire: { relay: RELAY_WIRE, daemon: core.daemonWire() } })}\n\n`);
    });
  },
});

const phoneSide = async (core: RelayCore, id: string, what: string, req: RelayRequest): Promise<RelayResponse> => {
  if (what === '' && req.method === 'GET') return { status: OK, type: 'text/html; charset=utf-8', body: relayPage(id) };
  if (what === 'stream' && req.method === 'GET') return stream(core);
  if (what === 'call' && req.method === 'POST') {
    const parsed = sealedCall.safeParse(JSON.parse(await req.body()));
    if (!parsed.success) return text(BAD, 'a call is {id, box}');
    return json(OK, await core.call(parsed.data, RELAY.answerMs));
  }
  return text(NOT_FOUND, 'no such relay path');
};

/** One phone request in, one response out: `coreOf` finds the mailbox for a daemon id, `claimOf` who holds it. A
 *  daemon's path is a socket, which the transport opens itself after `knockOf` and `claimFor`. */
export const handleRelay = async (coreOf: (id: string) => RelayCore, claimOf: (id: string) => Promise<Claim | null>, req: RelayRequest): Promise<RelayResponse> => {
  const at = parseRelayPath(req.path);
  if (at === null) return text(NOT_FOUND, 'no such relay path');
  if (at.side === 'daemon') return text(UPGRADE_REQUIRED, 'a daemon dials this as a WebSocket');
  const claim = await claimOf(at.id);
  const key = req.query('k') ?? req.header('x-briefy-key') ?? '';
  if (claim === null || key === '' || (await tokenHash(key)) !== claim.phone) return text(UNAUTHORIZED, 'not for you');
  return phoneSide(coreOf(at.id), at.id, at.what, req).catch((cause: unknown) => text(BAD, cause instanceof Error ? cause.message : 'bad request'));
};
