// A cell canvas, for the one screen whose regions are rectangles rather than columns (the herdr brief).
//
// `beside.ts` folds regions left to right and is the right tool for the floor, where every region runs the full
// height. The cockpit splits its work area both ways at once — four panes, two splits each way — so a row can
// cross three pane boundaries and a border can start halfway down. That needs a surface you can write a
// rectangle into and read rows back out of, which is what this is, and it is why this is not `beside` with more
// arguments: the two solve different shapes and sharing one function would fit neither (R7).
//
// Runs are merged on the way out, so a row of one ground is one cell of spaces rather than eighty, and the
// engine's differ sees the same row it would have seen from any other screen.
import { c, partOf, row, widthOf, type Cell, type CellMoving, type Ink, type Pen, type Placement, type Row, type RowHit, type Surface } from '../paint/model.js';
import type { Rect } from './layout.js';

/** The second half of a wide glyph: the column is spoken for, and nothing may be written into it. */
const CONTINUED = '';
const SPACE = ' ';

type Spot = { icon: Cell['icon']; ink: Ink; text: string; surface: Surface; paint: Pen | undefined; live: CellMoving | undefined };

/** What to write into a column: an ink, a glyph, and optionally a ground and a paint of its own — and what on it moves
 *  by the clock alone (`paint/moving.ts`), carried through to the painter, which draws it again between frames. */
export type Mark = { readonly icon?: Cell['icon']; readonly ink: Ink; readonly text: string; readonly surface?: Surface; readonly paint?: Pen; readonly live?: CellMoving };

export type Canvas = {
  readonly cols: number;
  readonly rows: number;
  /** Fill a rectangle's ground, leaving whatever is already written on it. */
  readonly ground: (rect: Rect, surface: Surface) => void;
  /** Write cells from a column, clipped to the canvas and to `width` when given. */
  readonly put: (x: number, y: number, cells: readonly Cell[], width?: number) => void;
  /** A picture on a row (T18 row 9): kept apart from the cells, and handed back on that row by `rowsOut`. */
  readonly place: (y: number, picture: Placement) => void;
  /** Write one glyph. The hot path — every border is this in a loop. */
  readonly glyph: (x: number, y: number, mark: Mark) => void;
  /** What a click on this row means. The cockpit's rows cross regions, so a hit carries the columns it owns. */
  readonly hit: (y: number, hit: RowHit) => void;
  readonly rowsOut: () => readonly Row[];
};

/** Two columns the same run can hold: same ink, same ground, same paint — and the same moving part, or none: a clock's
 *  columns are one run again, two swept letters never are. */
const joins = (run: Spot, spot: Spot): boolean => run.icon === spot.icon && run.ink === spot.ink && run.surface === spot.surface && run.paint === spot.paint && run.live === spot.live;

/** A run of columns as one cell again. The paint and the moving part ride through by reference, which is also what makes
 *  two columns joinable. */
const spotCell = (run: Spot, text: string): Cell => ({ ...(run.icon === undefined ? {} : { icon: run.icon }), ink: run.ink, text, surface: run.surface, ...(run.paint === undefined ? {} : { paint: run.paint }), ...(run.live === undefined ? {} : { live: run.live }) });

