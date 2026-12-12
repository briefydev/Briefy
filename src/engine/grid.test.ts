// UITodo WP-B1: the plan composed into cells is the plan — byte for byte across the eighteen spec screens —
// with a ground on every row, including the ones the plan never reached, and wide glyphs in two cells.
import { describe, expect, it, vi } from 'vitest';
import { CONTINUATION, cellAt, compose, composeRow, renderGrid, type Grid } from './grid.js';
import { paintRow, surfaceBackground } from '../ui/paint/paint.js';
import { screenIds, screenOf } from '../ui/screens/index.js';
import { cellsIn } from '../core/width.js';
import type { Painted } from '../ui/screens/frame.js';
import { emit } from './emit.js';
import { interpret } from '../core/vt.js';

const painted = (id: string): readonly Painted[] =>
  (screenOf(id)?.rows ?? []).map((r) => {
    const bg = surfaceBackground(r.surface, { depth: 'truecolor', theme: 'clay' });
    return { line: paintRow(r, { depth: 'truecolor', theme: 'clay' }), hit: null, row: r, ...(bg === null ? {} : { bg }) };
  });

const text = (p: Painted): string => p.line.map((s) => s.text).join('');

describe('the grid', () => {
  it('composes every spec screen to the plan, byte for byte, padded to the width', () => {
    for (const id of screenIds()) {
      const plan = painted(id);
      const cols = Math.max(...plan.map((p) => cellsIn(text(p)))) + 4;
      const grid = compose(plan, { cols, rows: plan.length, ground: '#000000' });
      const rows = renderGrid(grid);
      expect(rows, id).toHaveLength(plan.length);
      // One column of gutter first: text never touches the edge.
      for (const [i, p] of plan.entries()) expect(rows[i], `${id}:${String(i)}`).toBe(` ${text(p)}`.padEnd(cols));
    }
  });

  it('gives every row a ground: the row\'s own, or the room\'s where the plan carries none or does not reach', () => {
    const plan: Painted[] = [{ line: [{ text: 'a', bg: '#111111' }], hit: null, bg: '#111111' }, { line: [], hit: null }];
    const grid = compose(plan, { cols: 3, rows: 4, ground: '#222222' });
    expect(cellAt(grid, 0, 2).bg).toBe('#111111');
    expect(cellAt(grid, 1, 0).bg).toBe('#222222');
    expect(cellAt(grid, 3, 2).bg).toBe('#222222');
    expect(grid.cells).toHaveLength(12);
  });

  it('puts a wide glyph in two cells, the second a continuation, and never cuts one in half at the edge', () => {
    const row = composeRow([{ text: 'a漢b' }], 7, '');
    expect(row.map((c) => c.ch)).toEqual([' ', 'a', '漢', CONTINUATION, 'b', ' ', ' ']);
    const edge = composeRow([{ text: 'ab漢' }], 5, '');
    expect(edge.map((c) => c.ch)).toEqual([' ', 'a', 'b', ' ', ' ']);
  });

  it('keeps a combining mark and a ZWJ sequence in one cell each', () => {
    const row = composeRow([{ text: 'éx' }], 4, '');
    expect(row[1]?.ch).toBe('é');
    expect(row[2]?.ch).toBe('x');
    const family = composeRow([{ text: '👨‍👩‍👧' }], 5, '');
    expect(family[1]?.ch).toBe('👨‍👩‍👧');
    expect(family[2]?.ch).toBe(CONTINUATION);
  });

  // Wave 6: a glyph takes every cell it draws — a Devanagari conjunct with its vowel sign three — so nothing is drawn
  // over its tail and every later column stays where the planner put it; one that does not fit is not drawn at all.
  it('gives a conjunct, a flag and a skin tone every cell they draw, and never draws part of one at the edge', () => {
    const hindi = composeRow([{ text: 'क्षत्रिय|' }], 10, '');
    expect(hindi.map((c) => c.ch)).toEqual([' ', 'क्ष', CONTINUATION, 'त्रि', CONTINUATION, CONTINUATION, 'य', '|', ' ', ' ']);
    const emoji = composeRow([{ text: '👩‍👩‍👧‍👦🇮🇳👍🏽|' }], 10, '');
    expect(emoji.map((c) => c.ch)).toEqual([' ', '👩‍👩‍👧‍👦', CONTINUATION, '🇮🇳', CONTINUATION, '👍🏽', CONTINUATION, '|', ' ', ' ']);
    expect(composeRow([{ text: 'abत्रि' }], 6, '').map((c) => c.ch)).toEqual([' ', 'a', 'b', ' ', ' ', ' ']);
  });

  it('emits Hindi, Thai and emoji so a terminal reading the bytes back finds every later glyph in its column', () => {
    const size = { cols: 20, rows: 3, ground: '' };
    const plan: readonly Painted[] = ['नमस्ते क्षत्रिय|', 'สวัสดีชาวโลก คำ|', '👩‍👩‍👧‍👦 🇮🇳 👍🏽 日本|'].map((line) => ({ line: [{ text: line }], hit: null }));
    const grid = compose(plan, size);
    const drawn = interpret(emit({ prev: null, next: grid, cursor: null, was: null, sync: true, depth: 'truecolor' }), size);
    const cells = (g: Grid, r: number): readonly string[] => Array.from({ length: g.cols }, (_, col) => cellAt(g, r, col).ch);
    const bars = (g: Grid): readonly number[] => [0, 1, 2].map((r) => cells(g, r).indexOf('|'));
    expect(bars(grid)).toEqual([12, 14, 14]);
    expect(bars(drawn)).toEqual(bars(grid));
    // The reader is xterm with Unicode 11 widths, which joins no family, skin tone or flag into one cell: those read back
    // in parts, while Hindi, Thai and every glyph after them read back whole, each in the column the planner gave it.
    expect(renderGrid(drawn).slice(0, 2)).toEqual(renderGrid(grid).slice(0, 2));
    expect(['日', '本'].map((ch) => cells(drawn, 2).indexOf(ch))).toEqual(['日', '本'].map((ch) => cells(grid, 2).indexOf(ch)));
  });

  it('carries every attribute a span sets, and the row\'s ground where the span sets no background', () => {
    const [, cell] = composeRow([{ text: 'x', color: '#abcdef', bold: true, italic: true, dim: true, underline: true, inverse: true, blink: true }], 3, '#000001');
    expect(cell).toEqual({ ch: 'x', fg: '#abcdef', bg: '#000001', bold: true, italic: true, dim: true, underline: true, inverse: true, blink: true });
  });

  it('fills solid blocks through the whole cell without filling partial blocks or neighbouring text', () => {
    const line = [{ text: '▐▛███▜▌ a█b ░▄▀▘▝', color: '#d77757' }];
    const cells = composeRow(line, 24, '#191822');
    expect(cells.map((cell) => cell.ch).join('')).toBe(` ${line[0]?.text ?? ''}`.padEnd(24));
    expect(cells.filter((cell) => cell.bg === '#d77757')).toHaveLength(4);
    for (const cell of cells) expect(cell.bg).toBe(cell.ch === '█' ? '#d77757' : '#191822');
    expect(line).toEqual([{ text: '▐▛███▜▌ a█b ░▄▀▘▝', color: '#d77757' }]);
  });

  it('uses the visible ink for inverse blocks and keeps terminal-dependent effects intact', () => {
    for (const color of ['red', '#d77757']) {
      const normal = composeRow([{ text: '█', color }], 3, '#191822')[1];
      const inverse = composeRow([{ text: '█', color, inverse: true }], 3, '#191822')[1];
      expect(normal).toMatchObject({ ch: '█', fg: color, bg: color });
      expect(inverse).toMatchObject({ ch: '█', fg: '#191822', bg: '#191822', inverse: true });
    }
    expect(composeRow([{ text: '█', color: '#d77757', bold: true }], 3, '')[1]?.bg).toBe('#d77757');
    for (const span of [
      { text: '█' },
      { text: '█', color: 'red', bold: true },
      { text: '█', color: '#d77757', dim: true },
      { text: '█', color: '#d77757', blink: true },
      { text: '█', color: '#d77757', inverse: true },
      { text: '█', color: '#d77757', live: { kind: 'blink' as const, glyph: '█' } },
    ]) expect(composeRow([span], 3, '')[1]?.bg).toBe('');
  });

  it('emits solid fills and clears them when a block changes to text or a partial block', () => {
    const plan = (text: string): readonly Painted[] => [{ line: [{ text, color: '#d77757' }], hit: null }];
    const size = { cols: 12, rows: 3, ground: '#191822' };
    const first = compose(plan('████'), size);
    const bytes = emit({ prev: null, next: first, cursor: null, was: null, sync: true, depth: 'truecolor' });
    const drawn = interpret(bytes, size);
    expect(drawn.cells).toEqual(first.cells);
    expect(drawn.cells.filter((cell) => cell.fg === '#d77757' && cell.bg === '#d77757')).toHaveLength(4);
    const next = compose(plan('a ▄█'), size);
    const changed = emit({ prev: first, next, cursor: null, was: null, sync: true, depth: 'truecolor' });
    expect(interpret(changed, size, drawn).cells).toEqual(next.cells);
    expect(next.cells.filter((cell) => cell.bg === '#d77757')).toHaveLength(1);
  });

  it('keeps one column of the row\'s own surface on each side, so text never touches the edge', () => {
    const cells = composeRow([{ text: 'abc' }], 6, 'g');
    expect(cells.map((c) => c.ch).join('')).toBe(' abc  ');
    expect(cells[0]?.bg).toBe('g');
    expect(cells[5]?.bg).toBe('g');
    // Text that would run into the right gutter stops before it.
    expect(composeRow([{ text: 'abcdefgh' }], 6, 'g').map((c) => c.ch).join('')).toBe(' abcd ');
  });

  // A worker's multi-line commit message reached a permission card and its newlines were joined onto the cell
  // before them, exactly as a combining mark is. The emitter then wrote them, and the frame broke from that
  // column to the end of the screen - the vendor's text appeared *through* the card (the owner, 2026-09-04).
  it('drops a control character instead of joining it to the glyph before it', () => {
    const cells = composeRow([{ text: 'a\nb\tc' }], 8, 'g');
    expect(cells.map((c) => c.ch).join('')).toBe(' abc    ');
    expect(cells.every((c) => !c.ch.includes('\n') && !c.ch.includes('\t'))).toBe(true);
  });

  // A combining mark still joins: it is part of the glyph, and dropping it would spell the word wrong.
  it('still joins a combining mark to the glyph before it', () => {
    const cells = composeRow([{ text: 'e\u0301' }], 4, 'g');
    expect(cells[1]?.ch).toBe('e\u0301');
  });
});

