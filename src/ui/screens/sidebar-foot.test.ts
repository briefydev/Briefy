// The sidebar's foot (task rows 70 and 100): `≡ settings` at the left of the sidebar's last row and `✕ exit` at its
// right, against the `«`, wherever the sidebar has the room for their words — and back on the strip's right where it has not, so exit is always in view and
// never twice. Drawn, pressed and chosen off one reading (`footFits`, R7).
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { cockpitFrom } from './cockpit-live.js';
import { halfMaxes, halfRowsAt, sidebarRows, type Sidebar } from './cockpit-sidebar.js';
import { targetAt } from './cockpit-hit.js';
import { COCKPIT_DEMO } from './cockpit-demo.js';
import { footFits } from './sidebar-foot.js';
import { DEFAULT_WIDTH, MIN_WIDTH, layout } from './layout.js';
import { inkOf } from '../theme.js';
import type { Cell, Row } from '../paint/model.js';

const SIDEBAR: Sidebar = { repos: [], workers: [] };
/** A row a column at a time: a cell holding a word stands for each column it covers. */
const columns = (row: Row | undefined): readonly Cell[] => (row?.cells ?? []).flatMap((cell) => Array.from(cell.text, (text) => ({ ...cell, text })));
const lastRow = (v: Sidebar, w = DEFAULT_WIDTH): readonly Cell[] => columns(sidebarRows(v, { x: 0, y: 0, w, h: 12 }).at(-1));
const text = (cells: readonly Cell[]): string => cells.map((c) => c.text).join('');

