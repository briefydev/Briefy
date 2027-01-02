// A text or a list longer than its reader's budget. Nothing is cut without the reader being told: the part that fits
// comes with how much was left out and how to get it (`fitted`, `pageOf`, `firstOf`), or, for a reader who cannot ask,
// every part comes in turn (`partsOf`). A cut falls on a line end where one is near and never inside a grapheme, so
// no emoji, accent or surrogate pair is halved.

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const HIGH_FROM = 0xd800;
const LOW_FROM = 0xdc00;
const LOW_TO = 0xdfff;
/** The most code units one code point takes. */
const PAIR = 2;
/** A line end this far into the budget is preferred to the budget's own end. */
const LINE_SHARE = 0.5;

const between = (code: number, from: number, to: number): boolean => code >= from && code <= to;
const splitsPair = (text: string, at: number): boolean => between(text.charCodeAt(at), LOW_FROM, LOW_TO) && between(text.charCodeAt(at - 1), HIGH_FROM, LOW_FROM - 1);

/** Where the part of `text` that starts at `from` and holds at most `max` characters ends: the text's end, else just
 *  past the last line end in the budget's second half, else the last grapheme boundary in the budget. A single grapheme
 *  longer than the whole budget is cut between code points, so a read always moves on. */
export const cutAt = (text: string, max: number, from = 0): number => {
  const end = from + Math.max(1, max);
  if (end >= text.length) return text.length;
  const line = text.lastIndexOf('\n', end - 1) + 1;
  if (line - from > max * LINE_SHARE) return line;
  // A line start is always a boundary, so only the line the cut falls in is segmented.
  const start = Math.max(from, line);
  const at = start + (graphemes.segment(text.slice(start, end + PAIR)).containing(end - start)?.index ?? end - start);
  if (at > from) return at;
  return splitsPair(text, end) ? (end - 1 > from ? end - 1 : end + 1) : end;
};

/** What opens a text kept from its end, where its start was cut: the same every time, so two runs of one output still
 *  compare equal (`red-since.ts failureKey`). */
export const CUT_BEFORE = '…';

/** One part of a text: `left` characters follow it, starting at `next`. */
export type Fit = { readonly text: string; readonly left: number; readonly next?: number };

/** The part of `text` from `from` that fits `max` characters. */
export const fit = (text: string, max: number, from = 0): Fit => {
  const to = cutAt(text, max, from);
  return to >= text.length ? { text: text.slice(from), left: 0 } : { text: text.slice(from, to), left: text.length - to, next: to };
};

/** What every cut says, in the text itself: how much is shown of how much, and how the rest is had. */
export const shownOf = (o: { readonly shown: number; readonly total: number; readonly unit: string; readonly more: string }): string =>
  `[${String(o.shown)} of ${String(o.total)} ${o.unit} shown; ${o.more}]`;

/** `text` whole where it fits `max`, else the part that fits and, on a line of its own, the mark: `more` says how the
 *  reader gets the rest (a tool call, a command, where the whole text is), given the character it starts at. The mark
 *  is inside the budget, wherever the budget holds a mark at all. */
export const fitted = (text: string, max: number, more: (next: number) => string): string => {
  if (text.length <= max) return text;
  const mark = (shown: number): string => shownOf({ shown, total: text.length, unit: 'characters', more: more(shown) });
  // The longest mark is the one that shows the most, so its room is what is taken off the budget.
  const part = fit(text, max - mark(max).length - 1);
  return `${part.text.trimEnd()}\n${mark(part.next ?? text.length)}`;
};

/** `text` whole where it fits `max`, else the part that fits and the mark on the same line: for a reader that keeps one line,
 *  such as a task's ending. `more` says where the whole text is. */
export const lineFitted = (text: string, max: number, more: string): string => {
  const part = fit(text, max);
  return part.left === 0 ? text : `${part.text.trimEnd()}… ${shownOf({ shown: part.next ?? text.length, total: text.length, unit: 'characters', more })}`;
};

/** `text` in parts of at most `max` characters, nothing left out: joined, they are the text. For a reader who cannot
 *  ask for more, and a door with a hard limit. */
export const partsOf = (text: string, max: number): readonly string[] => {
  const parts: string[] = [];
  for (let part = fit(text, max); ; part = fit(text, max, part.next)) {
    parts.push(part.text);
    if (part.next === undefined) return parts;
  }
};

/** One page of a list: `total` in all, and `next`, the `from` of the following page, absent on the last. */
export type Page<T> = { readonly items: readonly T[]; readonly total: number; readonly next?: number };
export const pageOf = <T>(all: readonly T[], from: number, size: number): Page<T> =>
  ({ items: all.slice(from, from + size), total: all.length, ...(from + size < all.length ? { next: from + size } : {}) });

/** The first `size` of some lines for a reader who cannot page, with a last line saying how many of how many they are
 *  and where the rest is. */
export const firstOf = (lines: readonly string[], size: number, o: { readonly unit: string; readonly more: string }): readonly string[] =>
  lines.length <= size ? lines : [...lines.slice(0, size), shownOf({ shown: size, total: lines.length, unit: o.unit, more: o.more })];

/** Items packed in order into groups of at most `max` characters, nothing left out: one larger than `max` is a group
 *  of its own. For a reader who takes one group a call. */
export const packed = <T>(items: readonly T[], max: number, size: (item: T) => number): readonly (readonly T[])[] => {
  const out: T[][] = [];
  let held = 0;
  for (const item of items) {
    if (out.length === 0 || held + size(item) > max) {
      out.push([]);
      held = 0;
    }
    out.at(-1)?.push(item);
    held += size(item);
  }
  return out;
};
