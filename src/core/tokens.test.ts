import { describe, expect, it } from 'vitest';
import { approxTokens, withinOneEdit } from './tokens.js';

describe('tokens', () => {
  it('estimates four characters per token', () => {
    expect(approxTokens('x'.repeat(40))).toBe(10);
  });
  it('accepts one typo of any kind and rejects two', () => {
    expect(withinOneEdit('tets', 'test')).toBe(true);
    expect(withinOneEdit('carefull', 'careful')).toBe(true);
    expect(withinOneEdit('fx', 'fix')).toBe(true);
    expect(withinOneEdit('fox', 'fix')).toBe(true);
    expect(withinOneEdit('tsts', 'test')).toBe(false);
    expect(withinOneEdit('merge', 'merge')).toBe(true);
  });
});