export const canvasOf = (cols: number, rows: number, ground: Surface): Canvas => {
  const size = Math.max(0, cols) * Math.max(0, rows);
  const grid: Spot[] = Array.from({ length: size }, () => ({ icon: undefined, ink: 'plain', text: SPACE, surface: ground, paint: undefined, live: undefined }));
  const hits: (RowHit | undefined)[] = Array.from({ length: Math.max(0, rows) }, () => undefined);
  const pictures: (Placement | undefined)[] = Array.from({ length: Math.max(0, rows) }, () => undefined);
  const inside = (x: number, y: number): boolean => x >= 0 && x < cols && y >= 0 && y < rows;
  const at = (x: number, y: number): Spot | undefined => (inside(x, y) ? grid[y * cols + x] : undefined);

  /** `text` apart from the rest of the mark: a run's every glyph is written with the run's own ink, ground and pen,
   *  never a mark copied per glyph (a spread a glyph was a sixth of a keystroke's cost, 2026-10-23). */
  const write = (x: number, y: number, mark: Pick<Mark, 'ink' | 'surface' | 'paint' | 'live' | 'icon'>, text: string): number => {
    const w = widthOf(text);
    const spot = at(x, y);
    if (spot === undefined) return w;
    spot.icon = mark.icon;
    spot.ink = mark.ink;
    spot.text = text;
    spot.paint = mark.paint;
    // What is written over a moving part ends it there: a box over a clock leaves no clock under it.
    spot.live = mark.live;
    if (mark.surface !== undefined) spot.surface = mark.surface;
    // A wide glyph owns the column after it; leaving it as a space would push the whole row one cell right.
    const tail = at(x + 1, y);
    if (w > 1 && tail !== undefined) {
      tail.icon = mark.icon;
      tail.ink = mark.ink;
      tail.text = CONTINUED;
      tail.paint = mark.paint;
      tail.live = undefined;
      if (mark.surface !== undefined) tail.surface = mark.surface;
    }
    return w;
  };

  /** One row's columns, with adjacent columns of the same ink and ground joined: eighty spaces become one cell,
   *  so the engine's differ sees the same shape it sees from every other screen. */
  const merged = (y: number): readonly Cell[] => {
    const cells: Cell[] = [];
    let run: Spot | null = null;
    let text = '';
    for (let x = 0; x < cols; x += 1) {
      const spot = grid[y * cols + x];
      if (spot === undefined || spot.text === CONTINUED) continue;
      if (run !== null && joins(run, spot)) {
        text += spot.text;
        continue;
      }
      if (run !== null) cells.push(spotCell(run, text));
      run = spot;
      text = spot.text;
    }
    if (run !== null) cells.push(spotCell(run, text));
    return cells.length > 0 ? cells : [c('plain', '')];
  };

  /** A picture as far down as nothing is drawn over its box: a picker or a card over it would else have it on top. */
  const uncovered = (picture: Placement, y: number): Placement | null => {
    if (picture.alone !== true) return picture;
    const blankAt = (dy: number): boolean => Array.from({ length: picture.cols }, (_, dx) => at(picture.column + dx, y + dy)).every((spot) => spot === undefined || spot.text === SPACE);
    const over = Array.from({ length: picture.rows }, (_, dy) => dy).find((dy) => !blankAt(dy));
    return over === undefined ? picture : partOf(picture, 0, over);
  };

  const self: Canvas = {
    cols,
    rows,
    ground: (rect, surface) => {
      for (let y = rect.y; y < rect.y + rect.h; y += 1) {
        for (let x = rect.x; x < rect.x + rect.w; x += 1) {
          const spot = at(x, y);
          if (spot !== undefined) spot.surface = surface;
        }
      }
    },
    put: (x, y, cells, width) => {
      const limit = x + (width ?? cols);
      let col = x;
      for (const cell of cells) {
        // One column per glyph, never a whole run in one cell: a canvas cell *is* a column, and a run stored
        // whole made every row after it drift by the run's length (found by drawing it).
        for (const glyph of cell.text) {
          if (col >= limit) break;
          col += write(col, y, cell, glyph);
        }
        if (col >= limit) break;
      }
    },
    glyph: (x, y, mark) => {
      write(x, y, mark, mark.text);
    },
    hit: (y, hit) => {
      if (y >= 0 && y < rows) hits[y] = hit;
    },
    place: (y, picture) => {
      if (y >= 0 && y < rows) pictures[y] = picture;
    },
    rowsOut: () =>
      Array.from({ length: rows }, (_, y) => {
        const built = row(ground, merged(y));
        const hit = hits[y];
        const picture = pictures[y] === undefined ? null : uncovered(pictures[y], y);
        return { ...built, ...(hit === undefined ? {} : { hit }), ...(picture === null ? {} : { picture }) };
      }),
  };
  return self;
};

/** A rectangle wiped to a ground — glyphs and all. Setting the ground alone left whatever was under the box
 *  showing through it: the sidebar's own rule came up the middle of the context menu (the capture diff). Three
 *  callers — the context menu, a dialog and the rows a folded dock raises above itself — two in other files (R7).
 *  With no ground named, only the glyphs go: the box then stands on the room's own ground, row by row. */
export const wipe = (canvas: Canvas, rect: Rect, surface?: Surface): void => {
  if (surface !== undefined) canvas.ground(rect, surface);
  for (let y = rect.y; y < rect.y + rect.h; y += 1) canvas.put(rect.x, y, [c('plain', ' '.repeat(Math.max(0, rect.w)))], rect.w);
};

/** Single-line box drawing: the set the brief names, and the only place either the panes or the context menu
 *  draws one. A dialog draws none since 2026-09-16 (`dialog.ts`): a rule across its top and a quiet one along its
 *  bottom say where it is, which is the reference CLI's own grammar. */
const H = '─';
const V = '│';
const CORNERS = ['┌', '┐', '└', '┘'] as const;

/** A box around a rectangle. Both the panes and the context menu want exactly this and drawing it twice is the
 *  duplication R7 forbids — the difference between them is the ink and what gets cut into the top edge, which is
 *  the caller's business, not the box's. */
export const box = (canvas: Canvas, rect: Rect, ink: Ink): void => {
  const right = rect.x + rect.w - 1;
  const bottom = rect.y + rect.h - 1;
  for (let x = rect.x; x <= right; x += 1) {
    canvas.glyph(x, rect.y, { ink, text: H });
    canvas.glyph(x, bottom, { ink, text: H });
  }
  for (let y = rect.y; y <= bottom; y += 1) {
    canvas.glyph(rect.x, y, { ink, text: V });
    canvas.glyph(right, y, { ink, text: V });
  }
  const [tl, tr, bl, br] = CORNERS;
  canvas.glyph(rect.x, rect.y, { ink, text: tl });
  canvas.glyph(right, rect.y, { ink, text: tr });
  canvas.glyph(rect.x, bottom, { ink, text: bl });
  canvas.glyph(right, bottom, { ink, text: br });
};
