// A look on a timer (`looks.ts`): marked while it runs on the loop, so a hold names it (`core/drift.ts ranSince`), and
// unmarked while it waits on work outside it — a hold then is someone else's (scale step 1, the 10-18 fix put back).
import { describe, expect, it } from 'vitest';
import { ranSince } from '../core/drift.js';
import { everyLook } from './looks.js';

describe('a look on a timer', () => {
  it('is not named for what held the loop while it waited outside it, and is again once it goes on', async () => {
    let release = (): void => undefined;
    const fetched = new Promise<void>((resolve) => {
      release = resolve;
    });
    ranSince();
    const look = everyLook(async (away) => {
      await Promise.all([away(fetched), away(fetched)]);
    }, 3_600_000, 'waits');
    const done = look.tick();
    expect(ranSince()).toContain('look waits');
    expect(ranSince()).not.toContain('look waits');
    release();
    await done;
    look.stop();
    expect(ranSince()).toContain('look waits');
    expect(ranSince()).not.toContain('look waits');
  });
});
