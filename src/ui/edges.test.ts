// The four edges (T20): where each is, where a drag or a chord puts it, and what "nearest" means from each pane.
// Every number is read off `layout()` — the same rectangles the frame draws — so a case here is a case on screen.
import { describe, expect, it } from 'vitest';
import { edgeBy, edgeReset, edgesReset, edgeTo, lineOf, nearestEdge, sameEdge, type Sized } from './edges.js';
import { DEFAULT_WIDTH, DIFF_MIN, layout, MAX_WIDTH, MIN_WIDTH, WORK_MIN } from './screens/layout.js';
import { DOCK_DEFAULT, DOCK_MIN } from './screens/cockpit-dock.js';
import { DIFF_PANE, DOCK_PANE, emptyCockpit, focusPane, sizedOf, split, tabOf } from './cockpit-tree.js';
import { splitEdges } from './screens/cockpit-panes.js';

const COLS = 120;
const ROWS = 40;
const DOCK = 14;

const sized = (over: Partial<Sized> = {}): Sized => ({ cockpitAt: { width: DEFAULT_WIDTH, repos: 0, workers: 0, dock: DOCK, diff: null }, cockpit: emptyCockpit, diffPin: 'auto', selected: '7', ...over });
const rectsOf = (ui: Sized) => layout(COLS, ROWS, { ...sizedOf(ui, COLS), dock: DOCK });
const at = (ui: Sized) => ({ rows: ROWS, cols: COLS, rects: rectsOf(ui) });
/** One `^A v` split, and the rectangles it was laid into. */
const beside = () => {
  const ui = sized({ cockpit: split(emptyCockpit, 'beside') });
  return { ui, r: rectsOf(ui) };
};

describe('lineOf', () => {
  it('reads each edge off the rectangles the frame was laid into', () => {
    const ui = sized();
    const r = rectsOf(ui);
    expect(lineOf({ kind: 'rail' }, r, ui.cockpit)).toBe(DEFAULT_WIDTH - 1);
    expect(lineOf({ kind: 'dock' }, r, ui.cockpit)).toBe(ROWS - DOCK);
    expect(lineOf({ kind: 'diff' }, r, ui.cockpit)).toBe(r.diff.x);
  });

  it('a split’s line is the second child’s first column, and nothing where the tree has no such split', () => {
    const { ui, r } = beside();
    const edge = splitEdges(tabOf(ui.cockpit).tree, r.work)[0];
    expect(lineOf({ kind: 'split', path: [], dir: 'beside' }, r, ui.cockpit)).toBe(edge?.at);
    expect(lineOf({ kind: 'split', path: ['a'], dir: 'under' }, r, ui.cockpit)).toBeNull();
    expect(lineOf({ kind: 'diff' }, rectsOf(sized({ selected: null })), ui.cockpit)).toBeNull();
  });
});

