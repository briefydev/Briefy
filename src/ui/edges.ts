// The four edges a size lives on (T20): the sidebar's rail, the dock's top border between the front and the
// workers, the diff pane's left edge, and every split between two panes. Pure: an edge, where its line is on
// screen, and where it goes — for a drag, for `^A ←→↑↓`, and for the reset — in one place, so the pointer and
// the keys cannot clamp the same edge two ways (R7). Nothing here is drawn; `screens/grips.ts` draws the handles
// and `engine/drags.ts` holds one while the button is down.
import { DOCK_DEFAULT, DOCK_MIN } from './screens/cockpit-dock.js';
import { paneRects, splitEdges, type SplitEdge } from './screens/cockpit-panes.js';
import { DEFAULT_WIDTH, diffWidthOf, MAX_WIDTH, MIN_WIDTH, type Rect, type Rects } from './screens/layout.js';
import { DIFF_PANE, DOCK_PANE, drawnTree, splitAt, splitsReset, tabOf, type Cockpit, type DiffPin } from './cockpit-tree.js';

/** Which edge: the three named ones, and a split by its path from the tab's root. */
export type Edge = { readonly kind: 'rail' } | { readonly kind: 'dock' } | { readonly kind: 'diff' } | { readonly kind: 'split'; readonly path: readonly ('a' | 'b')[]; readonly dir: SplitEdge['dir'] };

/** A handle the pointer has picked up and not let go of: the edge, and how far the pointer was from its line
 *  at the press, so the edge follows the hand without a jump (T20). Held in `ui.dragging` until the release. */
export type Grabbed = { readonly edge: Edge; readonly offset: number };

/** Which way an edge's line runs on screen: a vertical line moves left and right, a horizontal one up and down. */
export const vertical = (e: Edge): boolean => e.kind === 'rail' || e.kind === 'diff' || (e.kind === 'split' && e.dir === 'beside');

/** The same edge, or the same nothing: what a hover compares before it patches. */
export const sameEdge = (a: Edge | null, b: Edge | null): boolean => {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && (a.kind !== 'split' || b.kind !== 'split' || (a.dir === b.dir && a.path.join('') === b.path.join('')));
};

/** The little of the client's state an edge is read from and written to: the pointer-moved sizes, the tabs, and
 *  the diff's pin — the same fields every `layout()` reading spreads. */
export type Sized = {
  readonly cockpitAt: { readonly width: number; readonly repos: number; readonly workers: number; readonly dock: number; readonly diff: number | null };
  readonly cockpit: Cockpit;
  readonly diffPin: DiffPin;
  readonly selected: string | null;
};

/** The split an edge names, as the frame laid it out — or null when the tree no longer holds it (closed mid-drag). */
export const splitOf = (e: Edge, c: Cockpit, work: Rect): SplitEdge | null => {
  if (e.kind !== 'split') return null;
  return splitEdges(drawnTree(tabOf(c)), work).find((s) => s.dir === e.dir && s.path.join('') === e.path.join('')) ?? null;
};

/** The screen line an edge is on right now: a column for a vertical edge, a row for a horizontal one — read off
 *  the rectangles the frame was laid into, never computed a second way. Null where the edge is not on screen. */
export const lineOf = (e: Edge, r: Rects, c: Cockpit): number | null => {
  if (e.kind === 'rail') return r.sidebar.w > 0 ? r.sidebar.x + r.sidebar.w - 1 : null;
  if (e.kind === 'dock') return r.dock.h > 0 ? r.dock.y : null;
  if (e.kind === 'diff') return r.diff.w > 0 ? r.diff.x : null;
  return splitOf(e, c, r.work)?.at ?? null;
};

/** The state with an edge's line moved **to** a screen line: the drag hands in where the pointer put it, the
 *  keys hand in the old line and a step. Each size is held inside its own bounds here — the rail's, the dock's
 *  floor, the diff's floor and the work area's, a split's share — the same bounds `layout()` and `dockRows()`
 *  draw by, so the edge lands where the hand is and never a cell past where it can go. */
export const edgeTo = (ui: Sized, e: Edge, line: number, o: { readonly rows: number; readonly cols: number; readonly rects: Rects }): Partial<Sized> => {
  const at = ui.cockpitAt;
  if (e.kind === 'rail') return { cockpitAt: { ...at, width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, line + 1)) } };
  // The dock grows upwards: its rows are the distance from its top border to the foot of the terminal.
  if (e.kind === 'dock') return { cockpitAt: { ...at, dock: Math.max(DOCK_MIN, o.rows - line) } };
  if (e.kind === 'diff') {
    const mainW = o.rects.work.w + o.rects.diff.w;
    return { cockpitAt: { ...at, diff: diffWidthOf(mainW, { diffWidth: o.cols - line }) } };
  }
  const s = splitOf(e, ui.cockpit, o.rects.work);
  if (s === null) return {};
  const ratio = e.dir === 'beside' ? (line - s.rect.x) / Math.max(1, s.rect.w) : (line - s.rect.y) / Math.max(1, s.rect.h);
  return { cockpit: splitAt(ui.cockpit, e.path, ratio) };
};

