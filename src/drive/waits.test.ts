// What the log says of a slow act.
import { describe, expect, it, vi } from 'vitest';
import { withDateClock } from './fixture.js';
import { waitsOf } from './waits.js';

describe('the time an act took', () => {
  const pass = (ms: number): Promise<void> => { vi.setSystemTime(Date.now() + ms); return Promise.resolve(); };

  it('is said of a slow one, with what it was waited for, the longest first and each act for itself', () => withDateClock(async () => {
    const waits = waitsOf();
    const slow = await waits.timed(async () => {
      const book = waits.from();
      await pass(500);
      book('the page to settle');
      for (let i = 0; i < 2; i += 1) { const round = waits.from(); await pass(1500); round('the expected text'); }
      return 'made';
    });
    expect(slow).toEqual({ did: 'made', slow: '3.5 s, waiting: the expected text 3.0 s, the page to settle 0.5 s' });
    expect((await waits.timed(() => pass(3000))).slow).toBeUndefined();
    expect((await waits.timed(() => pass(4000))).slow).toBe('4.0 s');
  }));
});
