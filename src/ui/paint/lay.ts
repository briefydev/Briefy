// Columns, the one thing a monospace screen has that a document does not (§4a "numbers in columns"). A row is
// built left to right and every number lands at a stated column, so rows compare by eye without being read.
//
// The builder is mutable inside one call and frozen on the way out: a screen module reads as the row it draws.
import { graphemes } from '../../core/width.js';
import { c, row, widthOf, type Cell, type Ink, type Row, type Surface } from './model.js';

export type Builder = {
  /** Every cell of a run, in order — a wrapped line put back on a row. */
  readonly putAll: (cells: readonly Cell[]) => Builder;
  /** One whole cell, ground and paint and all: what a run keeps that an ink and a string cannot say. */
  readonly cell: (cell: Cell) => Builder;
  /** Append text in an ink. */
  readonly put: (ink: Ink, text: string) => Builder;
  /** Append plain spaces. */
  readonly pad: (n: number) => Builder;
  /** Pad with spaces until the row is `col` wide; never goes backwards, and always leaves one space. */
  readonly at: (col: number) => Builder;
  /** Pad so that `text` ends exactly at `col` — the right-aligned column every numeral shares. */
  readonly endAt: (col: number, ink: Ink, text: string) => Builder;
  readonly width: () => number;
  readonly row: () => Row;
};

const SPACE = ' ';

export const build = (surface: Surface): Builder => {
  const cells: Cell[] = [];
  let at = 0;
  const self: Builder = {
    putAll: (run) => {
      for (const cell of run) self.cell(cell);
      return self;
    },
    cell: (cell) => {
      cells.push(cell);
      at += widthOf(cell.text);
      return self;
    },
    put: (ink, text) => {
      cells.push(c(ink, text));
      at += widthOf(text);
      return self;
    },
    pad: (n) => (n <= 0 ? self : self.put('plain', SPACE.repeat(n))),
    at: (col) => self.pad(Math.max(1, col - at)),
    endAt: (col, ink, text) => self.pad(Math.max(1, col - at - widthOf(text))).put(ink, text),
    width: () => at,
    row: () => row(surface, cells),
  };
  return self;
};

/** A pane this wide shows everything (design 286, slice 5). */
const WIDE = 100;
/** Below this a pane is narrow: one fact a row, no clock, the glyphs kept. Between the two it is medium — counts
 *  short (`+94 −3`) and a path's folders gone (`…/limiter.ts`), the file always named. */
const MEDIUM = 60;
export const bandOf = (cols: number): 'wide' | 'medium' | 'narrow' => (cols >= WIDE ? 'wide' : cols >= MEDIUM ? 'medium' : 'narrow');

/** Right-pad to a width, for a column of names. */
export const padEnd = (text: string, n: number): string => text + SPACE.repeat(Math.max(0, n - widthOf(text)));

/** The widest of a set of strings — what every column in a block is measured against. */
export const widest = (texts: readonly string[]): number => texts.reduce((n, t) => Math.max(n, widthOf(t)), 0);

/** The last `cells` of `text`, never splitting a grapheme — the tail of a draft the cursor sits at. */
export const tailCells = (text: string, cells: number): string => {
  const chars = graphemes(text);
  let used = 0;
  let from = chars.length;
  while (from > 0) {
    const w = widthOf(chars[from - 1] ?? '');
    if (used + w > cells) break;
    used += w;
    from -= 1;
  }
  return chars.slice(from).join('');
};

/** The whole words of `text` that fit in `cols`, or '' when not even the first one does. Cut by *cells*, not by
 *  code units: the width test is in cells, so slicing by index cut a row of wide glyphs to something still wider
 *  than `cols` — the two halves of one function disagreeing (R20 review). */
const atWord = (text: string, cols: number): string => {
  const cut = takeCells(text, cols);
  const space = cut.lastIndexOf(SPACE);
  return space > 0 ? cut.slice(0, space) : '';
};

/** Cut at a word boundary, never mid-token, and say so with an ellipsis (the spec's negative space) — once: a cut that
 *  lands right after a title's own mark (`work-title.ts label`) drew `client……`. */
export const clipWords = (text: string, cols: number): string => {
  if (widthOf(text) <= cols) return text;
  const room = cols - 1;
  return `${(atWord(text, room) || takeCells(text, room)).trimEnd().replace(/…$/u, '')}…`;
};

/** `clipWords`, or nothing where not even the first word fits: `ct…` names no key. */
export const clipWhole = (text: string, cols: number): string => {
  const [first = ''] = text.split(SPACE, 1);
  return widthOf(text) > cols && widthOf(first) >= cols ? '' : clipWords(text, cols);
};

/** **Cut at the last whole clause that fits** — one ends at ` — `, ` · `, `; ` or `: `, outside brackets — and by
 *  `clipWords` only where the first does not: the `/` menu's helps cut at any word ended every row in `…` (developer
 *  drive, 2026-12-10), and a cut inside brackets left `(the default` open. */
export const clipClauses = (text: string, cols: number): string => {
  if (widthOf(text) <= cols) return text;
  let said = '', fit = '';
  for (const part of text.split(/(?= — | · |; |: )/u)) {
    said = `${said}${part}`;
    if (widthOf(said) > cols) break;
    if (said.split('(').length === said.split(')').length) fit = said;
  }
  return fit === '' ? clipWords(text, cols) : fit;
};

/** Cut in the **middle**, never the tail (the addendum A4): a path keeps its first folder and its basename, a
 *  command its verb and its last argument — `src/deeply/…/component.tsx`, never `src/deeply/deeply/deepl…`. The
 *  tail gets the larger half, because the end of a path is the part a reader recognises. */
