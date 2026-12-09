// What moves by the clock alone (the alive design, 2026-10-23; the owner: "everything should look like alive … the
// fastest cli experience in the world"). A row is planned once per change. A part of it that moves by the time alone —
// the star breathing, the light sweeping along the step's words, a running clock, an estimate rolling up, a running
// call's dot — is built here as a cell that says what it is (`core/cell.ts Moving`), and the painter draws it again at
// every tick on the cells it landed on (`engine/paint.ts`), with no frame planned: a star's step or a clock's second
// costs a few cells, never a frame. A cell says, when its row is built, what it shows at that moment, so a frame read
// once reads as it always did; it asks for a frame only where its words will change width — a clock past `9s` — which
// a cell drawn again in place cannot hold. Where motion is off nothing is moving: the plain words, on the clock's own
// frames, as before.
import type { Cell as GridCell, Moving } from '../../core/cell.js';
import { ageDue, bandAt, blinkAt, clockDue, starAt, star } from './living.js';
import type { Cell, Ink } from './model.js';
import { clock, clockRunning, kOf, shortClock, shortClockRunning, spanOf, spanStart } from './units.js';

/** **The moment a row is built at**: the clock, and whether motion is on — off for a screen reader, an ASCII locale,
 *  `/motion` — where nothing may move. */
export type Moment = { readonly now: number; readonly alive: boolean };

/** The breathing star in `ink`; the still one where motion is off. */
export const movingStar = (ink: Ink, at: Moment): Cell => (at.alive ? { ink, text: starAt(at.now), live: { kind: 'star' } } : { ink, text: star(-1) });

// Each dim/bright rest must end within a second, even when this is the only live cell on screen.
const BREATH_MS = 1500;
const HALVES = 2;
const TURN = HALVES * Math.PI;
const dimAt = (now: number): boolean => Math.cos(now * TURN / BREATH_MS) > 0;
/** A plan's progress stays legible while its hue breathes, without planning another row. */
export const movingGlyph = (ink: Ink, text: string, at: Moment): Cell =>
  at.alive ? { ink, text, paint: { bold: true, dim: dimAt(at.now) }, live: { kind: 'breath' } } : { ink, text, paint: { bold: true } };

/** A running call's dot, shown and gone in turn; shown, still, where motion is off. */
export const movingBlink = (ink: Ink, glyph: string, at: Moment): Cell => (at.alive ? { ink, text: blinkAt(at.now) ? glyph : ' ', live: { kind: 'blink', glyph } } : { ink, text: glyph });

/** The inks a swept word wears: its own between the band's steps, the band's half steps, and its bright column. */
export type SweepInks = { readonly base: Ink; readonly half: Ink; readonly lit: Ink };

/** **A word under the sweeping light** (the reference CLIs' shimmer; the owner, 2026-10-23: the worker pane's star "lagging"
 *  where nothing else on its row moved): the cell's letters each a cell of their own, lit at `now` as the band lights
 *  them, everything else about the cell kept — its weight, its surface. One cell, unswept, where motion is off. */
export const sweptCells = (cell: Cell, inks: SweepInks, at: Moment): readonly Cell[] => {
  const letters = Array.from(cell.text);
  if (!at.alive || letters.length === 0) return [cell];
  const band = [inks.half, inks.lit, inks.half];
  return letters.map((text, i) => ({ ...cell, ink: band[bandAt(i, letters.length, at.now)] ?? inks.base, text, live: { kind: 'sweep', at: i, of: letters.length, inks } }));
};

/** The light a live row's step wears (`front-row.ts`, `status-row.ts`): the words in the second step, one bright column
 *  sweeping along them — the light the chat's row has worn since T19. */
export const LEAD_SWEEP: SweepInks = { base: 't2', half: 't2', lit: 't1' };

/** The same light over one word of a row already built: the cell that is exactly `word` swept, every other cell kept. */
export const sweptWord = (cells: readonly Cell[], word: string, at: Moment): readonly Cell[] => {
  const i = cells.findIndex((cell) => cell.text === word);
  const cell = cells[i];
  // The light is the word's weight: a swept step is drawn at the row's own, as the shimmer drew it.
  return cell === undefined ? cells : [...cells.slice(0, i), ...sweptCells({ ink: cell.ink, text: cell.text, ...(cell.surface === undefined ? {} : { surface: cell.surface }) }, LEAD_SWEEP, at), ...cells.slice(i + 1)];
};

/** Where clocks' words change width: `9s` to `10s`, `59s` to `1m00s`, and `clock`'s rounded `9m59s` to `10m00s`, the hour
 *  and ten hours. */
const TEN_SECONDS_MS = 10_000;
const MINUTE_MS = 60_000;
const ROUNDING_MS = 500;
const TEN_MINUTES_MS = 600_000;
const HOUR_MS = 3_600_000;
const TEN_HOURS_MS = 36_000_000;
const WIDTH_STEPS_MS = [TEN_SECONDS_MS, MINUTE_MS, TEN_MINUTES_MS - ROUNDING_MS, TEN_MINUTES_MS, HOUR_MS - ROUNDING_MS, HOUR_MS, TEN_HOURS_MS - ROUNDING_MS, TEN_HOURS_MS];
type ClockWords = { readonly short: boolean; readonly pad?: number | undefined };
type ClockFrom = { readonly from: number; readonly short?: boolean; readonly pad?: number };
const wordsOf = (o: ClockWords, ms: number): string => (o.short ? shortClock : clock)(ms).padStart(o.pad ?? 0);

