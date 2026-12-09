// The drag handles (T20): one grip at the centre of every edge a size lives on, its cells the ones the hit test
// answers a press on, and its ink saying whether the hand is near, on, or holding it.
import { leftOut } from '../../core/left-out.js';
import { describe, expect, it } from 'vitest';
import { cockpitScreen, COCKPIT_COLUMNS, COCKPIT_ROWS } from './cockpit.js';
import { COCKPIT_DEMO, COCKPIT_PANES_DEMO } from './cockpit-demo.js';
import { GRIP_GLYPHS, gripAt, gripsOf, type Grip } from './grips.js';
import { targetAt } from './cockpit-hit.js';
import { GRIP_CELLS, layout } from './layout.js';
import { paintOf } from '../paint/paint.js';
import { inkOf } from '../theme.js';
import type { Edge } from '../edges.js';

const SIZE = { cols: COCKPIT_COLUMNS, rows: COCKPIT_ROWS };
const LOOK = { depth: 'truecolor', theme: 'clay' } as const;
const rectsOf = (v: typeof COCKPIT_DEMO) => layout(SIZE.cols, SIZE.rows, { ...v.geometry, diff: v.diff !== undefined });
const DOCK = 14;
/** The demo with a dock, so the front/worker divider is on screen too. */
const docked = { ...COCKPIT_DEMO, geometry: { dock: DOCK }, dock: { title: 'alpha', lines: [], strip: { composer: { text: '' } } } };

const kindsOf = (grips: readonly Grip[]): readonly string[] => grips.map((g) => g.edge.kind);
const hex = (ink: Parameters<typeof inkOf>[0]): string => paintOf(LOOK, inkOf(ink)).color;

/** The cell as the frame painted it: its glyph and its colour. */
const cellOf = (v: typeof COCKPIT_DEMO, x: number, y: number): { readonly text: string; readonly color: string } => {
  const row = cockpitScreen(v).rows[y];
  let col = 0;
  for (const cell of row?.cells ?? []) {
    const chars = Array.from(cell.text);
    if (x >= col && x < col + chars.length) return { text: chars[x - col] ?? '', color: paintOf(LOOK, cell.ink).color };
    col += chars.length;
  }
  return { text: '', color: '' };
};

describe('gripsOf', () => {
  it('a grip on every edge that resizes: the rail, the dock, the diff and each split', () => {
    const grips = gripsOf(docked, rectsOf(docked));
    expect([...kindsOf(grips)].sort()).toEqual(['diff', 'dock', 'rail', 'split']);
    for (const g of grips) expect(g.cells).toHaveLength(GRIP_CELLS);
  });

  // Task row 115: while a terminal holds the keys the dock is the bar alone, held to its rows — nothing to drag, and a grip
  // centred on it sat on the bar's own words.
  it('no dock grip while a terminal holds the keys: the bar is all the dock there is', () => {
    const held = { ...docked, dock: { ...docked.dock, held: true } };
    expect([...kindsOf(gripsOf(held, rectsOf(held)))].sort()).toEqual(['diff', 'rail', 'split']);
  });

  it('each is three cells centred on its edge’s own line', () => {
    const r = rectsOf(docked);
    const grips = gripsOf(docked, r);
    const rail = grips.find((g) => g.edge.kind === 'rail');
    expect(rail?.cells.every((c) => c.x === r.sidebar.w - 1)).toBe(true);
    expect(rail?.cells[1]?.y).toBe(Math.floor((r.sidebar.h - GRIP_CELLS) / 2) + 1);
    const dock = grips.find((g) => g.edge.kind === 'dock');
    expect(dock?.cells.every((c) => c.y === r.dock.y)).toBe(true);
    expect(dock?.cells[0]?.x).toBe(r.dock.x + Math.floor((r.dock.w - GRIP_CELLS) / 2));
    const diff = grips.find((g) => g.edge.kind === 'diff');
    expect(diff?.cells.every((c) => c.x === r.diff.x)).toBe(true);
    const split = grips.find((g) => g.edge.kind === 'split');
    expect(split?.edge).toEqual({ kind: 'split', path: [], dir: 'beside' });
  });

  it('none on a folded sidebar, a folded dock, a closed diff, or a tab with no split', () => {
    const folded = { ...docked, geometry: { ...docked.geometry, collapsed: true }, dock: { ...docked.dock, collapsed: true }, tree: { pane: 'live' } };
    const { diff: gone, ...closed } = folded;
    leftOut(gone);
    expect(gripsOf(closed, rectsOf(closed))).toEqual([]);
  });

  it('four panes carry three split grips, one per border, at the lines `splitEdges` reports', () => {
    const v = COCKPIT_PANES_DEMO;
    const grips = gripsOf(v, rectsOf(v)).filter((g) => g.edge.kind === 'split');
    expect(grips).toHaveLength(3);
    const dirs = grips.map((g) => (g.edge.kind === 'split' ? g.edge.dir : '')).sort();
    expect(dirs).toEqual(['beside', 'under', 'under']);
  });
});

