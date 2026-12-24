// The one way to read a whole history: page by page, oldest first, so a long log is never cut at a read's limit.
import { ok, type Result } from '../core/result.js';
import type { Stamped } from '../core/events.js';
import type { Store } from './store.js';
import type { EventWindow } from './store-events.js';

const PAGE = 2000;

/** Every event of these types in the window, handed to `each` oldest first, or why a page could not be read: what was
 *  handed over before that is part of a history, and only the caller knows whether a part is of use. */
export const everyEvent = (store: Pick<Store, 'recent'>, types: readonly string[], o: { readonly repo?: string | undefined; readonly from?: Omit<EventWindow, 'order'> }, each: (e: Stamped) => void): Result<void, Error> => {
  for (let seq = o.from?.seq ?? 0; ;) {
    const read = store.recent(types, PAGE, o.repo, { ...o.from, seq, order: 'oldest' });
    if (!read.ok) return read;
    read.value.forEach(each);
    const last = read.value.at(-1);
    if (read.value.length < PAGE || last === undefined) return ok(undefined);
    seq = last.seq + 1;
  }
};
