// The socket's hello (scale step 6a, design §4.6): a client says which wire it speaks and what it can do, and the
// daemon answers the same of itself. The wire only grows (the owner, 2026-10-23: "Additive forever"): a field or a
// method is added, optional, and never taken away or given a new meaning, so every client and daemon ever released
// keep talking. A client that never says hello is a wire-1 client and is served as before; a daemon too old to know
// `hello` answers "unknown method", which a client reads as the same. What a client may use is what both name in
// `capabilities` — never a version compared — so a later part adds a name here, and nothing else changes.
import { z } from 'zod';
import { CARD_HERE } from './card-words.js';

/** The socket's wire: 1 since the first release. A number past it would mean a change that is not additive — which
 *  needs the owner's OK and a new number (amendments 2026-10-23 12:0x). */
export const WIRE = 1;

/** The few words a capability or a client's name may be: a hello is read before anything else of a connection, so
 *  it is bounded like any line (R27). */
const NAME_CHARS = 64;
const MOST_CAPABILITIES = 32;
const name = z.string().min(1).max(NAME_CHARS);

/** What a connection may hear (step 6b), named in its hello: `events`, every event of its folder, as a client that says
 *  no topics hears; `rows`, each task row as it changes; `task:<id>`, one task's own events and row, and the cards. */
export const TOPIC = { events: 'events', rows: 'rows', task: 'task:', goal: 'goal:' } as const;
/** What a daemon can do past wire 1, each said by name in its hello: `rows`, the `task.row` event; `topics`, a hello's
 *  topics heard; `resume`, `transcript.since` and `board.since` (step 6b); `reviews`, a row's `reviewing` on the whole
 *  board. And one a client says of itself: `senders`, a
 *  terminal that draws who sent a line (`turn.started.from`) — one that does not is sent the sender in the line's own
 *  words (`harness/hello.ts toBlind`, front-door E2). */
export const CAN = { rows: 'rows', topics: 'topics', resume: 'resume', reviews: 'reviews', senders: 'senders' } as const;

/** What a client says: its wire, what it is (`terminal`, `say`, `mcp`, `panel`…, for the log and for the daemon's
 *  counts), what it can do, and — where the daemon hears topics — what it wants to hear (none said: everything). */
export const helloParams = z.object({ wire: z.number().int().min(1), client: name, capabilities: z.array(name).max(MOST_CAPABILITIES).default([]), topics: z.array(name).max(MOST_CAPABILITIES).optional() });
export type Hello = z.infer<typeof helloParams>;

/** The name a person's terminal says in its hello (`engine/reconnect.ts`). */
export const TERMINAL_CLIENT = 'terminal';
/** The name the browser's side panel says in its own (`clients/panel.ts`). */
export const PANEL_CLIENT = 'panel';

/** What the daemon's own check proved of the process that connected (`workers/peer.ts`): it runs in a terminal of this
 *  user's, it is the daemon's own process, Briefy started it, or none of these could be shown. */
export type Peer = 'here' | 'self' | 'child' | 'unknown';
/** Who is on a connection: a terminal client at this machine, checked (`here`); a window of Briefy's; a process Briefy
 *  started; or a program that named itself as none of these. */
export type Who = 'here' | 'window' | 'child' | 'program';
/** The hello says which client it is, and the check what stands behind it: the hello alone never makes `here`,
 *  and the side panel is seated by the daemon itself (`clients/panel.ts`), so it is one only from there. */
export const whoOf = (hello: Pick<Hello, 'client'> | undefined, peer: Peer): Who => {
  if (peer === 'child') return 'child';
  if (hello?.client === TERMINAL_CLIENT) return peer === 'here' ? 'here' : 'window';
  return hello?.client === PANEL_CLIENT && peer === 'self' ? 'window' : 'program';
};
/** Whether a line from there counts as typed by the person: from one of Briefy's own windows. */
export const atWindow = (who: Who | undefined): boolean => who === 'here' || who === 'window';

/** What the daemon answers: its wire, its build (as `status` says it), and what it can do. */
export const helloResult = z.object({ wire: z.number().int().min(1), build: z.string(), capabilities: z.array(z.string()) });
export type HelloResult = z.infer<typeof helloResult>;

/** What this daemon can do beyond wire 1 with `scale.subscriptions` on; off, it names none of it. */
export const DAEMON_CAPABILITIES: readonly string[] = [CAN.rows, CAN.topics, CAN.resume, CAN.reviews];

/** A card is the person's to answer, not a process's that Briefy itself started. */
const CHILD_ANSWERS = 'a program Briefy started cannot answer a card: answer it in Briefy’s own window';
/** …and one raised by the chat or a worker that runs as the user is answered where they are. */
const HERE_ANSWERS = `${CARD_HERE}. It is still waiting`;
/** Why this caller may not answer a card, or null. `signer`: the registered phone that signed this answer to it. */
export const notAnswered = (who: Who | undefined, card: { readonly here?: true } | undefined, signer?: string): string | null =>
  who === 'child' ? CHILD_ANSWERS : who !== 'here' && signer === undefined && card?.here === true ? HERE_ANSWERS : null;