describe('the hit test on a grip', () => {
  it('answers each grip’s cells with its edge and `handle: true`, and the rest of the edge with `handle: false`', () => {
    const r = rectsOf(docked);
    const grips = gripsOf(docked, r);
    const on: Readonly<Record<Edge['kind'], string>> = { rail: 'sidebarEdge', dock: 'dockEdge', diff: 'diffEdge', split: 'splitBorder' };
    for (const g of grips) {
      for (const cell of g.cells) expect(targetAt(docked, cell.x, cell.y, SIZE), `${g.edge.kind} at ${String(cell.x)},${String(cell.y)}`).toMatchObject({ kind: on[g.edge.kind], handle: true });
      expect(gripAt(grips, g.cells[0]?.x ?? -1, g.cells[0]?.y ?? -1)).toEqual(g.edge);
    }
    // One cell past the grip along the same edge: the rule, which drags nothing.
    expect(targetAt(docked, r.sidebar.w - 1, (grips.find((g) => g.edge.kind === 'rail')?.cells[2]?.y ?? 0) + 1, SIZE)).toEqual({ kind: 'sidebarEdge', handle: false });
    expect(targetAt(docked, r.diff.x, 5, SIZE)).toEqual({ kind: 'diffEdge', handle: false });
    expect(targetAt(docked, r.dock.x + r.dock.w - 5, r.dock.y, SIZE)).toMatchObject({ kind: 'dockEdge', handle: false });
  });
});

describe('the grip’s ink', () => {
  const railCell = (v: typeof COCKPIT_DEMO) => gripsOf(v, rectsOf(v)).find((g) => g.edge.kind === 'rail')?.cells[1] ?? { x: -1, y: -1 };

  it('the quiet step at rest, the text ink under the pointer, the accent while held', () => {
    const at = railCell(docked);
    expect(cellOf(docked, at.x, at.y)).toEqual({ text: GRIP_GLYPHS.vertical, color: hex('overlay0') });
    const over = { ...docked, handles: { over: { kind: 'rail' } as const, held: null } };
    expect(cellOf(over, at.x, at.y).color).toBe(hex('text'));
    const held = { ...docked, handles: { over: { kind: 'rail' } as const, held: { kind: 'rail' } as const } };
    expect(cellOf(held, at.x, at.y).color).toBe(hex('accent'));
    // Another edge under the pointer leaves this one at rest.
    const other = { ...docked, handles: { over: { kind: 'diff' } as const, held: null } };
    expect(cellOf(other, at.x, at.y).color).toBe(hex('overlay0'));
  });

  it('a horizontal edge wears the heavy rule, a vertical one the heavy bar', () => {
    const dock = gripsOf(docked, rectsOf(docked)).find((g) => g.edge.kind === 'dock')?.cells[0] ?? { x: -1, y: -1 };
    expect(cellOf(docked, dock.x, dock.y).text).toBe(GRIP_GLYPHS.horizontal);
    const diff = gripsOf(docked, rectsOf(docked)).find((g) => g.edge.kind === 'diff')?.cells[0] ?? { x: -1, y: -1 };
    expect(cellOf(docked, diff.x, diff.y).text).toBe(GRIP_GLYPHS.vertical);
  });
});
