// One cell of a terminal screen, and a grid of them (M17 17.2). Two things draw into this shape: the engine
// composes a planned frame into it and emits the fewest bytes that make a terminal show it; the terminal
// interpreter (`core/vt.ts`) reads a worker's bytes back into it. Same cell, both directions — so a test can
// assert that what the emitter wrote is the grid it meant, and a worker's real screen can be drawn by the same
// painter as everything else.
export type Cell = {
  readonly ch: string;
  readonly fg: string;
  readonly bg: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly dim: boolean;
  readonly underline: boolean;
  readonly inverse: boolean;
  /** SGR 5, the terminal's own slow blink. One caller, and it is meant to stay one: the `·` on the diff pane's
   *  empty state, which §B8 asks to be "the only motion on screen". Doing it by repainting would mean a frame
   *  clock that never stops; the terminal already has a blink and it costs nothing to let it do it. A terminal
   *  that ignores SGR 5 shows a steady dot, which is the right degradation. */
  readonly blink: boolean;
  /** A URL the cell links to (T18 row 7): OSC 8 around the run that carries it. Absent on nearly every cell. */
  readonly link?: string;
  /** What moves on it by the clock alone, and which of its run's `n` cells it is (`g`): drawn again at every tick from
   *  the time alone, no frame planned (`ui/paint/moving.ts`). Absent on nearly every cell. */
  readonly live?: { readonly moving: Moving; readonly g: number; readonly n: number };
};

/** **What moves on a cell by the clock alone** (the alive design, 2026-10-23; the owner: "everything should look like
 *  alive"): a row is planned once per change, and the painter draws each part like this again at every tick from the
 *  time alone (`engine/paint.ts`, `ui/paint/moving.ts`) — the reference CLIs' own split, where what is finished is drawn
 *  once and only the live parts again. The sweep's inks are ink names on a row and colours once painted. */
export type Moving =
  /** The breathing star. */
  | { readonly kind: 'star' }
  /** A fixed progress glyph breathing in its own hue. */
  | { readonly kind: 'breath' }
  /** A running call's dot, shown and gone in turn. */
  | { readonly kind: 'blink'; readonly glyph: string }
  /** Letter `at` of a word `of` letters long, under a light that sweeps along it. */
  | { readonly kind: 'sweep'; readonly at: number; readonly of: number; readonly inks: { readonly base: string; readonly half: string; readonly lit: string } }
  /** A running clock: the time since `from`, in `clock`'s words or the short ones, padded on the left to `pad` columns. */
  | { readonly kind: 'clock'; readonly from: number; readonly short: boolean; readonly pad?: number; readonly slice?: { readonly from: number; readonly length: number } }
  /** An estimate rolling from `was` up to `to` since it was `heard`, and its unit after it. */
  | { readonly kind: 'count'; readonly was: number; readonly to: number; readonly heard: number; readonly unit: string };

export type Size = { readonly cols: number; readonly rows: number };

/** Row-major, `rows × cols` cells, never ragged. */
export type Grid = Size & { readonly cells: readonly Cell[] };

/** A wide glyph's second cell: drawn by the first, skipped by the emitter, counted by the columns. */
export const CONTINUATION = '';

export const blank = (bg: string): Cell => ({ ch: ' ', fg: '', bg, bold: false, italic: false, dim: false, underline: false, inverse: false, blink: false });

/** The grid row by row: the one place a flat run of cells is cut into rows. */
export const rowsOf = (grid: Grid): readonly (readonly Cell[])[] =>
  Array.from({ length: grid.rows }, (_, r) => grid.cells.slice(r * grid.cols, (r + 1) * grid.cols));

/** The grid as text, one string per row, exactly `cols` cells wide — what a test compares. */
export const renderGrid = (grid: Grid): readonly string[] => rowsOf(grid).map((row) => row.map((cell) => cell.ch).join(''));

/** The cell at a row and column, or the blank one past the grid's edge. */
export const cellAt = (grid: Grid, row: number, col: number): Cell => grid.cells[row * grid.cols + col] ?? blank('');

/** The last row that says anything, trimmed — a worker's terminal on one rail row (the floor, 17.3). */
export const lastLine = (grid: Grid): string => renderGrid(grid).map((l) => l.trim()).findLast((l) => l !== '') ?? '';

/** One run of a row: adjacent cells in the same paint, as text — what crosses the wire to a client that draws.
 *  Every attribute the interpreter reads travels, because the pane that draws it is meant to be the worker's own
 *  screen and not an impression of it (M17 17.9). */
export type Run = { readonly text: string; readonly fg: string; readonly bg: string; readonly bold: boolean; readonly dim: boolean; readonly italic: boolean; readonly underline: boolean; readonly inverse: boolean; readonly blink: boolean };

/** A cell that shows nothing at all: no glyph and no ground of its own. A blank *with* a ground is drawn. */
const shows = (c: Cell): boolean => (c.ch !== ' ' && c.ch !== CONTINUATION) || c.bg !== '' || c.inverse;

/** `text` in the paint of the cell a run starts at. */
const runOf = (c: Cell, text: string): Run => ({ text, fg: c.fg, bg: c.bg, bold: c.bold, dim: c.dim, italic: c.italic, underline: c.underline, inverse: c.inverse, blink: c.blink });

/** One row as runs, trailing nothing dropped; a continuation cell joins the wide glyph before it. A run's text is
 *  gathered and the run made once (rooms task row 15): made again for every glyph it grew by, a whole frame of a
 *  room's 450 rows cost its thread 5–8 ms. A run carries no link, so a linked cell starts a run of its own. */
export const runsOfRow = (cells: readonly Cell[]): readonly Run[] => {
  const end = cells.findLastIndex(shows) + 1;
  const runs: Run[] = [];
  let head: Cell | null = null;
  let text = '';
  for (let i = 0; i < end; i += 1) {
    const c = cells[i];
    if (c === undefined || c.ch === CONTINUATION) continue;
    if (head !== null && c.link === undefined && sameInk(head, c)) {
      text += c.ch;
      continue;
    }
    if (head !== null) runs.push(runOf(head, text));
    head = c;
    text = c.ch;
  }
  if (head !== null) runs.push(runOf(head, text));
  return runs;
};

/** Every row of the grid as runs (`runsOfRow`). */
export const runsOf = (grid: Grid): readonly (readonly Run[])[] => rowsOf(grid).map(runsOfRow);

/** Everything about a cell except which glyph is in it: what a run holds in common, and what the emitter's pen
 *  need not change between. A `Run` carries the same fields, so both shapes ask this one question. */
export type Painted = Omit<Cell, 'ch'>;

/** The same colours and attributes: everything a run carries. */
const sameInk = (a: Painted, b: Painted): boolean => a.fg === b.fg && a.bg === b.bg && a.bold === b.bold && a.italic === b.italic && a.dim === b.dim && a.underline === b.underline && a.inverse === b.inverse && a.blink === b.blink;

/** Two cells wear the same paint: the emitter's pen need not change between them. */
export const samePaint = (a: Painted, b: Painted): boolean => sameInk(a, b) && a.link === b.link;

/** Two cells draw the same: the emitter has nothing to write for a cell that did not change. */
export const sameCell = (a: Cell, b: Cell): boolean => a.ch === b.ch && samePaint(a, b);
