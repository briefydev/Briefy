import { describe, expect, it } from 'vitest';
import { fieldLine } from './field.js';
import { isAscii } from './twins.js';
import type { Caps } from '../caps.js';

const caps = (over: Partial<Caps> = {}): Caps => ({
  depth: 'truecolor',
  mouse: false,
  links: false,
  notify: false,
  reader: false,
  ascii: false,
  theme: 'clay',
  images: 'none',
  pointer: false,
  ...over,
});

describe('fieldLine', () => {
  it('is pure: the same tick, width and caps draw the same row', () => {
    expect(fieldLine(3, 10, caps())).toBe(fieldLine(3, 10, caps()));
  });

  it('moves: a later tick is not the same row', () => {
    expect(fieldLine(0, 10, caps())).not.toBe(fieldLine(1, 10, caps()));
  });

  it('paints truecolor and 256 with a 24-bit escape, and never 16 or mono', () => {
    expect(fieldLine(0, 6, caps({ depth: 'truecolor' }))).toContain('[38;2;');
    expect(fieldLine(0, 6, caps({ depth: '256' }))).toContain('[38;2;');
    expect(fieldLine(0, 6, caps({ depth: '16' }))).not.toContain('[38;2;');
    expect(fieldLine(0, 6, caps({ depth: 'mono' }))).not.toContain('[38;2;');
  });

  it('still has width columns of ramp density at 16 and mono, so the wave still reads with no colour', () => {
    const line = fieldLine(0, 6, caps({ depth: 'mono' }));
    expect(Array.from(line).filter((ch) => '▁▂▃▅▆█'.includes(ch))).toHaveLength(6);
  });

  it('degrades to an ASCII twin under a non-UTF-8 locale, columns intact', () => {
    const line = fieldLine(2, 8, caps({ ascii: true }));
    expect(isAscii(line)).toBe(true);
  });

  it('never runs past the requested width', () => {
    expect(fieldLine(5, 0, caps())).not.toContain('█');
  });
});