// 2026-10-23: every string of every frame was split by the Unicode segmenter and walked a code point at a time on each
// keystroke — a third of a key's cost on a 200-row board. Plain printable ASCII is one glyph and one cell a character,
// exactly, so it never reaches the segmenter; anything else still does, and lays out as before.
describe('a row of plain ASCII', () => {
  it('is laid out without the segmenter, and other text with it, cell for cell as before', () => {
    const segmented = vi.spyOn(Intl.Segmenter.prototype, 'segment');
    try {
      const ascii = composeRow([{ text: 'plain words, 42 of them!' }], 40, '');
      expect(segmented).not.toHaveBeenCalled();
      expect(ascii.slice(1, 25).map((c) => c.ch).join('')).toBe('plain words, 42 of them!');
      const wide = composeRow([{ text: 'a 漢字 é' }], 40, '');
      expect(segmented).toHaveBeenCalled();
      expect(wide.slice(1, 9).map((c) => c.ch)).toEqual(['a', ' ', '漢', CONTINUATION, '字', CONTINUATION, ' ', 'é']);
      expect(cellsIn('plain words, 42 of them!')).toBe(24);
    } finally {
      segmented.mockRestore();
    }
  });
});

// 2026-10-23: a keystroke changes the composer's row and little else, and every row was laid out again on each one — a
// quarter of a key's cost on a 200-row board. A row that reads the same as last frame's is handed back as it was laid
// out; a row that changed, or one with a moving span (its glyphs carry their place in the sweep), is laid out again.
describe('a frame composed after one like it', () => {
  it('hands back the rows that read the same, and lays out again what changed or moves', () => {
    const size = { cols: 20, rows: 3, ground: '' };
    const still: Painted = { line: [{ text: 'board row' }], hit: null };
    const moving: Painted = { line: [{ text: '*', live: { kind: 'star' } }], hit: null };
    const first = compose([still, { line: [{ text: 'draft a' }], hit: null }, moving], size);
    const second = compose([still, { line: [{ text: 'draft ab' }], hit: null }, moving], size);
    expect(second.cells[1]).toBe(first.cells[1]);
    expect(second.cells[size.cols + 8]).not.toBe(first.cells[size.cols + 8]);
    expect(second.cells[size.cols + 8]?.ch).toBe('b');
    expect(second.cells[2 * size.cols + 1]).not.toBe(first.cells[2 * size.cols + 1]);
  });
});
