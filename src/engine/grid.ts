// The grid (UITodo WP-B1): a planned frame composed into cells, one per terminal column, every cell knowing its
// glyph and its paint. This is the engine's own picture of the screen — the thing a differ compares and an
// emitter writes — and it takes `planFrame`'s output unchanged: the planner still decides everything; the grid
// only resolves rows into columns. The cell itself lives in `core/cell.ts` (M17 17.2), because the terminal
// interpreter reads a worker's screen into the same shape.
//
// Two rules that a row-of-spans model cannot hold and a grid can:
//  · every cell has a ground. A row's `bg` fills the row to the terminal's edge, and a row the plan does not
//    reach at all is blank on the room's ground, so a frame never shows the terminal's own colour through it.
//  · a wide glyph is two cells: the first draws it, the second is a continuation the emitter skips. A grid
//    measured in cells is what keeps every column after a CJK character or an emoji where the planner put it.
import type { Line, Span } from '../ui/markdown.js';
import { blank, CONTINUATION, type Cell, type Grid, type Size } from '../core/cell.js';
import { cellsIn, isControl, plainAscii } from '../core/width.js';
import type { Painted } from '../ui/screens/frame.js';

export { cellAt, CONTINUATION, renderGrid, sameCell, samePaint, type Cell, type Grid, type Size } from '../core/cell.js';

/** A full block covers the cell, including font line spacing. Effects that can change its visible ink after
 *  layout keep their own paint. Default colours and bold palette colours are resolved by the host. */
const solidInk = (cell: Cell, live: Span['live']): string => {
  if (cell.ch !== '█' || cell.dim || cell.blink || live !== undefined) return '';
  const ink = cell.inverse ? cell.bg : cell.fg;
  return cell.bold && !ink.startsWith('#') ? '' : ink;
};

/** `at`: which of its span's `of` glyphs this cell draws, for a span that moves (`ui/paint/moving.ts`). */
/** Built field by field, never spread: a cell of every column of every row, on every frame (a spread was a sixth of a
 *  keystroke's cost, 2026-10-23). The optional two are set only where they say something, as before. */
const cellOf = (s: Span, ch: string, bg: string, at?: { readonly g: number; readonly n: number }): Cell => {
  const cell: { -readonly [K in keyof Cell]: Cell[K] } = { ch, fg: s.color ?? '', bg: s.bg ?? bg, bold: s.bold === true, italic: s.italic === true, dim: s.dim === true, underline: s.underline === true, inverse: s.inverse === true, blink: s.blink === true };
  // Keep the glyph for copying, but fill behind solid blocks too. Partial blocks need their empty pixels.
  const ink = solidInk(cell, s.live);
  if (ink !== '') {
    cell.fg = ink;
    cell.bg = ink;
  }
  if (s.link !== undefined) cell.link = s.link;
  if (s.live !== undefined && at !== undefined) cell.live = { moving: s.live, g: at.g, n: at.n };
  return cell;
};

const WIDE = 2;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** One grapheme per cell: a base character with its combining marks, a ZWJ sequence, a flag — what the eye
 *  sees as one glyph and the terminal draws in one (or two) cells. */
export const graphemes = (text: string): readonly string[] => (plainAscii(text) ? text.split('') : Array.from(segmenter.segment(text), (s) => s.segment));

/** A zero-width grapheme — a combining mark on its own — joins the cell before it. */
const joined = (out: Cell[], at: number, g: string): void => {
  const prev = out[at - 1];
  if (prev !== undefined) out[at - 1] = { ...prev, ch: prev.ch + g };
};

/** One grapheme placed at `at`: the cell, and the continuation after a wide one. Returns the next column, or
 *  -1 when the glyph would cross the edge (never half a wide glyph). */
