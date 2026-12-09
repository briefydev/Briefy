// The differ and the emitter (UITodo WP-B2): two grids in, the fewest bytes that turn the first into the second
// out. Every cell that changed is written, no cell that did not; SGR is set only when the paint changes along a
// run; the cursor moves only when the next write is not where it already is. Wrapped in synchronized output
// (`CSI ?2026 h/l`) where the terminal reports it, so a frame lands whole — no flicker by construction, because
// the terminal never draws a half-written one.
//
// A full paint is the same algorithm with every cell "changed": there is one path, not a fast one and a slow one.
import { CONTINUATION, cellAt, sameCell, samePaint, type Cell, type Grid } from './grid.js';
import { cellsIn, disputedWidth } from '../core/width.js';
import type { Depth } from '../ui/caps.js';

const CSI = '\u001b[';
const OSC = '\u001b]';
const ST = '\u001b\\';
export const SYNC_ON = `${CSI}?2026h`;
export const SYNC_OFF = `${CSI}?2026l`;
const CURSOR_HIDE = `${CSI}?25l`;
export const CURSOR_SHOW = `${CSI}?25h`;
const RESET = `${CSI}0m`;
const CLEAR = `${CSI}2J`;

type Cursor = { readonly row: number; readonly col: number } | null;

/** The sixteen names every terminal agrees on, as the SGR code that names them (background adds ten). */
const NAMED: Readonly<Record<string, number>> = { black: 30, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, white: 37, gray: 90, grey: 90, blackBright: 90, redBright: 91, greenBright: 92, yellowBright: 93, blueBright: 94, magentaBright: 95, cyanBright: 96, whiteBright: 97 };
/** The attributes, in the order they are written, and the SGR code for each. */
const ATTRIBUTES: readonly (readonly ['bold' | 'dim' | 'italic' | 'underline' | 'inverse' | 'blink', string])[] = [['bold', '1'], ['dim', '2'], ['italic', '3'], ['underline', '4'], ['blink', '5'], ['inverse', '7']];
const BG_OFFSET = 10;
const FG_EXTENDED = 38;
const HEX = 16;
const HEX_PAIRS = /../gu;
/** xterm's 6×6×6 colour cube and 24-step grey ramp, as the 256-colour tier is defined: data, written as text. */
const CUBE_STEPS = '0 95 135 175 215 255'.split(' ').map(Number);
const CUBE_BASE = 16;
const CUBE_SIDE = 6;
const GREY_BASE = 232;
const GREY_STEPS = 24;
const GREY_FIRST = 8;
const GREY_STEP = 10;
const MAX_CHANNEL = 255;
const WIDE = 2;

const rgbOf = (hex: string): readonly [number, number, number] => {
  const [r = 0, g = 0, b = 0] = (hex.slice(1).match(HEX_PAIRS) ?? []).map((pair) => parseInt(pair, HEX));
  return [r, g, b];
};

const nearestStep = (v: number): number => CUBE_STEPS.reduce((best, step, i) => (Math.abs(step - v) < Math.abs((CUBE_STEPS[best] ?? 0) - v) ? i : best), 0);

/** The xterm-256 index nearest a colour: a grey goes to the grey ramp, anything else to the cube. */
export const to256 = (hex: string): number => {
  const [r, g, b] = rgbOf(hex);
  if (r === g && g === b) {
    if (r < GREY_FIRST) return CUBE_BASE;
    if (r > MAX_CHANNEL - GREY_FIRST) return CUBE_BASE + CUBE_SIDE * CUBE_SIDE * CUBE_SIDE - 1;
    return GREY_BASE + Math.min(GREY_STEPS - 1, Math.round((r - GREY_FIRST) / GREY_STEP));
  }
  return CUBE_BASE + CUBE_SIDE * CUBE_SIDE * nearestStep(r) + CUBE_SIDE * nearestStep(g) + nearestStep(b);
};