/** `^A ←→↑↓`: an edge's line moved by so many cells, off the line it is on now. */
export const edgeBy = (ui: Sized, e: Edge, by: number, o: { readonly rows: number; readonly cols: number; readonly rects: Rects }): Partial<Sized> => {
  const line = lineOf(e, o.rects, ui.cockpit);
  return line === null ? {} : edgeTo(ui, e, line + by, o);
};

/** `^A =`, and a double-click on any handle: the edge back to what it opens at. The diff's default is its share
 *  of the surface — `null`, so a wider terminal gives it more — and a split's is the half `^A v` gave it. */
export const edgeReset = (ui: Sized, e: Edge): Partial<Sized> => {
  const at = ui.cockpitAt;
  if (e.kind === 'rail') return { cockpitAt: { ...at, width: DEFAULT_WIDTH } };
  if (e.kind === 'dock') return { cockpitAt: { ...at, dock: DOCK_DEFAULT } };
  if (e.kind === 'diff') return { cockpitAt: { ...at, diff: null } };
  return { cockpit: splitAt(ui.cockpit, e.path, HALF) };
};
const HALF = 0.5;

/** Every edge back at once: the three sizes, and every split of the tab you are on. */
export const edgesReset = (ui: Sized): Partial<Sized> => ({ cockpitAt: { ...ui.cockpitAt, width: DEFAULT_WIDTH, dock: DOCK_DEFAULT, diff: null }, cockpit: splitsReset(ui.cockpit) });

/** The arrow's own direction: which way the edge moves, and which axis it is on. */
export type Arrow = 'left' | 'right' | 'up' | 'down';

/** The edge `^A` + an arrow moves: the one nearest the pane with the keys on the arrow's axis. Inside the work
 *  area that is the split on the arrow's side of the pane — the border you can see there; past the last split,
 *  the region's outer edge on that axis: the rail to the left, the diff to the right, and the dock's border for
 *  up and down alike where the pane stands on it (a pane's top is the strip, which does not move, so `↑` on the
 *  lowest pane lifts the dock's border and `↓` lowers it). The dock's own arrows are its border and the
 *  surface's two side edges; the diff's are its own edge, and nothing up or down — it keeps its full height.
 *  Null where the arrow points at nothing that moves, so the chord can say so (§6, R27). */
export const nearestEdge = (ui: Sized, arrow: Arrow, r: Rects): Edge | null => {
  const tab = tabOf(ui.cockpit);
  if (tab.focused === DIFF_PANE) return sideways(arrow) ? { kind: 'diff' } : null;
  if (tab.focused === DOCK_PANE) return sideways(arrow) ? outer(arrow, r) : outer('down', r);
  const here = paneRects(drawnTree(tab), r.work).find((p) => p.id === tab.focused)?.rect;
  if (here === undefined) return null;
  const split = nearestSplit(ui.cockpit, { here, work: r.work, arrow });
  if (split !== null) return split;
  return sideways(arrow) || here.y + here.h === r.work.y + r.work.h ? outer(arrow, r) : null;
};

const sideways = (arrow: Arrow): boolean => arrow === 'left' || arrow === 'right';

/** The surface's own edge in a direction: the rail leftwards, the diff rightwards, the dock up or down — each
 *  only where it is on screen. */
const outer = (arrow: Arrow, r: Rects): Edge | null => {
  if (arrow === 'left') return r.sidebar.w > 0 ? { kind: 'rail' } : null;
  if (arrow === 'right') return r.diff.w > RAIL ? { kind: 'diff' } : null;
  return r.dock.h > 0 ? { kind: 'dock' } : null;
};
/** A folded diff is a one-column rail, and a rail does not resize. */
const RAIL = 1;

/** The split whose border lies on the arrow's side of the focused pane: for `→` the border at the pane's right
 *  edge, for `←` the one at its left. A pane with a split on the other side only has its outer edge that way. */
const nearestSplit = (c: Cockpit, o: { readonly here: Rect; readonly work: Rect; readonly arrow: Arrow }): Edge | null => {
  const { here, arrow } = o;
  const wanted = arrow === 'right' ? here.x + here.w : arrow === 'left' ? here.x : arrow === 'down' ? here.y + here.h : here.y;
  const dir = sideways(arrow) ? 'beside' : 'under';
  const edge = splitEdges(drawnTree(tabOf(c)), o.work).find((s) => s.dir === dir && s.at === wanted);
  return edge === undefined ? null : { kind: 'split', path: edge.path, dir: edge.dir };
};
