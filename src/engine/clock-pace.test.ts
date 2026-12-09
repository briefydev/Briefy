// The client's clock (`clock-pace.ts`): stopped while nothing moves, and woken once for the next words a clock on screen
// reads — the first-time walk, 2026-11-28, saw "back to your size in 20s" stand for 36 s on an idle client.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPace } from './clock-pace.js';

describe('the clock, stopped', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const paced = (o: { cadence: number | null; wakeAt: number }) => {
    const ticks: number[] = [];
    const state = { ...o };
    const clock = createPace({ tick: () => { ticks.push(Date.now()); }, cadence: () => state.cadence, wakeAt: () => state.wakeAt, now: () => Date.now() });
    return { ticks, state, clock };
  };

  it('wakes once at the time a drawn clock asked for, and not again until asked', () => {
    const { ticks, clock } = paced({ cadence: null, wakeAt: 1_000 });
    clock.pace();
    clock.pace();
    vi.advanceTimersByTime(999);
    expect(ticks).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(ticks).toEqual([1_000]);
    vi.advanceTimersByTime(10_000);
    expect(ticks).toHaveLength(1);
    clock.stop();
  });

  it('sets no timer while nothing drawn asks for a time ahead', () => {
    for (const wakeAt of [Infinity, 0, -5]) {
      const { clock } = paced({ cadence: null, wakeAt });
      clock.pace();
      expect(vi.getTimerCount()).toBe(0);
      clock.stop();
    }
  });

  it('keeps no wake beside a running clock, and stops both', () => {
    const { ticks, state, clock } = paced({ cadence: null, wakeAt: 5_000 });
    clock.pace();
    state.cadence = 250;
    clock.pace();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(ticks).toHaveLength(4);
    clock.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
