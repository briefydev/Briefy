// What taking a decision back would cost, and the mark that stands beside one you still can (part E item 4).
//
// The digest is read by somebody who has just come back, and the order they need is not the order things
// happened in. What nobody can undo has to be at the top; what one keystroke puts back can wait. So the lines
// are ranked by the cost of reversing them, and `^Z` stands beside the ones `^Z` would really reverse.
//
// **Nothing here reads the sentence.** A digest that guessed reversibility from prose would be confident and
// wrong on exactly the act that matters. It asks `core/undo.ts`, which is the one place that says what has an
// inverse and what putting it back would do — so what a line claims and what `^Z` will actually do are one
// fact (R7), and a decision taught to that table later is ranked and marked here without a change.
import { lastUndo } from '../core/undo.js';
import type { Stamped } from '../core/events.js';

/** How dear a decision is to take back, **dearest first** — which is the order the digest prints them in.
 *
 *  - `spent` — it was done and no inverse exists from here: money paid, bytes out of the jail, a push.
 *  - `confirmed` — it can be taken back, but taking it back does something of its own, so it asks first: a
 *    revert commit on your branch, or a worker told that the answer it worked from no longer stands.
 *  - `keystroke` — `^Z` puts it back exactly, and puts nothing else anywhere.
 *  - `nothing` — nothing happened at all: the default was "don't", and it is still waiting on a rule or on you.
 */
const COSTS = ['spent', 'confirmed', 'keystroke', 'nothing'] as const;

export type Cost = (typeof COSTS)[number];

/** What one decision would cost to take back. */
export const costOf = (e: Stamped): Cost => {
  // One event, put to the one table that knows. `call` means an inverse exists, and its `confirm` is non-empty
  // exactly where putting it back does something worth seeing first — `core/undo.ts`'s own distinction ("it is
  // offered with what it will do said out loud"), read rather than restated. That is the whole reading: two
  // ranks come off one field nobody here has to interpret.
  const undo = lastUndo([e]);
  if (undo.kind === 'call') return undo.confirm === '' ? 'keystroke' : 'confirmed';
  // A park is the one outcome where nothing was done at all. Everything else went through with nobody asked,
  // and the honest reading of "no inverse is registered for it" is that nothing here can take it back.
  return e.type === 'supervisor.decided' && e.outcome === 'parked' ? 'nothing' : 'spent';
};

/** `^Z`'s own name, standing beside a decision **only** where `^Z` would really take it back: a mark on a line
 *  nothing can undo is worse than no mark at all, because it is the line you would reach for first. */
const MARK = '  ^Z';

export const markUndo = (line: string, cost: Cost): string => (cost === 'keystroke' || cost === 'confirmed' ? `${line}${MARK}` : line);

/** Dearest first, and newest first inside one cost — an hour-old decision is news that yesterday's is not.
 *  The tail arrives oldest-first, so reversing it before a **stable** sort is the whole of the second half. */
export const byCost = (decisions: readonly { readonly cost: Cost; readonly line: string }[]): readonly string[] =>
  [...decisions]
    .reverse()
    .sort((a, b) => COSTS.indexOf(a.cost) - COSTS.indexOf(b.cost))
    .map((d) => d.line);
