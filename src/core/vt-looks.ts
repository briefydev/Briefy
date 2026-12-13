// A cell of xterm's buffer read as Briefy's own (`core/cell.ts`), one shared object for each look (rooms P1a, task row
// 15). A screen and its 400 rows of scrollback held 80,000 cells a room where what a program prints is a few hundred
// looks — a glyph in a paint, a blank on a ground — so each look read is made once and handed out again: the rows a
// room keeps hold references, and every terminal on the thread reads the same ones.
//
// The colours keep the words the rest of Briefy reads: '' for the terminal's own, the sixteen a program names (SGR
// 30–37, 90–97) by name, `i<n>` for the 256 (`38;5;n`), and `#rrggbb` for a 24-bit colour. A wide glyph's second cell,
// which xterm gives width 0, is `CONTINUATION`; an empty cell is a space.
//
// The looks are counted and let go past `LOOKS_MAX`, so a program that prints every colour there is cannot grow them
// without end: rows already read keep what they point at, and the next read makes its look again.
import type { IBufferCell } from '@xterm/headless';
import { blank, CONTINUATION, type Cell } from './cell.js';

const BASE_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const BRIGHT_NAMES = ['gray', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright'];
/** The sixteen colours a program names, as a cell holds them, in the palette's own order. */
export const NAMED_COLOURS: readonly string[] = [...BASE_NAMES, ...BRIGHT_NAMES];

/** xterm's colour modes (`getFgColorMode`): the sixteen, the 256, a 24-bit colour. Any other is the terminal's own. */
const MODE_NAMED = 0x1000000;
const MODE_INDEXED = 0x2000000;
const MODE_RGB = 0x3000000;
const HEX = 16;
const RGB_DIGITS = 6;
const WORDS: Readonly<Record<number, (value: number) => string>> = {
  [MODE_NAMED]: (n) => NAMED_COLOURS[n] ?? '',
  [MODE_INDEXED]: (n) => `i${String(n)}`,
  [MODE_RGB]: (n) => `#${n.toString(HEX).padStart(RGB_DIGITS, '0')}`,
};
const colour = (mode: number, value: number): string => WORDS[mode]?.(value) ?? '';

const LOOKS_MAX = 65_536;
let looks = 0;
/** Each paint's cells, by the glyph in it. */
let paints = new Map<string, Map<string, Cell>>();

/** A look made: kept under `key`, and every look let go once there are too many. */
const kept = <T>(at: Map<string, T>, key: string, made: T): T => {
  looks += 1;
  if (looks > LOOKS_MAX) {
    looks = 0;
    paints = new Map();
    return made;
  }
  at.set(key, made);
  return made;
};

/** Everything about a cell but its glyph, as one key. */
const paintOf = (c: IBufferCell): string =>
  [c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(), c.getBgColor(), c.isBold(), c.isDim(), c.isItalic(), c.isUnderline(), c.isInverse(), c.isBlink()].join(' ');

/** A cell xterm holds, shown as `ch`, in the shape of Briefy's cell. */
export const cellOf = (c: IBufferCell, ch: string): Cell => ({
  ch,
  fg: colour(c.getFgColorMode(), c.getFgColor()),
  bg: colour(c.getBgColorMode(), c.getBgColor()),
  bold: c.isBold() !== 0,
  italic: c.isItalic() !== 0,
  dim: c.isDim() !== 0,
  underline: c.isUnderline() !== 0,
  inverse: c.isInverse() !== 0,
  blink: c.isBlink() !== 0,
});

/** The cell xterm loaded, as the one object with its look. */
const lookOf = (c: IBufferCell): Cell => {
  const ch = c.getWidth() === 0 ? CONTINUATION : c.getChars() || ' ';
  const paint = paintOf(c);
  const glyphs = paints.get(paint) ?? kept(paints, paint, new Map<string, Cell>());
  return glyphs.get(ch) ?? kept(glyphs, ch, cellOf(c, ch));
};

const EMPTY = blank('');

/** A row of `cols` cells as Briefy's cells, never ragged: `load` puts xterm's cell at a column into `into`, which is
 *  reused, and a column it has none for is blank. */
export const rowOf = (cols: number, load: (x: number, into: IBufferCell) => IBufferCell | undefined, into: IBufferCell): Cell[] => {
  const out: Cell[] = [];
  for (let x = 0; x < cols; x += 1) {
    const c = load(x, into);
    out.push(c === undefined ? EMPTY : lookOf(c));
  }
  return out;
};
