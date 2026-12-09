// Where a folder's conversation starts (task row 104). `/clear` starts it again, and so does the folder leaving the
// sidebar; `^Z` after leaving puts it back. Nothing is deleted: the start is the newest mark in the folder's own
// stream, and every reader of the conversation — the transcript a client replays, the front's recap at boot, the
// guess at your next line — reads from it. One reader, so the three cannot come to disagree about where it begins.
//
// **…and never before the folder was made** (task row 110). A folder deleted on disk is never removed from the
// sidebar, so no mark ends its chat; one made again under its name — or under its other casing, which a gone path
// compares as (`same-path.ts`) — opened on the old folder's conversation: the owner's new `V_Test` replayed the
// deleted `V_test`'s chat of 18 days before. Nothing can have been said in a folder before it existed.
import { statSync } from 'node:fs';
import type { EventBus, Stamped } from '../core/events.js';
import { repoKey } from '../core/same-path.js';
import type { Store } from '../memory/store.js';

/** The events that move the start. */
const CHAT_MARKS: readonly string[] = ['chat.cleared', 'chat.restored'];

/** Where the conversation starts, by the newest mark: a clear starts it at itself, a restore at its `from`. 0 — the
 *  first line — where the folder was never cleared. */
const startOf = (marks: readonly Stamped[]): number => {
  const last = marks.at(-1);
  if (last?.type === 'chat.cleared') return last.seq;
  return last?.type === 'chat.restored' ? last.from : 0;
};

/** The start, off a store. An attachment's view reads its own folder whatever `folder` says; the shared store reads
 *  every folder's marks unless it is told which, so a caller holding that one always names the folder. */
export const chatStart = (store: Pick<Store, 'recent'>, folder?: string): number => {
  const read = store.recent(CHAT_MARKS, 1, folder);
  return read.ok ? startOf(read.value) : 0;
};

/** When the disk says the folder was made; 0 where it cannot say (a gone folder, a disk that keeps no birth). */
const bornAt = (folder: string): number => {
  try {
    const born = statSync(folder).birthtimeMs;
    return born > 0 ? Math.floor(born) : 0;
  } catch {
    return 0;
  }
};

/** The same, as the `from` a `recent` read of the conversation takes: from the mark, and from the folder's birth. */
export const sinceStart = (store: Pick<Store, 'recent'>, folder: string): { readonly seq: number; readonly at: number } => ({ seq: chatStart(store), at: bornAt(folder) });

/** `^Z` after leaving (`repo.restore`): the conversation reads from where it began before leaving cleared it — in that
 *  folder's own stream, whichever folder the `^Z` was pressed in. Nothing where leaving cleared nothing. */
export const chatBack = (bus: Pick<EventBus, 'forRepo'>, folder: string, from: number | undefined): void => {
  if (from !== undefined) bus.forRepo(repoKey(folder)).emit({ type: 'chat.restored', from });
};
