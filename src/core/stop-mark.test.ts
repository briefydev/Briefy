import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearStopped, markStopped, stoppedOnPurpose } from './stop-mark.js';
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
});
