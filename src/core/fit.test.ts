import { describe, expect, it } from 'vitest';
import { cutAt, firstOf, fit, fitted, lineFitted, packed, pageOf, partsOf, shownOf } from './fit.js';

const FAMILY = '👨‍👩‍👧‍👦';

describe('a text longer than its reader has room for', () => {
  it('is cut on a grapheme, never inside a surrogate pair, an emoji sequence or a letter with its accent', () => {
    expect(cutAt(`ab😀cd`, 3)).toBe(2);
    expect(cutAt(`ab${FAMILY}cd`, 6)).toBe(2);
    expect(cutAt('abe\u0301cd', 3)).toBe(2);
    expect(cutAt('🇫🇷🇩🇪', 6)).toBe(4);
    expect(cutAt('abcdef', 3)).toBe(3);
    expect(cutAt('abc', 3)).toBe(3);
    // One grapheme longer than the whole budget is cut between code points, so a read always moves on.
    expect(cutAt(`${FAMILY}x`, 3)).toBe(3);
    expect(cutAt('😀😀', 1)).toBe(2);
  });

  it('is cut on a line end where one falls in the second half of the room, and from where the last part ended', () => {
    expect(fit('one\ntwo\nthree four five', 12)).toEqual({ text: 'one\ntwo\n', left: 15, next: 8 });
    expect(fit('a\nbcdefghijklmnop', 12)).toEqual({ text: 'a\nbcdefghijk', left: 5, next: 12 });
    expect(fit('one\ntwo\nthree four five', 100, 8)).toEqual({ text: 'three four five', left: 0 });
  });

  it('comes in parts that are the whole text, each inside the limit and well formed', () => {
    for (const text of [`${'😀'.repeat(500)}é\n${'a line\n'.repeat(90)}end`, FAMILY.repeat(40), 'x'.repeat(1000), '', 'e\u0301'.repeat(300)]) {
      const parts = partsOf(text, 64);
      expect(parts.join('')).toBe(text);
      expect(parts.every((p) => p.length <= 64 && p.isWellFormed())).toBe(true);
    }
    expect(partsOf('short', 64)).toEqual(['short']);
  });

  it('says in the text itself how much is shown of how much and how the rest is had, inside the room it was given', () => {
    expect(fitted('short', 100, () => 'never said')).toBe('short');
    const text = `${'a line of it\n'.repeat(40)}the end`;
    const said = fitted(text, 200, (next) => `more from from_char ${String(next)}`);
    expect(said.length).toBeLessThanOrEqual(200);
    const mark = /\[(\d+) of (\d+) characters shown; more from from_char (\d+)\]$/u.exec(said);
    expect(mark?.slice(1).map(Number)).toEqual([143, text.length, 143]);
    expect(said.startsWith(text.slice(0, 142))).toBe(true);
    expect(shownOf({ shown: 5, total: 12, unit: 'comments', more: 'more from from 5' })).toBe('[5 of 12 comments shown; more from from 5]');
  });

  // A task's ending is one line: the mark goes on it, never on a line of its own.
  it('keeps one line whole where it fits, else cuts it and says so on the same line', () => {
    expect(lineFitted('FAIL sum', 20, 'never said')).toBe('FAIL sum');
    expect(lineFitted('abcdefghij', 4, '/report 1 has the whole line')).toBe('abcd… [4 of 10 characters shown; /report 1 has the whole line]');
  });

  it('pages a list with its total and where the next page starts, and names what a reader who cannot page is not shown', () => {
    expect(pageOf(['a', 'b', 'c', 'd', 'e'], 0, 2)).toEqual({ items: ['a', 'b'], total: 5, next: 2 });
    expect(pageOf(['a', 'b', 'c', 'd', 'e'], 4, 2)).toEqual({ items: ['e'], total: 5 });
    expect(pageOf(['a', 'b'], 9, 2)).toEqual({ items: [], total: 2 });
    expect(firstOf(['a', 'b', 'c'], 2, { unit: 'lines', more: 'the rest is in the log' })).toEqual(['a', 'b', '[2 of 3 lines shown; the rest is in the log]']);
    expect(firstOf(['a', 'b'], 2, { unit: 'lines', more: 'never said' })).toEqual(['a', 'b']);
  });

  it('packs items into groups that each fit, in order, one too large for a group alone in its own', () => {
    const size = (s: string): number => s.length;
    expect(packed(['aa', 'bb', 'cccccccc', 'd', 'e'], 4, size)).toEqual([['aa', 'bb'], ['cccccccc'], ['d', 'e']]);
    expect(packed([], 4, size)).toEqual([]);
  });
});
