// A park (part E item 4): what happens when nobody answers — "not done, at 09:00, unless you say otherwise".
//
// The gates that park each write the same three things in their own words: the **default** (what happens if nobody
// speaks), the **deadline** (when the default becomes the answer — where there is one: a request's room waits for its
// card, and writes `NO_DEADLINE`), and the standing **rule** that would have let it through. `floors.ts` parks a
// payment and a secret over one tool call, `ceiling.ts` parks a goal past its money floor, and `gate.ts` parks a
// spawn past the day. The leash, which paused a task for its judge blocks and pushed-back decisions, and the goal
// pause its parks took, are gone (2026-12-13): money and the owner's own word hold work, a wall is the worker's to meet.
//
// **This is that mechanism generalised, not a second one** (R7). What this file adds is that the three parts are a
// shape callers fill in rather than three sentences that happen to rhyme, and that the park the digest hoists is
// recognised by the sentence its own gate wrote rather than by a reading of prose: one owner writes the words, one
// owner reads them back. How long a floor's park waits is still `floors.ts`'s `PARK_MS`.
import type { Stamped } from '../core/events.js';
import { plural } from '../core/words.js';

/** The two halves of a pause, as `task.paused` carries them: who took it, and the command that carries on. */
export type Pause = { readonly why: string; readonly lift: string };

/** **A park that waits for you, not for a clock** (R20 pass 6, filed): nothing becomes the answer at any hour, and a
 *  `PARK_MS` deadline written there would be read by nothing at all. `0` is the event's own "no deadline", the one
 *  the day's park already writes. */
export const NO_DEADLINE = 0;

/** The opener the hoisted park is written with. The gate says it and the digest recognises it; neither half reads
 *  the other's prose, and neither can drift without the other failing its test. */
const DAY = 'would have started a worker past ';
/** What a goal's row said when its parked tasks paused it — a pause retired with the leash (2026-12-13). A goal it
 *  paused before then carries on at the next restart (`goals.ts restoreTasks`). */
const PAUSE = 'paused this goal: ';

/** The day's ceiling, reached before a spawn (`gate.ts`). `over` is the spend, in `spend.ts`'s own words. */
export const pastTheDay = (over: string): string => `${DAY}${over}`;

const HELD = '— held by the day’s ceiling: ';

/** **A spawn the day's ceiling held, as the task's pause** (S115): the why the gate hands back and `tasks.ts` pauses
 *  with (`legs.ts pausedOutcome`). It was a failure, `held: <the spend>`, and #313 read `failed` on every screen for a
 *  task nothing had gone wrong with. `over` is the spend, in `spend.ts`'s words, and `lift` the rule that raises it, in
 *  P12's grammar (`gate.ts dayRule`): with a day passing, the only two things that settle it. This file writes the
 *  opener and reads it back, closing the nit filed when `tasks.ts` wrote `held: ` itself (R20 re-review). */
export const heldByTheDay = (over: string, lift: string): string => `${HELD}${over}, on work that bills money (“${lift}” raises it, or /resume once a day has passed)`;

/** A task row the day's ceiling still holds: paused in `heldByTheDay`'s words until a `/resume` runs the task. The row
 *  says the park still stands, where the log only says it once happened (R20 pass 6, filed). A row held before S115
 *  reads `failed` with `held: <the spend>`, and is held all the same: a store keeps it until that `/resume`. */
export const dayHeld = (row: { readonly state: string; readonly summary: string }): boolean =>
  (row.state === 'paused' && row.summary.startsWith(`paused ${HELD}`)) || (row.state === 'failed' && row.summary.startsWith('held: '));

const parkSaying = (e: Stamped, opener: string): boolean => e.type === 'supervisor.decided' && e.outcome === 'parked' && e.what.startsWith(opener);

export const isDayPark = (e: Stamped): boolean => parkSaying(e, DAY);

/** The day `spend.ts` counts a ceiling over: the spend of the 24 hours before now. A second spelling of its private
 *  `MS_PER_DAY` (R20 re-review, nit; filed): one exported number is the fix, and it is `spend.ts`'s to export. */
const DAY_MS = 86_400_000;

/** **A day's park that can still be the reason nothing starts**: one said within the day it counted (R20 review of
 *  the held-park hoist, blocker). A day after it, every dollar it named has left the count the gate reads, and "spent
 *  today" is a sentence about another day — while the row it held reads `held:` until a `/resume`, however long that is. */
export const dayParkStands = (e: Stamped, now: number): boolean => isDayPark(e) && now - e.at < DAY_MS;

/** **A day's park, as it reads at `now`** (R20 re-review of the held-park hoist, must-fix 2). Within its day it is the
 *  gate's own sentence. A day on, its task can still wait on a `/resume`, so the digest still lists it; but the spend
 *  it named has left the count, and "today" is another day — so it says that day's ceiling, and how long ago. */
export const dayParkAsOf = (e: Stamped, now: number): Stamped =>
  e.type === 'supervisor.decided' && isDayPark(e) && !dayParkStands(e, now) ? { ...e, what: `${DAY}that day’s ceiling, ${plural(Math.floor((now - e.at) / DAY_MS), 'day')} ago` } : e;

/** A goal row the retired parks pause left waiting, read back by its opener. */
export const pausedByParks = (summary: string): boolean => summary.startsWith(PAUSE);

const BY_OWNER = 'paused by you';

/** **A goal the owner paused** (`/pause gN`, S197): what its row says, with the one command that carries it on. Its
 *  own opener, so nothing but that word reads as lifting it. */
export const ownerPaused = (goalId: string): string => `${BY_OWNER} — /resume ${goalId} to carry on`;

/** What a goal's row said when the goal token pause (2026-10-29) stopped it. That pause is retired — a goal's tokens
 *  are its request's allowance (`request-room.ts`, 2026-11-16) — but a goal it paused before then still waits on the
 *  owner's own word, and `/resume gN` still lifts it. */
const AT_TOKENS = 'paused at its token pause: ';

/** A goal waiting on the owner's own word to carry on: the pause they took, or one the retired token pause took. */
export const pausedByOwner = (goal: { readonly state: string; readonly summary: string }): boolean => goal.state === 'awaiting' && (goal.summary.startsWith(BY_OWNER) || goal.summary.startsWith(AT_TOKENS));

/** What holds a queued task of a goal the owner paused, after `held: ` on its row (`core/limits.ts heldLine`). */
export const goalHeld = (goalId: string): string => `goal ${goalId} paused`;
