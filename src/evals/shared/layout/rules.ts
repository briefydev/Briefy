// E76 — B1 to B6, over a painted frame. Each one reads the grid the client actually composed, inside the
// containers `containers.ts` found, and answers with the cells that break it — `row:col rule`, never a count,
// because a percentage cannot be acted on.
//
// Two places the design system argues with itself, and the reading each is given here:
//
//  · **B1 against C6 and L2.** B1 says a ground change has air on each side of it; C6 puts a focused row's lift
//    at the inset column and L2 puts the entry's state mark in that same column, so every lifted entry would
//    fail B1 on its own first glyph. B1's own parenthesis says what it is for — *text never touches a
//    container* — so it is asserted at a container's edge and not at a lift inside one. A lift is C6's rule and
//    B5 is its gate.
//  · **B3 against W1 and W2.** C4 wants a blank row above a bordered container's last row; W2 says the worker's
//    own margin is the worker's business. A pane's interior is a process's output, so C3 and C4 are asserted on
//    the containers we draw and not inside a pane — the same region E44 masks, for the same reason.
import { THUMB, TRACK } from '../../../ui/screens/scroll.js';
import { LIP } from '../../../ui/screens/sidebar-lift.js';
import type { Container } from './containers.js';
import type { Grid } from '../screens/capture.js';
import { TALL } from './containers.js';
import { FOOT, LEFT, RIGHT, RIM } from '../../../ui/screens/glass.js';

export type Failure = { readonly row: number; readonly col: number; readonly rule: string };

/** A cell drawing nothing. A continuation column of a wide glyph is not blank. A focused entry's lip
 *  (`sidebar-lift.ts LIP`, the owner, 2026-11-28) is air too: half a cell of the entry's own ground on a blank
 *  row, never text. */
const LIPS: readonly string[] = Object.values(LIP);
const air = (grid: Grid, y: number, x: number): boolean => {
  const ch = grid[y]?.[x]?.ch ?? ' ';
  return ch === ' ' || LIPS.includes(ch);
};

const glyph = (grid: Grid, y: number, x: number): string => grid[y]?.[x]?.ch ?? ' ';

/** The rules, the corners, the bars — and the two heavy cells a drag handle is drawn with (T20): a grip is the
 *  border with a handle on it, not text against the container. */
/** The glass's own edges (`screens/glass.ts`) are a border too: the composer stands its line on glass whose half-cell
 *  sides take the dock's air columns (the glass chat, 2026-10-14) — structure, never text against the edge. */
const GLASS_GLYPHS = [...RIM, ...FOOT, LEFT, RIGHT].join('');
const BORDER_GLYPHS = `│┌┐└┘╭╮╰╯─├┤┬┴┼▏▕┃━${GLASS_GLYPHS}`;
const border = (grid: Grid, y: number, x: number): boolean => BORDER_GLYPHS.includes(glyph(grid, y, x));

const last = (k: Container): number => k.content.x + k.content.w - 1;
const bottom = (k: Container): number => k.rect.y + k.rect.h - 1;

/** A row an overlay crosses was drawn by the overlay, not by the container underneath it. */
const crossed = (k: Container, y: number): boolean => k.covered.some((r) => y >= r.y && y < r.y + r.h);

const rowsIn = (k: Container): readonly number[] =>
  Array.from({ length: k.content.h }, (_, i) => k.content.y + i).filter((y) => !crossed(k, y));

const blankAcross = (grid: Grid, y: number, k: Container): boolean => {
  for (let x = k.content.x; x <= last(k); x += 1) if (!air(grid, y, x)) return false;
  return true;
};

/** The first column of a row that has anything drawn in it, or null. */
const firstGlyph = (grid: Grid, y: number, k: Container, to = last(k)): number | null => {
  for (let x = k.content.x; x <= to; x += 1) if (!air(grid, y, x)) return x;
  return null;
};

const fail = (row: number, col: number, rule: string): Failure => ({ row, col, rule });

/** B1 — text never touches a container edge (C1, C2). Every column between the container's outer edge and its
 *  content is air or the border itself. A bordered container's own top row is exempt: that is where the title
 *  is cut in, at x+1, which C2 asks for. */
const inAir = (grid: Grid, y: number, o: { readonly from: number; readonly to: number; readonly side: string }): readonly Failure[] => {
  const out: Failure[] = [];
  for (let x = o.from; x < o.to; x += 1) if (!air(grid, y, x) && !border(grid, y, x)) out.push(fail(y, x, `B1 text in the container’s ${o.side} air`));
  return out;
};

