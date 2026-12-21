import { describe, expect, it } from 'vitest';
import { percentile, summarize } from './stats.js';

describe('stats', () => {
  it('nearest-rank percentile', () => {
    const s = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(s, 0.5)).toBe(50);
    expect(percentile(s, 0.95)).toBe(100);
    expect(percentile(s, 0)).toBe(10);
    expect(percentile([], 0.5)).toBeNaN();
  });
  it('summarize sorts and reports n/min/p50/p95/max', () => {
    expect(summarize([3, 1, 2])).toEqual({ n: 3, min: 1, p50: 2, p95: 3, max: 3 });
  });
});