/** The colour an xterm-256 index from 16 up stands for — the cube, or the grey ramp: `to256` the other way. */
export const hexOf256 = (n: number): string => {
  const pair = (v: number): string => v.toString(HEX).padStart(WIDE, '0');
  if (n >= GREY_BASE) {
    const v = pair(GREY_FIRST + (n - GREY_BASE) * GREY_STEP);
    return `#${v}${v}${v}`;
  }
  const i = Math.max(0, n - CUBE_BASE);
  const side = (k: number): string => pair(CUBE_STEPS[Math.floor(i / k) % CUBE_SIDE] ?? 0);
  return `#${side(CUBE_SIDE * CUBE_SIDE)}${side(CUBE_SIDE)}${side(1)}`;
};

const colourParams = (colour: string, o: { readonly bg: boolean; readonly depth: Depth }): string => {
  if (colour === '') return '';
  const base = o.bg ? BG_OFFSET : 0;
  if (colour.startsWith('#')) {
    if (o.depth === '256') return `${String(FG_EXTENDED + base)};5;${String(to256(colour))}`;
    const [r, g, b] = rgbOf(colour);
    return `${String(FG_EXTENDED + base)};2;${String(r)};${String(g)};${String(b)}`;
  }
  const named = NAMED[colour];
  return named === undefined ? '' : String(named + base);
};

/** The whole pen in one SGR: a reset, then every attribute the cell wears. One sequence per paint change is
 *  fewer bytes than diffing attributes, because a change usually changes several. */
export const sgrOf = (cell: Cell, depth: Depth): string => {
  const attrs = ATTRIBUTES.filter(([name]) => cell[name]).map(([, code]) => code);
  const parts = ['0', ...attrs, colourParams(cell.fg, { bg: false, depth }), colourParams(cell.bg, { bg: true, depth })].filter((p) => p !== '');
  return `${CSI}${parts.join(';')}m`;
};

const cup = (row: number, col: number): string => `${CSI}${String(row + 1)};${String(col + 1)}H`;

/** Where the terminal's cursor is and what its pen holds, as far as the bytes so far have set them. */
type Pen = { at: Cursor; paint: Cell | null };

type RowInput = { readonly prev: Grid | null; readonly next: Grid; readonly row: number; readonly depth: Depth; readonly links: boolean };

/** The pen set to the cell's paint, when it differs — and the hyperlink opened or closed (T18 row 7) where the
 *  link changed, on a terminal that takes OSC 8; elsewhere the link is never written. */
const painted = (cell: Cell, o: { readonly depth: Depth; readonly links: boolean }, pen: Pen, out: string[]): void => {
  if (pen.paint !== null && samePaint(pen.paint, cell)) return;
  out.push(sgrOf(cell, o.depth));
  if (o.links && pen.paint?.link !== cell.link) out.push(`${OSC}8;;${cell.link ?? ''}${ST}`);
  pen.paint = cell;
};

/** One cell written: moved to if the cursor is elsewhere, repainted if the pen differs. Returns the next column.
 *
 *  **Where the glyph's width is the terminal's to decide, the cursor is forgotten** (§25, P6). A run is written
 *  without a cursor move between its cells, which is only right while the terminal advances by exactly what we
 *  counted. A symbol with an emoji form may advance by two where this model says one, and then every cell after
 *  it in the run lands one column right of where the frame put it — and every cell the differ *skipped*, being
 *  already correct in the model, is left showing the row before it. That is how the dial cycling to `manual`
 *  left `⏸ manual (shif++tab to cycle)` on the status line, correct again only after `^L` or a resize, both of
 *  which redraw from nothing. Forgetting the cursor costs one cursor move after such a glyph and bounds the
 *  disagreement to the cells the glyph itself covers. */
const emitCell = (o: RowInput, col: number, pen: Pen, out: string[]): number => {
  const cell = cellAt(o.next, o.row, col);
  if (!(pen.at?.row === o.row && pen.at.col === col)) out.push(cup(o.row, col));
  painted(cell, { depth: o.depth, links: o.links }, pen, out);
  out.push(cell.ch);
  const next = col + (cellsIn(cell.ch) === WIDE ? WIDE : 1);
  pen.at = disputedWidth(cell.ch) ? null : { row: o.row, col: next };
  return next;
};

/** A cell the terminal already shows. */
const unchanged = (o: RowInput, cell: Cell, col: number): boolean => o.prev !== null && sameCell(cellAt(o.prev, o.row, col), cell);

