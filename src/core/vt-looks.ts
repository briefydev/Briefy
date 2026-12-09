// One cell object for each look (rooms P1a, task row 15). A cell is read and never changed once it is made, and a
// room's screen with its 400 rows of scrollback held 80,000 of them — 8 MB a room at 160×50, on either runtime —
// where what a program prints is a few hundred looks: a glyph in a paint, a blank on a ground. So the interpreter
// hands out one object for each look, and a screen holds references to them: a full room is then about a tenth of
// that, and the terminals' shared thread reads the same pens for every room.
//
// The looks are counted and let go past `LOOKS_MAX`, so a program that prints every colour there is cannot grow
// them without end: cells already on a screen keep what they point at, and the next print makes its look again.
import { blank, type Cell } from './cell.js';

const LOOKS_MAX = 65_536;
let looks = 0;
/** Each paint as one pen, by what it paints. */
let pens = new Map<string, Cell>();
/** Each pen's cells, by the glyph printed in it. */
let glyphs = new WeakMap<Cell, Map<string, Cell>>();
/** A blank on each ground. */
let blanks = new Map<string, Cell>();
/** The pen printed in last, and its cells: a pen changes only on SGR, so most prints ask for the same one. */
let lastPen: Cell | null = null;
let lastGlyphs = new Map<string, Cell>();

/** A look made: kept under `key`, and every look let go once there are too many. */
const kept = (at: Map<string, Cell>, key: string, made: Cell): Cell => {
  looks += 1;
  if (looks > LOOKS_MAX) {
    looks = 0;
    pens = new Map();
    glyphs = new WeakMap();
    blanks = new Map();
    lastPen = null;
    return made;
  }
  at.set(key, made);
  return made;
};

/** What a pen paints, as one key: its colours, its six attributes, its link. */
const paintOf = (pen: Cell): string => [pen.fg, pen.bg, pen.bold, pen.dim, pen.italic, pen.underline, pen.inverse, pen.blink, pen.link ?? ''].join('\u0000');

/** The pen as the one object with its paint, so every glyph printed in that paint is found in one place. */
export const penOf = (pen: Cell): Cell => {
  const paint = paintOf(pen);
  return pens.get(paint) ?? kept(pens, paint, pen);
};

const glyphsOf = (pen: Cell): Map<string, Cell> => {
  const had = glyphs.get(pen);
  if (had !== undefined) return had;
  const made = new Map<string, Cell>();
  glyphs.set(pen, made);
  return made;
};

/** The pen's cell for `ch`: made once, the same object every time after. */
export const cellOf = (pen: Cell, ch: string): Cell => {
  if (pen !== lastPen) {
    lastGlyphs = glyphsOf(pen);
    lastPen = pen;
  }
  return lastGlyphs.get(ch) ?? kept(lastGlyphs, ch, { ...pen, ch });
};

/** A blank on `bg`: one object for each ground. */
export const blankOn = (bg: string): Cell => blanks.get(bg) ?? kept(blanks, bg, blank(bg));
