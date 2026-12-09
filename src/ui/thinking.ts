// A stretch of thought, timed one way for every surface that says one: the chat's front row (`turn.thinking`, task
// row 98) and a worker's pane (`worker.thinking`, `screens/worker-thinking.ts`) — never a second thinking clock.
import { UI } from '../core/budgets.js';
import { plural } from '../core/words.js';
import { ageDue } from './paint/living.js';
import { movingCount } from './paint/moving.js';
import { c, type Cell, type Ink } from './paint/model.js';

/** A stretch open now — since when, the vendor's running estimate, when it last said one — and the time closed
 *  stretches took. `key` is what the stretches belong to: the chat's turn, a worker. `was`: the estimate before the
 *  latest, which the count rolls up from (task row 100). */
export type Thinking = { readonly key: string; readonly since: number | null; readonly tokens: number; readonly was: number; readonly heard: number; readonly ms: number };

/** A thought under a second is not worth saying. */
export const THOUGHT_SHOWN_MS = 1000;

/** A stretch of thought opened or carried on (its estimate, when it was heard), or closed into the total. */
export const thought = (was: Thinking | null, e: { readonly key: string; readonly at: number; readonly tokens: number; readonly ended: boolean }): Thinking => {
  const t = was?.key === e.key ? was : { key: e.key, since: null, tokens: 0, was: 0, heard: e.at, ms: 0 };
  if (!e.ended) return { ...t, since: t.since ?? e.at, tokens: e.tokens, was: t.tokens, heard: e.at };
  return { ...t, since: null, tokens: 0, was: 0, heard: e.at, ms: t.ms + (t.since === null ? 0 : Math.max(0, e.at - t.since)) };
};

/** **What streams, beside a working row's clock** (task row 100; the owner, 2026-10-23: "everything should look alive"):
 *  the open stretch's estimate counting up (`1.4k tokens`) while it comes — rolled from the one before toward the newest,
 *  between frames where motion is on (`paint/moving.ts movingCount`) — none once it stopped coming (`quiet`), else the
 *  lines of a change being written (`5 lines`). The chat's front row and a worker's live line read it alike (R7). */
export const streamingCells = (o: { readonly thinking: Thinking | null; readonly lines: number; readonly quiet: boolean; readonly now: number; readonly alive: boolean }, ink: Ink): readonly Cell[] => {
  const t = o.thinking;
  if (t !== null && t.since !== null) return t.tokens > 0 && !o.quiet ? [movingCount(ink, { was: t.was, to: t.tokens, heard: t.heard, unit: ' tokens' }, o)] : [];
  return o.lines > 0 ? [c(ink, plural(o.lines, 'line'))] : [];
};

/** The words a thought wears past `UI.thoughtDeeperMs`, and past each doubling of it. */
const DEEPER = ['thinking it over', 'thinking it through', 'deep in thought'] as const;
const DOUBLING = 2;

/** How many doublings of `UI.thoughtDeeperMs` a wait has passed: -1 while it is young. */
const deepAt = (since: number, now: number): number => DEEPER.findLastIndex((_, n) => now - since >= UI.thoughtDeeperMs * DOUBLING ** n);

/** The same words, read on a frame drawn anyway — never waking one of its own: a worker's live line, whose pane is
 *  drawn again by its own clock and events (task #496's idle stand plans no frame for ten quiet seconds). */
export const deeperWords = (since: number, now: number): string | null => DEEPER[deepAt(since, now)] ?? null;

/** **The words a wait wears as it goes on** (task row 98): `thinking it over` past `UI.thoughtDeeperMs`, deeper at each
 *  doubling — the words keep to what happened, never a made-up verb. The chat's front row and a worker's live step read
 *  the same words (the owner, 2026-10-22, R7). Null while the wait is young. */
export const deeper = (since: number, now: number): { readonly verb: string; readonly at: number } | null => {
  const k = deepAt(since, now);
  // The next words come at the next doubling, while there are deeper ones (task 496).
  if (k + 1 < DEEPER.length) ageDue(since + UI.thoughtDeeperMs * DOUBLING ** (k + 1));
  const verb = DEEPER[k];
  return verb === undefined ? null : { verb, at: since + UI.thoughtDeeperMs * DOUBLING ** k };
};