/** Every changed run on one row: moved to, painted, written; the pen carries across rows.
 *
 *  **The column after a glyph whose width the terminal decides is always rewritten** (§25). A terminal that drew
 *  such a glyph in two cells has put its own second half in that column, so "the terminal already shows this"
 *  is false there however sure the model is — and the model *was* sure, because the cell either side of the
 *  dial's mark is a space in every state of the row. That is the cell the owner saw keep the row before it.
 *  The second half of a glyph **this** model calls wide is never written: the first half drew it. */
const emitRow = (o: RowInput, pen: Pen, out: string[]): void => {
  let col = 0;
  let covered = false;
  while (col < o.next.cols) {
    const cell = cellAt(o.next, o.row, col);
    if (cell.ch === CONTINUATION || (!covered && unchanged(o, cell, col))) {
      col += 1;
      covered = false;
      continue;
    }
    covered = disputedWidth(cell.ch);
    col = emitCell(o, col, pen, out);
  }
};

export type EmitInput = {
  /** What the terminal shows now; null means nothing known (first paint, a resize, back from a hand-over). */
  readonly prev: Grid | null;
  readonly next: Grid;
  /** Where to leave the cursor, shown; null hides it. */
  readonly cursor: Cursor;
  /** Where the last frame left one, or null. A caret going from shown to absent is a change even when no cell
   *  moved, and without it the hide was never written: Esc detached, the picture stayed as it was, and the
   *  terminal kept a cursor parked inside the pane while you typed in the composer.
   *
   *  It is the *place*, not a flag, because the composer always has a caret now (§4.5): a frame where nothing
   *  changed would otherwise re-place and re-show a cursor that had not moved, on every tick. */
  readonly was: Cursor;
  /** The terminal reported synchronized output: the frame is bracketed so it lands whole. */
  readonly sync: boolean;
  readonly depth: Depth;
  /** The terminal takes OSC 8 hyperlinks (`caps.links`, T18 row 7): a linked run is wrapped in one. */
  readonly links?: boolean;
};

/** Nothing known, or a different size: every cell is written. */
const isFull = (i: EmitInput): boolean => i.prev?.cols !== i.next.cols || i.prev.rows !== i.next.rows;

/** Whether the caret is exactly where the last frame left it. */
const stillThere = (a: Cursor, b: Cursor): boolean => (a === null || b === null ? a === b : a.row === b.row && a.col === b.col);

/** Where the cursor is parked at the end of the frame, as bytes: nothing when there is none to show, and
 *  nothing when it has not moved and no cell was written (drawing moves it, so a drawn frame always re-parks). */
const parked = (i: EmitInput, drawn: string): string =>
  i.cursor === null || (drawn === '' && stillThere(i.cursor, i.was)) ? '' : `${cup(i.cursor.row, i.cursor.col)}${CURSOR_SHOW}`;

/** The frame's bytes wrapped: the cursor hidden while drawing, the pen reset after, the cursor parked.
 *
 *  A frame that draws cells has to re-place the cursor whatever it was, because drawing moved it. A frame that
 *  draws nothing writes the cursor only when it actually moved — otherwise every idle tick would write six
 *  bytes to put a caret exactly where it already is. */
const wrapped = (i: EmitInput, drawn: string): string => {
  const place = parked(i, drawn);
  // A frame that draws anything hides the cursor first anyway; a frame that draws nothing has to say it.
  const hide = i.cursor === null && i.was !== null ? CURSOR_HIDE : '';
  if (drawn === '' && place === '' && hide === '') return '';
  const body = drawn === '' ? `${hide}${place}` : `${CURSOR_HIDE}${drawn}${RESET}${place}`;
  return i.sync ? `${SYNC_ON}${body}${SYNC_OFF}` : body;
};

/** The bytes that turn `prev` into `next`. A frame with nothing changed and the cursor where it was is ''. */
export const emit = (i: EmitInput): string => {
  const out: string[] = [];
  const full = isFull(i);
  const pen: Pen = { at: null, paint: null };
  if (full) out.push(RESET, CLEAR);
  for (let row = 0; row < i.next.rows; row += 1) emitRow({ prev: full ? null : i.prev, next: i.next, row, depth: i.depth, links: i.links === true }, pen, out);
  return wrapped(i, out.join(''));
};
