// 2.1b: column drift in a terminal is almost always a wrong measurement, not a wrong renderer. These are the
// four shapes that made `text.length` wrong, and the ASCII case it was right about.
import { describe, expect, it, vi } from 'vitest';
import { cellsAfter, cellsIn, eachCell, graphemes, isControl } from './width.js';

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

  it('measures every Latin letter as one cell, a soft hyphen too, and the first combining mark as none (row 41)', () => {
    // Below U+0300 everything that is not a control draws one cell; a terminal prints the soft hyphen (U+00AD) too.
    const firstMark = 0x300;
    for (let code = 0; code < firstMark; code += 1) {
      const char = String.fromCodePoint(code);
      expect(cellsIn(char)).toBe(isControl(char) ? 0 : 1);
    }
    expect(cellsIn(String.fromCodePoint(firstMark))).toBe(0);
  });
});

describe('a string a grapheme at a time (row 41)', () => {
  it('says what each grapheme draws, a joined emoji with its joiners as one, and a letter after a joiner as its own', () => {
    const walked: (readonly [string, number])[] = [];
    eachCell('a\u{1F468}\u200d\u{1F469}\u200d\u200db世', (glyph, cells) => walked.push([glyph, cells]));
    expect(walked).toEqual([
      ['a', 1],
      ['\u{1F468}\u200d\u{1F469}\u200d\u200d', 2],
      ['b', 1],
      ['世', 2],
    ]);
    // What `cellsIn` counts is every grapheme's cells.
    expect(cellsIn('a\u{1F468}\u200d\u{1F469}\u200d\u200db世')).toBe(walked.reduce((n, [, cells]) => n + cells, 0));
  });
});

// Wave 6: the measurement is `string-width`, and the cuts are whole graphemes. Hindi, Thai and joined emoji are the
// shapes the old table of our own got wrong: a virama and a vowel sign counted a cell each, a family three swatches.
describe('scripts the old table never knew', () => {
  it('measures Hindi as the terminal draws it, and never parts a conjunct from its vowel sign', () => {
    expect(cellsIn('नमस्ते दुनिया')).toBe(10);
    expect(graphemes('नमस्ते')).toEqual(['न', 'म', 'स्ते']);
    expect(graphemes('क्षत्रिय')).toEqual(['क्ष', 'त्रि', 'य']);
    expect(graphemes('क्षत्रिय').map(cellsIn)).toEqual([2, 3, 1]);
  });

  it('measures Thai with its vowels above and below as no cells, and the sara am as one', () => {
    const thai = 'สวัสดีชาวโลก ภาษาไทยไม่มีช่องว่างระหว่างคำ';
    expect(thai.length).toBe(42);
    expect(cellsIn(thai)).toBe(35);
    expect(graphemes('คำ')).toEqual(['คำ']);
    expect(cellsIn('คำ')).toBe(2);
  });

  it('measures a family, a flag and a skin tone as one wide glyph each', () => {
    expect(graphemes('👩‍👩‍👧‍👦 🇮🇳 👍🏽')).toEqual(['👩‍👩‍👧‍👦', ' ', '🇮🇳', ' ', '👍🏽']);
    expect(cellsIn('👩‍👩‍👧‍👦 🇮🇳 👍🏽')).toBe(8);
  });

  it('measures CJK and fullwidth forms as two cells a character', () => {
    expect(cellsIn('日本語のテキスト')).toBe(16);
    expect(cellsIn('한국어ＡＢ')).toBe(10);
  });

  it('adds no cells for what a program prints into the glyph before it, and its own cells for anything else', () => {
    expect(cellsAfter('\u{1F44D}', '\u{1F3FD}')).toBe(0);
    expect(cellsAfter('\u{1F1EE}', '\u{1F1F3}')).toBe(0);
    expect(cellsAfter('\u{1F469}\u200d', '\u{1F467}')).toBe(0);
    expect(cellsAfter('स्', 'त')).toBe(1);
    expect(cellsAfter('a', '\u{1F3FD}')).toBe(2);
    expect(cellsAfter('', '日')).toBe(2);
  });
});

// 2026-10-23: a board row says `·`, `…` or `✓`, so it misses the ASCII path, and every row of every pane was walked a
// code point at a time on every keystroke. A frame's strings are the last frame's: each is walked once, then known.
describe('a string measured again', () => {
  it('is walked once, and measures the same', () => {
    const walked = vi.spyOn(Intl.Segmenter.prototype, 'segment');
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
