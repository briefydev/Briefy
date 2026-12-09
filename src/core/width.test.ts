// 2.1b: column drift in a terminal is almost always a wrong measurement, not a wrong renderer. These are the
// four shapes that made `text.length` wrong, and the ASCII case it was right about.
import { describe, expect, it, vi } from 'vitest';
import { cellsIn, eachCell, isControl } from './width.js';

describe('cells, not code units', () => {
  it('is unchanged for the ASCII the old measurement was right about', () => {
    expect(cellsIn('briefy/task-12')).toBe('briefy/task-12'.length);
  });

  it('counts a CJK ideograph as the two cells it draws', () => {
    // One code unit, two cells: every column after it used to drift left by one.
    expect('日'.length).toBe(1);
    expect(cellsIn('日本語')).toBe(6);
  });

  it('counts a combining mark as none', () => {
    // Two code units, one cell: an accented name used to push the columns after it right.
    const combined = 'é';
    expect(combined.length).toBe(2);
    expect(cellsIn(combined)).toBe(1);
  });

  it('counts an emoji as two cells however many code units it is', () => {
    expect(cellsIn('\u{1F600}')).toBe(2);
  });

  it('counts a joined emoji sequence once', () => {
    // A family is many code points and one glyph; measuring its parts drew a column miles out.
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    expect(family.length).toBeGreaterThan(4);
    expect(cellsIn(family)).toBe(2);
  });

  it('counts a skin-tone modifier as part of the glyph it modifies', () => {
    expect(cellsIn('\u{1F44D}\u{1F3FD}')).toBe(2);
  });

  it('draws no cells for the glyphs the screens themselves use', () => {
    // The braille meters and block ramps are single-cell: a table that got these wrong would break every gauge.
    expect(cellsIn('▰▱')).toBe(2);
    expect(cellsIn('⣿')).toBe(1);
  });

  it('measures the Latin letters without walking the tables, and the first mark after them with them (row 41)', () => {
    // Every zero and wide range starts at U+0300 or above, so below it a guard answers what the walk would have.
    const firstMark = 0x300;
    for (let code = 0; code < firstMark; code += 1) {
      const char = String.fromCodePoint(code);
      expect(cellsIn(char)).toBe(isControl(char) ? 0 : 1);
    }
    expect(cellsIn(String.fromCodePoint(firstMark))).toBe(0);
  });
});

describe('a string a character at a time (row 41)', () => {
  it('says what each character draws on its own, and which are joined into the glyph before them', () => {
    const walked: (readonly [string, number, boolean])[] = [];
    eachCell('a\u{1F468}\u200d\u{1F469}\u200d\u200db世', (char, cells, joined) => walked.push([char, cells, joined]));
    expect(walked).toEqual([
      ['a', 1, false],
      ['\u{1F468}', 2, false],
      ['\u200d', 0, false],
      ['\u{1F469}', 2, true],
      ['\u200d', 0, false],
      ['\u200d', 0, true],
      ['b', 1, true],
      ['世', 2, false],
    ]);
    // What `cellsIn` counts is what is not joined.
    expect(cellsIn('a\u{1F468}\u200d\u{1F469}\u200d\u200db世')).toBe(walked.reduce((n, [, cells, joined]) => (joined ? n : n + cells), 0));
  });
});

// 2026-10-23: a board row says `·`, `…` or `✓`, so it misses the ASCII path, and every row of every pane was walked a
// code point at a time on every keystroke. A frame's strings are the last frame's: each is walked once, then known.
describe('a string measured again', () => {
  it('is walked once, and measures the same', () => {
    const walked = vi.spyOn(String.prototype, Symbol.iterator);
    try {
      const row = `● #${String(Date.now())} · merged · 3 ✓ — a row the board draws…`;
      const first = cellsIn(row);
      const walks = walked.mock.calls.length;
      expect(walks).toBeGreaterThan(0);
      expect(cellsIn(row)).toBe(first);
      expect(walked.mock.calls.length).toBe(walks);
    } finally {
      walked.mockRestore();
    }
  });
});