const placed = (out: Cell[], at: number, g: string, o: { readonly span: Span; readonly bg: string; readonly to: number; readonly of?: { readonly g: number; readonly n: number } }): number => {
  const w = cellsIn(g);
  if (w === 0) {
    // A combining mark belongs to the glyph before it; a control character belongs nowhere. Joined, its bytes
    // are written to the terminal and the frame breaks from there on — the last line of defence for text that
    // reached a row from outside (a command, a worker's words) without being flattened first.
    if (!isControl(g)) joined(out, at, g);
    return at;
  }
  if (at + w > o.to) return -1;
  out[at] = cellOf(o.span, g, o.bg, o.of);
  if (w === WIDE) out[at + 1] = cellOf(o.span, CONTINUATION, o.bg);
  return at + w;
};

/** One row of the plan into `cols` cells: the spans left to right, cut at a cell at the edge, the rest of the
 *  row on its ground. */
/** One column of the row's own surface on each side: text never touches the window's edge, and a raised bar
 *  still runs full-bleed (the owner, 2026-09-02: "the texts are touching the edge"). The planner is given the
 *  width between the gutters; the grid is the terminal's. A row that says `bleed` keeps no gutter at all — the
 *  floor's rows do, so the rail's block is the window's own left edge (the owner, 2026-09-06: "i still see a gap
 *  from left side of the pane item"). The room, where the gutter is what keeps prose off the glass, is unchanged. */
export const GUTTER = 1;
const SIDES = 2;
/** Both gutters: what the planner's width is short of the terminal's. */
export const GUTTERS = GUTTER * SIDES;

export const composeRow = (line: Line, cols: number, bg: string, left: number = GUTTER): readonly Cell[] => {
  const out: Cell[] = Array.from({ length: cols }, () => blank(bg));
  let at = left;
  const to = Math.max(left, cols - left);
  for (const span of line) {
    const glyphs = graphemes(span.text);
    for (const [i, g] of glyphs.entries()) {
      at = placed(out, at, g, { span, bg, to, ...(span.live === undefined ? {} : { of: { g: i, n: glyphs.length } }) });
      if (at < 0) return out;
    }
  }
  return out;
};

const FIELD = '\u0001';
const SPAN = '\u0002';
const flag = (on: boolean | undefined): string => (on === true ? '1' : '0');
/** Everything `composeRow` reads of a row, as one string; null for a row with a moving span, which is laid out again
 *  on every frame since its glyphs carry their place in the sweep. */
const rowKey = (row: Painted, cols: number, ground: string): string | null => {
  let key = `${String(cols)}${FIELD}${row.bg ?? ground}${FIELD}${flag(row.bleed)}`;
  for (const s of row.line) {
    if (s.live !== undefined) return null;
    key += `${SPAN}${s.text}${FIELD}${s.color ?? ''}${FIELD}${s.bg ?? ''}${FIELD}${flag(s.bold)}${flag(s.italic)}${flag(s.dim)}${flag(s.underline)}${flag(s.inverse)}${flag(s.blink)}${FIELD}${s.link ?? ''}`;
  }
  return key;
};

/** **The rows the last frame laid out**, by what they read: a keystroke changes the composer's row and little else,
 *  and every row was laid out again on every one — a quarter of a key's cost on a 200-row board (2026-10-23). Cells
 *  are never written after they are made, so a row that reads the same is handed back as it was laid out. */
let laid = new Map<string, readonly Cell[]>();

/** The frame as cells. `ground` is the room's own colour ('' where the depth paints no surface): the ground of
 *  every row the plan does not reach, and of every row that carries no `bg` of its own. */
export const compose = (plan: readonly Painted[], size: Size & { readonly ground: string }): Grid => {
  const cells: Cell[] = [];
  const now = new Map<string, readonly Cell[]>();
  for (let r = 0; r < size.rows; r += 1) {
    const row = plan[r];
    if (row === undefined) {
      cells.push(...Array.from({ length: size.cols }, () => blank(size.ground)));
      continue;
    }
    const key = rowKey(row, size.cols, size.ground);
    const made = (key === null ? undefined : (now.get(key) ?? laid.get(key))) ?? composeRow(row.line, size.cols, row.bg ?? size.ground, row.bleed === true ? 0 : GUTTER);
    if (key !== null) now.set(key, made);
    cells.push(...made);
  }
  laid = now;
  return { cols: size.cols, rows: size.rows, cells };
};
