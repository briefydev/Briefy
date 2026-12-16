// The wrap itself (1.37): where the breaks fall, and that index ↔ (row, cell) is the same map read both ways.
// The composer's own behaviour — what is drawn, where the caret lands — is `composer-caret.test.ts`; this is the
// arithmetic under it, asserted on its own because three readers depend on it agreeing with itself (R7).
import { describe, expect, it } from 'vitest';
import { indexOfCell, NO_WRAP, placeOf, runsOf, topRow, wrapDraft, type DraftRow } from './draft.js';
import { widthOf } from './paint/model.js';
import { graphemes } from '../core/width.js';

const texts = (text: string, cols: number): string[] => wrapDraft(text, cols).map((r) => r.text);
/** Stands in for a row the wrap did not produce, so a case reads as the row it is about and never as a guard. */
const EMPTY: DraftRow = { text: '', at: 0 };

describe('the draft as rows', () => {
  it('breaks a long line at the width and keeps every character', () => {
    expect(texts('abcdefghijklmno', 6)).toEqual(['abcdef', 'ghijkl', 'mno']);
    expect(texts('abcdefghijklmno', 6).join('')).toBe('abcdefghijklmno');
  });

  it('gives a line exactly as wide as the field a row for the caret to land on', () => {
    // Without it the caret at the end of a full row sits one column past the last cell, which is the dock's own
    // border — a caret drawn where no character is, which is the defect this item exists to remove.
    expect(texts('abcdef', 6)).toEqual(['abcdef', '']);
    expect(texts('abcde', 6)).toEqual(['abcde']);
  });

  it('never splits a two-cell glyph, and never draws a row wider than the field', () => {
    // `世` is two cells. Seven cells hold three of them and not the fourth.
    const rows = texts('世'.repeat(6), 7);
    expect(rows).toEqual(['世世世', '世世世']);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(7);
  });

  // The owner, 2026-12-16: a long pasted line broke in the middle of its words. A word that fits moves down whole, its
  // space left at the end of the row it ends; only a word wider than the row is cut, on the cell.
  it('breaks after the last space that fits, and cuts only a word wider than the row', () => {
    expect(texts('follow it where it goes', 10)).toEqual(['follow it ', 'where it ', 'goes']);
    expect(texts('ab cdefghijklmn', 6)).toEqual(['ab ', 'cdefgh', 'ijklmn', '']);
    // A space with no cell left begins the next row rather than be drawn past the edge.
    expect(texts('abcdef gh', 6)).toEqual(['abcdef', ' gh']);
    for (const row of texts('follow it where it goes', 10)) expect(widthOf(row)).toBeLessThanOrEqual(10);
  });

  it('keeps ↓ and a press past a short row on that row, not on the head of the next', () => {
    const rows = wrapDraft('follow it where it goes', 10);
    // `follow it ` ends at 10, the head of `where it `: past `where it ` (9 cells) is its space, index 18.
    expect(indexOfCell(rows, 1, 9)).toBe(18);
    expect(placeOf(rows, indexOfCell(rows, 1, 9)).row).toBe(1);
    expect(indexOfCell(rows, 2, 99)).toBe(23);
    // A row cut on the cell — a word wider than the box — keeps its end as the next row's head, as before (review).
    const cut = wrapDraft('ab cdefghijklmn', 6);
    expect(indexOfCell(cut, 1, 6)).toBe(9);
    expect(placeOf(cut, 9)).toEqual({ row: 2, cell: 0 });
  });

  it('wraps each line of the draft on its own, and says where every row starts', () => {
    expect(wrapDraft('abcd\nef', 3)).toEqual([{ text: 'abc', at: 0 }, { text: 'd', at: 3 }, { text: 'ef', at: 5 }]);
  });

  it('is one row a line when nobody has said how wide the box is', () => {
    expect(texts('a'.repeat(300), NO_WRAP)).toEqual(['a'.repeat(300)]);
    expect(texts('', NO_WRAP)).toEqual(['']);
  });

  it('reads an index back to the cell it is drawn in, and the cell back to the index', () => {
    const rows = wrapDraft('abcdefghij', 4);
    for (let i = 0; i <= 10; i += 1) {
      const { row, cell } = placeOf(rows, i);
      expect(indexOfCell(rows, row, cell)).toBe(i);
    }
    // The end of a full row is the head of the next one, never one cell past the last.
    expect(placeOf(rows, 4)).toEqual({ row: 1, cell: 0 });
  });

  it('puts a press past a row at that row’s end, and below the last row at the draft’s', () => {
    const rows = wrapDraft('ab\ncd', NO_WRAP);
    expect(indexOfCell(rows, 0, 99)).toBe(2);
    expect(indexOfCell(rows, 9, 99)).toBe(5);
  });

  it('shows the end of a taller draft, unless the caret is above it', () => {
    expect(topRow({ total: 10, h: 6, caret: null })).toBe(4);
    expect(topRow({ total: 10, h: 6, caret: 9 })).toBe(4);
    expect(topRow({ total: 10, h: 6, caret: 4 })).toBe(4);
    expect(topRow({ total: 10, h: 6, caret: 1 })).toBe(1);
    expect(topRow({ total: 3, h: 6, caret: 0 })).toBe(0);
  });

  it('splits a row into what is selected and what is not', () => {
    const rows = wrapDraft('abcdefghij', 4);
    expect(runsOf(rows[1] ?? EMPTY, { from: 5, to: 7 })).toEqual([{ text: 'e', on: false }, { text: 'fg', on: true }, { text: 'h', on: false }]);
    // A row wholly inside the range is one selected run; one wholly outside is one unselected run.
    expect(runsOf(rows[1] ?? EMPTY, { from: 0, to: 10 })).toEqual([{ text: 'efgh', on: true }]);
    expect(runsOf(rows[1] ?? EMPTY, { from: 0, to: 2 })).toEqual([{ text: 'efgh', on: false }]);
    expect(runsOf(rows[1] ?? EMPTY, null)).toEqual([{ text: 'efgh', on: false }]);
  });

  it('never puts a run boundary inside a two-cell glyph', () => {
    // Not by checking: a boundary is a text index, and neither the wrap nor `indexOfCell` can produce one
    // inside a character — so a run is always a whole number of glyphs.
    const rows = wrapDraft('世界世界', 4);
    for (const row of rows) {
      for (const run of runsOf(row, { from: 1, to: 3 })) expect(widthOf(run.text) % 2).toBe(0);
    }
  });

  // Wave 6: a row is cut between graphemes, and a press lands between them: a conjunct keeps its vowel sign, a family
  // its children, and a press on a glyph's later cells puts the caret before it.
  it('never splits a grapheme across rows, and never puts the caret inside one', () => {
    expect(texts('क्षत्रिय', 4)).toEqual(['क्ष', 'त्रिय', '']);
    expect(texts('👩‍👩‍👧‍👦🇮🇳👍🏽', 4)).toEqual(['👩‍👩‍👧‍👦🇮🇳', '👍🏽']);
    const rows = wrapDraft('a👩‍👩‍👧‍👦b', NO_WRAP);
    expect([1, 2, 3, 4].map((cell) => indexOfCell(rows, 0, cell))).toEqual([1, 1, 12, 13]);
  });

  it('still advances in a field narrower than the glyph on it', () => {
    // Degenerate, and it must not hang: a one-cell field and a two-cell glyph still make progress.
    expect(texts('世世', 1)).toEqual(['世', '世', '']);
  });
});

