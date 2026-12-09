import { describe, expect, it } from 'vitest';
import { LOGOS } from '../../providers/logos/assets.js';
import { logoKey } from '../../providers/logos/index.js';
import { canvasOf } from '../screens/canvas.js';
import { tabRows } from '../screens/cockpit-tabs.js';
import { groupedRows } from '../screens/picker-rows.js';
import type { Painted } from '../screens/frame.js';
import { capsOf } from '../caps.js';
import { paintRow } from './paint.js';
import { decodePng } from './png.js';
import { c, row, textOf, type Row } from './model.js';
import { iconCell, planIcons } from './icons.js';

const look = { depth: 'truecolor', theme: 'clay' } as const;
const context = { protocol: 'kitty', cell: null, cols: 20, rows: 4, mode: 'dark', gutter: 0 } as const;
const plan = (rows: readonly Row[]): readonly Painted[] => rows.map((r) => ({ line: paintRow(r, look), hit: null, bleed: true }));
const mark = iconCell('plain', 'codex', '⬢');

describe('brand images in the final visible cells', () => {
  it('bundles decodable light and dark assets with exact identity matching', () => {
    for (const asset of Object.values(LOGOS)) {
      for (const png of Object.values(asset)) expect(decodePng(Buffer.from(png, 'base64')).ok).toBe(true);
    }
    expect(logoKey('codex-native-thread:gpt-5')).toBe('codex');
    expect(logoKey('acp:copilot')).toBe('githubcopilot');
    expect(logoKey('kilo')).toBe('kilocode');
    expect(logoKey('pi')).toBeUndefined();
    expect(logoKey('custom:codex')).toBeUndefined();
  });

  it('keeps the fallback and name until graphics are available', () => {
    const rows = plan([row('base', [mark, c('plain', 'Agent')])]);
    for (const protocol of ['none', 'sixel'] as const) {
      expect(planIcons(rows, { ...context, protocol })).toEqual({ rows, spots: [] });
    }
    const shown = planIcons(rows, context);
    expect(shown.rows[0]?.line.map((s) => s.text).join('')).toBe('  Agent');
    expect(shown.spots).toHaveLength(1);
    expect(shown.spots[0]).toMatchObject({ column: 0, y: 0, cols: 2, rows: 1 });
  });

  it('uses compact images for TERM-only Ghostty and readable text in Terminal.app', () => {
    const rows = plan([row('base', [mark, c('plain', 'Codex')])]);
    const ghostty = capsOf({ TERM: 'xterm-ghostty' }, { tty: true });
    const terminal = capsOf({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, { tty: true });
    const graphic = planIcons(rows, { ...context, protocol: ghostty.images });
    expect(graphic.spots).toHaveLength(1);
    expect(graphic.spots[0]).toMatchObject({ column: 0, y: 0, cols: 2, rows: 1 });
    expect(graphic.rows[0]?.line.map((span) => span.text).join('')).toBe('  Codex');
    const fallback = planIcons(rows, { ...context, protocol: terminal.images });
    expect(fallback.spots).toHaveLength(0);
    expect(fallback.rows[0]?.line.map((span) => span.text).join('')).toBe('⬢ Codex');
  });

  it('insets logos within the text row and colours monochrome marks with their label', () => {
    const rows = plan([row('base', [iconCell('accent', 'codex', '⬢'), c('plain', 'Codex')])]);
    for (const mode of ['dark', 'light'] as const) {
      const shown = planIcons(rows, { ...context, mode });
      const png = decodePng(Buffer.from(shown.spots[0]?.png ?? '', 'base64'));
      expect(png.ok).toBe(true);
      if (!png.ok) throw new Error(png.error);
      const { width, height, rgba } = png.value;
      let painted = 0;
      for (let at = 0; at < rgba.length; at += 4) {
          const x = (at / 4) % width;
          const y = Math.floor(at / 4 / width);
          if ((rgba[at + 3] ?? 0) === 0) continue;
          painted += 1;
          expect(x).toBeGreaterThanOrEqual(width / 8);
          expect(x).toBeLessThan(width * 7 / 8);
          expect(y).toBeGreaterThanOrEqual(height / 8);
          expect(y).toBeLessThan(height * 7 / 8);
          expect([...rgba.slice(at, at + 3)]).toEqual([217, 119, 87]);
      }
      expect(painted).toBeGreaterThan(0);
      expect(shown.rows[0]?.line.map((s) => s.text).join('')).toBe('  Codex');
    }
  });

  it('keeps a covered or edge-clipped icon as text', () => {
    for (const x of [-1, 19]) {
      const canvas = canvasOf(20, 4, 'base');
      canvas.put(x, 0, [mark]);
      expect(planIcons(plan(canvas.rowsOut()), context).spots).toHaveLength(0);
    }
    const canvas = canvasOf(20, 4, 'base');
    canvas.put(2, 0, [mark]);
    canvas.put(3, 0, [c('plain', 'X')]);
    expect(planIcons(plan(canvas.rowsOut()), context).spots).toHaveLength(0);
    canvas.put(2, 0, [mark]);
    expect(planIcons(plan(canvas.rowsOut()), context).spots).toHaveLength(1);
    canvas.ground({ x: 2, y: 0, w: 2, h: 1 }, 'dim');
    expect(planIcons(plan(canvas.rowsOut()), context).spots).toHaveLength(0);
  });

  it('does not scroll on the last row or squeeze an icon into one column', () => {
    const rows = plan([row('base', [mark])]);
    expect(planIcons(rows, { ...context, cols: 1 }).spots).toHaveLength(0);
    for (const protocol of ['iterm2', 'sixel'] as const) {
      expect(planIcons(rows, { ...context, protocol, rows: 1, cell: { width: 8, height: 16 } }).spots).toHaveLength(0);
    }
    expect(planIcons(rows, { ...context, rows: 1 }).spots).toHaveLength(1);
  });

  it('carries tab icons through focus and resize without changing labels', () => {
    for (const active of [false, true]) {
      for (const cols of [10, 20, 80]) {
        const canvas = canvasOf(cols, 4, 'base');
        const tabs = tabRows({ tabs: [{ label: '⬢ #12', id: 'a', iconId: 'codex', active }], mouse: false }, { x: 0, y: 0, w: cols, h: 1 });
        canvas.put(0, 0, tabs[0]?.cells ?? []);
        const painted = planIcons(plan(canvas.rowsOut()), { ...context, cols });
        expect(painted.spots.length).toBeLessThanOrEqual(1);
        expect(textOf(canvas.rowsOut()[0] ?? row('base', []))).toContain('#12');
        if (cols === 80) expect(painted.spots).toHaveLength(1);
      }
    }
  });

  it('marks model identities without changing picker text or selection', () => {
    const options = { items: [{ label: 'Model', description: '⬢ own plan' }], paid: ['plan'] as const, bar: 0, room: 60 };
    const before = groupedRows(options);
    const after = groupedRows({ ...options, identities: [{ id: 'codex-thread:model', mark: '⬢' }] });
    expect(after.picks).toEqual(before.picks);
    expect(after.cells.map((r) => r.map((c) => c.text).join(''))).toEqual(before.cells.map((r) => r.map((c) => c.text).join('')));
    expect(after.cells.flat().filter((c) => c.icon !== undefined)).toHaveLength(1);
  });
});
