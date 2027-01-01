import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearStopped, lastWent, markStopped, stoppedOnPurpose } from './stop-mark.js';
import { BY_A_RESTART, BY_YOUR_STOP } from './words.js';
import { tempDir } from '../workers/fixture.js';

describe('the home’s record of a stop you asked for', () => {
  it('is there from the stop until a daemon listens again, and a home that cannot be written keeps none', async () => {
    const file = join(await tempDir(), 'daemon.stopped');
    expect(await stoppedOnPurpose(file)).toBe(false);
    await markStopped(file);
    await markStopped(file);
    expect(await stoppedOnPurpose(file)).toBe(true);
    // Under a file no folder can be made, so the mark has nowhere to go.
    const nowhere = join(file, 'not-a-directory', 'daemon.stopped');
    await markStopped(nowhere);
    expect(await stoppedOnPurpose(nowhere)).toBe(false);
    await clearStopped(file);
    await clearStopped(file);
    expect(await stoppedOnPurpose(file)).toBe(false);
  });

  it('names how the last daemon went: the user’s stop while the mark stands, else a restart', async () => {
    const file = join(await tempDir(), 'daemon.stopped');
    expect(await lastWent(file)).toBe(BY_A_RESTART);
    await markStopped(file);
    expect(await lastWent(file)).toBe(BY_YOUR_STOP);
  });
});
