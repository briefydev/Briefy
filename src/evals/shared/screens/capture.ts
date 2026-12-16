// A screen painted and composed the way the client does it, as a grid of cells, and the boxes drawn in that grid: what
// the layout and pane tests scan.
import { compose } from '../../../engine/grid.js';
import { rowsOf, type Cell as Painted } from '../../../core/cell.js';
import { paintRow, surfaceBackground } from '../../../ui/paint/paint.js';
import type { Look } from '../../../ui/caps.js';
import type { Rect } from '../../../ui/screens/layout.js';
import type { Screen } from '../../../ui/paint/model.js';

export type Grid = readonly (readonly Painted[])[];

/** Our own screen, painted and composed the way the client composes it — full-bleed, every row on its ground. */
export const gridOfScreen = (s: Screen, o: { readonly cols: number; readonly rows: number; readonly look: Look }): Grid => {
  const plan = s.rows.map((r) => ({ line: paintRow(r, o.look), hit: null, bleed: true as const, ...(surfaceBackground(r.surface, o.look) === null ? {} : { bg: surfaceBackground(r.surface, o.look) ?? '' }) }));
  // No ground: a row that names no surface is the terminal's default.
  return rowsOf(compose(plan, { cols: o.cols, rows: o.rows, ground: '' }));
};

/** The smallest box that can be one: two corners and something between them. */
const BOX_MIN = 2;

/** The corners a border is drawn with — both dialects, because the chrome uses the round one and a capture the
 *  square. Anything else on a perimeter is not a border and the box is not one. */
const TOP_LEFT = '╭┌';
const TOP_RIGHT = '╮┐';
const BOTTOM_LEFT = '╰└';
const RULE_H = '─';
const RULE_V = '│';

const glyphAt = (grid: Grid, y: number, x: number): string => grid[y]?.[x]?.ch ?? '';
type Span = { readonly at: number; readonly from: number; readonly to: number; readonly ch: string };
const isRun = (grid: Grid, s: Span): boolean => {
  for (let x = s.from; x < s.to; x += 1) if (glyphAt(grid, s.at, x) !== s.ch) return false;
  return true;
};
const isColumn = (grid: Grid, s: Span): boolean => {
  for (let y = s.from; y < s.to; y += 1) if (glyphAt(grid, y, s.at) !== s.ch) return false;
  return true;
};

/** A box opened at `x, y`: the first closed rectangle whose four sides are all rule. */
const boxAt = (grid: Grid, o: { readonly x: number; readonly y: number }): Rect | null => {
  const row = grid[o.y] ?? [];
  for (let right = o.x + BOX_MIN; right < row.length; right += 1) {
    if (!TOP_RIGHT.includes(glyphAt(grid, o.y, right))) continue;
    for (let bottom = o.y + BOX_MIN; bottom < grid.length; bottom += 1) {
      if (!BOTTOM_LEFT.includes(glyphAt(grid, bottom, o.x))) continue;
      const w = right - o.x + 1;
      const h = bottom - o.y + 1;
      const sides = { from: o.y + 1, to: bottom, ch: RULE_V };
      if (isColumn(grid, { ...sides, at: o.x }) && isColumn(grid, { ...sides, at: right }) && isRun(grid, { at: bottom, from: o.x + 1, to: right, ch: RULE_H })) {
        return { x: o.x, y: o.y, w, h };
      }
    }
  }
  return null;
};

/** Two rectangles are the same rectangle: how a container is told as a pane or an overlay. */
export const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Every box the frame draws, found by its own corners. A title cut into a top rule leaves that rule broken, so
 *  the top is not required to be unbroken — the other three sides are, and they are what closes a rectangle. */
export const boxesOf = (grid: Grid): readonly Rect[] => {
  const out: Rect[] = [];
  for (let y = 0; y < grid.length; y += 1) {
    const row = grid[y] ?? [];
    for (let x = 0; x < row.length; x += 1) {
      if (!TOP_LEFT.includes(glyphAt(grid, y, x))) continue;
      const rect = boxAt(grid, { x, y });
      if (rect !== null) out.push(rect);
    }
  }
  return out;
};
