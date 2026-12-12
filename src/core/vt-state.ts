// The terminal's state and the operations every control sequence reduces to (M17 17.2, `core/vt.ts`): a main
// and an alternate screen, a cursor with xterm's deferred wrap, a pen, a scroll region. Nothing here parses —
// `vt.ts` reads the bytes and `vt-csi.ts` maps a sequence to these calls.
import { cellBuffer, type CellBuffer } from './vt-buffer.js';
import { history, type History, type HistoryRow } from './vt-history.js';
import { WORKER } from './budgets.js';
import { blank, CONTINUATION, type Cell, type Size } from './cell.js';
import { blankOn, cellOf, penOf } from './vt-looks.js';
import type { Glyphs } from './vt-charsets.js';
import type { Talk, Tracking } from './vt-talk.js';

export type Screen = { cells: CellBuffer; row: number; col: number; /** xterm's deferred wrap: the last column was printed and the next glyph moves down first. */ wrap: boolean; saved: { readonly row: number; readonly col: number; readonly pen: Cell } | null };

export type State = {
  size: Size;
  main: Screen;
  alt: Screen;
  onAlt: boolean;
  pen: Cell;
  /** The scroll region, inclusive rows. */
  top: number;
  bottom: number;
  cursorVisible: boolean;
  paste: boolean;
  autowrap: boolean;
  /** What REP repeats. */
  last: { readonly ch: string; readonly w: number } | null;
  /** The rows that have left the top of the screen, oldest first, capped at `WORKER.scrollbackRows`. A grid
   *  holds no retired rows, so without these the pane has exactly as many rows as it can show —
   *  `total === shown`, the bar never drawn and `back` dead (31.5, found by driving it 2026-09-04). */
  scrolled: History;
  /** How many rows have **ever** left the top for the scrollback. It only grows, and it is the one number that
   *  says a worker is still printing once the cap is reached: past `WORKER.scrollbackRows` the pane's row count
   *  stops moving while rows keep arriving, so a view anchored against the count drifts under the pointer (§8). */
  retired: number;
  /** Where a program's questions are answered (`vt-talk.ts`); null for a screen only read, never run. */
  talk: Talk | null;
  /** What the program told its terminal and the pane needs: the mouse reports it wants, the title, a frame it
   *  is drawing whole (2026), the text it last asked to be copied. */
  mouse: Tracking;
  sgrMouse: boolean;
  sync: boolean;
  title: string;
  clip: { readonly seq: number; readonly text: string } | null;
  /** The keyboard flags each screen's program pushed (`vt-keys.ts`): a stack a screen, the top in force. */
  keys: { main: number[]; alt: number[] };
  /** The program asked to be told when its pane gains and loses the keys (mode 1004). */
  focus: boolean;
  /** It asked its pane's colours (OSC 10/11), and asked to be told when they change (mode 2031): `vt-talk.ts Colours`. */
  asked: boolean;
  themed: boolean;
  /** How many times it rang (BEL) or sent a notification (OSC 9, 99, 777): a room reads a new one as "needs you"
   *  where the CLI has no hook to say so (rooms P1b, the signal ladder). */
  bells: number;
  /** Its progress (OSC 9;4): 0 none, 1 going, 2 an error, 3 going with no end known, 4 paused — ConEmu's words. */
  progress: number;
  /** The sets designated into G0 and G1 (`vt-charsets.ts`), null for ASCII; which one is in use (SO: G1); that set. */
  sets: readonly [Glyphs | null, Glyphs | null];
  level: 0 | 1;
  glyphs: Glyphs | null;
};

const WIDE = 2;
const TAB = 8;
const ASCII_FIRST = 0x20;
const ASCII_END = 0x7f;

const freshScreen = (size: Size, cells: readonly Cell[] | null): Screen => ({ cells: cellBuffer(size, cells), row: 0, col: 0, wrap: false, saved: null });

export const createState = (size: Size, start: readonly Cell[] | null = null, talk: Talk | null = null): State => ({ size, main: freshScreen(size, start), alt: freshScreen(size, null), onAlt: false, pen: penOf(blank('')), top: 0, bottom: size.rows - 1, cursorVisible: true, paste: false, autowrap: true, last: null, scrolled: history(WORKER.scrollbackRows), retired: 0, talk, mouse: 0, sgrMouse: false, sync: false, title: '', clip: null, keys: { main: [], alt: [] }, focus: false, asked: false, themed: false, bells: 0, progress: 0, sets: [null, null], level: 0, glyphs: null });

