import { describe, expect, it } from 'vitest';
import { approxTokens, stem, withinOneEdit } from './tokens.js';

describe('tokens', () => {
  it('estimates four characters per token', () => {
    expect(approxTokens('x'.repeat(40))).toBe(10);
  });
  it('stems plurals and verb forms enough for word overlap', () => {
    expect(['tests', 'testing', 'tested', 'test'].map(stem)).toEqual(['test', 'test', 'test', 'test']);
    expect(stem('stories')).toBe('story');
    expect(stem('boxes')).toBe('box');
    expect(stem('runs')).toBe('runs');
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
