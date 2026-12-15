// The turns a screen has open (front-door E1): a slash command is an action, answered beside a chat turn still
// streaming, so a screen is busy while any turn is open — never only until the first of them ends.

/** Every turn still open, by id, with when it began. */
export type OpenTurns = readonly { readonly id: string; readonly at: number; readonly kind: string }[];
/** A turn's event as this reads it: which turn, what happened to it, and when. */
type Heard = { readonly type: string; readonly turnId: string; readonly at: number; readonly kind?: string };

/** The turns open once a turn's event is heard: a start opens one, and only its own end closes it. How long it has been
 *  silent says nothing: a chat turn at work in its tools for minutes was read as over, its working row went, and the next
 *  line was sent as a turn of its own (the owner, 2026-12-13). One whose daemon died under it is ended as the client
 *  comes back to a daemon (`engine/attach.ts endings`). */
const openAfter = (open: OpenTurns, e: Heard): OpenTurns => {
  if (e.type === 'turn.started') return [...open.filter((t) => t.id !== e.turnId), { id: e.turnId, at: e.at, kind: e.kind ?? '' }];
  return e.type === 'turn.done' || e.type === 'turn.error' ? open.filter((t) => t.id !== e.turnId) : open;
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