export const screen = (st: State): Screen => (st.onAlt ? st.alt : st.main);

/** The rectangle changes under the program (SIGWINCH from the floor's pane, 17.3): what fits of each screen stays,
 *  top-left, the rest is blank on the pen's ground; the cursor is clamped, the region is the whole screen again.
 *  A full-screen program repaints on the signal, so what is kept only bridges the moment before it does. A frame
 *  the program was drawing whole (2026) ends here: it was drawn for the old size, and holding the pane for its end
 *  would hold the new size back (libghostty does the same; task row 15). */
export const resize = (st: State, size: Size): void => {
  st.sync = false;
  const fit = (s: Screen): Screen => {
    const cells = cellBuffer(size);
    for (let r = 0; r < Math.min(size.rows, st.size.rows); r += 1) for (let c = 0; c < Math.min(size.cols, st.size.cols); c += 1) cells.put(r * size.cols + c, s.cells.get(r * st.size.cols + c) ?? blankOn(''));
    return { ...s, cells, row: clamp(s.row, 0, size.rows - 1), col: clamp(s.col, 0, size.cols - 1), wrap: false };
  };
  st.main = fit(st.main);
  st.alt = fit(st.alt);
  st.size = size;
  st.top = 0;
  st.bottom = size.rows - 1;
};

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Absolute placement; any placement ends a deferred wrap. */
export const moveTo = (st: State, row: number, col: number): void => {
  const s = screen(st);
  s.row = clamp(row, 0, st.size.rows - 1);
  s.col = clamp(col, 0, st.size.cols - 1);
  s.wrap = false;
};

/** A relative move: up and down stop at the scroll region's edges when the cursor is inside it (xterm). */
export const moveBy = (st: State, rows: number, cols: number): void => {
  const s = screen(st);
  const inside = s.row >= st.top && s.row <= st.bottom;
  const row = inside ? clamp(s.row + rows, st.top, st.bottom) : s.row + rows;
  moveTo(st, row, s.col + cols);
};

/** Cells `from` (inclusive) to `to` (exclusive) become blank on the pen's ground — xterm's background erase. */
export const erase = (st: State, from: number, to: number): void => {
  const s = screen(st);
  s.cells.fill(from, to, blankOn(st.pen.bg));
};

/** The rows from `first` to the region's bottom scroll by `n`, in place: up, the top rows leave and blank rows enter
 *  at the bottom; down, the bottom rows leave and blank rows enter at `first`. The rows between are moved, never
 *  built again: rebuilding the region cost a line feed 57 µs at 160×50, most of what reading a flooding program's
 *  line cost (rooms task row 3; the reference's M8). */
const scroll = (st: State, n: number, first: number, direction: 'up' | 'down'): void => {
  const count = clamp(n, 0, st.bottom - first + 1);
  if (count === 0) return;
  const { cells } = screen(st);
  const up = direction === 'up';
  const left = cells.scroll({ first, bottom: st.bottom, count, direction, blank: blankOn(st.pen.bg) });
  if (up) retire(st, first, left);
};

/** The rows that left the top, kept so the pane can be scrolled back into them.
 *
 *  **The alternate screen too** (§2, found by driving it on a real worker). A terminal emulator keeps no
 *  scrollback for the alt screen, and this did the same: there the alt screen belongs to vim, and the history
 *  worth keeping is the shell's underneath it. Here it is where the coding CLI prints its whole transcript —
 *  every worker pane in the cockpit is one — so refusing those rows meant `total === shown` on **every real
 *  worker**: no bar, and a wheel with nowhere to go. The pane is Briefy's window onto a worker, not a terminal's
 *  viewport, and `WORKER.scrollbackRows` is the cap either way.
 *
 *  Only when the region starts at the screen's own top: a program scrolling a region of its own is drawing, not
 *  producing history. */
const retire = (st: State, first: number, leaving: readonly HistoryRow[]): void => {
  if (first !== 0) return;
  for (const row of leaving) st.scrolled.add(row);
  st.retired += leaving.length;
};

export const scrollUp = (st: State, n: number, first = st.top): void => {
  scroll(st, n, first, 'up');
};

