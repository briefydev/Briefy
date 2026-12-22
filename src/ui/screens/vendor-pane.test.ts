// The work pane *is* the worker's terminal (M17 17.9), checked the only way that claim can be checked: the same
// bytes are interpreted twice — once by a terminal, once through the whole pane path — and every cell of the two
// grids is compared, glyph and foreground and background and all five attributes.
//
// The path under test is the real one, link for link: `core/vt.ts` reads the program's bytes, `runsOf` puts them
// on the wire, `core/rpc.ts`'s own schema parses them back, `vendorCells` makes cells of them, `paintRow`
// resolves those and `compose` lays them into columns. Nothing is stubbed.
//
// **The one difference, and it is not a defect.** A program that asks for its terminal's *default* foreground
// gets the reader's own colour in their own terminal; inside a pane that has painted a ground of its own, that
// colour is ours to choose, and it is the pane's text ink. Everything the program actually names — every colour,
// every attribute — travels unchanged. That is the whole of the difference, and this test states it rather than
// excusing it. Decorative, separately coloured leading block rails are also displayed as continuous lines;
// the source terminal, text, artwork and paint remain intact.
import { describe, expect, it } from 'vitest';
import { interpret } from '../../core/vt-fixture.js';
import { blank, rowsOf, runsOf, samePaint, type Cell as Grid } from '../../core/cell.js';
import { screenResult } from '../../core/rpc.js';
import { compose } from '../../engine/grid.js';
import { paintRow, surfaceBackground } from '../paint/paint.js';
import { emittable, vendorCells } from './vendor-ink.js';
import type { Look } from '../caps.js';
import { canvasOf } from './canvas.js';
import { drawPane } from './cockpit-panes.js';
import { emit } from '../../engine/emit.js';

const LOOK: Look = { depth: 'truecolor', theme: 'clay' };
const SIZE = { cols: 40, rows: 6 };
const ESC = '';

/** A program using everything a terminal has: named colours, the cube, truecolor, a background, and each of the
 *  five attributes — then a line that says nothing at all, so the default case is in the sample too. */
const PROGRAM = [
  `${ESC}[31mred${ESC}[0m ${ESC}[92mbright${ESC}[0m ${ESC}[38;5;208mcube${ESC}[0m\r\n`,
  `${ESC}[38;2;120;200;255mtrue${ESC}[0m ${ESC}[48;2;40;80;120m on a ground ${ESC}[0m\r\n`,
  `${ESC}[1mbold${ESC}[0m ${ESC}[2mdim${ESC}[0m ${ESC}[3mitalic${ESC}[0m ${ESC}[4munder${ESC}[0m ${ESC}[7minverse${ESC}[0m\r\n`,
  'plain, in whatever this terminal calls its own\r\n',
].join('');

/** The pane's own grid: the bytes, through every link, as columns. */
const throughThePane = (bytes: string): readonly Grid[] => {
  const term = interpret(bytes, SIZE);
  const view = screenResult.parse({
    rows: runsOf(term).map((row) => row.map((r) => ({ t: r.text, fg: r.fg, bg: r.bg, bold: r.bold, dim: r.dim, italic: r.italic, underline: r.underline, inverse: r.inverse }))),
    size: SIZE,
    cursor: { row: 0, col: 0, visible: false },
    last: '',
  });
  const ground = surfaceBackground('base', LOOK) ?? '';
  const plan = view.rows.map((row) => ({ line: paintRow({ surface: 'base', cells: vendorCells(row) }, LOOK), hit: null, bleed: true as const, bg: ground }));
  return compose(plan, { ...SIZE, ground }).cells;
};

