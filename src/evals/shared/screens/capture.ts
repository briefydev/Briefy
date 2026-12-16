// Our cockpit frame against herdr's own capture, cell by cell **and colour by colour** (the herdr brief,
// acceptance 2b). Both sides are reduced to one painted cell per column — glyph, foreground, background, weight
// — and every cell outside the mask must agree. Differences are reported as `row:col want / got`, every one of
// them, because a percentage cannot be acted on.
//
// The capture keeps its SGR and is read by **`core/vt.ts`** — the same interpreter a worker's own terminal goes
// through, so there is one reader of escape sequences in this project and not two (R7). Its colours are then read
// back to the token they stand for and resolved through our own theme (`remap.ts`), so what this asserts is that
// each cell wears the *role* herdr gave it.
// Our side goes through the engine's own painter and compositor rather than a second one: `paintRow` resolves
// the inks, `compose` lays them into columns with their grounds. A gate that drew the screen its own way would
// be measuring its own arithmetic (R7).
//
// **What the mask covers.** The brief names three regions: the diff pane (herdr has none), the composer rows
// inside the work pane (herdr has none), and the sidebar's two section words (ours say `repos` and `workers`
// where herdr says `spaces` and `agents`) — *the words only*, eight columns; the rest of those rows, the
// right-hand mode word included, is under the gate. A fourth is unavoidable and is reported rather than
// smuggled in: **the interior of every pane**. A pane's content is whatever process runs in it — herdr's
// captures ran a coding CLI, ours runs a Briefy worker — so the interiors can never match, and a gate that
// pretended otherwise would be measuring the wrong thing.
import { compose } from '../../../engine/grid.js';
import { interpret } from '../../../core/vt.js';
import { blank, rowsOf, type Cell as Painted } from '../../../core/cell.js';
import { cellsIn } from '../../../core/width.js';
import { paintRow, surfaceBackground } from '../../../ui/paint/paint.js';
import { bgOf, fgOf } from './remap.js';
import type { Look } from '../../../ui/caps.js';
import type { Rect } from '../../../ui/screens/layout.js';
import type { Screen } from '../../../ui/paint/model.js';

export type Grid = readonly (readonly Painted[])[];

const SGR = /\u001b\[[0-9;:]*m/gu;

/** How far along each row tmux actually recorded. It trims the tail of every line, so the columns past the end
 *  are not blank, they are unrecorded — and a row is cut there rather than padded, because the ground out there
 *  was never captured and a gate that judged it would be judging its own invention. */
const linesOf = (text: string, rows: number): readonly string[] => text.replace(/\r/gu, '').split('\n').slice(0, rows);

const recordedOf = (lines: readonly string[], cols: number): readonly number[] =>
  lines.map((line) => Math.min(cols, cellsIn(line.replaceAll(SGR, ''))));

/** The capture, in our own colours: every cell as the role herdr gave it, resolved through our theme. */
export const gridOfCapture = (text: string, o: { readonly cols: number; readonly rows: number; readonly look: Look }): Grid => {
  const lines = linesOf(text, o.rows);
  const recorded = recordedOf(lines, o.cols);
  // Joined, never terminated: one newline past the last row scrolls the whole capture up by a line.
  const grid = interpret(lines.join('\r\n'), { cols: o.cols, rows: o.rows });
  return rowsOf(grid).map((row, y) => row.slice(0, recorded[y] ?? 0).map((cell) => ({ ...cell, fg: fgOf(cell.fg, o.look), bg: bgOf(cell.bg, o.look) })));
};

/** Our own screen, painted and composed the way the client composes it — full-bleed, every row on its ground. */
export const gridOfScreen = (s: Screen, o: { readonly cols: number; readonly rows: number; readonly look: Look }): Grid => {
  const plan = s.rows.map((r) => ({ line: paintRow(r, o.look), hit: null, bleed: true as const, ...(surfaceBackground(r.surface, o.look) === null ? {} : { bg: surfaceBackground(r.surface, o.look) ?? '' }) }));
  // No ground: the cockpit's own rows carry `none`, and a row that names no surface is the terminal's default —
  // which is exactly what herdr's capture holds in those cells (§0).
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

/** Two rectangles are the same rectangle. Both gates ask it — E44 to tell a pane from an overlay in its mask,
 *  E76 to tell one from the other in its containers — so it is asked once. */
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


const inside = (rect: Rect, x: number, y: number): boolean => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;

export type Difference = { readonly row: number; readonly col: number; readonly want: Painted; readonly got: Painted };

/** What a column past the end of either side stands for: nothing drawn, on no ground. */
const NOTHING = blank('');

/** A blank column has no foreground: nothing is drawn in it, and no terminal shows the colour of a space. Weight
 *  goes the same way. So a blank is compared on its ground, and a glyph on everything. */
const empty = (c: Painted): boolean => c.ch === ' ' || c.ch === '';

const same = (a: Painted, b: Painted): boolean =>
  a.ch === b.ch && a.bg === b.bg && (empty(a) || (a.fg === b.fg && a.bold === b.bold));

/** What one column says, or null where it says nothing. Past the last column tmux recorded for a row — it trims
 *  every tail — the only thing that can be asserted is that we draw nothing there either; the ground out there
 *  was never captured, so a gate that judged it would be judging its own invention. */
const differenceAt = (want: Grid, got: Grid, at: { readonly x: number; readonly y: number }): Difference | null => {
  const b = got[at.y]?.[at.x] ?? NOTHING;
  const a = want[at.y]?.[at.x];
  if (a === undefined) return empty(b) ? null : { row: at.y, col: at.x, want: NOTHING, got: b };
  return same(a, b) ? null : { row: at.y, col: at.x, want: a, got: b };
};

/** Every cell that differs outside the mask, in reading order. */
export const differences = (want: Grid, got: Grid, o: { readonly cols: number; readonly rows: number; readonly mask: readonly Rect[] }): readonly Difference[] => {
  const out: Difference[] = [];
  for (let y = 0; y < o.rows; y += 1) {
    for (let x = 0; x < o.cols; x += 1) {
      if (o.mask.some((rect) => inside(rect, x, y))) continue;
      const one = differenceAt(want, got, { x, y });
      if (one !== null) out.push(one);
    }
  }
  return out;
};

const show = (c: Painted): string => `${JSON.stringify(c.ch)} ${c.fg === '' ? '—' : c.fg} on ${c.bg === '' ? '—' : c.bg}${c.bold ? ' bold' : ''}`;

/** `row:col want / got`, one a line — never a count and never a percentage. */
export const reportOf = (diffs: readonly Difference[]): readonly string[] =>
  diffs.map((d) => `${String(d.row)}:${String(d.col)} ${show(d.want)} / ${show(d.got)}`);
