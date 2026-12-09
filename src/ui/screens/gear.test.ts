// The settings gear on the tab strip (2026-10-01): flush right as a ` ≡ settings ` chip, a quiet tab's ground while shut
// and the open chip's fill while its dialog is up, never run over by a chip, and a hit of its own kind — a press on it
// is never read as a tab. Since task row 70 it stands here only where the sidebar's foot cannot (`sidebar-foot.test.ts`).
import { describe, expect, it } from 'vitest';
import { AGENTS_HIT, GEAR_HIT, NEW_TAB_HIT, tabColumnsOf, tabRows, type TabBar } from './cockpit-tabs.js';
import { targetAt } from './cockpit-hit.js';
import { COCKPIT_DEMO } from './cockpit-demo.js';
import { inkOf } from '../theme.js';
import { layout } from './layout.js';
import type { Cell } from '../paint/model.js';

const RECT = { x: 26, y: 0, w: 60, h: 1 };
const bar = (gear: TabBar['gear'], tabs = 2): TabBar => ({ tabs: Array.from({ length: tabs }, (_, i) => ({ label: String(i + 1), id: `t${String(i + 1)}`, active: i === 0 })), ...(gear === undefined ? {} : { gear }) });

/** What an open chip's cells wear, as the tab with the keys does: the accent, bold, and no ground. */
const LIT = { ink: inkOf('accent'), paint: { bold: true } } as const;

describe('the gear on the tab strip', () => {
  it('stands flush right, one cell in, twelve cells wide — and a strip with none keeps its old columns', () => {
    const cols = tabColumnsOf(bar('shut'), RECT);
    expect(cols.at(-1)).toEqual({ id: GEAR_HIT, from: RECT.x + RECT.w - 13, to: RECT.x + RECT.w - 1 });
    expect(tabColumnsOf(bar(undefined), RECT).some((c) => c.id === GEAR_HIT)).toBe(false);
  });

  // No fill, shut or open: the strip is the screen's top row, and a fill there is carried into the window's padding
  // (`cockpit-tabs.ts`, the owner, 2026-11-28). Open is the accent in bold, as the tab with the keys is.
  it('is drawn as ≡ in the accent beside a quiet word while shut, and all in the accent, bold, while its dialog is up', () => {
    const at = RECT.w - 12;
    const row = (gear: 'shut' | 'open'): readonly Cell[] => tabRows(bar(gear), RECT)[0]?.cells ?? [];
    expect([row('shut')[at], row('shut')[at + 2]]).toEqual([{ text: '≡', ink: inkOf('accent') }, { text: 's', ink: inkOf('overlay1') }]);
    expect([row('open')[at], row('open')[at + 2]]).toEqual([{ text: '≡', ...LIT }, { text: 's', ...LIT }]);
  });

  it('is never run over by a chip, however many tabs there are — nor is the agents chip beside it', () => {
    for (const v of [bar('shut', 20), { ...bar('shut', 20), agents: 'shut' as const }]) {
      const cols = tabColumnsOf(v, RECT);
      const right = cols.find((c) => c.id === AGENTS_HIT) ?? cols.find((c) => c.id === GEAR_HIT);
      const rest = cols.filter((c) => c.id !== GEAR_HIT && c.id !== AGENTS_HIT);
      expect(right).toBeDefined();
      expect(Math.max(...rest.map((c) => c.to))).toBeLessThanOrEqual(right?.from ?? 0);
      expect(rest.some((c) => c.id === NEW_TAB_HIT)).toBe(true);
    }
  });

  it('answers a press of its own kind — never a tab — and so does the agents chip', () => {
    const v = { ...COCKPIT_DEMO, tabs: { ...COCKPIT_DEMO.tabs, gear: 'shut' as const, agents: 'shut' as const } };
    const size = { cols: 120, rows: 40 };
    const agents = tabColumnsOf(v.tabs, layout(size.cols, size.rows, v.geometry).tabbar).find((c) => c.id === AGENTS_HIT);
    expect(targetAt(v, size.cols - 12, 0, size)).toEqual({ kind: 'gear' });
    expect(targetAt(v, agents?.from ?? -1, 0, size)).toEqual({ kind: 'agents' });
  });
});