describe('the sidebar\'s foot', () => {
  it('fits a sidebar of 23 columns or more — the default does, a folded or narrowest one does not', () => {
    expect(footFits(DEFAULT_WIDTH)).toBe(true);
    expect(footFits(23)).toBe(true);
    expect(footFits(22)).toBe(false);
    expect(footFits(MIN_WIDTH)).toBe(false);
    expect(footFits(4)).toBe(false);
  });

  it('says both as words on the sidebar\'s own ground — no lift — the ≡ where every entry\'s ink starts, and keeps the `«`', () => {
    const cells = lastRow({ ...SIDEBAR, foot: 'shut' });
    expect(text(cells)).toBe(' ≡ settings      ✕ exit «│');
    expect(cells[1]).toMatchObject({ text: '≡', ink: inkOf('accent') });
    expect(cells[3]).toMatchObject({ text: 's', ink: inkOf('overlay0') });
    expect(cells[17]).toMatchObject({ text: '✕', ink: inkOf('red') });
    expect(cells[19]).toMatchObject({ text: 'e', ink: inkOf('red') });
    expect(cells[24]).toMatchObject({ text: '«', ink: inkOf('accent') });
    expect(cells.slice(0, -1).every((cell) => cell.surface === undefined)).toBe(true);
    expect(cells.findIndex((c) => c.text === '«')).toBe(lastRow(SIDEBAR).findIndex((c) => c.text === '«'));
  });

  it('puts exit against the `«` at any width the foot fits, and never nearer settings than the narrowest foot has it', () => {
    expect(text(lastRow({ ...SIDEBAR, foot: 'shut' }, 23))).toBe(' ≡ settings   ✕ exit «│');
    expect(text(lastRow({ ...SIDEBAR, foot: 'shut' }, 40))).toBe(` ≡ settings${' '.repeat(20)}✕ exit «│`);
    expect(text(lastRow({ ...SIDEBAR, foot: 'shut' }, 20)).startsWith(' ≡ settings   ✕ exit')).toBe(true);
  });

  it('keeps the ≡ in the accent, as `+ new` keeps its `+`, lifts the word while its dialog is up, and is absent with no foot asked', () => {
    expect(lastRow({ ...SIDEBAR, foot: 'open' })[1]).toMatchObject({ text: '≡', ink: inkOf('accent') });
    expect(lastRow({ ...SIDEBAR, foot: 'open' })[3]).toMatchObject({ text: 's', ink: inkOf('overlay1') });
    expect(text(lastRow(SIDEBAR)).trim()).toBe('«│');
  });

  it('keeps a row of air between a full crew and the chips — drawn, pressed and scrolled alike — and never moves the divider', () => {
    const crew: Sidebar = { ...SIDEBAR, workers: Array.from({ length: 12 }, (_, i) => ({ host: 'here', repo: 'p_new', tab: '1', label: String(141 + i), state: 'working' as const })) };
    const h = 30;
    const [top, under] = halfRowsAt(h);
    expect(halfRowsAt(h, 'shut')).toEqual([top, under - 2]);
    expect(halfMaxes({ ...crew, foot: 'shut' }, h).workers).toBe(halfMaxes(crew, h).workers + 2);
    const rows = sidebarRows({ ...crew, foot: 'shut' }, { x: 0, y: 0, w: DEFAULT_WIDTH, h }).map((r) => text(columns(r)).slice(0, DEFAULT_WIDTH - 1).trim());
    expect(rows.at(-2)).toBe('');
    expect(rows.at(-3)).not.toBe('');
    const v = { ...COCKPIT_DEMO, sidebar: { ...crew, foot: 'shut' as const } };
    expect(targetAt(v, 5, h - 2, { cols: 120, rows: h })).toBeNull();
  });

  it('answers a press on each chip with its own kind, and nothing between them or with no foot drawn', () => {
    const size = { cols: 120, rows: 40 };
    const v = { ...COCKPIT_DEMO, sidebar: { ...COCKPIT_DEMO.sidebar, foot: 'shut' as const } };
    const w = layout(size.cols, size.rows, v.geometry).sidebar.w;
    expect(footFits(w)).toBe(true);
    const last = size.rows - 1;
    const exit = w - '«│'.length - ' ✕ exit'.length;
    expect(targetAt(v, 1, last, size)).toEqual({ kind: 'gear' });
    expect(targetAt(v, 10, last, size)).toEqual({ kind: 'gear' });
    expect(targetAt(v, exit, last, size)).toEqual({ kind: 'exit' });
    expect(targetAt(v, exit + 5, last, size)).toEqual({ kind: 'exit' });
    for (const x of [0, 11, exit - 1, exit + 6]) expect(['gear', 'exit']).not.toContain(targetAt(v, x, last, size)?.kind);
    expect(targetAt(COCKPIT_DEMO, 2, last, size)).not.toMatchObject({ kind: 'gear' });
  });
});

describe('where Briefy\'s own two stand on the live screen', () => {
  it('on the foot at the default width — the strip keeps only the tabs, `+` and `▸ agents`', () => {
    const v = cockpitFrom(wideFrame());
    expect(v.sidebar.foot).toBe('shut');
    expect(v.tabs.gear).toBeUndefined();
    expect(v.tabs.exit).toBeUndefined();
    expect(v.tabs.agents).toBe('shut');
  });

  it('back on the strip when the sidebar folds or is dragged too narrow — never in both places', () => {
    const f = wideFrame();
    for (const ui of [{ ...f.ui, cockpit: { ...f.ui.cockpit, collapsed: true } }, { ...f.ui, cockpitAt: { ...f.ui.cockpitAt, width: MIN_WIDTH } }]) {
      const v = cockpitFrom({ ...f, ui });
      expect(v.sidebar.foot).toBeUndefined();
      expect(v.tabs.gear).toBe('shut');
      expect(v.tabs.exit).toBe(true);
    }
  });

  it('says the settings dialog is open on whichever gear is drawn', () => {
    const f = wideFrame();
    const open = { ...f, ui: { ...f.ui, settings: { tab: 0, row: 0, search: null, input: null } } };
    expect(cockpitFrom(open).sidebar.foot).toBe('open');
    expect(cockpitFrom({ ...open, ui: { ...open.ui, cockpit: { ...open.ui.cockpit, collapsed: true } } }).tabs.gear).toBe('open');
  });
});