describe('edgeTo', () => {
  it('the rail: the column under the hand becomes the sidebar’s last, inside its bounds', () => {
    const ui = sized();
    expect(edgeTo(ui, { kind: 'rail' }, 29, at(ui)).cockpitAt?.width).toBe(30);
    expect(edgeTo(ui, { kind: 'rail' }, 2, at(ui)).cockpitAt?.width).toBe(MIN_WIDTH);
    expect(edgeTo(ui, { kind: 'rail' }, 90, at(ui)).cockpitAt?.width).toBe(MAX_WIDTH);
  });

  it('the dock: its rows are the distance from the row under the hand to the foot, never under its floor', () => {
    const ui = sized();
    expect(edgeTo(ui, { kind: 'dock' }, ROWS - 20, at(ui)).cockpitAt?.dock).toBe(20);
    expect(edgeTo(ui, { kind: 'dock' }, ROWS - 1, at(ui)).cockpitAt?.dock).toBe(DOCK_MIN);
  });

  it('the diff: its columns run from the column under the hand to the right edge, held between its floor and the work area’s', () => {
    const ui = sized();
    const mainW = COLS - DEFAULT_WIDTH;
    expect(edgeTo(ui, { kind: 'diff' }, COLS - 40, at(ui)).cockpitAt?.diff).toBe(40);
    expect(edgeTo(ui, { kind: 'diff' }, COLS - 3, at(ui)).cockpitAt?.diff).toBe(DIFF_MIN);
    expect(edgeTo(ui, { kind: 'diff' }, DEFAULT_WIDTH + 2, at(ui)).cockpitAt?.diff).toBe(mainW - WORK_MIN);
    // What the drag wrote is what `layout()` draws: the same clamp on both sides (R7).
    const dragged = { ...ui, cockpitAt: { ...ui.cockpitAt, diff: 40 } };
    expect(rectsOf(dragged).diff.w).toBe(40);
    expect(rectsOf(dragged).work.w + rectsOf(dragged).diff.w).toBe(mainW);
  });

  it('a split: the line under the hand becomes its share of the rectangle it divides, and lands on that column', () => {
    const { ui, r } = beside();
    const moved = edgeTo(ui, { kind: 'split', path: [], dir: 'beside' }, r.work.x + 20, at(ui));
    const after = { ...ui, ...moved };
    expect(lineOf({ kind: 'split', path: [], dir: 'beside' }, r, after.cockpit)).toBe(r.work.x + 20);
    // Clamped to a tenth of the span either way, as `^A r` is.
    const thin = { ...ui, ...edgeTo(ui, { kind: 'split', path: [], dir: 'beside' }, r.work.x + 1, at(ui)) };
    const tree = tabOf(thin.cockpit).tree;
    expect('at' in tree ? tree.at : -1).toBe(0.1);
    expect(edgeTo(ui, { kind: 'split', path: ['a', 'b'], dir: 'under' }, 5, at(ui))).toEqual({});
  });
});

describe('edgeBy, edgeReset and edgesReset', () => {
  it('moves an edge by cells off the line it is on', () => {
    const ui = sized();
    expect(edgeBy(ui, { kind: 'rail' }, 1, at(ui)).cockpitAt?.width).toBe(DEFAULT_WIDTH + 1);
    expect(edgeBy(ui, { kind: 'rail' }, -5, at(ui)).cockpitAt?.width).toBe(DEFAULT_WIDTH - 5);
    expect(edgeBy(ui, { kind: 'dock' }, -1, at(ui)).cockpitAt?.dock).toBe(DOCK + 1);
    expect(edgeBy(ui, { kind: 'diff' }, -1, at(ui)).cockpitAt?.diff).toBe(rectsOf(ui).diff.w + 1);
    // With the diff closed there is no line to move from.
    const closed = sized({ selected: null });
    expect(edgeBy(closed, { kind: 'diff' }, 1, at(closed))).toEqual({});
  });

  it('puts one edge, or every edge, back where it opens', () => {
    const ui = sized({ cockpitAt: { width: 30, repos: 0, workers: 0, dock: 20, diff: 40 }, cockpit: split(split(emptyCockpit, 'beside'), 'under') });
    expect(edgeReset(ui, { kind: 'rail' }).cockpitAt?.width).toBe(DEFAULT_WIDTH);
    expect(edgeReset(ui, { kind: 'dock' }).cockpitAt?.dock).toBe(DOCK_DEFAULT);
    expect(edgeReset(ui, { kind: 'diff' }).cockpitAt?.diff).toBeNull();
    const r = rectsOf(ui);
    const dragged = { ...ui, ...edgeTo(ui, { kind: 'split', path: [], dir: 'beside' }, r.work.x + 15, at(ui)) };
    const all = { ...dragged, ...edgesReset(dragged) };
    expect(all.cockpitAt).toEqual({ width: DEFAULT_WIDTH, repos: 0, workers: 0, dock: DOCK_DEFAULT, diff: null });
    const tree = tabOf(all.cockpit).tree;
    expect('at' in tree ? tree.at : -1).toBe(0.5);
    expect('at' in tree && 'at' in tree.b ? tree.b.at : -1).toBe(0.5);
  });
});