/** The wrap as it was before row 41, and the one it is held to: what is left of a line measured again before every
 *  cut, the cut the longest run of graphemes whose own cells fit — taken back to just after its last space when the
 *  grapheme that does not fit is a word's (2026-12-16) — and one grapheme when none does. It costs the square of the
 *  line, and it is right by construction. */
const cutByCut = (text: string, cols: number): DraftRow[] => {
  const rows: DraftRow[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    let rest = line;
    while (cols > 0 && widthOf(rest) >= cols) {
      const chars = graphemes(rest);
      let fits = 0;
      while (fits < chars.length && chars.slice(0, fits + 1).reduce((n, ch) => n + widthOf(ch), 0) <= cols) fits += 1;
      const space = fits < chars.length && chars[fits] !== ' ' ? chars.slice(0, fits).lastIndexOf(' ') : -1;
      const cut = chars.slice(0, space >= 0 ? space + 1 : Math.max(1, fits)).join('');
      rows.push({ text: cut, at });
      at += cut.length;
      rest = rest.slice(cut.length);
    }
    rows.push({ text: rest, at });
    at += rest.length + 1;
  }
  return rows;
};

/** What breaks a measurement: wide glyphs, joiners and what they join, marks, selectors, skin tones, controls, the
 *  second control block, a tab, a break, the two halves of a surrogate on their own. */
const ALPHABET = ['a', 'b', ' ', '\t', '\n', '世', '界', 'ｱ', '😄', '👨', '👩', '\u200d', '\u200d', 'e', '\u0301', '\ufe0f', '❤', '⏸', '🏽', '\u0085', '\u001b', '\ud83d', '\ude00', '\u200b', '🇫', '🇷'];
const SEED = 41;
const DRAFTS = 4000;
const LONGEST = 48;
const FIELDS = [Number.NaN, -1, 0, 0.5, 1, 1.5, 2, 3, 4, 5, 7, 12, 47, NO_WRAP];
/** A small linear congruential generator, so a failure names a draft that comes back on the next run. */
const MULTIPLIER = 1_103_515_245;
const INCREMENT = 12_345;
const MODULUS = 2 ** 31;
const randomly = (seed: number): ((below: number) => number) => {
  let state = seed;
  return (below) => {
    state = (state * MULTIPLIER + INCREMENT) % MODULUS;
    return state % below;
  };
};

describe('the draft measured once (row 41)', () => {
  it('breaks every random draft where the cut-by-cut wrap does, at every width', () => {
    const next = randomly(SEED);
    const differ: string[] = [];
    for (let n = 0; n < DRAFTS; n += 1) {
      const text = Array.from({ length: next(LONGEST) }, () => ALPHABET[next(ALPHABET.length)] ?? '').join('');
      const cols = FIELDS[next(FIELDS.length)] ?? 1;
      if (JSON.stringify(wrapDraft(text, cols)) !== JSON.stringify(cutByCut(text, cols))) differ.push(`${JSON.stringify(text)} at ${String(cols)}`);
    }
    expect(differ).toEqual([]);
  });

  it('breaks a long draft of each hard shape where the cut-by-cut wrap does', () => {
    const units = ['a', 'ab ', '世界 ', '👨\u200d👩\u200d👧 e\u0301 ', 'abc\n', '\u200d😄', '世\u0301\ufe0f', '\t\u0085x'];
    for (const unit of units) {
      for (const cols of [1, 2, 3, 47]) {
        const text = unit.repeat(Math.ceil(600 / unit.length));
        expect(wrapDraft(text, cols)).toEqual(cutByCut(text, cols));
      }
    }
  });

  it('hands the same rows back for the same draft and width, and new ones for a new width', () => {
    const text = 'abcdefghij'.repeat(40);
    expect(wrapDraft(text, 7)).toBe(wrapDraft(text, 7));
    expect(wrapDraft(text, 8)).toEqual(cutByCut(text, 8));
    expect(wrapDraft(`${text}x`, 7)).toEqual(cutByCut(`${text}x`, 7));
  });
});
