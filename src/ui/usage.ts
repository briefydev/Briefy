// What an agent has left, in words (task row 115): the one owner of how the bar and its card say a meter's numbers
// (R7). The words are the vendors' own — the first CLI's `/usage` says "% used" and "Resets", Codex says "5-hour limit"
// and "Weekly limit" (both read in their binaries on this machine, 2026-10-10) — and every share is of what is
// **used**, the way their bars fill. Yellow from three quarters, red from nine tenths.
import { FIVE_HOURS, ONE_WEEK, usedPercent, WHOLE, type Limit, type Meter } from '../core/meter.js';
import { localHour, localWeekday } from '../core/time.js';
import { ageDue } from './paint/living.js';
import { kOf, stepNext } from './paint/units.js';
import type { WorkerNode } from './tree.js';

/** How full a share reads: quiet, getting full, nearly out. */
export type Level = 'ok' | 'warn' | 'fail';
const WARN_AT = 75;
const FAIL_AT = 90;
export const levelOf = (used: number): Level => (used >= FAIL_AT ? 'fail' : used >= WARN_AT ? 'warn' : 'ok');

const MS_PER_MIN = 60_000;
const MIN_PER_H = 60;
const MIN_PER_DAY = 1440;
const DAY_MS = MIN_PER_DAY * MS_PER_MIN;
const HOURS_PER_DAY = 24;

/** A window by its length, as the plans name theirs: `5-hour limit`, `Weekly limit`; any other by its own length. */
export const limitName = (minutes: number): string => {
  if (minutes === FIVE_HOURS) return '5-hour limit';
  if (minutes === ONE_WEEK) return 'Weekly limit';
  if (minutes % MIN_PER_DAY === 0) return `${String(minutes / MIN_PER_DAY)}-day limit`;
  return minutes % MIN_PER_H === 0 ? `${String(minutes / MIN_PER_H)}-hour limit` : `${String(minutes)}-minute limit`;
};

/** When a window starts over: the time today (`resets 3:40 pm`), the weekday and time further off (`resets Tue 9:00 am`).
 *  The weekday goes when the reset comes within a day of now on the same date, so it asks for the first of those (task 496). */
export const resetWords = (resets: number, now: number): string => {
  const midnight = new Date(now).setHours(HOURS_PER_DAY, 0, 0, 0);
  const next = [resets - DAY_MS + 1, midnight, resets].filter((at) => at > now);
  if (next.length > 0) ageDue(Math.min(...next));
  return `resets ${resets - now < DAY_MS && new Date(resets).getDate() === new Date(now).getDate() ? '' : `${localWeekday(resets)} `}${localHour(resets)}`;
};

/** When a reading was taken: `As of 10:20 am`, with the weekday once that is another day. */
export const asOfWords = (at: number, now: number): string => {
  const midnight = new Date(at).setHours(HOURS_PER_DAY, 0, 0, 0);
  if (midnight > now) ageDue(midnight);
  return `As of ${midnight > now ? '' : `${localWeekday(at)} `}${localHour(at)}`;
};

/** A share as a number to read beside its bar: a little is never `0%`, and nearly all is never `100%`. */
export const sharePercent = (used: number): string => {
  if (used > 0 && usedPercent(used) === 0) return '<1%';
  return used < WHOLE && used > WHOLE - 1 ? '>99%' : `${String(usedPercent(used))}%`;
};

/** A window's share: `7% used`, and `limit reached` once it is all gone. */
export const limitUsed = (l: Limit): string => (l.used >= WHOLE ? 'limit reached' : l.used > WHOLE - 1 ? '>99% used' : `${String(usedPercent(l.used))}% used`);

/** A plan window as the usage card says it: its name, its share, and when it starts over. */
export const windowWords = (l: Limit, now: number): readonly [string, string, string] =>
  [l.name ?? limitName(l.minutes).replace(' limit', ''), limitUsed(l), resetWords(l.resets, now).replace('resets ', 'Resets ')];

/** The card and footer round the same context fraction; a small context does not get floored away. */
export const contextPercent = (share: number): string => `${String(usedPercent(share * WHOLE))}%`;

/** A context as every screen says it: its share only where the count and the model's window are both known, and '' for
 *  the one nobody said. A count of 0 is one nobody said: no request carries nothing. */
export type Fill = { readonly share: number | null; readonly used: string; readonly window: string };
export const fillOf = (used: number, window: number): Fill => ({
  share: used > 0 && window > 0 ? Math.min(1, used / window) : null, used: used > 0 ? kOf(used) : '', window: window > 0 ? kOf(window) : '',
});

/** A worker's context. What its CLI says of it wins over the count kept from before it compacted. */
export const workerFill = (w: Pick<WorkerNode, 'contextTokens' | 'window' | 'meter'>): Fill => {
  const said = w.meter?.context;
  return said === undefined ? fillOf(w.contextTokens, w.window) : fillOf(said.used ?? 0, said.window);
};

/** A context in one word: its share, or the count alone where the window is not known. */
export const fillSaid = ({ share, used }: Fill): string => (share === null ? used : `${String(Math.round(share * WHOLE))}%`);

/** The prompt cache: warm for how long yet, or cold. A reply while it is warm costs less and starts sooner. */
export const cacheWords = (cache: NonNullable<Meter['cache']>, now: number): string => {
  if (cache.until === null || cache.until <= now) return 'cold';
  const left = Math.ceil((cache.until - now) / MS_PER_MIN);
  // A minute fewer at each whole minute before the end (task 496).
  ageDue(cache.until - (left - 1) * MS_PER_MIN);
  return left <= 1 ? 'warm for under a minute' : `warm for ${String(left)} more min`;
};

/** How long an agent has been open: `18 min`, `1 h 20 min`. */
export const lengthWords = (ms: number): string => {
  const m = Math.max(0, Math.floor(ms / MS_PER_MIN));
  return m < MIN_PER_H ? `${String(m)} min` : `${String(Math.floor(m / MIN_PER_H))} h ${String(m % MIN_PER_H)} min`;
};
/** `lengthWords` for a length that runs from `at` to now, asking for the frame of its next minute (task 496). */
export const lengthSince = (at: number, now: number): string => {
  ageDue(now + stepNext(now - at, MS_PER_MIN));
  return lengthWords(now - at);
};
