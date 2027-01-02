// **Work nobody read, taken as read work is**: one decision for a lone task and for a goal's part, so a hold added to one
// is a hold of the other (`disposition.ts unreadTaken`, `goalTaskVerdict`).
import { isUnknown } from '../core/events.js';
import { valuesOf } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { findingsOf } from './findings.js';
import { raceOf } from './race.js';
import { notReviewed } from './review-size.js';
import { NOTHING_TO_READ, type Unread } from '../core/words.js';
import { blockingIn, mustFixLine } from './severity.js';

type Taken = { readonly take: boolean; readonly why: string; readonly unread?: true; /** Its goal says why beside its count. */ readonly notes?: readonly string[] };
type UnreadDeps = {
  readonly store: Store;
  readonly shadowed: () => boolean;
  /** The hold a read task meets at its merge: a red declared check, a branch with nothing on it. Null where none. */
  readonly gate: (row: TaskRow) => Promise<string | null>;
};

/** What a goal's part last ended on: a finish, a review, or nobody reading it. */
const ENDINGS = ['task.done', 'task.reviewed', 'task.review-accepted', 'task.unreviewed'] as const;

/** A reviewed task this loop decides — not an attempt in a race, which is the race's to take or leave (`race.ts`: only
 *  the best of them goes out), and not a room, whose work is its driver's on its ready card, whatever the dial
 *  (`room-done.ts`). */
export const ours = (row: TaskRow | undefined): row is TaskRow => row !== undefined && raceOf(row) === null && row.room === '';

/** **The endings that produce no review at all**: no change to read (`review-size.ts`), a review waived — a trivial task's,
 *  which nothing reads (`review-size.ts notReviewed`) — and `/review off`. Said in the ending's own words: who wrote the
 *  change is known, and what is missing is that nothing *else* read it. */
export const whyUnread = (of: TaskRow, unread: Unread): string =>
  unread === 'waived' ? notReviewed(of.brief) : unread === 'off' ? 'nothing read this change: the review dial is off' : NOTHING_TO_READ[unread];

const unreadTake = (note: string): Taken => ({ take: true, why: note, unread: true, notes: [note] });
const stillStanding = (n: number): string => `${mustFixLine(n)} ${n === 1 ? 'is' : 'are'} still standing`;

/** Taken with why as its note, never where it changed nothing, is not done, shadow holds it or a must-fix stands, and
 *  past those only by the gate a read one meets. */
export const unreadVerdict = async (d: UnreadDeps, row: TaskRow, why: Unread): Promise<Taken> => {
  const note = whyUnread(row, why), standing = blockingIn(findingsOf(d.store, row.id)).length;
  if (why === 'unchanged' || row.state !== 'done' || d.shadowed() || standing > 0) return { take: false, why: standing > 0 ? `${note} · ${stillStanding(standing)}` : note };
  const hold = await d.gate(row);
  return hold === null ? unreadTake(note) : { take: false, why: hold };
};

/** A goal's part whose newest word on its own log is that nobody read it gets the verdict a lone task gets. One that
 *  changed nothing lands nothing of its own, nor one settled as a kind no review read (a repair before repairs were
 *  read): each is only counted as not reviewed. Any other word, or none, leaves it to its review, as before. */
export const unreadPart = async (d: UnreadDeps, taskId: string): Promise<Taken | undefined> => {
  const last = valuesOf(d.store.events(taskId, 1, ENDINGS)).at(-1), row = taskIn(d.store, taskId);
  if (last?.type !== 'task.unreviewed' || !ours(row) || isUnknown(last.why)) return undefined;
  return last.why === 'unchanged' || last.why === 'kind' ? unreadTake(whyUnread(row, last.why)) : unreadVerdict(d, row, last.why);
};
