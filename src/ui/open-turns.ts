// The turns a screen has open (front-door E1): a slash command is an action, answered beside a chat turn still
// streaming, so a screen is busy while any turn is open — never only until the first of them ends.
import { LATENCY } from '../core/budgets.js';

/** Every turn still open, by id, with when it was last heard. */
export type OpenTurns = readonly { readonly id: string; readonly at: number; readonly kind: string }[];
/** A turn's event as this reads it: which turn, what happened to it, and when. */
type Heard = { readonly type: string; readonly turnId: string; readonly at: number; readonly kind?: string };

/** The turns open once a turn's event is heard: a start opens one, an end closes its own, and one whose end never came —
 *  a daemon that died under it — is let go once silent past a model round (`LATENCY.turnTimeoutMs`), never busy for
 *  ever. `at` is when the turn was last heard, not when it started: a turn that works for minutes, or waits on a card,
 *  is alive at every event of its own, and timing it from its start dropped it after 90 s, so the chat looked done
 *  while it worked (owner, 2026-12-04). */
const openAfter = (open: OpenTurns, e: Heard): OpenTurns => {
  const live = open.flatMap((t) => (t.id === e.turnId ? [{ ...t, at: e.at }] : e.at - t.at < LATENCY.turnTimeoutMs ? [t] : []));
  if (e.type === 'turn.started') return [...live, { id: e.turnId, at: e.at, kind: e.kind ?? '' }];
  return e.type === 'turn.done' || e.type === 'turn.error' ? live.filter((t) => t.id !== e.turnId) : live;
};

/** The kinds that answer on the conversation's lane: the turn a stop is for (front-door E2). An action answers at once,
 *  so the turn on show is the newest of these still open, and only then the newest of any. */
const CONVERSATION: ReadonlySet<string> = new Set(['chat', 'event']);

/** A screen's open turns once a turn's event is heard, the turn it shows — the newest conversation turn still open, else
 *  the newest of any — and whether it is busy. */
export const openedBy = (open: OpenTurns, e: Heard): { readonly open: OpenTurns; readonly turn: string | null; readonly busy: boolean } => {
  const next = openAfter(open, e);
  return { open: next, turn: (next.findLast((t) => CONVERSATION.has(t.kind)) ?? next.at(-1))?.id ?? null, busy: next.length > 0 };
};
