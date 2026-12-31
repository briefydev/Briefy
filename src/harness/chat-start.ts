// Where a folder's conversation is. `/clear` starts it again, and so does the folder leaving the sidebar; `^Z` after
// leaving puts it back. Nothing is deleted: the marks in the folder's own stream say which stretches are the open chat
// (`memory/chats.ts`), and every reader of the conversation — the transcript a client replays, the front's recap at
// boot, the guess at your next line — reads those. One reader, so the three cannot come to disagree about it.
//
// **…and never before the folder was made**. A folder deleted on disk is never removed from the sidebar, so no mark
// ends its chat; one made again under its name — or under its other casing, which a gone path compares as
// (`same-path.ts`) — would open on the old folder's conversation: a new `V_Test` replaying the deleted `V_test`'s chat.
// Nothing can have been said in a folder before it existed.
import { statSync } from 'node:fs';
import type { EventBus } from '../core/events.js';
import { repoKey } from '../core/same-path.js';
import { CHAT_MARKS, chatsOf, windowsOf, type Chat } from '../memory/chats.js';
import type { Store } from '../memory/store.js';
import type { EventWindow } from '../memory/store-events.js';

/** The chat open now, by every mark: a folder makes one a chat, so they are few beside its turns. An attachment's view
 *  reads its own folder whatever `folder` says; the shared store reads every folder's marks unless it is told which. */
const openChat = (store: Pick<Store, 'recent'>, folder?: string): Chat => {
  const read = store.recent(CHAT_MARKS, Number.MAX_SAFE_INTEGER, folder);
  return chatsOf(read.ok ? read.value : []).open;
};
/** The open chat by the seq of the mark that began it: a clear's, a restore's `from`, 0 where the folder was never cleared. */
export const chatStart = (store: Pick<Store, 'recent'>, folder?: string): number => openChat(store, folder).id;
/** The open chat's windows for a `recent` read, none before `at`. */
export const chatWindows = (store: Pick<Store, 'recent'>, folder?: string, at = 0): readonly EventWindow[] => windowsOf(openChat(store, folder), at);

/** When the disk says the folder was made; 0 where it cannot say (a gone folder, a disk that keeps no birth). */
const bornAt = (folder: string): number => {
  try {
    const born = statSync(folder).birthtimeMs;
    return born > 0 ? Math.floor(born) : 0;
  } catch {
    return 0;
  }
};

/** The same, as the windows a `recent` read of the conversation takes: its stretches, and from the folder's birth. */
export const sinceStart = (store: Pick<Store, 'recent'>, folder: string): readonly EventWindow[] => chatWindows(store, undefined, bornAt(folder));

/** `^Z` after leaving (`repo.restore`): the conversation reads from where it began before leaving cleared it — in that
 *  folder's own stream, whichever folder the `^Z` was pressed in. Nothing where leaving cleared nothing. */
export const chatBack = (bus: Pick<EventBus, 'forRepo'>, folder: string, from: number | undefined): void => {
  if (from !== undefined) bus.forRepo(repoKey(folder)).emit({ type: 'chat.restored', from });
};
