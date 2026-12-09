// The handles under the pointer (T20): a bare move lights the grip it is over and nothing else, a press on one
// picks its edge up and the edge follows the hand by exactly the pointer's delta, a release lets go, a second
// press puts the edge back where it opens — and `^A` with an arrow moves the nearest edge without the mouse.
// Every case feeds SGR bytes at the cells the frame drew the grip in, and asserts the state and the frame.
import { describe, expect, it } from 'vitest';
import { sizedOf, split } from '../ui/cockpit-tree.js';
import { DEFAULT_WIDTH } from '../ui/screens/layout.js';
import { DOCK_DEFAULT } from '../ui/screens/cockpit-dock.js';
import { cockpitFrom, dockRowsOf } from '../ui/screens/cockpit-live.js';
import { gripsOf, type Grip } from '../ui/screens/grips.js';
import { layout, type Rects } from '../ui/screens/layout.js';
import { pointerStand, sgrReport } from './loop-fixture.js';
import type { Edge } from '../ui/edges.js';

const SIZE = { cols: 160, rows: 44 };
/** SGR: a bare move is the motion flag on "no button" (3); a drag is the motion flag on the left button. */
const HOVER = 35;
const DRAG = 32;
const report = sgrReport;

/** A stand with a worker selected, so the diff pane is open and every edge is on screen. */
const stand = () => {
  const { s, painter, build, at } = pointerStand({ size: SIZE });
  const onMouse = build();
  s.patch({ selected: '1' });
  // The chat open under the worker (`^A -`): a worker tab folds it to its strip, whose border is no handle.
  s.patch({ cockpit: { ...s.state().ui.cockpit, dockCollapsed: false } });
  const rects = (): Rects => {
    const st = s.state();
    return layout(SIZE.cols, SIZE.rows, { ...sizedOf(st.ui, SIZE.cols), dock: dockRowsOf({ columns: SIZE.cols, rows: SIZE.rows, ui: st.ui }) });
  };
  const grip = (kind: Edge['kind']): Grip => {
    const g = gripsOf(cockpitFrom(s.frame()), rects()).find((one) => one.edge.kind === kind);
    if (g === undefined) throw new Error(`no ${kind} grip on screen`);
    return g;
  };
  const frame = (): readonly string[] => {
    painter.paintNow();
    return painter.frame();
  };
  return { s, onMouse, rects, grip, frame, at };
};

describe('a bare move over the handles', () => {
  it('sets the grip under the pointer, and clears it when the pointer leaves', () => {
    const { s, onMouse, grip } = stand();
    const cell = grip('rail').cells[1] ?? { x: 0, y: 0 };
    expect(onMouse(report(HOVER, cell.x, cell.y))).toBe(true);
    expect(s.state().ui.grip).toEqual({ kind: 'rail' });
    onMouse(report(HOVER, cell.x + 10, cell.y));
    expect(s.state().ui.grip).toBeNull();
  });

  it('patches only when the handle under the hand changes: a move along a grip, or across the pane, costs no frame', () => {
    const { s, onMouse, grip } = stand();
    const cells = grip('rail').cells;
    onMouse(report(HOVER, cells[0]?.x ?? 0, cells[0]?.y ?? 0));
    const lit = s.state();
    onMouse(report(HOVER, cells[2]?.x ?? 0, cells[2]?.y ?? 0));
    expect(s.state()).toBe(lit);
    onMouse(report(HOVER, 60, 10));
    const dark = s.state();
    onMouse(report(HOVER, 61, 11));
    onMouse(report(HOVER, 70, 12));
    expect(s.state()).toBe(dark);
  });
});