/** How long until a clock's words next change width, in ms after `ms`; Infinity past the last step a clock is read at. */
const widthNext = (o: ClockWords, ms: number): number => {
  const wide = wordsOf(o, ms).length;
  const next = WIDTH_STEPS_MS.find((step) => step > ms && wordsOf(o, step).length !== wide);
  return next === undefined ? Infinity : next - ms;
};

/** **A running clock** since `from`, in `clock`'s words (`0m22s`) or the short ones (`22s`), padded on the left to `pad`
 *  columns where a column of times must keep its place: its words now, drawn again at every tick, and a frame asked for
 *  only where they change width. Where motion is off it is plain words, asked for at each second they change
 *  (`living.ts ageDue`), as every clock was. */
const clockText = (o: ClockFrom, at: Moment): string => {
  const words: ClockWords = { short: o.short === true, pad: o.pad };
  const ms = Math.max(0, at.now - o.from);
  const text = wordsOf(words, ms);
  if (!at.alive) {
    (words.short ? shortClockRunning : clockRunning)(ms, at.now);
    return text;
  }
  const wider = widthNext(words, ms);
  if (Number.isFinite(wider)) clockDue(at.now + wider);
  return text;
};

/** The same clock reading for layout and for a moving cell: measuring an offscreen word allocates no cells. */
export const movingClock = (ink: Ink, o: ClockFrom, at: Moment): Cell => {
  const text = clockText(o, at);
  return at.alive ? { ink, text, live: { kind: 'clock', from: o.from, short: o.short === true, ...(o.pad === undefined ? {} : { pad: o.pad }) } } : { ink, text };
};

/** **A task's span as a running clock** (`units.ts spanOf`'s words): moving while it runs, its plain words — `0m00s`
 *  before it began — where it stands still. */
export const movingSpan = (ink: Ink, t: Parameters<typeof spanStart>[0], at: Moment): Cell => {
  const from = spanStart(t);
  if (from !== null) return movingClock(ink, { from }, at);
  const span = spanOf(t, at.now);
  return { ink, text: span === '' ? clock(0) : span };
};

/** An estimate drawn rolling up toward its newest value (`thinking.ts`), as a numeric text changes in SwiftUI, and its
 *  unit after it. */
export type Rolling = { readonly was: number; readonly to: number; readonly heard: number; readonly unit: string };
/** A new estimate is rolled up to over this long. */
const ROLL_MS = 500;
const rolledAt = (r: Omit<Rolling, 'unit'>, now: number): number => r.was + (r.to - r.was) * Math.min(1, Math.max(0, now - r.heard) / ROLL_MS);

/** **An estimate rolling up** (`1.4k tokens`, `1.5k tokens` …): drawn again at every tick while it rolls and its words
 *  keep their width; a frame asked for where they would not, and none once it has arrived. */
export const movingCount = (ink: Ink, r: Rolling, at: Moment): Cell => {
  const text = `${kOf(rolledAt(r, at.now))}${r.unit}`;
  if (at.now - r.heard >= ROLL_MS) return { ink, text };
  if (!at.alive || kOf(r.was).length !== kOf(r.to).length) {
    ageDue(Math.min(r.heard + ROLL_MS, at.now + 1));
    return { ink, text };
  }
  clockDue(r.heard + ROLL_MS);
  return { ink, text, live: { kind: 'count', was: r.was, to: r.to, heard: r.heard, unit: r.unit } };
};

type Live = NonNullable<GridCell['live']>;
/** A cell whose glyph is now `ch`: the same cell where it already is. */
const showing = (cell: GridCell, ch: string): GridCell => (ch === cell.ch ? cell : { ...cell, ch });

/** Cell `g` of a run whose words are now `text`: kept where the words changed width, which only a frame can hold. */
const nth = (cell: GridCell, text: string, live: Live): GridCell => {
  const letters = Array.from(text);
  return showing(cell, letters.length === live.n ? (letters[live.g] ?? cell.ch) : cell.ch);
};

/** A swept letter's colour at `now`: the band's bright column, its half steps, or the word's own. */
const sweptAt = (cell: GridCell, m: Extract<Moving, { kind: 'sweep' }>, now: number): GridCell => {
  const step = bandAt(m.at, m.of, now);
  const fg = step === 1 ? m.inks.lit : step >= 0 ? m.inks.half : m.inks.base;
  return fg === cell.fg ? cell : { ...cell, fg };
};

/** **A painted cell as it draws at `now`** (`engine/paint.ts`): the same cell where its part has not moved since, a new
 *  one where it has. */
export const movedCell = (cell: GridCell, now: number): GridCell => {
  const live = cell.live;
  if (live === undefined) return cell;
  const m = live.moving;
  switch (m.kind) {
    case 'star':
      return showing(cell, starAt(now));
    case 'breath': {
      const dim = dimAt(now);
      return dim === cell.dim ? cell : { ...cell, dim };
    }
    case 'blink':
      return showing(cell, blinkAt(now) ? m.glyph : ' ');
    case 'sweep':
      return sweptAt(cell, m, now);
    case 'clock':
      return nth(cell, clockSlice(wordsOf(m, Math.max(0, now - m.from)), m.slice), live);
    case 'count':
      return nth(cell, `${kOf(rolledAt(m, now))}${m.unit}`, live);
  }
};
const clockSlice = (text: string, slice: Extract<Moving, { kind: 'clock' }>['slice']): string =>
  slice === undefined ? text : text.slice(slice.from, slice.from + slice.length);
