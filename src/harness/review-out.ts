// **Whether a finished row's review is still out**, for a wait on it (`clients/wait.ts`): `task.done` is said when the
// checks pass, and the review only starts on it. The same two readings `/merge` refuses on (`merge-wait.ts blockerOf`) —
// the call this daemon is making (`review-flight.ts`), held from inside `task.done`'s own delivery, and the review row
// still reading — and the verdict's findings on their way back into the task's own session (`kept-session.ts feedbackOwed`),
// after which the row is at work again. A wait is not a merge, so it is never held by a review nothing carries on: one
// paused, parked or stopped on a card waits on you, and one silent for `SILENT_MS` is lost.
import { namesWayBack } from '../core/board.js';
import { asMode } from '../core/intent.js';
import type { TaskRow } from '../memory/store-tasks.js';
import { feedbackOwed } from './kept-session.js';
import { rowWait, type OpenCards } from './row-wait.js';

/** An hour with no word on the row: the longest a review nobody hears from holds a wait. */
const SILENT_MS = 3_600_000;
const UNDER_WAY: ReadonlySet<string> = new Set(['queued', 'running', 'verifying', 'paused', 'blocked']);
/** What lifts a wait by itself, with nobody's word and no other work: a slot or memory freed, or the time come. */
const BY_ITSELF: ReadonlySet<string> = new Set(['wip.changed', 'clock']);

const goesOn = (row: TaskRow, cards: OpenCards): boolean => {
  const wait = rowWait(row, cards);
  return (wait === undefined || BY_ITSELF.has(wait.wake)) && !(row.state === 'queued' && namesWayBack(row));
};

/** The finished rows whose review is out, of one repo's rows. */
export const reviewsOut = (rows: readonly TaskRow[], reviewing: (taskId: string) => boolean, cards: OpenCards): ReadonlySet<string> => {
  const since = Date.now() - SILENT_MS;
  const readers = rows.filter((r) => r.reviewOf !== null && UNDER_WAY.has(r.state) && asMode(r.mode) === 'review');
  const held = new Set(readers.map((r) => r.reviewOf));
  const read = new Set(readers.filter((r) => r.updatedAt > since && goesOn(r, cards)).map((r) => r.reviewOf));
  // A call that waits on its reviewer's row stands where that row does, whatever this daemon still holds.
  const called = (row: TaskRow): boolean => row.updatedAt > since && (feedbackOwed(row) || (!held.has(row.id) && reviewing(row.id)));
  return new Set(rows.filter((r) => r.state === 'done' && (read.has(r.id) || called(r))).map((r) => r.id));
};
