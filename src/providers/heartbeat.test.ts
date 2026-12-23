import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { heartbeat } from './heartbeat.js';

const MINUTE_MS = 60_000;
beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('a vendor loop’s heartbeat', () => {
  it('beats while something is open, once more for what stirred, and never for a loop that waits on nothing', () => {
    const at = { busy: true }, say = vi.fn();
    const beat = heartbeat(() => at.busy, say);
    vi.advanceTimersByTime(11 * MINUTE_MS);
    expect(say).toHaveBeenCalledTimes(22);
    at.busy = false;
    vi.advanceTimersByTime(11 * MINUTE_MS);
    expect(say).toHaveBeenCalledTimes(22);
    beat.stirred();
    vi.advanceTimersByTime(11 * MINUTE_MS);
    expect(say).toHaveBeenCalledTimes(23);
    at.busy = true;
    beat.stop();
    vi.advanceTimersByTime(MINUTE_MS);
    expect(say).toHaveBeenCalledTimes(23);
  });
});
