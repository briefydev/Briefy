import { describe, expect, test } from 'vitest';
import { burn, burnBlocks, gauge, gaugeBlocks, held, levels, percent } from './meters.js';
import { build, clipWords } from './lay.js';
import { paintRow, surfaceBackground } from './paint.js';
import { highlight } from './code.js';
import { c, row, textOf, type Surface } from './model.js';
import { THEMES } from '../../core/theme.js';
import { rampSpacing } from '../../evals/shared/paint/snapshot.js';
import { composeRow } from '../../engine/grid.js';
import { sgrOf, to256 } from '../../engine/emit.js';

const BOARD_SURFACES = [
  { surface: 'pick', clay: '#1f1f2b', paper: '#e8e3da', clay256: 235, paper256: 253 },
  { surface: 'inspect', clay: '#191925', paper: '#fbf8f2', clay256: 234, paper256: 254 },
  { surface: 'menu', clay: '#252530', paper: '#fffdf9', clay256: 236, paper256: 255 },
  { surface: 'chip', clay: '#30303b', paper: '#e2dfda', clay256: 237, paper256: 252 },
  { surface: 'menu-pick', clay: '#3f4a3c', paper: '#d5e7d9', clay256: 238, paper256: 151 },
  { surface: 'diff-add', clay: '#1b1f22', paper: '#e6e8dc', clay256: 22, paper256: 194 },
  { surface: 'diff-del', clay: '#221722', paper: '#f1e3da', clay256: 52, paper256: 224 },
] as const satisfies readonly { surface: Surface; clay: string; paper: string; clay256: number; paper256: number }[];

