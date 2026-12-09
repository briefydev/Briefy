// **A fact that says when it stops holding stops then** (task row 76; after Oracle Agent Memory, whose extractor
// writes a `valid_to` when a line says "for this week" or "as of yesterday"). "staging is frozen until friday" and
// "skip the e2e suite this week" were kept for good — a person's word never expires (`curator.ts expiryFor`) — so
// both rode every brief long after that Friday. A rule's day word was worse: it was read as the rule's condition,
// and "never merge to main until friday" was kept as "never merge to main until on fridays", refused on Fridays
// alone, the opposite of what was typed (`conditions.ts` DAY, proven 2026-10-06).
//
// The end a line names is read here, by code, once, at save time: a closed vocabulary of the ways a person bounds a
// fact in time. "until the release", "for now" or "until it is fixed" name no day, and keep no end. A span is only a
// forward one — "for the next 3 days" — because "the token is valid for 7 days" describes the token, not the fact.
import { localDay } from '../core/time.js';
import { DAYS } from './conditions.js';

/** `at`: the first instant the fact no longer holds. `words`: what said so. `rest`: the line without them. */
export type End = { readonly at: number; readonly words: string; readonly rest: string };

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const MONTH_CHARS = 3;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const COUNTS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** Local midnight `days` after the day `now` falls on: the end of that day. */
const endOfDay = (now: number, days: number): number => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days + 1);
  return d.getTime();
};

/** The end of the coming Sunday — the week's last day, today when it is Sunday. */
const endOfWeek = (now: number): number => endOfDay(now, (WEEK_DAYS - new Date(now).getDay()) % WEEK_DAYS);

const endOfMonth = (now: number): number => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
};

/** The end of the named weekday: the next one, a week on when it is today ("until friday" said on a Friday). */
const endOfWeekday = (now: number, day: number): number => endOfDay(now, (day - new Date(now).getDay() + WEEK_DAYS) % WEEK_DAYS || WEEK_DAYS);

const today = (now: number): number => endOfDay(now, 0);
/** The words that name an end by themselves. "until next week" is until this one is over. */
const WORD_ENDS: Readonly<Record<string, (now: number) => number>> = {
  today,
  tonight: today,
  eod: today,
  day: today,
  tomorrow: (now) => endOfDay(now, 1),
  week: endOfWeek,
  weekend: endOfWeek,
  eow: endOfWeek,
  'next week': endOfWeek,
  month: endOfMonth,
};

/** A word after `until`: one that names an end, or a weekday. */
const endOfWord = (word: string, now: number): number | null => {
  const named = WORD_ENDS[word];
  if (named !== undefined) return named(now);
  const day = DAYS.indexOf(word);
  return day < 0 ? null : endOfWeekday(now, day);
};

/** The end of a calendar day: this year's, or next year's once this year's has gone. A day no calendar has is none. */
const endOfDate = (o: { readonly month: number; readonly day: number; readonly year?: number }, now: number): number | null => {
  const year = o.year ?? new Date(now).getFullYear();
  const d = new Date(year, o.month, o.day);
  if (d.getMonth() !== o.month || d.getDate() !== o.day) return null;
  const end = endOfDay(d.getTime(), 0);
  if (end > now) return end;
  return o.year === undefined ? endOfDate({ ...o, year: year + 1 }, now) : null;
};

const monthOf = (word: string): number => MONTHS.indexOf(word.slice(0, MONTH_CHARS).toLowerCase());

const UNTIL = String.raw`\b(?:until|till|til|through|thru)\s+`;
const WEEKDAY = String.raw`(?:sun|mon|tues|wednes|thurs|fri|satur)day`;
const MONTH = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const ORDINAL = String.raw`(?:st|nd|rd|th)?`;

type Reading = { readonly re: RegExp; readonly at: (m: RegExpExecArray, now: number) => number | null };

/** Every way a line bounds itself, tried in this order; the first that reads a real end wins. */
const READINGS: readonly Reading[] = [
  {
    re: new RegExp(`${UNTIL}(?:the\\s+)?(?:end\\s+of\\s+(?:the\\s+|this\\s+)?)?(today|tonight|tomorrow|eod|eow|day|week|weekend|month|next\\s+week|${WEEKDAY})\\b`, 'iu'),
    at: (m, now) => endOfWord((m[1] ?? '').toLowerCase().replace(/\s+/gu, ' '), now),
  },
  { re: new RegExp(`${UNTIL}(\\d{4})-(\\d{2})-(\\d{2})\\b`, 'u'), at: (m, now) => endOfDate({ year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) }, now) },
  { re: new RegExp(`${UNTIL}(${MONTH})\\s+(\\d{1,2})${ORDINAL}\\b`, 'iu'), at: (m, now) => endOfDate({ month: monthOf(m[1] ?? ''), day: Number(m[2]) }, now) },
  { re: new RegExp(`${UNTIL}(\\d{1,2})${ORDINAL}\\s+(${MONTH})(?![a-z])`, 'iu'), at: (m, now) => endOfDate({ month: monthOf(m[2] ?? ''), day: Number(m[1]) }, now) },
  {
    re: /\bfor\s+the\s+next\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week)s?\b/iu,
    at: (m, now) => {
      const word = (m[1] ?? '').toLowerCase();
      const n = /^\d+$/u.test(word) ? Number(word) : COUNTS.indexOf(word);
      return now + n * DAY_MS * ((m[2] ?? '').toLowerCase() === 'week' ? WEEK_DAYS : 1);
    },
  },
  { re: /\b(?:for\s+the\s+rest\s+of\s+(?:the|this)|this)\s+(week|weekend|month)\b(?!['’])/iu, at: (m, now) => endOfWord((m[1] ?? '').toLowerCase(), now) },
  { re: /\b(?:for\s+today|today\s+only|for\s+tonight|tonight\s+only)\b/iu, at: (_m, now) => today(now) },
];

/** The words a line ends on, taken out of it: what is left reads as it would have without them. */
const without = (text: string, m: RegExpExecArray): string =>
  `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/ ([,.;:!?])/gu, '$1')
    .replace(/[,;:]$/u, '');

/** **The end a line names, if it names one** — read against `now`, the moment it was said. */
export const endSaid = (text: string, now: number): End | null => {
  for (const r of READINGS) {
    const m = r.re.exec(text);
    if (m === null) continue;
    const at = r.at(m, now);
    if (at !== null && at > now) return { at, words: m[0].trim(), rest: without(text, m) };
  }
  return null;
};

/** The last day a fact holds, as the ack says it: `until 9 Oct`. */
export const untilLine = (at: number): string => `until ${localDay(at - 1)}`;
