// The relay contract (M14, plan §0e; sealed and socketed for the hosted relay, 2026-10-01): one daemon, one
// mailbox somewhere reachable from a phone. The daemon dials out — it never listens — and holds one WebSocket the
// relay may sleep behind (a Durable Object hibernates while it is idle, so a Mac that sits for a day costs nothing);
// a phone reads the stream and posts calls. Everything the two ends say crosses sealed (`core/seal.ts`): the relay
// routes boxes it cannot open, by a call's id and an event's seq.
//
//   daemon ↔ relay   WS   /d/:id/socket    Authorization: Bearer <daemon token>, x-briefy-phone: <sha256 of the phone key>
//                         up: {t:'events', events} · {t:'answers', answers}     down: {t:'calls', calls} · {t:'watch', on}
//   phone  ← relay   GET  /p/:id/stream    SSE: snapshot, then sealed events   ?k=<phone key>
//   phone  → relay   POST /p/:id/call      sealed call → sealed answer (waits up to RELAY.answerMs)
//   phone  ← relay   GET  /p/:id           the page
//
// The first daemon to dial an id claims it: the relay keeps the hash of its token and of its phone key, and from then
// on answers no other daemon there and no other phone.
import { z } from 'zod';
import { attempt } from './result.js';

/** What a phone may say, inside its sealed call: the method, its params, and when it was said — a call older than
 *  RELAY.callMs, or one whose id the daemon has run already, is a replay and is refused. */
export const relayCall = z.object({ id: z.string().min(1), method: z.string().min(1), params: z.unknown().optional(), at: z.number().default(0) });
export type RelayCall = z.infer<typeof relayCall>;
export const relayAnswer = z.object({ id: z.string().min(1), result: z.unknown().optional(), error: z.string().optional() });
export type RelayAnswer = z.infer<typeof relayAnswer>;

/** The three boxes the relay carries and cannot open: an event (by its seq), a call and its answer (by their id). An
 *  answer may carry the relay's own error in the clear instead — the daemon was away — which says nothing a phone
 *  sent. */
// `live` is an optional delivery hint, never the event's contents: wire 2 relays forward it without replaying it.
const sealedEvent = z.object({ seq: z.number(), box: z.string(), live: z.literal(true).optional() });
export type SealedEvent = z.infer<typeof sealedEvent>;
export const sealedCall = z.object({ id: z.string().min(1), box: z.string() });
export type SealedCall = z.infer<typeof sealedCall>;
export const sealedAnswer = z.object({ id: z.string().min(1), box: z.string().optional(), error: z.string().optional() });
export type SealedAnswer = z.infer<typeof sealedAnswer>;

/** One message on the daemon's socket, each way. Down, besides calls, the watch (relay cost, 2026-10-04): the relay
 *  says when a phone listens, and the daemon sends events up only then — every event it sent kept a hosted relay's
 *  object awake, and billed, while nobody read it. A watch is a lease: `on` holds for RELAY.watchLeaseMs and is said
 *  again with every stream's heartbeat, so an `off` that never arrives cannot leave a Mac sending. */
export const daemonUp = z.discriminatedUnion('t', [z.object({ t: z.literal('events'), events: z.array(sealedEvent) }), z.object({ t: z.literal('answers'), answers: z.array(sealedAnswer) })]);
export type DaemonUp = z.infer<typeof daemonUp>;
/** The relay's wire (scale step 6a; the owner, 2026-10-23: "Additive forever"). One hosted relay serves every daemon and
 *  every phone build ever released, so what crosses only grows: a message kind or a field is added, optional, and never
 *  taken away. A relay that does not know a message closes the socket it came on (`relay-worker.ts webSocketMessage`),
 *  so a daemon sends a new kind up only once its relay's `hello` names a wire that has it; a daemon skips a kind it does
 *  not know, so the relay's `hello` goes to every daemon, the oldest too. The daemon says its own wire in WIRE_HEADER as
 *  it dials, which a relay older than the wire ignores; none said is a daemon from before it, wire 1. What is inside a
 *  box is versioned apart, and where no relay can change it: `briefy/1/…` is bound into every seal (`seal.ts
 *  sealContext`). */
