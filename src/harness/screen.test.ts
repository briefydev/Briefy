// A worker's terminal on the wire (§2): what its scrollback carries, and what a resize does to it.
import { describe, expect, it } from 'vitest';
import { blank, type Cell } from '../core/cell.js';
import { screenControls, screenTail } from './screen.js';
import { RELAY_METHODS } from '../core/relay.js';
import { ok } from '../core/result.js';
import type { ScreenView } from '../core/rpc.js';
import { createTerminal } from '../core/vt.js';
import { localScreen } from '../workers/fixture.js';
import type { ScreenSource } from '../core/frame.js';

const COLS = 10;
const ROWS = 2;

const row = (text: string): readonly Cell[] => Array.from(text, (ch) => ({ ...blank(''), ch }));

/** A screen whose scrollback holds rows of two widths: what a worker that was warmed at one size and resized to
 *  another actually leaves behind. */
const screenOf = (scrolled: readonly (readonly Cell[])[]): ScreenSource => ({
  size: { cols: COLS, rows: ROWS },
  grid: () => ({ cols: COLS, rows: ROWS, cells: [...row('now       '), ...row('here      ')] }),
  scrollback: () => scrolled,
  retired: () => scrolled.length,
  cursor: () => ({ row: 0, col: 0, visible: true }),
  // A terminal whose program has told it nothing.
  said: () => createTerminal({ cols: COLS, rows: ROWS }).said(),
});

const view = async (s: ScreenSource): Promise<ScreenView> => {
  const answer = await screenControls(() => ok(localScreen(s)), 'no pool').screen('1');
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
};

const textOf = (r: ScreenView['rows'][number]): string => r.map((run) => run.t).join('');

describe('a worker’s scrollback, across a resize', () => {
  it('keeps a row written at another width instead of dropping it', async () => {
    // Three rows: one narrower than the grid, one exactly it, one wider. Every one of them survives.
    const v = await view(screenOf([row('short'), row('exactly-10'), row('much wider than ten')]));
    expect(v.rows).toHaveLength(3 + ROWS);
    // The wire drops a row's trailing blanks, so a padded row comes back as what it said and nothing more.
    expect(textOf(v.rows[0] ?? [])).toBe('short');
    expect(textOf(v.rows[1] ?? [])).toBe('exactly-10');
    expect(textOf(v.rows[2] ?? [])).toBe('much wider');
    // The screen itself still follows, so the pane has the scrollback *and* the live rows to window.
    expect(textOf(v.rows[3] ?? [])).toBe('now');
  });

  it('answers the tty’s own size, whatever the scrollback was written at', async () => {
    expect((await view(screenOf([row('short')]))).size).toEqual({ cols: COLS, rows: ROWS });
  });
});

describe('a resize', () => {
  // A client tells a terminal its pane until the terminal says it is so (`resize-effect.ts`), so it may ask twice; a
  // resize to its own size would still end the frame its program was drawing (`vt-state.ts resize`).
  it('to the size the terminal already has does nothing; another size goes through', () => {
    const asked: { readonly cols: number; readonly rows: number }[] = [];
    const screen = { ...localScreen(screenOf([])), resize: (size: { readonly cols: number; readonly rows: number }): boolean => { asked.push(size); return true; } };
    const controls = screenControls(() => ok(screen), 'no pool');
    expect(controls.resize('1', { cols: COLS, rows: ROWS })).toEqual(ok(''));
    expect(asked).toEqual([]);
    expect(controls.resize('1', { cols: COLS + 1, rows: ROWS })).toEqual(ok(''));
    expect(asked).toEqual([{ cols: COLS + 1, rows: ROWS }]);
  });
});

describe('a phone reading a room’s live terminal', () => {
  it('gets the last rows alone, the cursor on its own row, and no keys', async () => {
    const v = await view(screenOf([row('old'), row('older')]));
    const tail = screenTail({ ...v, cursor: { row: 3, col: 0, visible: true } }, 2);
    expect(tail.rows.map(textOf)).toEqual(['now', 'here']);
    expect(tail.cursor.row).toBe(1);
    expect(screenTail(v, 99)).toBe(v);
    expect([RELAY_METHODS.has('task.screen'), RELAY_METHODS.has('task.keys')]).toEqual([true, false]);
  });
});
