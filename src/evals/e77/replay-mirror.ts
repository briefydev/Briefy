// The rule, run ahead of the feed on every reading the clock allows (T21). The pointer reads its own
// millisecond clock, and a report thirty-three milliseconds after the last is a notch or a stream by which
// side of the frame the tick fell — so a mirror that picks one side drifts from the client at the first such
// report and reads every report after it wrong, because the stream flag carries. Here the mirror keeps
// **every** reading a boundary allows as a branch, and after each chunk keeps the branches the client's own
// credit agrees with: what it owed and moved on each region, read off its state. A chunk no branch agrees
// with is the client misreading the rule, and is counted.
import { UI } from '../../core/budgets.js';
import { uniqueBy } from '../../core/unique.js';
import { FRAME_MS } from '../../ui/coalesce.js';
import { keyOf, rowsOwed, STREAM_MS, type Gesture } from '../../engine/wheel.js';
import { SLACK_MS } from './replay-judge.js';

/** One way the rule could have read the reports so far: the gesture it left, what each region was owed by the
 *  current chunk (signed up), and what each report of the chunk owed, along its wheel. */
export type Branch = { readonly gesture: Gesture; readonly owed: Readonly<Record<string, number>>; readonly rows: readonly number[] };

export const fresh = (gesture: Gesture): Branch => ({ gesture, owed: {}, rows: [] });

/** Every way the rule could read one report on a pane, given a branch: its reading, and the other side of a
 *  boundary the gap sits within `SLACK_MS` of — a frame for a notch, `STREAM_MS` for a stream. */
const readings = (b: Branch, key: string, at: number): readonly { readonly rows: number; readonly gesture: Gesture }[] => {
  const read = rowsOwed(b.gesture, key, at);
  const gap = b.gesture.key === key ? at - b.gesture.at : Infinity;
  const near = (edge: number): boolean => Math.abs(gap - edge) <= SLACK_MS;
  if (!(near(FRAME_MS) || (b.gesture.streaming && near(STREAM_MS)))) return [read];
  const other = !read.gesture.streaming;
  return [read, { rows: other ? 1 : UI.wheelLines, gesture: { key, at, streaming: other } }];
};

/** Two branches that left the same gesture and owe the same are one reading. */
const distinct = (branches: readonly Branch[]): readonly Branch[] => uniqueBy(branches, (b) => `${String(b.gesture.streaming)}|${JSON.stringify(b.owed)}`);

/** The branches after one report: a sidebar half owes one entry on every branch, a pane by the rule, forked
 *  where the gap is a millisecond from a boundary. */
export const noted = (branches: readonly Branch[], r: { readonly id: string; readonly room: unknown }, spin: { readonly up: boolean }, at: number): readonly Branch[] => {
  const sign = spin.up ? 1 : -1;
  return distinct(
    branches.flatMap((b) => {
      const outcomes = readings(b, keyOf(r.id, spin), at);
      return outcomes.map((o) => ({ gesture: o.gesture, owed: { ...b.owed, [r.id]: (b.owed[r.id] ?? 0) + sign * o.rows }, rows: [...b.rows, o.rows] }));
    }),
  );
};

/** The branches the client's own credit agrees with — what it owed and moved on each region over the chunk,
 *  signed up — or every branch where none does, for the caller to count. */
export const agreed = (branches: readonly Branch[], credited: Readonly<Record<string, number>>): { readonly kept: readonly Branch[]; readonly agrees: boolean } => {
  const kept = branches.filter((b) => Object.entries(credited).every(([id, n]) => (b.owed[id] ?? 0) === n));
  return kept.length > 0 ? { kept, agrees: true } : { kept: branches, agrees: false };
};

/** A chunk closed: every branch carries its gesture into the next, owing nothing yet. */
export const carried = (branches: readonly Branch[]): readonly Branch[] => distinct(branches.map((b) => fresh(b.gesture)));
