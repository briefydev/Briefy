// The one thing on a frame this model cannot know: how wide the terminal will draw a symbol that carries an
// emoji form (§25). Found by driving P3 — the dial cycled to `manual`, whose mark `⏸` is the only such glyph on
// the status line, and the row read `⏸ manual (shif++tab to cycle)` and stayed that way across repaints, coming
// right only after `^L` or a resize, both of which redraw from nothing.
//
// The terminal below is the disagreement, made exact: it draws `⏸` in two cells while `core/width.ts` counts
// one. Everything else about it is xterm's own answer to the bytes the emitter writes.
import { describe, expect, it } from 'vitest';
import { mount, until } from './loop-fixture.js';
import { disputedWidth } from '../core/width.js';
import { DIAL_MARK } from '../harness/modes.js';

const ESC = String.fromCharCode(27);
const SHIFT_TAB = `${ESC}[Z`;
const REDRAW = String.fromCharCode(12);
const CSI_FINAL = /[a-zA-Z]/u;
/** The glyph the owner's terminal drew in two cells while this model counted one. */
const WIDE_TO_IT = '⏸';
const CONTINUED = '';
/** The status line is the dock's last inner row, one above its bottom border: the air under it went on 2026-11-26. */
const BAR_ROW = -2;

/** A terminal that draws `WIDE_TO_IT` in two cells: CUP moves the cursor, `2J` clears, anything else printable
 *  lands where the cursor is and advances it by the width **the terminal** thinks the glyph has. */
const screen = (bytes: string, cols: number, rows: number): readonly string[] => {
  const grid: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
  const at = { row: 0, col: 0 };
  let i = 0;
  while (i < bytes.length) {
    i = bytes[i] === ESC ? escaped(bytes, i, grid, at) : printed(bytes[i] ?? '', grid, at, cols) + i;
  }
  return grid.map((line) => line.join(''));
};

/** One escape sequence: the two this emitter writes that move or clear anything, and everything else skipped. */
const escaped = (bytes: string, i: number, grid: readonly string[][], at: { row: number; col: number }): number => {
  if (bytes[i + 1] !== '[') return i + 2;
  let j = i + 2;
  while (j < bytes.length && !CSI_FINAL.test(bytes[j] ?? '')) j += 1;
  const [a = '1', b = '1'] = bytes.slice(i + 2, j).split(';');
  if (bytes[j] === 'H') {
    at.row = Number(a) - 1;
    at.col = Number(b) - 1;
  }
  if (bytes[j] === 'J') for (const line of grid) line.fill(' ');
  return j + 1;
};

/** One glyph, at the cursor, advancing it by the width the terminal gives it. */
const printed = (ch: string, grid: readonly string[][], at: { row: number; col: number }, cols: number): number => {
  const line = grid[at.row];
  const wide = ch === WIDE_TO_IT;
  if (line !== undefined && at.col >= 0 && at.col < cols) line[at.col] = ch;
  if (line !== undefined && wide && at.col + 1 < cols) line[at.col + 1] = CONTINUED;
  at.col += wide ? 2 : 1;
  return 1;
};

/** Preview `manual`, confirm it, and answer with what the terminal then shows on the status line and what
 *  the frame meant it to show. Previewing the dial alone must leave the applied mode unchanged. */
const cycled = async (): Promise<{ readonly shown: string; readonly meant: string; readonly redrawn: string }> => {
  const { term, app, fake } = mount();
  await until(() => app.frame().length > 0);
  app.flush();
  term.feed(SHIFT_TAB.repeat(3));
  app.flush();
  expect(app.frame().at(BAR_ROW)).toContain('▸ auto-edits · shift+tab  demo');
  expect(fake.asked.filter((call) => call.method === 'profile.set')).toEqual([]);
  term.feed('\r');
  await until(() => fake.calls.includes('profile.set'));
  app.flush();
  expect(fake.asked.filter((call) => call.method === 'profile.set').map((call) => call.params)).toEqual([{ profile: 'manual' }]);
  const shown = screen(term.written.join(''), 80, 30).at(BAR_ROW) ?? '';
  const meant = app.frame().at(BAR_ROW) ?? '';
  term.feed(REDRAW);
  app.flush();
  return { shown, meant, redrawn: screen(term.written.join(''), 80, 30).at(BAR_ROW) ?? '' };
};

/** The row as the eye reads it: the continuation cell of a wide glyph is not a column of its own. */
const read = (row: string): string => row.replaceAll(CONTINUED, '');

describe('a glyph whose width the terminal decides', () => {
  it('every dial mark is one of them, and the rules and blocks drawn in runs are not', () => {
    // Over-inclusion costs a cursor move; leaving one out costs the rest of the row, so the geometric shapes
    // the other marks come from are in the list too. What must stay out is what the cockpit draws in **runs**:
    // a border, a rule, a meter — one cursor move per cell there would be a frame of cursor moves.
    for (const mark of Object.values(DIAL_MARK)) expect(disputedWidth(mark)).toBe(true);
    for (const glyph of ['─', '│', '┌', '┘', '█', '▕', '▐', ' ', 'a', '·', '»']) expect(disputedWidth(glyph)).toBe(false);
  });

  it('leaves no stale cells on the status line when the dial cycles to a shorter word (§25)', async () => {
    const { shown, meant, redrawn } = await cycled();
    // The dial's key stands beside its word again (the design, 2026-10-22): `⏸ manual · shift+tab`.
    expect(meant).toContain('⏸ manual · shift+tab  demo');
    // Every cell after the mark is what the frame planned: the glyph itself may be drawn wider than this model
    // counted, and nothing beyond it moves. Before the fix the row read `manual (shif++tab to cycle)`.
    expect(read(shown)).toContain('manual · shift+tab  demo');
    expect(read(shown)).not.toMatch(/manuall|demoo|shif\+\+|tabb/u);
    // `^L` redraws from nothing and always looked right, which is why the defect read as a repaint bug: the
    // incremental frame and the full one say the same thing now.
    expect(read(redrawn).trimEnd()).toBe(read(shown).trimEnd());
  });
});
