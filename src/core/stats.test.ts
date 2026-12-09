import { describe, expect, it } from 'vitest';
import { mean, pairedDiff, passHatK, percentile, summarize } from './stats.js';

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
  it('mean, NaN of nothing', () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(mean([])).toBeNaN();
  });
});

describe('pass^k and paired differences (E162)', () => {
  it('pass^k is the chance k fresh runs all pass, estimated without bias from c of n', () => {
    expect(passHatK(3, 3, 3)).toBe(1);
    expect(passHatK(3, 2, 3)).toBe(0);
    expect(passHatK(4, 2, 2)).toBeCloseTo(1 / 6);
    expect(passHatK(5, 5, 1)).toBe(1);
    expect(passHatK(2, 1, 3)).toBeNaN();
  });
  it('a paired difference: the mean of b − a per pair, with a t interval over the pairs', () => {
    const d = pairedDiff([
      [0, 1],
      [0, 1],
      [1, 1],
      [0, 0],
    ]);
    expect(d.n).toBe(4);
    expect(d.mean).toBe(0.5);
    expect(d.se).toBeCloseTo(Math.sqrt(1 / 3) / 2);
    expect(d.lo).toBeCloseTo(0.5 - 3.182 * d.se, 3);
    expect(d.hi).toBeCloseTo(0.5 + 3.182 * d.se, 3);
  });
  it('one pair has no spread to read: the interval is unknown, not zero', () => {
    const d = pairedDiff([[1, 2]]);
    expect(d.mean).toBe(1);
    expect(d.se).toBeNaN();
  });
});