describe('nearestEdge', () => {
  it('from a lone pane: the rail to the left, the diff to the right, the dock’s border up and down', () => {
    const ui = sized();
    const r = rectsOf(ui);
    expect(nearestEdge(ui, 'left', r)).toEqual({ kind: 'rail' });
    expect(nearestEdge(ui, 'right', r)).toEqual({ kind: 'diff' });
    expect(nearestEdge(ui, 'down', r)).toEqual({ kind: 'dock' });
    expect(nearestEdge(ui, 'up', r)).toEqual({ kind: 'dock' });
    // The upper pane of a vertical split: the split below it, and nothing above — the strip does not move.
    const stacked = sized({ cockpit: focusPane(split(emptyCockpit, 'under'), 'p1') });
    expect(nearestEdge(stacked, 'down', rectsOf(stacked))).toEqual({ kind: 'split', path: [], dir: 'under' });
    expect(nearestEdge(stacked, 'up', rectsOf(stacked))).toBeNull();
    // A folded diff is a one-column rail, which does not resize.
    const railed = sized({ diffPin: 'off' });
    expect(nearestEdge(railed, 'right', rectsOf(railed))).toBeNull();
  });

  it('from a split pane: the border on the arrow’s side, and the outer edge past it', () => {
    const ui = sized({ cockpit: split(emptyCockpit, 'beside') });
    const r = rectsOf(ui);
    // `^A v` leaves the keys on the new pane, the right-hand one: its left edge is the split, its right the diff.
    expect(nearestEdge(ui, 'left', r)).toEqual({ kind: 'split', path: [], dir: 'beside' });
    expect(nearestEdge(ui, 'right', r)).toEqual({ kind: 'diff' });
    const left = { ...ui, cockpit: focusPane(ui.cockpit, 'p1') };
    expect(nearestEdge(left, 'right', r)).toEqual({ kind: 'split', path: [], dir: 'beside' });
    expect(nearestEdge(left, 'left', r)).toEqual({ kind: 'rail' });
    expect(nearestEdge(left, 'down', r)).toEqual({ kind: 'dock' });
  });

  it('from the dock and the diff: their own edges, and nothing the other way', () => {
    const ui = sized();
    const r = rectsOf(ui);
    const dock = { ...ui, cockpit: focusPane(ui.cockpit, DOCK_PANE) };
    expect(nearestEdge(dock, 'up', r)).toEqual({ kind: 'dock' });
    expect(nearestEdge(dock, 'down', r)).toEqual({ kind: 'dock' });
    expect(nearestEdge(dock, 'left', r)).toEqual({ kind: 'rail' });
    const diff = { ...ui, cockpit: focusPane(ui.cockpit, DIFF_PANE) };
    expect(nearestEdge(diff, 'left', r)).toEqual({ kind: 'diff' });
    expect(nearestEdge(diff, 'up', r)).toBeNull();
  });
});

describe('sameEdge', () => {
  it('tells edges apart by kind, and splits by direction and path', () => {
    expect(sameEdge({ kind: 'rail' }, { kind: 'rail' })).toBe(true);
    expect(sameEdge({ kind: 'rail' }, { kind: 'dock' })).toBe(false);
    expect(sameEdge({ kind: 'split', path: ['a'], dir: 'beside' }, { kind: 'split', path: ['a'], dir: 'beside' })).toBe(true);
    expect(sameEdge({ kind: 'split', path: ['a'], dir: 'beside' }, { kind: 'split', path: ['b'], dir: 'beside' })).toBe(false);
    expect(sameEdge(null, null)).toBe(true);
    expect(sameEdge({ kind: 'rail' }, null)).toBe(false);
  });
});
