import { describe, expect, it } from 'vitest';
import { clip, flat, wrapPlain } from './markdown.js';

describe('clip', () => {
  it('cuts at a word and says it cut, and never leaves half a word behind', () => {
    expect(clip('ambiguously typed configuration', 12)).toBe('ambiguously…');
    expect(clip('short', 12)).toBe('short');
    // A single word longer than the room has nowhere to break: it is cut, and the ellipsis still says so.
    expect(clip('supercalifragilistic', 8)).toBe('superca…');
    expect(clip('a  b\n c', 12)).toBe('a b c');
    expect(clip('anything', 0)).toBe('');
  });

  it('lays a label on one line without cutting it, as the clip reads it', () => {
    expect(flat('  Added the test.\n\nIt   verified\tthe queue.  ')).toBe('Added the test. It verified the queue.');
    expect(flat('x'.repeat(90))).toHaveLength(90);
  });


  it('wraps plain text at words and measures a tab as the columns it draws', () => {
    expect(wrapPlain('one two three four', 9)).toEqual(['one two ', 'three ', 'four']);
    expect(wrapPlain('\ta', 10)).toEqual(['    a']);
  });

  it('breaks a word wider than the line into pieces that fit, so nothing runs past the pane', () => {
    // The owner's 401 (2026-10-14): a JSON body with no space in it ran 74 cells into a 40-cell pane and was cut.
    const body = '{"type":"error","error":{"type":"authentication_error"}}';
    const lines = wrapPlain(`401 ${body}`, 20);
    expect(lines.every((l) => l.trimEnd().length <= 20)).toBe(true);
    expect(lines.join('').replace(/\s/gu, '')).toBe(`401${body}`);
    // Measured in cells: a wide glyph is never split across the edge.
    expect(wrapPlain('日本語日本語', 5)).toEqual(['日本', '語日', '本語']);
  });
});