const b1 = (grid: Grid, k: Container): readonly Failure[] => {
  const rows = Array.from({ length: k.rect.h }, (_, i) => k.rect.y + i)
    .filter((y) => !crossed(k, y) && !(k.bordered && y === k.rect.y));
  return rows.flatMap((y) => [
    ...inAir(grid, y, { from: k.rect.x, to: k.content.x, side: 'left' }),
    ...inAir(grid, y, { from: k.content.x + k.content.w, to: k.rect.x + k.rect.w, side: 'right' }),
  ]);
};

/** B2 — a header row is followed by a blank row inside its own container (C3). */
const b2 = (grid: Grid, k: Container): readonly Failure[] =>
  k.headers
    .filter((y) => y + 1 <= bottom(k) && !crossed(k, y + 1) && !blankAcross(grid, y + 1, k))
    .map((y) => fail(y + 1, k.content.x, 'B2 no blank row under a header'));

/** C4's own words: a blank row above the bottom border, **or above the footer** where there is one. A footer is
 *  the run of rows at the bottom that still carry text — a dialog's keys and its actions, a pane's rule and its
 *  composer — and it is read from the picture rather than declared, because the rectangles overlays get are
 *  solved inside `cockpit.ts` and a gate cannot ask them what their last rows are for. Three rows is the cap:
 *  past that a container is not closing on air, it is simply mostly blank. */
const FOOTER_MAX = 3;
const closesOnAir = (grid: Grid, k: Container): boolean => {
  for (let y = bottom(k) - 1, feet = 0; feet <= FOOTER_MAX && y > k.content.y; feet += 1, y -= 1) {
    if (blankAcross(grid, y, k)) return true;
  }
  return false;
};

/** B3 — a bordered container taller than six rows opens and closes on air (C3, C4). The blank is owed above the
 *  footer where there is one, not under it. */
const b3 = (grid: Grid, k: Container): readonly Failure[] => {
  if (!k.bordered || k.opaque || k.rect.h <= TALL) return [];
  const first = k.rect.y + 1;
  const closing = bottom(k) - 1;
  if (crossed(k, first) || crossed(k, closing)) return [];
  return [
    ...(blankAcross(grid, first, k) ? [] : [fail(first, k.content.x, 'B3 no blank row under the top border')]),
    ...(closesOnAir(grid, k) ? [] : [fail(closing, k.content.x, 'B3 no blank row above the bottom border or footer')]),
  ];
};

/** How many columns of air sit immediately left of the run that ends at `to`. */
const gapLeftOf = (grid: Grid, y: number, k: Container, to: number): { readonly from: number; readonly gap: number } => {
  let from = to;
  while (from > k.content.x && !air(grid, y, from - 1)) from -= 1;
  let gap = 0;
  while (from - gap - 1 >= k.content.x && air(grid, y, from - gap - 1)) gap += 1;
  return { from, gap };
};

/** B4 — left text and right text on one row keep two columns between them (L3). Right text is a run that ends
 *  at the last content column; a row whose text simply reaches the edge has no left half and is not this. */
const b4 = (grid: Grid, k: Container): readonly Failure[] => {
  if (!k.list) return [];
  const out: Failure[] = [];
  const MIN_GAP = 2;
  for (const y of rowsIn(k)) {
    if (air(grid, y, last(k))) continue;
    const { from, gap } = gapLeftOf(grid, y, k, last(k));
    if (gap === 0 || from === k.content.x) continue;
    const left = firstGlyph(grid, y, k, from - 1);
    if (left === null) continue;
    const room = last(k) - left + 1;
    const needed = last(k) - from + 1 + (from - gap - left) + MIN_GAP;
    if (gap < MIN_GAP && room >= needed) out.push(fail(y, from - gap, 'B4 left and right text within two columns'));
  }
  return out;
};