export const scrollDown = (st: State, n: number, first = st.top): void => {
  scroll(st, n, first, 'down');
};

/** A line feed: down one row, scrolling the region when the cursor sits on its last row. */
export const index = (st: State): void => {
  const s = screen(st);
  if (s.row === st.bottom) scrollUp(st, 1);
  else s.row = Math.min(st.size.rows - 1, s.row + 1);
  s.wrap = false;
};

/** Up one row, scrolling the region down when the cursor sits on its first row. */
export const reverseIndex = (st: State): void => {
  const s = screen(st);
  if (s.row === st.top) scrollDown(st, 1);
  else s.row = Math.max(0, s.row - 1);
  s.wrap = false;
};

export const carriageReturn = (st: State): void => {
  const s = screen(st);
  s.col = 0;
  s.wrap = false;
};

export const backspace = (st: State): void => {
  const s = screen(st);
  s.col = Math.max(0, s.col - 1);
  s.wrap = false;
};

export const tab = (st: State): void => {
  const s = screen(st);
  s.col = Math.min(st.size.cols - 1, (Math.floor(s.col / TAB) + 1) * TAB);
  s.wrap = false;
};

/** The deferred wrap resolves: the glyph that did not fit goes to the next row's first column. */
const wrapNow = (st: State): void => {
  const s = screen(st);
  if (!st.autowrap) {
    s.col = st.size.cols - 1;
    s.wrap = false;
    return;
  }
  carriageReturn(st);
  index(st);
};

/** Where the glyph before the cursor sits. Behind a wide glyph's continuation sits the glyph itself. */
const beforeCursor = (st: State): number => {
  const s = screen(st);
  const before = s.row * st.size.cols + Math.max(0, s.col - (s.wrap ? 0 : 1));
  return s.cells.get(before)?.ch === CONTINUATION ? before - 1 : before;
};

/** A zero-width mark joins the glyph before it, as a terminal draws it. */
const join = (st: State, ch: string): void => {
  const s = screen(st);
  const at = beforeCursor(st);
  const prev = s.cells.get(at);
  if (prev !== undefined) s.cells.put(at, { ...prev, ch: prev.ch + ch });
};

/** The text of the glyph before the cursor — what a mark, a skin tone or a joined emoji printed next becomes part
 *  of — or '' at the start of a row, where there is none. */
export const glyphBefore = (st: State): string => {
  const s = screen(st);
  return s.col === 0 && !s.wrap ? '' : (s.cells.get(beforeCursor(st))?.ch ?? '');
};

/** A glyph landing on half of a wide one blanks the other half: never a wide glyph with one cell overwritten. */
const unpair = (st: State, at: number): void => {
  const s = screen(st);
  const here = s.cells.get(at);
  const next = s.cells.get(at + 1);
  const previous = s.cells.get(at - 1);
  if (here?.ch === CONTINUATION && previous !== undefined) s.cells.put(at - 1, { ...previous, ch: ' ' });
  if (next?.ch === CONTINUATION) s.cells.put(at + 1, { ...next, ch: ' ' });
};

/** One glyph of `w` cells under the cursor, then the cursor advances; at the edge the wrap is deferred. */
export const print = (st: State, ch: string, w: number): void => {
  if (w === 0) {
    join(st, ch);
    return;
  }
  const s = screen(st);
  if (s.wrap || s.col + w > st.size.cols) wrapNow(st);
  const at = s.row * st.size.cols + s.col;
  unpair(st, at);
  if (w === WIDE) unpair(st, at + 1);
  s.cells.put(at, cellOf(st.pen, ch));
  if (w === WIDE && s.col + 1 < st.size.cols) s.cells.put(at + 1, cellOf(st.pen, CONTINUATION));
  st.last = { ch, w };
  s.col += w;
  if (s.col >= st.size.cols) {
    s.col = st.size.cols - 1;
    s.wrap = true;
  }
};

