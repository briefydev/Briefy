// 2026-10-24 (the owner: "Load ahead"): a board row lit long enough has its worker read before its ⏎ — a walk down the
// board reads nothing on the way, the row it stops on is read once, and what is read ahead is held a few at a time.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aheadKept, litAhead } from './read-ahead.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('read ahead', () => {
  it('reads the row a walk stops on, once, and none it passed', () => {
    vi.useFakeTimers();
    let lit: string | null = null;
    const read: string[] = [];
    const run = litAhead({ lit: () => lit, read: (id) => read.push(id) });
    for (const id of ['1', '4', '7']) {
      lit = id;
      run();
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(1_000);
    run();
    vi.advanceTimersByTime(1_000);
    expect(read).toEqual(['7']);
  });

  it('holds three, lets the oldest go, and all of them when the attachment moves', () => {
    const dropped: string[] = [];
    const kept = aheadKept<string>((v) => dropped.push(v));
    for (const id of ['1', '4', '7', '10']) kept.put(id, 1, `page ${id}`);
    expect([kept.take('1', 1), kept.take('4', 1), dropped]).toEqual([null, 'page 4', ['page 1']]);
    expect([kept.has('7', 2), dropped]).toEqual([false, ['page 1', 'page 7', 'page 10']]);
    kept.put('13', 2, 'page 13');
    kept.clear();
    expect([kept.take('13', 2), dropped]).toEqual([null, ['page 1', 'page 7', 'page 10', 'page 13']]);
  });
});
