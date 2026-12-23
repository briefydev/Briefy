// The chat's live `⎿` line under a task or a goal at work (C4; the alive design, 2026-10-23), split from
// `conversation.ts` at its 300-line cap: what the line says comes off the one live fact (`screens/live-fact.ts`), and
// what moves on it — the star, its clock, the light on a goal's step — is drawn again between frames (`paint/moving.ts`).
import { bandOf, cellsWide } from './paint/lay.js';
import { star } from './paint/living.js';
import { c, p, row, type Cell, type Row } from './paint/model.js';
import { LEAD_SWEEP, movingClock, movingStar, sweptCells } from './paint/moving.js';
import { clockRunning } from './paint/units.js';
import { FRAME_COLUMNS } from './screens/card-frame.js';
import type { LiveFact } from './screens/live-fact.js';
import { resultRows } from './screens/parts.js';
import { railCells } from './screens/task-card.js';

/** A line sent as a turn, and when. */
export type SentLine = { readonly text: string; readonly at: number };

/** What a live line is drawn into: the transcript's width and clock, whether motion is on, and whether a card's frame is
 *  round it (`card-frame.ts`), whose bottom edge says the steps instead of a rail on the line. */
export type LineDraw = { readonly width: number; readonly now: number | null; readonly alive: boolean; readonly inFrame: boolean };

/** The row's live line (C4; the alive design, 2026-10-23): the star breathing — it stood still for a month, the dock's
 *  live edge the one thing that turned, and the owner read the chat as dead while its tasks ran — the verb, both
 *  counters and the spend, the clock running between frames (`paint/moving.ts`). */
/** The `⎿` row's own lead before the words: two spaces, the glyph, two spaces (`parts.ts result`). */
export const RESULT_LEAD = 5;
/** The live line's glyph: breathing where the transcript has a clock and motion is on, the still star elsewhere. */
const liveGlyph = (d: LineDraw): Cell => (d.now === null ? c('busy', star(-1)) : movingStar('busy', { now: d.now, alive: d.alive }));
/** Its clock: running where it runs and the transcript has one, its words as the fact says them elsewhere. */
const liveClock = (fact: LiveFact, d: LineDraw): Cell => (fact.from === undefined || d.now === null ? c('t4', fact.elapsed) : movingClock('t4', { from: fact.from }, { now: d.now, alive: d.alive }));
/** The facts first, then the steps where they fit (task row 62): a progress line that pushed `45s since last event`
 *  off a narrow dock would hide the one counter that tells a thinking worker from a wedged one (P4). */
const liveCells = (fact: LiveFact, d: LineDraw, o: { readonly rail: boolean }): readonly Cell[] => {
  // Nothing measured, nothing said (task row 107): an empty spend took its dots with it, `· 0m40s ·  · 12s since`.
  const spend = fact.spend.length === 0 ? [] : [c('t4', ' · '), ...fact.spend];
  const facts = [p(' '), ...verbCells(fact, d), c('t4', ' · '), liveClock(fact, d), ...spend, ...(fact.since === null ? [] : [c('t4', ` · ${fact.since}`)])];
  const rail = fact.step === undefined || !o.rail ? [] : railCells(fact.step);
  return rail.length > 0 && RESULT_LEAD + cellsWide([...rail, ...facts]) <= d.width ? [...rail, ...facts] : [liveGlyph(d), ...facts];
};

/** Its words: under the sweeping light on the line that is the chat's live edge (`LiveFact.lead`), still on every other. */
const verbCells = (fact: LiveFact, d: LineDraw): readonly Cell[] => (fact.lead === true && d.now !== null ? sweptCells(c('t2', fact.verb), LEAD_SWEEP, { now: d.now, alive: d.alive }) : [c('t2', fact.verb)]);

/** A live fact drawn as still words — a review's `reading the diff · 0m12s` — asks for the frame its next second is in. */
export const runsFor = (fact: LiveFact, d: LineDraw): void => {
  if (fact.from !== undefined && d.now !== null) clockRunning(d.now - fact.from, d.now);
};

/** The live line's rows. A narrow pane keeps **one fact a row** and sheds the clock (design 286, slice 5): the glyph
 *  and the verb on the `⎿` row, the spend under them, never `· $0.84` wrapped onto a row of its own. The band is the
 *  pane's, not the card frame's inner field: a 62-column pane is medium even where its frame leaves 58. */
export const liveRows = (fact: LiveFact, d: LineDraw): readonly Row[] =>
  bandOf(d.inFrame ? d.width + FRAME_COLUMNS : d.width) !== 'narrow' ? resultRows(liveCells(fact, d, { rail: !d.inFrame }), [], d.width) : [...resultRows([liveGlyph(d), p(' '), ...verbCells(fact, d)], [], d.width), ...(fact.spend.length === 0 ? [] : [row('base', [p(' '.repeat(RESULT_LEAD)), ...fact.spend])])];