describe('a drag on a handle', () => {
  it('the rail: press, move by five, release — the sidebar is five wider and the press itself moved nothing', () => {
    const { s, onMouse, grip, frame } = stand();
    const cell = grip('rail').cells[1] ?? { x: 0, y: 0 };
    const before = frame();
    onMouse(report(0, cell.x, cell.y));
    expect(s.state().ui.dragging).toEqual({ edge: { kind: 'rail' }, offset: 0 });
    // The press lights the grip in the accent and changes nothing else on the frame.
    const pressed = frame();
    expect(pressed.filter((row, i) => row !== before[i])).toHaveLength(0);
    expect(s.state().ui.cockpitAt.width).toBe(DEFAULT_WIDTH);
    onMouse(report(DRAG, cell.x + 5, cell.y));
    expect(s.state().ui.cockpitAt.width).toBe(DEFAULT_WIDTH + 5);
    onMouse(report(0, cell.x + 5, cell.y, 'm'));
    expect(s.state().ui.dragging).toBeNull();
    expect(s.state().ui.cockpitAt.width).toBe(DEFAULT_WIDTH + 5);
    // The grip moved with the edge, and the released hand is on it.
    expect(grip('rail').cells[1]?.x).toBe(cell.x + 5);
    expect(s.state().ui.grip).toEqual({ kind: 'rail' });
  });

  it('the dock: the border follows the hand by exactly the rows moved', () => {
    const { s, onMouse, grip } = stand();
    const cell = grip('dock').cells[0] ?? { x: 0, y: 0 };
    const was = s.state().ui.cockpitAt.dock;
    onMouse(report(0, cell.x, cell.y));
    onMouse(report(DRAG, cell.x, cell.y - 3));
    expect(s.state().ui.cockpitAt.dock).toBe(was + 3);
    expect(grip('dock').cells[0]?.y).toBe(cell.y - 3);
    onMouse(report(0, cell.x, cell.y - 3, 'm'));
  });

  it('the diff: its left edge follows the hand, and the worker pane gives up exactly those columns', () => {
    const { s, onMouse, grip, rects } = stand();
    const cell = grip('diff').cells[0] ?? { x: 0, y: 0 };
    const was = rects();
    onMouse(report(0, cell.x, cell.y));
    onMouse(report(DRAG, cell.x - 7, cell.y));
    expect(s.state().ui.cockpitAt.diff).toBe(was.diff.w + 7);
    expect(rects().diff.x).toBe(cell.x - 7);
    expect(rects().work.w).toBe(was.work.w - 7);
    onMouse(report(0, cell.x - 7, cell.y, 'm'));
  });

  it('a split: the border follows the hand, and the rest of the border picks nothing up', () => {
    const { s, onMouse, grip } = stand();
    s.patch({ cockpit: split(s.state().ui.cockpit, 'beside') });
    const cell = grip('split').cells[1] ?? { x: 0, y: 0 };
    onMouse(report(0, cell.x, cell.y));
    expect(s.state().ui.dragging).toMatchObject({ edge: { kind: 'split', dir: 'beside' } });
    onMouse(report(DRAG, cell.x + 4, cell.y));
    expect(grip('split').cells[1]?.x).toBe(cell.x + 4);
    onMouse(report(0, cell.x + 4, cell.y, 'm'));
    onMouse(report(0, cell.x + 4, cell.y + 8));
    expect(s.state().ui.dragging).toBeNull();
  });

  it('a second press on the grip within a gesture puts the edge back where it opens', () => {
    const { s, onMouse, grip, at } = stand();
    s.patch({ cockpitAt: { ...s.state().ui.cockpitAt, width: DEFAULT_WIDTH + 6, dock: DOCK_DEFAULT + 4 } });
    const click = (cell: { readonly x: number; readonly y: number }, when: number): void => {
      at(when);
      onMouse(report(0, cell.x, cell.y));
      onMouse(report(0, cell.x, cell.y, 'm'));
    };
    const rail = grip('rail').cells[1] ?? { x: 0, y: 0 };
    click(rail, 1000);
    click(rail, 1100);
    expect(s.state().ui.cockpitAt.width).toBe(DEFAULT_WIDTH);
    expect(s.state().ui.dragging).toBeNull();
    // Too slow is two single presses, and the dock stays where it was dragged.
    const dock = grip('dock').cells[0] ?? { x: 0, y: 0 };
    click(dock, 5000);
    click(dock, 6000);
    expect(s.state().ui.cockpitAt.dock).toBe(DOCK_DEFAULT + 4);
  });
});
