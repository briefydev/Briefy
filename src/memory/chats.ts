// Which stretches of a folder's log make up each of its chats. Nothing is deleted: a chat ends at the next mark, and a
// chat gone back to goes on after what came between, so it is read as its own stretches and never as everything after
// its start. Every reader of a conversation reads it through these stretches.
import type { Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from './store.js';
import type { EventWindow } from './store-events.js';

/** The events that end one chat and open another. */
export const CHAT_MARKS: readonly string[] = ['chat.cleared', 'chat.restored'];
/** One stretch of a chat: from the seq that opens it to the seq that ends it. The open chat's last stretch has no end. */
type Span = { readonly seq: number; readonly before?: number };
/** A chat by the seq of the mark that began it, 0 for a folder's first, with its stretches oldest first. */
export type Chat = { readonly id: number; readonly spans: readonly Span[] };

/** Every chat the marks make: the one open now, and the ones before it. A clear opens a chat at itself. A restore marked
 *  `apart` goes on with the chat that began at `from`, after what came between. A restore without it, as every earlier
 *  Briefy wrote one, reads on from `from` through everything after it, so those rows read as they always did. */
export const chatsOf = (marks: readonly Stamped[]): { readonly open: Chat; readonly closed: readonly Chat[] } => {
  const ended = new Map<number, Span[]>();
  let id = 0, from = 0;
  for (const m of marks) {
    if (m.type !== 'chat.cleared' && m.type !== 'chat.restored') continue;
    ended.set(id, [...(ended.get(id) ?? []), { seq: from, before: m.seq }]);
    if (m.type === 'chat.cleared') [id, from] = [m.seq, m.seq];
    else if (m.apart === true) [id, from] = [m.from, m.seq];
    else [id, from] = [m.from, m.from];
    // Read on from `from`, an older restore's stretches are inside the one it opens.
    if (m.type === 'chat.restored' && m.apart !== true) ended.set(id, []);
  }
  const open = { id, spans: [...(ended.get(id) ?? []), { seq: from }] };
  return { open, closed: [...ended].filter(([at]) => at !== id).map(([at, spans]) => ({ id: at, spans })) };
};

/** A chat's stretches as the windows a `recent` read takes, none before `at`: the earliest millisecond it can have begun. */
export const windowsOf = (chat: Chat, at: number): readonly EventWindow[] => chat.spans.map((s) => ({ ...s, at }));

/** The newest `limit` rows across a chat's windows, oldest first: the newest window is read first, and an older one only
 *  for what is left of `limit`. */
export const recentIn = (store: Pick<Store, 'recent'>, { types, limit, repo }: { readonly types: readonly string[]; readonly limit: number; readonly repo?: string | undefined }, windows: readonly EventWindow[]): Result<Stamped[], Error> => {
  const read: (readonly Stamped[])[] = [];
  let left = limit;
  for (const window of windows.toReversed()) {
    if (left <= 0) break;
    const rows = store.recent(types, left, repo, window);
    if (!rows.ok) return rows;
    read.unshift(rows.value);
    left -= rows.value.length;
  }
  return ok(read.flat());
};