describe('a worker’s screen, drawn by the work pane', () => {
  const want = interpret(PROGRAM, SIZE).cells;
  const got = throughThePane(PROGRAM);
  const ground = surfaceBackground('base', LOOK) ?? '';
  const text = paintRow({ surface: 'base', cells: [{ ink: 'vtext', text: 'x' }] }, LOOK)[0]?.color ?? '';

  /** A default colour is the pane's own, because the pane has a ground; everything the program named travels
   *  unchanged. A blank column is compared on its ground alone: no terminal shows the foreground of a space.
   *
   *  Both sides are read in the vocabulary the emitter writes. The interpreter says `i208` for a 256-indexed
   *  colour and no emitter knows that word, so comparing `i208` against `i208` was two sides agreeing in a
   *  language neither the terminal nor the pane ever speaks — which is exactly how the cube went out with no
   *  colour at all and this test stayed green. */
  const cellMatches = (a: Grid, b: Grid): boolean => {
    if (a.ch !== b.ch) return false;
    const filled = { ...a, fg: a.fg === '' ? text : emittable(a.fg), bg: a.bg === '' ? ground : emittable(a.bg) };
    return a.ch === ' ' || a.ch === '' ? filled.bg === b.bg : samePaint(filled, b);
  };

  it('is the same grid, cell for cell: glyph, colours and every attribute', () => {
    expect(got).toHaveLength(want.length);
    const differ = want.flatMap((a, i) => {
      const b = got[i] ?? blank('');
      return cellMatches(a, b) ? [] : [`${String(i)} ${JSON.stringify(a)} / ${JSON.stringify(b)}`];
    });
    expect(differ).toEqual([]);
  });

  it('carries the colours the program named, rather than a reading of them', () => {
    const row = rowsOf({ ...SIZE, cells: got })[1] ?? [];
    // `#78c8ff` is the truecolor the program asked for, to the byte, and the ground under ` on a ground `.
    expect(row.map((c) => c.fg)).toContain('#78c8ff');
    expect(row.map((c) => c.bg)).toContain('#285078');
  });

  it('joins decorative block rails across rows without changing their columns, colours or source terminal', () => {
    const rails = ['▏', '▎', '▍', '▌'];
    const bytes = rails.map((rail, i) => `${' '.repeat(i)}${ESC}[38;2;215;119;87m${rail}${ESC}[0m callout line ${String(i)}`).join('\r\n');
    const source = interpret(bytes, SIZE);
    const pane = throughThePane(bytes);
    const changed = source.cells.flatMap((cell, i) => cell.ch === pane[i]?.ch ? [] : [i]);
    expect(changed).toEqual([0, SIZE.cols + 1, SIZE.cols * 2 + 2, SIZE.cols * 3 + 3]);
    for (const [i, at] of changed.entries()) {
      expect(source.cells[at]?.ch).toBe(rails[i]);
      expect(pane[at]).toEqual({ ...source.cells[at], ch: '│', bg: ground });
    }
  });

  it('keeps logo blocks, meters, literal text and existing line borders unchanged', () => {
    const bytes = [
      `${ESC}[38;2;215;119;87m▝▜██████▀${ESC}[0m  Agent`,
      `${ESC}[38;2;215;119;87m▌█████▐${ESC}[0m`,
      `${ESC}[32mprogress ▏▎▍▌${ESC}[0m`,
      `${ESC}[38;2;215;119;87m▎literal text${ESC}[0m`,
      `▎${ESC}[1m plain literal${ESC}[0m`,
      `${ESC}[38;2;215;119;87m│${ESC}[0m existing border`,
    ].join('\r\n');
    expect(throughThePane(bytes).map((cell) => cell.ch)).toEqual(interpret(bytes, SIZE).cells.map((cell) => cell.ch));
  });

  it('keeps the solid parts of multi-row artwork joined through focus changes and pane resizing', () => {
    const artwork = [' ▐▛███▜▌  Agent', '▝▜█████▛▘ ready', '  ▘▘ ▝▝   path'];
    const source = interpret(artwork.map((line) => `${ESC}[38;2;215;119;87m${line}${ESC}[0m`).join('\r\n'), SIZE);
    const original = source.cells.map((cell) => ({ ...cell }));
    const lines = runsOf(source).map((row) => vendorCells(row.map((run) => ({ ...run, t: run.text }))));
    for (const focused of [true, false]) {
      for (const cols of [40, 24, 40]) {
        const size = { cols, rows: 10 };
        const canvas = canvasOf(cols, size.rows, 'base');
        drawPane(canvas, { id: 'agent', title: 'Agent', vendor: true, focused, anchor: 'top', lines }, { x: 0, y: 0, w: cols, h: size.rows });
        const plan = canvas.rowsOut().map((row) => ({ line: paintRow(row, LOOK), hit: null, bleed: true as const, bg: ground }));
        const grid = compose(plan, { ...size, ground });
        const drawn = interpret(emit({ prev: null, next: grid, cursor: null, was: null, sync: true, depth: 'truecolor' }), size);
        expect(drawn.cells).toEqual(grid.cells);
        expect(drawn.cells.filter((cell) => cell.ch === '█')).toHaveLength(8);
        for (const cell of drawn.cells.filter((cell) => cell.ch === '█')) expect(cell).toMatchObject({ fg: '#d77757', bg: '#d77757' });
        for (const line of artwork) expect(rowsOf(drawn).some((row) => row.map((cell) => cell.ch).join('').includes(line))).toBe(true);
      }
    }
    expect(source.cells).toEqual(original);
  });

  it('gives a 256-indexed colour the rgb it stands for, rather than nothing at all', () => {
    // `ESC[38;5;208m` is cube index 192 — r 5, g 2, b 0 — which xterm draws as #ff8700. Before this the run
    // reached the emitter as the interpreter's own `i208`, a word its colour parser does not know, and went
    // out with no foreground; an indexed background went out as a hole in the pane's own ground.
    expect(emittable('i208')).toBe('#ff8700');
    expect(emittable('i27')).toBe('#005fff');
    expect(emittable('i235')).toBe('#262626');
    // The sixteen stay the host's own (rooms task row 2): a name the emitter writes as SGR 31, never xterm's hex.
    expect(emittable('i1')).toBe('red');
    expect(emittable('i12')).toBe('blueBright');
    expect(emittable('#78c8ff')).toBe('#78c8ff');
    expect(rowsOf({ ...SIZE, cells: got })[0]?.map((c) => c.fg)).toContain('#ff8700');
  });
});
