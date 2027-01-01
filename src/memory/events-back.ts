// A task's newest events that a reader wants, however many others it wrote since.
import type { Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from './store.js';

/** How many rows one step back through a task's log reads. */
const PAGE = 200;

/** The rows, oldest first. `whole`: the task's log was read to its start, so nothing older passes. */
export type Found = { readonly rows: readonly Stamped[]; readonly whole: boolean };

export type Wanted = { readonly types: readonly string[]; readonly keep: (e: Stamped) => boolean; readonly want: number };

/** **The newest `want` of a task's events of these types that `keep` passes**, read back a page at a time, so rows
 *  `keep` refuses never take the place of one it passes: a window of the newest N, filtered after, is emptied by a
 *  flood of the rows it does not want. */
export const newestWhere = (store: Pick<Store, 'events'>, taskId: string, o: Wanted): Result<Found, Error> => {
  const back = (before: number, later: readonly Stamped[]): Result<Found, Error> => {
    const page = store.events(taskId, PAGE, o.types, before);
    if (!page.ok) return page;
    const rows = [...page.value.filter(o.keep), ...later], oldest = page.value[0];
    // One past `want` is what shows that something older passes: a log of exactly `want` is whole.
    if (rows.length > o.want) return ok({ rows: rows.slice(-o.want), whole: false });
    return page.value.length < PAGE || oldest === undefined ? ok({ rows, whole: true }) : back(oldest.seq, rows);
  };
  return back(Number.MAX_SAFE_INTEGER, []);
};
