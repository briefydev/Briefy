// A sum of usages: an uncounted cache stays uncounted, never 0%.
import { describe, expect, it } from 'vitest';
import { addUsage, type Usage } from './types.js';

const u = (input: number, cacheRead: number, cacheWrite = 0): Usage => ({ input, output: 10, cacheRead, cacheWrite });

describe('a sum of usages', () => {
  it('keeps an uncounted cache uncounted, from either side', () => {
    expect(addUsage(u(1, 1), { ...u(1, 0), cacheKnown: false }).cacheKnown).toBe(false);
    expect(addUsage({ ...u(1, 0), cacheKnown: false }, u(1, 1)).cacheKnown).toBe(false);
  });

  it('says nothing of the cache where both counted it', () => {
    expect(addUsage(u(1, 1), u(2, 2))).toEqual({ input: 3, output: 20, cacheRead: 3, cacheWrite: 0 });
  });
});
