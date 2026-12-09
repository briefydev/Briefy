// The drag handles (T20, our own design — herdr has none): wherever a size can change, a three-cell grip sits
// at the centre of that edge, and the grip is the only thing that drags. Four edges — the sidebar's rail, the
// dock's top border between the front and the workers, the diff pane's left edge, and every split between two
// panes — one arithmetic for where each grip is, read by the frame that draws it, by the hit test that answers a
// press on it, and by E44's mask (R7): a click on a grip is a click on the cells that were drawn.
//
// At rest a grip is the quiet step, so the edge reads as a rule with a handle on it; under the pointer it is
// the text ink, so the hand knows it has found something; while it is held it is the accent, like the pane
// with the keys. The rest of the edge stays whatever rule it is.
import { inkOf } from '../theme.js';
import { splitEdges } from './cockpit-panes.js';
import { sameEdge, vertical, type Edge } from '../edges.js';
import type { Canvas } from './canvas.js';
import type { Rects } from './layout.js';
import type { View } from './cockpit.js';
import type { Target } from './cockpit-hit.js';
import type { Ink } from '../paint/model.js';
import { GRIP_CELLS, gripOffset } from './layout.js';

/** Heavy where the rule is light, so the grip is the one thing on the edge that is not the edge. */
export const GRIP_GLYPHS = { vertical: '┃', horizontal: '━' } as const;

export type Grip = { readonly edge: Edge; readonly cells: readonly { readonly x: number; readonly y: number }[] };

/** The handle's three cells centred on a line: `from` to `from + length` along it, at `at` across. */
const centred = (line: { readonly at: number; readonly from: number; readonly length: number }, o: { readonly vertical: boolean }): Grip['cells'] => {
  if (line.length < GRIP_CELLS) return [];
  const start = line.from + gripOffset(line.length);
  return Array.from({ length: GRIP_CELLS }, (_, i) => (o.vertical ? { x: line.at, y: start + i } : { x: start + i, y: line.at }));
};

/** What the frame says about the pointer's hold on the handles: which is under it, and which it is dragging. */
export type Handling = { readonly over: Edge | null; readonly held: Edge | null };

/** Every grip on this frame, in the rectangles it was laid into. The rail's is on the sidebar's last column;
 *  the dock's on its top border; the diff's on its left border; a split's on the second child's first line —
 *  the same line `splitEdges` reports and the drag moves. None on a folded sidebar (its width is fixed), a
 *  folded dock or one zoomed over the whole work area (neither is dragged — zoomed, no pane is left above it
 *  to trade rows with), a closed diff (its rail is one column), or a zoomed tab (its splits are not drawn). */
export const gripsOf = (v: View, r: Rects): readonly Grip[] => [...named(v, r), ...splits(v, r)].filter((g) => g.cells.length > 0);

/** The dock's edge drags where the dock is on screen, open, and not held: while a terminal holds the keys the dock is the
 *  bar alone, held to its rows, and a grip centred on it sat on the bar's own words — a plan's word over a narrow bar ran
 *  under it (task row 115). */
const dockDrags = (v: View, r: Rects): boolean => r.dock.h > 0 && r.work.h > 0 && v.dock !== undefined && v.dock.collapsed !== true && v.dock.held !== true;

/** The three named edges, each only where its region is on screen and can be dragged. */
const named = (v: View, r: Rects): readonly Grip[] => {
  const rail = r.sidebar.w > 0 && v.geometry?.collapsed !== true;
  const dock = dockDrags(v, r);
  const diff = r.diff.w > 0 && (v.diff !== undefined || v.boardOwner === 'diff');
  return [
    ...(rail ? [{ edge: { kind: 'rail' } as const, cells: centred({ at: r.sidebar.x + r.sidebar.w - 1, from: r.sidebar.y, length: r.sidebar.h }, { vertical: true }) }] : []),
    ...(dock ? [{ edge: { kind: 'dock' } as const, cells: centred({ at: r.dock.y, from: r.dock.x, length: r.dock.w }, { vertical: false }) }] : []),
    ...(diff ? [{ edge: { kind: 'diff' } as const, cells: centred({ at: r.diff.x, from: r.diff.y, length: r.diff.h }, { vertical: true }) }] : []),
  ];
};

/** One grip per border between two panes, on the line `splitEdges` reports. */
const splits = (v: View, r: Rects): readonly Grip[] =>
  splitEdges(v.tree, r.work).map((e) => {
    const along = e.dir === 'beside' ? { from: e.rect.y, length: e.rect.h } : { from: e.rect.x, length: e.rect.w };
    return { edge: { kind: 'split', path: e.path, dir: e.dir }, cells: centred({ at: e.at, ...along }, { vertical: e.dir === 'beside' }) };
  });

/** The grip under a cell, or null. */
export const gripAt = (grips: readonly Grip[], x: number, y: number): Edge | null => grips.find((g) => g.cells.some((c) => c.x === x && c.y === y))?.edge ?? null;

/** The edge a hit stands for **when the hit is on its grip** — and nothing for the rest of the edge, the rule a
 *  press moves nothing on. The one reading the drag and the hover both make of a target (R7). */
export const edgeUnder = (t: Target | null): Edge | null => {
  if (t === null || !('handle' in t) || !t.handle) return null;
  if (t.kind === 'sidebarEdge') return { kind: 'rail' };
  if (t.kind === 'dockEdge') return { kind: 'dock' };
  if (t.kind === 'diffEdge') return { kind: 'diff' };
  return { kind: 'split', path: t.path, dir: t.dir };
};

/** Its ink: held, hovered, or at rest. */
const inkFor = (e: Edge, h: Handling): Ink => (sameEdge(h.held, e) ? inkOf('accent') : sameEdge(h.over, e) ? inkOf('text') : inkOf('overlay0'));

/** Every grip onto the canvas, over the rules the regions drew. */
export const drawGrips = (canvas: Canvas, grips: readonly Grip[], h: Handling): void => {
  for (const g of grips) {
    const text = vertical(g.edge) ? GRIP_GLYPHS.vertical : GRIP_GLYPHS.horizontal;
    for (const cell of g.cells) canvas.glyph(cell.x, cell.y, { ink: inkFor(g.edge, h), text });
  }
};
