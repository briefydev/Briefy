// Wrapping a reply's inked runs at a column (task row 81: a word that moved rows as it was written was the stream's
// worst flicker). Measured in the cells a terminal draws, never in code units: `text.length` counted a Chinese
// character as one column where the terminal gives it two, so such a line ran past its pane, and counted a Devanagari
// vowel sign as one where it takes none, so a Hindi line broke early. A line breaks at a blank, never inside a word —
// and between two ideographs, where no blank is written: a run of Chinese is a run of words, so a sentence of it
// moving whole to the next row as it grew was the flicker again.
import { eachCell } from '../../core/width.js';
import { p, type Cell } from '../paint/model.js';

/** A character to lay out: its text, the run it came from, and the cells it takes. */
type Glyph = { readonly ch: string; readonly from: Cell; readonly cols: number };

/** Scripts written without blanks between words: each character is a word a line may break before or after. */
export const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** What stays with the character before it — `。` `，` close a phrase — or with the one after — `「` opens one. */
export const CLOSES = /[。，、；：！？）」』】〉》〕〗〙〛ー…,.;:!?)\]}]/u;
export const OPENS = /[（「『【〈《〔〖〘〚]/u;

/** Whether two characters side by side belong to one unbreakable piece. */
const together = (a: Glyph, b: Glyph): boolean => {
  if (b.cols === 0) return true;
  if (a.ch === ' ' || b.ch === ' ') return a.ch === ' ' && b.ch === ' ';
  if (CLOSES.test(b.ch) || OPENS.test(a.ch)) return true;
  // A CJK closing mark stays behind its ideograph, but cannot pull it forward with a later Latin word.
  if (CLOSES.test(a.ch) && !/\p{ASCII}/u.test(a.ch)) return false;
  return !IDEOGRAPH.test(a.ch) && !IDEOGRAPH.test(b.ch);
};

/** The runs as pieces a line is made of: words, blanks, and each ideograph on its own. */
const piecesOf = (runs: readonly Cell[]): readonly Glyph[][] => {
  const pieces: Glyph[][] = [];
  for (const r of runs) {
    eachCell(r.text, (ch, cols, joined) => {
      const g = { ch, from: r, cols: joined ? 0 : cols };
      const last = pieces.at(-1);
      const prev = last?.at(-1);
      if (last !== undefined && prev !== undefined && together(prev, g)) last.push(g);
      else pieces.push([g]);
    });
  }
  return pieces;
};

/** Two characters share a cell when they came from cells that look the same: one ink, one paint — and one moving part,
 *  or none (`paint/moving.ts`): a clock's characters are one cell again, two swept letters never are. */
const alike = (a: Cell, b: Cell): boolean => a.ink === b.ink && a.paint === b.paint && a.surface === b.surface && a.live === b.live;

/** A line's characters as cells, a run of alike ones one cell, the blanks at its end gone. */
const cellsOf = (line: readonly Glyph[]): Cell[] => {
  let end = line.length;
  while (end > 0 && line[end - 1]?.ch === ' ') end -= 1;
  return line.slice(0, end).reduce<Cell[]>((acc, g) => {
    const last = acc.at(-1);
    if (last !== undefined && alike(last, g.from)) return [...acc.slice(0, -1), { ...last, text: last.text + g.ch }];
    return [...acc, { ...(g.from.text === '' ? p('') : g.from), text: g.ch }];
  }, []);
};

/** Lines being laid: the one being filled, its width, and the ones already full. */
type Laying = { readonly out: Cell[][]; line: Glyph[]; width: number };

const flush = (l: Laying): void => {
  l.out.push(cellsOf(l.line));
  l.line = [];
  l.width = 0;
};

const put = (l: Laying, g: Glyph): void => {
  l.line.push(g);
  l.width += g.cols;
};

/** Blanks go after a word, never at a line's start. */
const blanks = (l: Laying, piece: readonly Glyph[]): void => {
  if (l.line.length > 0) for (const g of piece) put(l, g);
};

/** One piece onto the lines: a blank never opens a line, a word that does not fit opens the next one, and a word
 *  longer than a line is broken where it reaches the edge. */
const lay = (l: Laying, piece: readonly Glyph[], cols: number): void => {
  if (piece[0]?.ch === ' ') {
    blanks(l, piece);
    return;
  }
  if (l.line.length > 0 && l.width + piece.reduce((n, g) => n + g.cols, 0) > cols) flush(l);
  for (const g of piece) {
    if (l.line.length > 0 && g.cols > 0 && l.width + g.cols > cols) flush(l);
    put(l, g);
  }
};

/** Wrap inked runs at a column, breaking at a blank or between ideographs and never inside a word. The runs' own
 *  spacing is kept exactly as it came — a wrapper that rejoins words with spaces invents one wherever a run starts with
 *  punctuation, which is how `#11.` becomes `#11 .` on screen. Each character remembers the run it came from, so a
 *  run's own paint — a bold word inside prose — survives the wrap as its ink does. */
export const wrapRuns = (runs: readonly Cell[], cols: number): readonly (readonly Cell[])[] => {
  const l: Laying = { out: [], line: [], width: 0 };
  for (const piece of piecesOf(runs)) lay(l, piece, cols);
  if (l.line.length > 0) flush(l);
  return l.out.length === 0 ? [[]] : l.out;
};