// `▸ agents` (2026-10-05): your own agents, for whoever came for those. At the strip's right end since task row 72, where it
// never moves: `+` still follows the last tab, and the tabs scroll a cell before they would touch it.
describe('the agents chip on the tab strip', () => {
  const withAgents = (agents: NonNullable<TabBar['agents']>, tabs = 2): TabBar => ({ ...bar('shut', tabs), agents });
  const colOf = (v: TabBar, id: string): { readonly from: number; readonly to: number } | undefined => tabColumnsOf(v, RECT).find((c) => c.id === id);
  const fromOf = (v: TabBar, id: string): number => colOf(v, id)?.from ?? Number.NaN;
  const toOf = (v: TabBar, id: string): number => colOf(v, id)?.to ?? Number.NaN;

  it('stands at the strip\'s right end, ten cells wide, a cell of air before the gear — `+` still after the last tab', () => {
    expect(colOf(withAgents('shut'), NEW_TAB_HIT)).toEqual({ id: NEW_TAB_HIT, from: RECT.x + 17, to: RECT.x + 20 });
    expect(colOf(withAgents('shut'), AGENTS_HIT)).toEqual({ id: AGENTS_HIT, from: RECT.x + 36, to: RECT.x + 46 });
    expect(colOf({ ...withAgents('shut'), mouse: false }, AGENTS_HIT)).toEqual({ id: AGENTS_HIT, from: RECT.x + 36, to: RECT.x + 46 });
    expect(fromOf(withAgents('shut'), GEAR_HIT)).toBe(toOf(withAgents('shut'), AGENTS_HIT) + 1);
  });

  it('never moves as tabs open, and nothing comes closer than a cell of air before the strip scrolls', () => {
    for (const mouse of [true, false]) {
      for (let tabs = 1; tabs <= 20; tabs += 1) {
        const v = { ...withAgents('shut', tabs), mouse };
        const rest = tabColumnsOf(v, RECT).filter((c) => c.id !== GEAR_HIT && c.id !== AGENTS_HIT);
        expect(fromOf(v, AGENTS_HIT)).toBe(RECT.x + 36);
        expect(Math.max(...rest.map((c) => c.to))).toBeLessThan(fromOf(v, AGENTS_HIT));
      }
    }
  });

  it('stays pinned after `+` on a full strip, a cell of air before the gear, and the last tab\'s `…` stops short of it', () => {
    const full = withAgents('shut', 20);
    expect(fromOf(full, AGENTS_HIT)).toBe(toOf(full, NEW_TAB_HIT) + 1);
    expect(toOf(full, AGENTS_HIT)).toBe(fromOf(full, GEAR_HIT) - 1);
    const clipped = { ...full, mouse: false };
    const cells = tabRows(clipped, RECT)[0]?.cells ?? [];
    const at = fromOf(clipped, AGENTS_HIT) - RECT.x;
    expect(cells.slice(at, at + 10).map((c) => c.text).join('')).toBe(' ▸ agents ');
    expect(cells[at - 2]?.text).toBe('…');
  });

  it('on a strip too narrow for the scroll buttons, the last tab\'s `…` stands before `+`, never on it', () => {
    for (const w of [20, 24, 28]) {
      const v: TabBar = { ...bar(undefined, 5), agents: 'shut' };
      const rect = { ...RECT, w };
      const plus = tabColumnsOf(v, rect).find((c) => c.id === NEW_TAB_HIT)?.from ?? Number.NaN;
      const cells = tabRows(v, rect)[0]?.cells ?? [];
      expect(cells[plus - RECT.x - 1]?.text).toBe('…');
      expect(cells.slice(plus - RECT.x, plus - RECT.x + 3).map((c) => c.text).join('')).toBe(' + ');
    }
  });

  it('is drawn as ▸ agents, the ▸ in the accent beside a quiet word while shut, and all in the accent, bold, while its form is up', () => {
    const at = 37;
    const cells = (agents: 'shut' | 'open'): readonly Cell[] => tabRows(withAgents(agents), RECT)[0]?.cells ?? [];
    expect(cells('shut').slice(36, 46).map((c) => c.text).join('')).toBe(' ▸ agents ');
    expect([cells('shut')[at], cells('shut')[at + 2]]).toEqual([{ text: '▸', ink: inkOf('accent') }, { text: 'a', ink: inkOf('overlay1') }]);
    expect([cells('open')[at], cells('open')[at + 2]]).toEqual([{ text: '▸', ...LIT }, { text: 'a', ...LIT }]);
  });
});