/** One ASCII run, stopping at a row edge: wide-cell repairs happen at its two boundaries only. */
export const printAscii = (st: State, text: string, from: number): number => {
  const s = screen(st);
  if (s.wrap) wrapNow(st);
  const limit = Math.min(text.length, from + st.size.cols - s.col);
  let end = from;
  while (end < limit && text.charCodeAt(end) >= ASCII_FIRST && text.charCodeAt(end) < ASCII_END) end += 1;
  const count = end - from;
  const at = s.row * st.size.cols + s.col;
  unpair(st, at);
  unpair(st, at + count - 1);
  s.cells.ascii({ row: s.row, col: s.col, text, from, count, pen: st.pen });
  st.last = { ch: text.charAt(end - 1), w: 1 };
  s.col += count;
  if (s.col === st.size.cols) { s.col -= 1; s.wrap = true; }
  return end;
};

/** REP: the last printed glyph, `n` more times. */
export const repeatLast = (st: State, n: number): void => {
  const last = st.last;
  if (last === null) return;
  for (let i = 0; i < n; i += 1) print(st, last.ch, last.w);
};

/** Rows inserted (the rows below move down, the region's last rows leave) or deleted (the rows below move up,
 *  blank rows enter at the bottom) at the cursor, inside the region only. */
const shiftLines = (st: State, n: number, direction: 'up' | 'down'): void => {
  const s = screen(st);
  if (s.row < st.top || s.row > st.bottom) return;
  scroll(st, n, s.row, direction);
  s.col = 0;
  s.wrap = false;
};

export const insertLines = (st: State, n: number): void => {
  shiftLines(st, n, 'down');
};

export const deleteLines = (st: State, n: number): void => {
  shiftLines(st, n, 'up');
};

/** The current row, from the cursor: cells shifted right (insert) or left (delete) by `n`, blanks filling in. */
const shiftRow = (st: State, n: number, direction: 'insert' | 'delete'): void => {
  const s = screen(st);
  const start = s.row * st.size.cols;
  const line = s.cells.slice(start, start + st.size.cols);
  const count = clamp(n, 0, st.size.cols - s.col);
  const fill = Array.from({ length: count }, () => blankOn(st.pen.bg));
  const head = line.slice(0, s.col);
  const tail = direction === 'insert' ? [...fill, ...line.slice(s.col, st.size.cols - count)] : [...line.slice(s.col + count), ...fill];
  for (const [c, cell] of [...head, ...tail].entries()) s.cells.put(start + c, cell);
  s.wrap = false;
};

export const insertChars = (st: State, n: number): void => {
  shiftRow(st, n, 'insert');
};

export const deleteChars = (st: State, n: number): void => {
  shiftRow(st, n, 'delete');
};

export const eraseChars = (st: State, n: number): void => {
  const s = screen(st);
  const at = s.row * st.size.cols + s.col;
  erase(st, at, Math.min(at + n, (s.row + 1) * st.size.cols));
  s.wrap = false;
};

export const saveCursor = (st: State): void => {
  const s = screen(st);
  s.saved = { row: s.row, col: s.col, pen: st.pen };
};

export const restoreCursor = (st: State): void => {
  const s = screen(st);
  if (s.saved === null) return;
  st.pen = s.saved.pen;
  moveTo(st, s.saved.row, s.saved.col);
};

/** The alternate screen starts blank every time it is entered; the main screen waits underneath, cursor kept. */
export const useAlt = (st: State, which: 'alt' | 'main'): void => {
  const on = which === 'alt';
  if (on === st.onAlt) return;
  if (on) {
    saveCursor(st);
    st.alt = freshScreen(st.size, null);
    // A fresh screen keeps no flags a program pushed on the last one.
    st.keys.alt = [];
    st.onAlt = true;
    return;
  }
  st.onAlt = false;
  restoreCursor(st);
};

/** DECSTBM: the region, 1-based and inclusive on the wire, the whole screen when absent; the cursor goes home. */
export const setRegion = (st: State, top: number, bottom: number): void => {
  const t = clamp(top - 1, 0, st.size.rows - 1);
  const b = clamp(bottom - 1, 0, st.size.rows - 1);
  if (t >= b) return;
  st.top = t;
  st.bottom = b;
  moveTo(st, 0, 0);
};

/** RIS: everything back to the start, the screen blank. */
export const reset = (st: State): void => {
  // A reset is the screen's, not the line's: whoever answers the program still answers it, and a copy already
  // counted keeps its count, or the next one would read as the one before. Colours it asked for stay asked.
  const fresh = createState(st.size, null, st.talk);
  Object.assign(st, fresh, { clip: st.clip, asked: st.asked });
};