export const RELAY_LIVE_WIRE = 2;
// The wire this build speaks: today the one that brought live updates. Its own number, not that name again —
// the next wire moves this one and leaves the other where it is.
export const RELAY_WIRE = 2;
export const WIRE_HEADER = 'x-briefy-wire';
/** A daemon's wire as its dial said it: 0 for none or nonsense — a daemon from before the wire. */
export const wireOf = (said: string | null): number => {
  const n = Number(said ?? '');
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const relayHello = z.object({ t: z.literal('hello'), wire: z.number().int().min(1) });
export const daemonDown = z.discriminatedUnion('t', [z.object({ t: z.literal('calls'), calls: z.array(sealedCall) }), z.object({ t: z.literal('watch'), on: z.boolean() }), relayHello]);
export type DaemonDown = z.infer<typeof daemonDown>;

/** What cannot be undone stays off the phone, whatever token it holds (R20 review, carried from the console). */
export const RELAY_NEVER: ReadonlySet<string> = new Set(['memory.forget', 'task.drop', 'undo', 'rules.write', 'repo.read']);

/** What a phone may ask for: cards, the board, the actions on a task — every one already a daemon method. A room
 *  joined on 2026-10-01 (the owner: "giving tasks in a project to both briefy and rooms"): `room.clis` and `task.room`
 *  are the desk's `+` form, so a phone opens one as the desk does; what its CLI asks stays with the CLI. `task.room`
 *  may carry the key a CLI's rooms run on (sign in on the fly, 2026-10-05): it crosses only inside the seal, the relay
 *  never opens it, the daemon logs no call's params, keeps it in its sealed store, and answers without it — the same
 *  reach `/drive login`'s secret card already gave a phone (`relay-dial.test.ts`). `front.list` and `role.set` joined on
 *  2026-11-23 (the owner: "for chat the Mac does not allow it from a phone"): the desk's `/model` list and its pick;
 *  a row billed to an API key stays at the machine (`harness/phone-models.ts`). `push.activity` joined on 2026-11-24 (the owner: counts and nothing
 *  else): the phone's Live Activity's ticket, for the counts sent it while its app is closed. `project.roots`,
 *  `project.create` and `task.image` joined the same day (the owner: start a project and see pictures from the phone):
 *  a project is made only in a place this Mac lists, by its id, and a picture is read only from the task's own checkout
 *  or from what a phone sent (`harness/project-create.ts`, `harness/task-image.ts`). `repo.read` stays out.
 *  `task.screen` joined on 2026-12-01 (the owner: "i still cant see live stream in agent mode"): a room's terminal as
 *  it stands, read and never typed into — `task.keys` stays at the machine, and the phone's words still go by `task.tell`.
 *  `task.session` joined on 2026-12-02 (the owner: live activity, not turns): the same agent's conversation as its CLI
 *  keeps it, read only. `phone.key` registers a phone's own key, on a yes typed at Briefy's own terminal, and
 *  `card.whole` reads a card to it that it may then answer with that key (`clients/phone-keys.ts`). */
export const RELAY_METHODS: ReadonlySet<string> = new Set(['status', 'board.list', 'question.answer', 'task.tell', 'task.pause', 'task.kill', 'task.resume', 'task.switch', 'task.offers', 'task.merge', 'task.diff', 'task.report', 'turn.run', 'repos.list', 'room.clis', 'task.room', 'push.register', 'push.summary', 'push.activity', 'project.roots', 'project.create', 'task.image', 'task.screen', 'task.session', 'front.list', 'role.set', 'phone.key', 'card.whole']);

/** Where a turn was typed (security pass 2026-09-25): at this machine, or at a door away from it — the relay, Telegram.
 *  The daemon marks the relay's turns itself (`relay-dial.ts`); what a phone says of where it is counts for nothing. */
export type Door = 'here' | 'remote';

/** The slash commands a remote turn may run: the methods above and the reads, as typed. `turn.run` carried every
 *  other one past RELAY_NEVER — /forget, /drop, /mode, `/model add` — and the `!` line, which runs unjailed as the
 *  owner. The turn's words still reach the front, and its cards still reach the phone. A room's outcomes are the
 *  phone's to approve (rooms task row 6): `/done` runs its gate and its review, `/turns` reads what it did, and the
 *  cards that follow — take it, open a PR, a failed check's draft — are answered there; its tool calls stay with its
 *  CLI, whose own remote control covers them. */
// `/settings` joined on 2026-10-01: on a phone it is text, every setting read and none changed — a read like `/status`.
// `/effort` joined the same day (the owner: "can someone increase effort … on project level"): the dial is a repo's own
// speed and depth (`effort.ts`), the owner's to turn from wherever they are. `/effort fast` stays at the machine: it
// bills usage credits for every repo, and its card is the owner's own consent (`phoneRefusal`).
// `/mode` joined on 2026-11-25 (the owner): a phone lowers a project's dial toward more asking and never raises it —
// full-auto, or back up the ladder, stays at the machine (`harness/phone-dial.ts`).
export const RELAY_COMMANDS: ReadonlySet<string> = new Set(['/help', '/status', '/settings', '/effort', '/mode', '/report', '/diff', '/trace', '/why', '/decisions', '/memory', '/models', '/tell', '/pause', '/kill', '/resume', '/merge', '/done', '/turns', '/study']);
/** Who sent a line that came by the relay, as the conversation draws it (`harness/front-actions.ts lineFrom`). */
export const PHONE_FROM = 'your phone';
/** **Every client that names itself on a line** (`rpc.ts turnParams`), and what the line's sender is then called: one
 *  added without a name does not compile. Slack and Telegram are read on a phone, and stand where it does. */
export const VIA_FROM = { say: 'briefy say', mcp: 'an agent', slack: PHONE_FROM, telegram: PHONE_FROM } as const;
export type Via = keyof typeof VIA_FROM;
/** A line from a connection that is none of Briefy's windows and names no client. */
export const PROGRAM_FROM = 'a program';
/** **Whether a turn is the person's own line, typed at one of Briefy's windows**: not sent from a phone, a script or an
 *  agent, nor — where its `kind` is given — the chat's own turn on its news. */
export const typedHere = (by: { readonly door: string | undefined; readonly from: string | undefined; readonly kind?: string }): boolean => by.kind !== 'event' && by.door !== 'remote' && by.from === undefined;
/** A sender as a person reads it: a shell's lines carry the command's own name, which is no place. */
export const senderWords = (from: string): string => (from === VIA_FROM.say ? 'the command line' : from);

export const notFromAPhone = (what: string): string => `${what} is not something a phone may do — it stays at the terminal; from a phone, say it in words or use ${[...RELAY_COMMANDS].join(' ')}`;
/** What a `!` line that was not typed at Briefy's own terminal is answered; `from`: who sent it, a phone where unsaid. */
export const notTypedHere = (from: string | undefined): string =>
  from === undefined || from === PHONE_FROM ? notFromAPhone('the `!` shell') : `the \`!\` shell runs a line typed at Briefy's own terminal; this one came from ${senderWords(from)}, so run the command there, or ask for it in words`;

export const RELAY = {
  answerMs: 10_000, // how long a phone's call waits for the daemon (E7r: ≤ 10 s)
  callMs: 60_000, // how old a sealed call may be when it reaches the daemon: past it, it is a replay
  ranMs: 86_400_000, // how long the daemon remembers a call it ran: a phone resends a line it kept while the Mac slept
  pingMs: 30_000, // the daemon's ping on its socket: a relay answers it without waking (hibernation)
  retryMs: 5_000, // how long the daemon waits before dialing again
  keptEvents: 200, // events the relay keeps for a phone that connects late, and the daemon keeps for a watch to come
  batchMs: 150, // events are pushed in batches this far apart
  watchLeaseMs: 45_000, // how long one `watch on` holds at the daemon: three of a stream's 15 s heartbeats
  replayWaitMs: 1_500, // how long a phone's snapshot waits for the daemon's replay when a watch begins
} as const;

/** What the daemon answers a call whose id it has run already (the owner, 2026-10-01: a line typed while the Mac
 *  sleeps waits on the phone and runs once). The phone keeps such a line under its first id and sends it again when
 *  the Mac is back, so these words are how it learns an earlier send landed: never run twice, never lost. */
export const RAN_ALREADY = 'a call this Mac ran already';

/** What the daemon answers a call sent again while its first send is still running (a long turn outlasts the relay's
 *  ten seconds): the phone keeps the line and asks again later, and the call is never run twice. */
export const RUNNING_ALREADY = 'a call this Mac is still running';

/** What the daemon answers a call sent again whose first send was still running when the Briefy that ran it ended
 *  (scale step 6c; the owner, 2026-10-23): it is not run again — it may have done part of its work — and the sender
 *  says it anew, under a new id, if it still wants it. */
export const CUT_ALREADY = "a call cut short when this Mac's Briefy restarted: it is not run again — send it anew if you still want it";

/** A run record that could not be read never authorizes another execution, on the socket or the phone. */
export const UNKNOWN_ALREADY = 'Briefy could not tell whether this already ran, so it did not run this request.';

/** The paths, so neither end spells them. */
export const relayPath = {
  socket: (id: string) => `/d/${encodeURIComponent(id)}/socket`,
  page: (id: string) => `/p/${encodeURIComponent(id)}`,
  stream: (id: string) => `/p/${encodeURIComponent(id)}/stream`,
  call: (id: string) => `/p/${encodeURIComponent(id)}/call`,
} as const;

/** The link a phone opens: the phone key rides in the query, since `EventSource` cannot send a header; the seal key
 *  rides in the fragment, which no browser or app sends to a server — the relay never sees it. */
export const phoneLink = (url: string, id: string, key: string, sealKey: string): string => `${url}${relayPath.page(id)}?k=${key}#s=${sealKey}`;

/** A token as the relay keeps it: its sha256, hex. */
export const tokenHash = async (token: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))), (b) => b.toString(HEX).padStart(BYTE_DIGITS, '0')).join('');
const HEX = 16;
const BYTE_DIGITS = 2;

/** `/d/<id>/events` → { side: 'daemon', id, what: 'events' }; anything else is not a relay path. */
export const parseRelayPath = (path: string): { readonly side: 'daemon' | 'phone'; readonly id: string; readonly what: string } | null => {
  const m = /^\/(d|p)\/([^/?]+)(?:\/([a-z]+))?$/u.exec(path);
  if (!m) return null;
  // A bad escape (`%E0`) is no path, not a throw: on `briefy relay` one, sent with no token, ended the process.
  const id = attempt(() => decodeURIComponent(m[2] ?? ''));
  return id.ok ? { side: m[1] === 'd' ? 'daemon' : 'phone', id: id.value, what: m[3] ?? '' } : null;
};