/** The colour an xterm-256 index from 16 up stands for, the cube or the grey ramp: `to256` the other way. */
const hexOf256 = (n: number): string => {
  const i = n - 16, side = (k: number): number => [0, 95, 135, 175, 215, 255][Math.floor(i / k) % 6] ?? 0;
  const channels = n >= 232 ? Array<number>(3).fill(8 + (n - 232) * 10) : [side(36), side(6), side(1)];
  return `#${channels.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};

// Independent sRGB relative luminance, not the palette's own Lab/snapshot measurements.
const luminance = (hex: string): number => [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
  const channel = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
}, 0);

describe('meters', () => {
  test('a gauge lights at least one cell for anything above zero, and none for zero', () => {
    expect(gauge(0, 8)).toBe('▱▱▱▱▱▱▱▱');
    expect(gauge(0.01, 8)).toBe('▰▱▱▱▱▱▱▱');
    expect(gauge(1, 8)).toBe('▰▰▰▰▰▰▰▰');
  });

  test('blocks round up where braille rounds, because a block cannot carry a half', () => {
    expect(gauge(0.18, 8)).toBe('▰▱▱▱▱▱▱▱');
    expect(gaugeBlocks(0.18, 8)).toBe('██──────');
  });

  test('context is floored, so a window is never reported emptier than it is', () => {
    expect(percent(0.1875)).toBe('18%');
    expect(percent(0.999)).toBe('99%');
  });

  test('a burn history is one digit per sample in either ramp', () => {
    expect(burn(levels('013456'))).toBe('⣀⣄⣦⣶⣷⣿');
    expect(burnBlocks(levels('013456'))).toBe('▁▂▃▅▆█');
  });

  test('held marks count what held', () => {
    expect(held(3)).toBe('▪▪▪');
    expect(held(0)).toBe('');
  });
});

describe('layout', () => {
  test('a column lands where it is asked to', () => {
    const r = build('base').put('t1', '#12').at(10).put('t2', 'brief').endAt(40, 't3', '$0.08').row();
    expect(textOf(r)).toBe('#12       brief                    $0.08');
    expect(textOf(r).length).toBe(40);
  });

  test('text cuts at a word, never mid-token', () => {
    expect(clipWords('rate limit the upload endpoint', 16)).toBe('rate limit the…');
    expect(clipWords('short', 16)).toBe('short');
    // Cut right after a cut title's own mark, it says the mark once.
    expect(clipWords('across every client… · 1 running', 22)).toBe('across every client…');
  });
});

describe('paint', () => {
  // F-e63 ledger: run.ts e63-ramp-spacing (2026-08-31 audit / plan 25.12).
  // Same live palettes, measurable depths and spread ≤ 4 L*; the standalone measurement is duplicate.
  test('e63-ramp-spacing — neutral ramp steps stay within 4 L* in both themes', () => {
    const spacing = rampSpacing();
    expect(spacing.map((s) => `${s.look.theme}/${s.look.depth}`)).toEqual(['clay/truecolor', 'clay/256', 'paper/truecolor', 'paper/256']);
    for (const s of spacing) expect(s.spread, `${s.look.theme}/${s.look.depth}`).toBeLessThanOrEqual(4);
  });

  test.each(THEMES)('%s: a surface is a background at the depths that have one, and never at sixteen colours', (theme) => {
    const r = row('focus', [c('t1', '#12')]);
    expect(paintRow(r, { depth: 'truecolor', theme })[0]?.bg).toBe(theme === 'clay' ? '#33201a' : '#f5e1d7');
    expect(paintRow(r, { depth: '16', theme }).map((span) => span.bg)).toEqual([undefined]);
    const indices = BOARD_SURFACES.map(({ surface }) => to256(surfaceBackground(surface, { theme, depth: '256' }) ?? ''));
    expect(new Set(indices).size, `${theme}: seven distinct grounds`).toBe(7);
    expect(indices, `${theme}: distinct from base`).not.toContain(to256(surfaceBackground('base', { theme, depth: '256' }) ?? ''));
    for (const surface of BOARD_SURFACES) {
      const backgrounds = { truecolor: surface[theme], '256': hexOf256(surface[`${theme}256`]), '16': null };
      for (const depth of ['truecolor', '256', '16'] as const) {
        const look = { theme, depth };
        const bg = surfaceBackground(surface.surface, look);
        const line = paintRow(row(surface.surface, [c('t1', surface.surface)]), look);
        const expected = backgrounds[depth];
        expect(bg, `${theme}/${depth}/${surface.surface}`).toBe(expected);
        expect(line.map((span) => span.bg ?? null)).toEqual([expected]);
        const override = paintRow(row('base', [{ ...c('t1', surface.surface), surface: surface.surface }]), look);
        expect(override.map((span) => span.bg ?? null)).toEqual([expected]);
        const cells = composeRow(line, 24, bg ?? '');
        expect(cells.map((cell) => cell.bg)).toEqual(Array<string>(24).fill(expected ?? ''));
        if (depth === '256') cells.forEach((cell) => { expect(sgrOf(cell, depth)).toContain(`;48;5;${String(surface[`${theme}256`])}m`); });
        if (depth === '16') expect(cells.map((cell) => sgrOf(cell, depth)).join('')).not.toMatch(/;(?:48;|4[0-7](?:;|m))/u);
      }
    }
  });

  // A sidebar lip (`screens/cockpit-sidebar.ts LIP`): half a cell of the focused row's ground, in the ink that is that
  // ground. Half of a ground nobody painted is a stray bar, and ASCII has no half cell: there it is the blank it stands on.
  test('draws a lip in the focused row’s own ground, and as air where no ground is painted or glyphs are ASCII', () => {
    const lip = row('none', [c('lift', '▄▄▄')]);
    const drawn = (depth: 'truecolor' | '256' | '16' | 'mono', glyphs: { readonly ascii?: boolean } = {}): string => paintRow(lip, { depth, theme: 'clay' }, glyphs).map((span) => span.text).join('');
    expect([drawn('truecolor'), drawn('256'), drawn('16'), drawn('mono'), drawn('truecolor', { ascii: true })]).toEqual(['▄▄▄', '▄▄▄', '   ', '   ', '   ']);
    const focused = paintRow(row('focus', [c('t1', 'x')]), { depth: 'truecolor', theme: 'clay' })[0]?.bg;
    expect(paintRow(lip, { depth: 'truecolor', theme: 'clay' })[0]?.color).toBe(focused);
  });

  test('monochrome names no colour at all', () => {
    for (const theme of THEMES) {
      for (const surface of ['bad', ...BOARD_SURFACES.map((s) => s.surface)] as const) {
        const look = { depth: 'mono', theme } as const;
        const drawn = paintRow(row(surface, [c('fail', '✗')]), look);
        expect(drawn).toEqual([{ text: '✗' }]);
        expect(surfaceBackground(surface, look)).toBeNull();
        for (const cell of composeRow(drawn, 24, '')) expect(sgrOf(cell, look.depth)).not.toMatch(/;(?:48;|4[0-7](?:;|m))/u);
      }
    }
  });

  // F-e40's independent contrast gap: WCAG text ≥4.5:1, non-text state marks ≥3:1.
  // Measure actual painted foreground/background; 16/mono have terminal-owned colours instead.
  test.each(THEMES)('%s: e40-01 text and state marks contrast independently with their ground', (theme) => {
    for (const depth of ['truecolor', '256'] as const) {
      for (const ink of ['t1', 't2', 'prose', 'ok', 'fail', 'busy', 'teal', 'stop'] as const) {
        const span = paintRow(row('base', [c(ink, ink)]), { theme, depth })[0];
        expect(span?.color).toMatch(/^#[\da-f]{6}$/iu);
        expect(span?.bg).toMatch(/^#[\da-f]{6}$/iu);
        const fg = luminance(span?.color ?? ''), bg = luminance(span?.bg ?? '');
        expect((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05), `${theme}/${depth}/${ink}`).toBeGreaterThanOrEqual(['t1', 't2', 'prose'].includes(ink) ? 4.5 : 3);
      }
    }
  });

  test('the dimmed surface collapses every ink to one value', () => {
    const drawn = paintRow(row('dim', [c('t1', 'tasks'), c('ok', '✓')]), { depth: 'truecolor', theme: 'clay' });
    expect(drawn.map((s) => s.color)).toEqual(['#474e4b', '#474e4b']);
  });
});

describe('code', () => {
  test('a call is a call even when the language has a keyword by that name', () => {
    const cells = highlight('const r = await fn(req)', 'ts');
    expect(cells.find((cell) => cell.text === 'fn')?.ink).toBe('fn');
    expect(cells.find((cell) => cell.text === 'await')?.ink).toBe('kw');
  });

  test('the space between two keywords takes their ink, so `async function` is one run', () => {
    const cells = highlight('async function retry(fn, req) {', 'ts');
    expect(cells.slice(0, 3).map((cell) => cell.ink)).toEqual(['kw', 'kw', 'kw']);
  });
});
