// The unit vocabulary, in one place (UITodo B "spacing & rhythm"): every number a screen shows is written one
// way — `0m22s` `1h02m` · `12.4k tok` (one decimal under ten k) · `$0.08` · `18%` · `1.4s`. A raw integer at or
// above a thousand never reaches a row: `~305587 tokens` on a screen is a number nobody can compare, and the
// same count written three ways in three files is how the rows stopped agreeing with each other.
import { c, type Cell } from './model.js';
import { ageDue } from './living.js';

const KILO = 1000;
const MEGA = 1_000_000;
/** One decimal under ten k, none above — `9.6k`, `12k` — the way S1 writes `12.4k tok`. */
const FINE_UNDER = 10;
const ONE_DECIMAL = 1;
const CENTS = 2;
const MS_PER_S = 1000;
const S_PER_MIN = 60;
const MIN_PER_H = 60;
const MS_PER_MIN = 60_000;
const TWO = 2;
/** `clock` rounds: its next second reads from half a second before it. */
const HALF = 0.5;

/** A token count in k: `0k` · `1.2k` · `306k` — and in M from a million, where a window is: `1M`, not `1000k`. */
export const kOf = (n: number): string => {
  if (n <= 0) return '0k';
  if (n >= MEGA) return `${String(Number((n / MEGA).toFixed(ONE_DECIMAL)))}M`;
  const k = n / KILO;
  const fine = k.toFixed(ONE_DECIMAL);
  return Number(fine) < FINE_UNDER ? `${fine}k` : `${String(Math.round(k))}k`;
};

/** Dollars, to the cent: `$0.08`. */
export const usd = (n: number): string => `$${n.toFixed(CENTS)}`;

const CENT = 0.01;
/** Money that is there, however little: `<$0.01`, never a nought. */
export const someUsd = (n: number): string => (n < CENT ? `<${usd(CENT)}` : usd(n));
/** What plan work would cost at API prices, marked as the estimate it is. */
export const estimateSaid = (listUsd: number | null): string => (listUsd === null ? 'not priced' : `≈${someUsd(listUsd)}`);
export const ESTIMATE_NOTE = '≈ is plan work at API prices, not billed.';

/** `0m22s` · `2m11s` · `1h02m` — elapsed as every screen in the spec writes it, so a row and its worker's own
 *  screen say the same thing about the same span. */
export const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / MS_PER_S));
  const m = Math.floor(s / S_PER_MIN);
  return m < MIN_PER_H ? `${String(m)}m${String(s % S_PER_MIN).padStart(TWO, '0')}s` : hoursOf(m);
};

/** `1h02m` from minutes. */
const hoursOf = (m: number): string => `${String(Math.floor(m / MIN_PER_H))}h${String(m % MIN_PER_H).padStart(TWO, '0')}m`;

/** The short clock C3 wears beside the spinner: `4s` under a minute, the full clock above it. */
export const shortClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / MS_PER_S));
  return s < S_PER_MIN ? `${String(s)}s` : clock(ms);
};

/** **When a clock's words next change** (task 496), in ms after `ms`: the next second under the hour, the next minute
 *  over it — what `clock` rounds to. */
const clockNext = (ms: number): number => {
  const s = Math.max(0, Math.round(ms / MS_PER_S));
  const next = s + 1 < MIN_PER_H * S_PER_MIN ? s + 1 : (Math.floor(s / S_PER_MIN) + 1) * S_PER_MIN;
  return (next - HALF) * MS_PER_S - ms;
};
/** The same for `shortClock`: whole seconds under the minute, then `clock`'s. */
export const shortClockNext = (ms: number): number => (ms < MS_PER_MIN ? (Math.max(0, Math.floor(ms / MS_PER_S)) + 1) * MS_PER_S - ms : clockNext(ms));
/** The next multiple of `step` after `ms`, in ms after it: a reading counted in whole steps. */
export const stepNext = (ms: number, step: number): number => (Math.floor(ms / step) + 1) * step - ms;
/** **A running clock, asked for when it next reads otherwise** (`living.ts ageDue`): `ms` on the clock now, moving
 *  `rate` times as fast as the wall — a sum of running spans moves once for each. Only where `ms` runs with the
 *  clock: a span that ended asks nothing, or a static duration would ask for a frame every second for ever. */
export const clockRunning = (ms: number, now: number, rate = 1): void => {
  ageDue(now + clockNext(ms) / rate);
};
export const shortClockRunning = (ms: number, now: number): void => {
  ageDue(now + shortClockNext(ms));
};

