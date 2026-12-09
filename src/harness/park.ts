// A park (part E item 4): what happens when nobody answers — "not done, at 09:00, unless you say otherwise".
//
// Four gates park already, and each of them wrote the same three things in its own words: the **default**
// (what happens if nobody speaks), the **deadline** (when the default becomes the answer — where there is one: the
// leash's park and a goal's pause wait for a `/resume`, and write `NO_DEADLINE`), and the standing **rule** that
// would have let it through. `floors.ts` parks a payment and a secret over one tool call,
// `ceiling.ts` parks a goal past its money floor, `gate.ts` parks a spawn past the day, and `leash.ts` parks a
// task that cannot get past the rules.
//
// **This is that mechanism generalised, not a second one** (R7). What this file adds is that the three parts are a
// shape callers fill in rather than three sentences that happen to rhyme, and that the parks the digest has to
// hoist are recognised by the sentence their own gate wrote rather than by a reading of prose: one owner writes
// the words, one owner reads them back. How long a floor's park waits is still `floors.ts`'s `PARK_MS`.
import type { Stamped } from '../core/events.js';
import { plural, resumeLift } from '../core/words.js';

/** The two halves of a pause, as `task.paused` carries them: who took it, and the command that carries on. */
export type Pause = { readonly why: string; readonly lift: string };

/** **A park that waits for you, not for a clock** (R20 pass 6, filed). The leash's park and a goal's pause last
 *  until a `/resume`: nothing becomes the answer at any hour, and the `PARK_MS` deadline they used to write was
 *  read by nothing at all. `0` is the event's own "no deadline", the one the day's park already writes. */
export const NO_DEADLINE = 0;

/** The openers the two hoisted parks are written with. A gate says one of these and the digest recognises it;
 *  neither half reads the other's prose, and neither can drift without the other failing its test. */
const DAY = 'would have started a worker past ';
const PAUSE = 'paused this goal: ';
const LEASHED = 'by the leash — ';

/** The day's ceiling, reached before a spawn (`gate.ts`). `over` is the spend, in `spend.ts`'s own words. */
export const pastTheDay = (over: string): string => `${DAY}${over}`;

/** A goal that stopped at its parked tasks (`goals.ts`). One task walled off is the fleet working around it;
 *  the second is a goal that will not finish without you. */
export const goalPaused = (parked: number): string => `${PAUSE}${String(parked)} of its tasks are parked and nobody was asked`;

/** A task the leash took off its work (`leash.ts`). The one park that stops a running task: a floor over one tool
 *  call is refused and the worker carries on, and a goal's own park is not a task's (R20 pass 6, B5). */
export const byTheLeash = (why: string): string => `${LEASHED}${why}`;

/** A task row the leash's pause landed on: the runner writes `paused <why>` when the worker stops, and the leash's
 *  why opens as above. The row is what a restart keeps whole, where the log is read back through a window. */
export const leashPaused = (row: { readonly state: string; readonly summary: string }): boolean => row.state === 'paused' && row.summary.startsWith(`paused ${LEASHED}`);

const PAUSING = 'pausing ';

/** **A pause the leash took, on the row before it lands** (p15-park residual d). The runner lands the pause a
 *  checkpoint later, and a daemon that stopped in between left a row that said only "interrupted by a restart" and a
 *  park that nothing but the replay window could find. The row says it the moment the pause is taken. The runner's
 *  ending writes over it when the runner announces one, and a start that lifts the pause first gives the row back what
 *  it said (`leash.ts` `untilLandedOrLifted`). One ending says nothing, and so writes nothing: an attempt you kill
 *  before it produced any work goes back through `tasks.ts` without a word, and the note stays until a restart lands
 *  it (R20 re-review of 678e273, nit; filed — the word that clears it is the runner's to say). */
export const leashPausing = (why: string): string => `${PAUSING}${byTheLeash(why)}`;

/** What a restart finds on a row still running under a pause the leash took: that pause, landed — the *why* and
 *  the *lift* apart, because the row and the `task.paused` event are one act now and both are built from them
 *  (`restart.ts`, R29). Null for a row the leash was not pausing. The line `leashPaused` reads back is what
 *  `pausedLine` makes of these two, so neither half can drift from the other. */
export const pausedAtRestart = (row: { readonly id: string; readonly summary: string }): Pause | null =>
  row.summary.startsWith(`${PAUSING}${LEASHED}`) ? { why: `${row.summary.slice(PAUSING.length)}; the daemon stopped before the worker did`, lift: resumeLift(row.id) } : null;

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
export const isGoalPause = (e: Stamped): boolean => parkSaying(e, PAUSE);
export const isLeashPark = (e: Stamped): boolean => parkSaying(e, LEASHED);

/** A goal row that waits because its parked tasks paused it — the summary `goal-pause.ts` writes, read back by the
 *  same opener. The row is what a restart keeps, so this is the one answer to "why is this goal waiting" on both
 *  sides of one: a goal parked at its ceiling says `parked: …`, a card that is up says neither (R20 pass 7). */
export const pausedByParks = (summary: string): boolean => summary.startsWith(PAUSE);

const BY_OWNER = 'paused by you';

/** **A goal the owner paused** (`/pause gN`, S197): what its row says, with the one command that carries it on. Its
 *  own opener, apart from `pausedByParks`, so a park clearing never reads as the owner's word lifting it. */
export const ownerPaused = (goalId: string): string => `${BY_OWNER} — /resume ${goalId} to carry on`;

/** What a goal's row said when the goal token pause (2026-10-29) stopped it. That pause is retired — a goal's tokens
 *  are its request's allowance (`request-room.ts`, 2026-11-16) — but a goal it paused before then still waits on the
 *  owner's own word, and `/resume gN` still lifts it. */
const AT_TOKENS = 'paused at its token pause: ';

/** A goal waiting on the owner's own word to carry on: the pause they took, or one the retired token pause took. */
export const pausedByOwner = (goal: { readonly state: string; readonly summary: string }): boolean => goal.state === 'awaiting' && (goal.summary.startsWith(BY_OWNER) || goal.summary.startsWith(AT_TOKENS));

/** What holds a queued task of a goal the owner paused, after `held: ` on its row (`core/limits.ts heldLine`). */
export const goalHeld = (goalId: string): string => `goal ${goalId} paused`;
