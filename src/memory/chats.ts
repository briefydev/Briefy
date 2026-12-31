// Which stretches of a folder's log make up each of its chats. Nothing is deleted: a chat ends at the next mark, and a
// chat gone back to goes on after what came between, so it is read as its own stretches and never as everything after
// its start. Every reader of a conversation reads it through these stretches.
import { statSync } from 'node:fs';
import type { Stamped } from '../core/events.js';
import { PICTURE_ENDS } from '../core/files.js';
import { chatListParams, type ChatRow } from '../core/rpc-chats.js';
import { err, ok, type Result } from '../core/result.js';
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

/** When the disk says a folder was made, which no chat of it is older than; 0 where it cannot say (a gone folder, a disk
 *  that keeps no birth). */
export const bornAt = (folder: string): number => {
  try {
    const born = statSync(folder).birthtimeMs;
    return born > 0 ? Math.floor(born) : 0;
  } catch {
    return 0;
  }
};

/** How long a chat's first line is listed, at most. */
const FIRST_CHARS = 200;
/** A first line with no words in it, as it is listed. */
const NO_WORDS = '(no words)';
/** Turn starts read at a time while a chat's first line is looked for. */
const PAGE = 50;
const STARTS: readonly string[] = ['turn.started'];
type Line = Extract<Stamped, { readonly type: 'turn.started' }>;
const isLine = (e: Stamped): e is Line => e.type === 'turn.started' && e.kind === 'chat';
/** The first line sent to a chat, oldest window first; a turn the chat took by itself is none. */
const firstLine = (store: Pick<Store, 'recent'>, windows: readonly EventWindow[]): Result<Line | undefined, Error> => {
  for (const window of windows) {
    for (let seq = window.seq ?? 0; ;) {
      const page = store.recent(STARTS, PAGE, undefined, { ...window, seq, order: 'oldest' });
      if (!page.ok) return page;
      const line = page.value.find(isLine);
      if (line !== undefined) return ok(line);
      if (page.value.length < PAGE) break;
      seq = (page.value.at(-1)?.seq ?? seq) + 1;
    }
  }
  return ok(undefined);
};
/** A picture Briefy kept for a line and named in it in its own spelling (`ui/drop.ts`, `harness/sent-pictures.ts`). */
const KEPT_PICTURE = new RegExp(String.raw`^@~/drops/\S+${PICTURE_ENDS}$`, 'iu');
const wordsOf = (line: string): readonly string[] => line.split(/\s+/u).filter((w) => w !== '');
/** A chat's first line as it is listed: the first with words, its kept pictures left out; where none has words, how many
 *  pictures it sent, or that it had no words. */
const cut = (input: string): string => {
  const line = input.split('\n').map((l) => wordsOf(l).filter((w) => !KEPT_PICTURE.test(w)).join(' ')).find((l) => l !== '');
  if (line !== undefined) return line.length > FIRST_CHARS ? `${line.slice(0, FIRST_CHARS)}…` : line;
  const pictures = wordsOf(input).filter((w) => KEPT_PICTURE.test(w)).length;
  return pictures === 0 ? NO_WORDS : `${String(pictures)} ${pictures === 1 ? 'picture' : 'pictures'}`;
};

/** **The folder's chats** that hold a line sent to them, none older than `at`, the folder's birth: newest spoken in first. */
const chatList = (store: Pick<Store, 'recent'>, at: number): Result<readonly ChatRow[], Error> => {
  const marks = store.recent(CHAT_MARKS, Number.MAX_SAFE_INTEGER);
  if (!marks.ok) return marks;
  const { open, closed } = chatsOf(marks.value), rows: ChatRow[] = [];
  for (const chat of [...closed, open]) {
    const windows = windowsOf(chat, at), first = firstLine(store, windows), last = recentIn(store, { types: STARTS, limit: 1 }, windows);
    if (!first.ok) return first;
    if (!last.ok) return last;
    if (first.value === undefined) continue;
    const { input, from, at: began } = first.value;
    rows.push({ id: chat.id, first: cut(input), ...(from === undefined ? {} : { from }), at: began, last: last.value.at(-1)?.at ?? began, open: chat === open });
  }
  return ok(rows.toSorted((a, b) => b.last - a.last));
};

/** What `chat.list` answers. */
export const chatsListed = (store: Pick<Store, 'recent'>, at: number, params: unknown): Result<{ readonly rows: readonly ChatRow[]; readonly older: number }, string> => {
  const p = chatListParams.safeParse(params ?? {});
  if (!p.success) return err('chat.list needs {limit?}');
  const all = chatList(store, at);
  return all.ok ? ok({ rows: all.value.slice(0, p.data.limit), older: Math.max(0, all.value.length - p.data.limit) }) : err(all.error.message);
};

type Opening = { readonly store: Pick<Store, 'recent'>; readonly at: number; readonly waiting: () => number; readonly reread: (id: number) => Promise<boolean> };
/** What `chat.open` answers: only a chat `chat.list` would give, gone back to and said, with what became of the answer
 *  that ran and of the lines sent while it ran, which go to the chat gone back to next. */
export const chatOpened = async (o: Opening, id: number): Promise<Result<string, string>> => {
  const listed = chatList(o.store, o.at);
  if (!listed.ok) return err(listed.error.message);
  const row = listed.value.find((r) => r.id === id);
  if (row === undefined) return err('This folder has no chat by that id: /chats lists them.');
  if (row.open) return ok(`“${row.first}” is the chat open now.`);
  const waits = o.waiting(), stopped = await o.reread(id);
  const lines = waits === 1 ? 'The line you sent while it ran goes' : `The ${String(waits)} lines you sent while it ran go`;
  return ok([`Back in “${row.first}”.`, ...(stopped ? ['The answer that was running stopped; what it said stays in the chat you left.'] : []), ...(waits > 0 ? [`${lines} to this chat next.`] : [])].join(' '));
};
