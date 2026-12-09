// A request's input as a cache sees it: cached, fresh, the hit share — and unavailable, never 0%, where nobody counted.
import { describe, expect, it } from 'vitest';
import { addUsage, cacheMetrics, cacheSideOf, EMPTY_USAGE, type Usage } from './types.js';

const u = (input: number, cacheRead: number, cacheWrite = 0): Usage => ({ input, output: 10, cacheRead, cacheWrite });

describe('cache metrics', () => {
  it('reads the cached part out of the input where the path counts it inside', () => {
    expect(cacheMetrics(u(10_000, 8000), 'inside')).toEqual({ known: true, cached: 8000, fresh: 2000, hitPct: 80 });
  });

  it('adds the cached part to the input, and counts a write as fresh, where the path counts it beside', () => {
    expect(cacheMetrics(u(500, 8000, 1500), 'beside')).toEqual({ known: true, cached: 8000, fresh: 2000, hitPct: 80 });
  });

  it('reads nothing sent as 0%, not as a division by zero', () => {
    expect(cacheMetrics(EMPTY_USAGE, 'inside')).toEqual({ known: true, cached: 0, fresh: 0, hitPct: 0 });
  });

  it('is unavailable where the vendor sent no cache count — never an estimate and never 0%', () => {
    expect(cacheMetrics({ ...u(10_000, 0), cacheKnown: false }, 'inside')).toEqual({ known: false });
  });
});

describe('a sum of usages', () => {
  it('keeps an uncounted cache uncounted, from either side', () => {
    expect(addUsage(u(1, 1), { ...u(1, 0), cacheKnown: false }).cacheKnown).toBe(false);
    expect(addUsage({ ...u(1, 0), cacheKnown: false }, u(1, 1)).cacheKnown).toBe(false);
  });

  it('says nothing of the cache where both counted it', () => {
    expect(addUsage(u(1, 1), u(2, 2))).toEqual({ input: 3, output: 20, cacheRead: 3, cacheWrite: 0 });
  });
});

describe('where a path counts its cache', () => {
  it('inside the input on the Responses API and Codex, beside it everywhere else', () => {
    expect(cacheSideOf({ id: 'openai' })).toBe('inside');
    expect(cacheSideOf({ id: 'codex-thread' })).toBe('inside');
    expect(cacheSideOf({ id: 'anthropic' })).toBe('beside');
  });
});