/** The ground a container is on: what most of its cells are painted on. */
const groundOf = (grid: Grid, k: Container): string => {
  const seen = new Map<string, number>();
  for (const y of rowsIn(k)) for (let x = k.content.x; x <= last(k); x += 1) {
    const bg = grid[y]?.[x]?.bg ?? '';
    seen.set(bg, (seen.get(bg) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
};

/** B5 — a lift covers its container's block and nothing else (C6). It is measured against the block rather than
 *  the ink's inset for the reason `containers.ts` states: herdr bleeds the ground to the container's own edge
 *  and insets only the ink, and E44 gates that cell for cell. What C6 forbids and this asserts is a lift that
 *  covers part of a row, or reaches the border or edge column beside it.
 *
 *  Only a list has one: the accent under an active tab is a chip the tab strip fills on purpose, not a row that
 *  has been lifted. */
const b5 = (grid: Grid, k: Container): readonly Failure[] => {
  if (!k.list) return [];
  const ground = groundOf(grid, k);
  const out: Failure[] = [];
  for (const y of rowsIn(k)) out.push(...liftOn(grid, k, { y, ground }));
  return out;
};

/** One row's lift, measured against the block. A half that overflows spends its last column on a scrollbar, and
 *  herdr narrows the row to make room for it rather than running the ground under the track
 *  (`cockpit-sidebar.ts`), so the track is not part of the block.
 *
 *  **The track is read off the ground, not off a glyph.** It is a blank cell since the markers were simplified
 *  (2026-11-11), and so is the last cell of a lifted row in a half with no bar: read by its glyph, every such row
 *  was taken for one with a track and its own last column for a lift over the edge. A track keeps the container's
 *  ground; a row lifted to its end does not. */
const liftOn = (grid: Grid, k: Container, o: { readonly y: number; readonly ground: string }): readonly Failure[] => {
  const lifted = (x: number): boolean => (grid[o.y]?.[x]?.bg ?? '') !== o.ground;
  const edge = k.block.x + k.block.w - 1;
  const scrollbar = !lifted(edge) && [TRACK, THUMB].includes(glyph(grid, o.y, edge));
  const width = scrollbar ? k.block.w - 1 : k.block.w;
  const run = Array.from({ length: width }, (_, i) => k.block.x + i).filter(lifted);
  if (run.length === 0) return [];
  const over: Failure[] = [];
  for (let x = k.block.x + width; x < k.rect.x + k.rect.w; x += 1) if (lifted(x)) over.push(fail(o.y, x, 'B5 a lift over the container’s own edge'));
  if (run[0] !== k.block.x) return [fail(o.y, run[0] ?? 0, 'B5 a lift that does not start at the container’s first column'), ...over];
  if (run.length !== width) return [fail(o.y, (run[run.length - 1] ?? 0) + 1, 'B5 a lift that stops short of the block’s last column'), ...over];
  return over;
};

/** The rows of a list that an entry can be made of: not a header, not the divider or the footer or the control,
 *  and not blank. The last content column is left out of the reading — a half's scrollbar rides there and a
 *  track is not text. */
const entryRows = (grid: Grid, k: Container, rows: readonly number[]): readonly (number | null)[] =>
  rows.map((y) => (k.structural.includes(y) ? null : firstGlyph(grid, y, k, last(k) - 1)));

/** Consecutive entry rows, as runs — each with the index it starts at, so a failure names the row it is on. */
type Run = { readonly at: number; readonly first: readonly number[] };
const runsOf = (first: readonly (number | null)[]): readonly Run[] => {
  const out: Run[] = [];
  let run: number[] = [];
  let at = 0;
  first.forEach((column, i) => {
    if (column !== null) { if (run.length === 0) at = i; run.push(column); return; }
    if (run.length > 0) out.push({ at, first: run });
    run = [];
  });
  if (run.length > 0) out.push({ at, first: run });
  return out;
};

/** B6 — an entry is two rows and the second is indented two columns further (L1). An odd run is the same rule
 *  failing the other way: an entry that is one row, or three. */
const b6 = (grid: Grid, k: Container): readonly Failure[] => {
  if (!k.paired) return [];
  const rows = rowsIn(k);
  const out: Failure[] = [];
  const PAIR = 2;
  const INDENT = 2;
  for (const run of runsOf(entryRows(grid, k, rows))) {
    const row = (i: number): number => rows[run.at + i] ?? 0;
    if (run.first.length % PAIR !== 0) { out.push(fail(row(0), k.content.x, 'B6 an entry that is not two rows')); continue; }
    for (let i = 0; i + 1 < run.first.length; i += PAIR) {
      const top = run.first[i] ?? 0;
      const under = run.first[i + 1] ?? 0;
      if (under !== top + INDENT) out.push(fail(row(i + 1), under, `B6 second row at +${String(under - top)}, not +2`));
    }
  }
  return out;
};

export const RULES: readonly ((grid: Grid, k: Container) => readonly Failure[])[] = [b1, b2, b3, b4, b5, b6];
