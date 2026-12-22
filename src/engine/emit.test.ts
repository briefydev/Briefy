// UITodo WP-B2: the bytes the emitter writes, interpreted by a terminal, are the grid it meant — for a first
// paint and for a one-cell change — and a small change costs a small write, bracketed so it lands whole.
import { describe, expect, it } from 'vitest';
import { compose, renderGrid, type Grid } from './grid.js';
import { blank } from '../core/cell.js';
import { CURSOR_SHOW, emit, SYNC_OFF, SYNC_ON, to256 } from './emit.js';
import { interpret } from '../core/vt-fixture.js';
import { paintRow, surfaceBackground } from '../ui/paint/paint.js';
import { screenIds, screenOf } from '../ui/screens/index.js';
import type { Painted } from '../ui/screens/frame.js';
import type { Depth } from '../ui/caps.js';

const COLS = 100;
const painted = (id: string, depth: Depth): readonly Painted[] =>
  (screenOf(id)?.rows ?? []).map((r) => {
    const look = { depth, theme: 'clay' } as const;
    const bg = surfaceBackground(r.surface, look);
    return { line: paintRow(r, look), hit: null, row: r, ...(bg === null ? {} : { bg }) };
  });
const gridOf = (id: string, depth: Depth): Grid => {
  const plan = painted(id, depth);
  return compose(plan, { cols: COLS, rows: plan.length, ground: depth === 'truecolor' ? '#0e0e10' : '' });
};

describe('the emitter', () => {
  it('paints every spec screen from nothing so that a terminal shows exactly the grid, at truecolor and at sixteen', () => {
    for (const depth of ['truecolor', '16'] as const) {
      for (const id of screenIds()) {
        const grid = gridOf(id, depth);
        const shown = interpret(emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth }), grid);
        expect(shown.cells, `${id} at ${depth}`).toEqual(grid.cells);
      }
    }
  });

  it('turns one grid into the next with a write far smaller than a screen, and the terminal agrees', () => {
    const prev = gridOf('S4', 'truecolor');
    const cells = [...prev.cells];
    const at = 3 * COLS + 10;
    cells[at] = { ...(cells[at] ?? blank('')), ch: 'Z', fg: '#ff6b6b' };
    const next: Grid = { ...prev, cells };
    const full = emit({ prev: null, next, cursor: null, was: null, sync: false, depth: 'truecolor' });
    const small = emit({ prev, next, cursor: null, was: null, sync: false, depth: 'truecolor' });
    expect(small.length).toBeLessThan(full.length / 20);
    expect(interpret(small, next, prev).cells).toEqual(next.cells);
    expect(renderGrid(interpret(small, next, prev))[3]?.charAt(10)).toBe('Z');
  });

  it('writes nothing at all when nothing changed, and only the cursor when only the cursor moved', () => {
    const grid = gridOf('C1', '16');
    expect(emit({ prev: grid, next: grid, cursor: null, was: null, sync: false, depth: '16' })).toBe('');
    const moved = emit({ prev: grid, next: grid, cursor: { row: 2, col: 5 }, was: null, sync: false, depth: '16' });
    expect(moved).toBe(`\u001b[3;6H${CURSOR_SHOW}`);
    // The composer always has a caret (§4.5), so an idle frame must not re-place a cursor that has not moved:
    // six bytes a tick, for ever, on a picture nobody changed.
    expect(emit({ prev: grid, next: grid, cursor: { row: 2, col: 5 }, was: { row: 2, col: 5 }, sync: false, depth: '16' })).toBe('');
  });

  it('brackets a frame in synchronized output when the terminal reports it, and hides the cursor while drawing', () => {
    const grid = gridOf('C2', '16');
    const bytes = emit({ prev: null, next: grid, cursor: { row: 1, col: 1 }, was: null, sync: true, depth: '16' });
    expect(bytes.startsWith(SYNC_ON)).toBe(true);
    expect(bytes.endsWith(SYNC_OFF)).toBe(true);
    expect(bytes).toContain('\u001b[?25l');
    expect(bytes.indexOf(CURSOR_SHOW)).toBeGreaterThan(bytes.indexOf('\u001b[?25l'));
  });

  it('draws a wide glyph once and skips its continuation cell', () => {
    const plan: Painted[] = [{ line: [{ text: 'a漢b' }], hit: null }];
    const grid = compose(plan, { cols: 7, rows: 1, ground: '' });
    const bytes = emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth: 'mono' });
    expect(bytes.split('漢')).toHaveLength(2);
    expect(renderGrid(interpret(bytes, grid))[0]).toBe(' a漢b  ');
  });

  // T18 row 7: a linked run is wrapped in OSC 8 on a terminal that takes them, and is plain text elsewhere.
  it('opens a hyperlink around a linked run and closes it after, only where the terminal takes links', () => {
    const plan: Painted[] = [{ line: [{ text: 'see ' }, { text: 'a.ts:2', link: 'file:///r/a.ts#L2' }, { text: ' now' }], hit: null }];
    const grid = compose(plan, { cols: 20, rows: 1, ground: '' });
    const linked = emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth: 'mono', links: true });
    const OSC = '\u001b]';
    expect(linked).toContain(`${OSC}8;;file:///r/a.ts#L2\u001b\\a.ts:2`);
    expect(linked).toContain(`${OSC}8;;\u001b\\ now`);
    expect(renderGrid(interpret(linked, grid))[0]?.trim()).toBe('see a.ts:2 now');
    const plain = emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth: 'mono' });
    expect(plain).not.toContain(`${OSC}8;;`);
  });

  it('maps a hex colour to the nearest xterm-256 index for the 256 tier', () => {
    expect(to256('#000000')).toBe(16);
    expect(to256('#ffffff')).toBe(231);
    expect(to256('#808080')).toBe(244);
    expect(to256('#ff0000')).toBe(196);
    const grid = gridOf('S1', '256');
    const bytes = emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth: '256' });
    expect(bytes).toContain(';5;');
    expect(bytes).not.toContain(';2;');
    expect(renderGrid(interpret(bytes, grid))).toEqual(renderGrid(grid));
  });
});