/** The two ends a middle cut keeps. */
const ENDS = 2;
export const clipMiddle = (text: string, cols: number): string => {
  if (widthOf(text) <= cols) return text;
  const room = Math.max(0, cols - 1);
  const head = Math.floor(room / ENDS);
  return `${takeCells(text, head)}…${tailCells(text, room - head)}`;
};

/** Cut at the **front**, and say so with an ellipsis: the mirror of `clipWords`, for a line whose end is the
 *  part that says why — `…/briefy-dry-run.txt: Operation not permitted` (task row 62, 2026-10-04). A word the
 *  cut lands in gives way whole, unless it is a path: that keeps its parts from the next `/`, so the file is
 *  still named. */
export const clipStart = (text: string, cols: number): string => {
  if (widthOf(text) <= cols) return text;
  const tail = tailCells(text, Math.max(0, cols - 1));
  if (text.slice(0, text.length - tail.length).endsWith(SPACE)) return `…${tail}`;
  const space = tail.indexOf(SPACE);
  const slash = (space < 0 ? tail : tail.slice(0, space)).indexOf('/');
  const from = slash >= 0 ? slash : space + 1;
  return `…${tail.slice(from).trimStart()}`;
};

/** What a sentence puts after a path that is no part of it: `…/briefy-dry-run.txt:`, `(src/a.ts),`. */
const AFTER = ':;,.)]\'"';

/** A word less the punctuation after it: the path, where the word is one. */
const bare = (word: string): string => {
  let end = word.length;
  while (end > 0 && AFTER.includes(word.charAt(end - 1))) end -= 1;
  return word.slice(0, end);
};

/** An absolute path splits to `''` before its first folder: that folder is the one kept, so two parts. */
const ROOTED = 2;

/** The fewest parts a path has before it is a long one: a folder, a folder in it, and a file. `src/server.ts` and
 *  `/bin/sh` are names a reader takes in whole, and stay whole (E66's `read src/server.ts`). */
const LONG_PATH = 3;

/** A path with its middle gone: its first part and its file — `/Users/…/briefy-dry-run.txt`, `src/…/c.ts` — and,
 *  cut again, its file alone, `…/briefy-dry-run.txt`: the file is the part a reader recognises. A short path is
 *  itself. */
const elided = (path: string): string => {
  const parts = path.split('/');
  const file = parts.at(-1) ?? '';
  if (parts.filter((part) => part !== '').length < LONG_PATH) return path;
  const once = `${parts.slice(0, parts[0] === '' ? ROOTED : 1).join('/')}/…/${file}`;
  return widthOf(once) < widthOf(path) ? once : `…/${file}`;
};

/** The longest path among the words of `text` a middle cut makes shorter, cut — or null where there is none. A
 *  link keeps its whole self: its host is the part a reader checks. Word by word rather than one pattern over the
 *  line, because a pattern that finds paths anywhere in a line is one a long line makes slow (regexp lint). */
const lessPath = (text: string): string | null => {
  const words = text.split(SPACE);
  const cuts = words
    .map((word, at) => ({ at, path: bare(word), tail: word.slice(bare(word).length) }))
    .filter((w) => w.path.includes('/') && !w.path.includes('://') && widthOf(elided(w.path)) < widthOf(w.path));
  const longest = cuts.sort((a, b) => widthOf(b.path) - widthOf(a.path))[0];
  return longest === undefined ? null : words.map((word, at) => (at === longest.at ? `${elided(longest.path)}${longest.tail}` : word)).join(SPACE);
};

/** Long paths cut in their **middle**, the longest first, until `text` fits in `cols` or none is left to cut: a
 *  home folder is the part of `/Users/you/.bsc/home/briefy-dry-run.txt` nobody needs to read (task row 62). */
export const shortPaths = (text: string, cols: number): string => {
  let out = text;
  while (widthOf(out) > cols) {
    const next = lessPath(out);
    if (next === null) return out;
    out = next;
  }
  return out;
};

/** One line cut to `cols` the way a result row is cut (task row 62): untouched where it fits; its long paths
 *  shortened in their middle first; then a failure keeps its **end**, because an error says why last, and
 *  anything else keeps its start. */
export const clipLine = (text: string, cols: number, o: { readonly failed: boolean }): string => {
  const short = shortPaths(text, cols);
  if (widthOf(short) <= cols) return short;
  return o.failed ? clipStart(short, cols) : clipWords(short, cols);
};

/** As much of `text` as fits in `cells`, never splitting a grapheme: a vowel sign stays with its consonant, a
 *  family with its children. */
export const takeCells = (text: string, cells: number): string => {
  let used = 0;
  let out = '';
  for (const char of graphemes(text)) {
    const w = widthOf(char);
    if (used + w > cells) break;
    used += w;
    out += char;
  }
  return out;
};

/** How many columns a run of cells takes. Four modules had counted this for themselves; one of them is enough. */
export const cellsWide = (cells: readonly Cell[]): number => cells.reduce((n, cell) => n + widthOf(cell.text), 0);

/** The cells of a row over the columns `[from, to)`, splitting no character — a card measured against the rail,
 *  a tab strip scrolled sideways. */
export const between = (cells: readonly Cell[], from: number, to: number): readonly Cell[] => {
  const out: Cell[] = [];
  let at = 0;
  for (const cell of cells) {
    const wide = widthOf(cell.text);
    const start = Math.max(from, at);
    const end = Math.min(to, at + wide);
    if (end > start) out.push({ ...cell, text: tailCells(takeCells(cell.text, end - at), end - start) });
    at += wide;
    if (at >= to) break;
  }
  return out;
};