/** How long a call took: `3 ms` under a second, `1.4s` above — C2's fact column. */
export const duration = (ms: number): string => (ms < MS_PER_S ? `${String(Math.round(ms))} ms` : `${(ms / MS_PER_S).toFixed(ONE_DECIMAL)}s`);

/** How long a thing took, as a row's right edge says it: `duration` under a minute, the clock past it — `8m09s`, never
 *  `489.2s`. */
export const took = (ms: number): string => (ms < MS_PER_MIN ? duration(ms) : clock(ms));

/** An estimate in minutes: `~2 min`. */
export const minutes = (ms: number): string => `~${String(Math.round(ms / MS_PER_MIN))} min`;

/** What a task has spent, as `taskSpend` (`tree.ts`) reads it: billed dollars, the turn under way at list price
 *  where its worker prices requests as it goes, and the context. */
export type Spend = { readonly costUsd: number; readonly contextTokens: number; readonly estimateUsd?: number };

/** The money alone: `$0.41` billed, `≈$0.47` while a turn's estimate is on top of it (a key worker read `$0.00` for
 *  its whole turn: step 4, 2026-10-13), '' where nothing priced it. */
export const moneyOf = (w: Spend): string => {
  const estimate = w.estimateUsd ?? 0;
  if (estimate > 0) return `≈${usd(w.costUsd + estimate)}`;
  return w.costUsd > 0 ? usd(w.costUsd) : '';
};

/** A plan login reports no price, and drawing `$0.00` for a task that spent an hour of quota is the same lie as
 *  inventing a number. Dollars where a vendor gave one; the context it used where it did not (§12, the meter), and a dash where nobody said either. */
export const spendOf = (w: Spend): string => moneyOf(w) || (w.contextTokens > 0 ? `${kOf(w.contextTokens)} ctx` : '—');

/** The same two forms as cells, styled alike: the number one step up, and the unit — `ctx`, where a vendor gave
 *  no price — in the quiet step, so a context count never reads as a price and a price never reads as a count.
 *  One owner for the pane's foot and the conversation's living row (R7). */
export const spendCells = (w: Spend): readonly Cell[] => {
  const money = moneyOf(w);
  if (money !== '') return [c('t3', money)];
  // Nothing measured is nothing said (task row 107): a room's CLI reports no context, and `0k ctx` read as a fact.
  return w.contextTokens > 0 ? [c('t3', kOf(w.contextTokens)), c('t4', ' ctx')] : [];
};

/** What a span's clock has been held: its past holds, and the open one's since `holding` until `end`. */
const heldFor = (ms: number, holding: number | null, end: number): number => ms + (holding === null ? 0 : Math.max(0, end - holding));

/** How long a task has run, written the one way every screen writes a span: from its start to its end, or to
 *  now while it runs. Empty before it started at all — a span with no beginning is not a span. Structural, so
 *  the vocabulary stays a vocabulary and never imports the tree it is asked about. */
/** **Where a running span counts from** — its start, less what it has been held — or null where it does not run: not
 *  begun, ended, or held while a card is open. What a clock drawn between frames counts from (`moving.ts movingSpan`). */
export const spanStart = (t: Spanned | undefined): number | null =>
  t === undefined || t.startedAt === 0 || t.endedAt !== null || (t.paused?.since ?? null) !== null ? null : t.startedAt + (t.paused?.ms ?? 0);

export const spanOf = (t: Spanned | undefined, now: number): string => {
  const from = spanStart(t);
  // A clock held while its card is open stands still: only one running asks for its next words.
  if (from !== null) clockRunning(now - from, now);
  return spanWords(t, now);
};
type Spanned = { readonly startedAt: number; readonly endedAt: number | null; /** The clock's holds while a human was asked (A6): what has been held, and since when if a card is open now. */ readonly paused?: { readonly since: number | null; readonly ms: number } };

/** The same words, asking for no frame: for a reading whose drawer runs the clock itself (`moving.ts movingSpan`). */
export const spanWords = (t: Spanned | undefined, now: number, words: (ms: number) => string = clock): string => {
  if (t === undefined || t.startedAt === 0) return '';
  const end = t.endedAt ?? now;
  return words(end - t.startedAt - heldFor(t.paused?.ms ?? 0, t.paused?.since ?? null, end));
};

/** The end line's words for the time a card waited on you, left out of the worked time (`state.ts ended`): ` · waited on
 *  you 58m`, or nothing under a second. */
export const waitedSaid = (ms: number | undefined): string => (ms === undefined || ms < MS_PER_S ? '' : ` · waited on you ${shortClock(ms)}`);
