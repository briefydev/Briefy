// What a worker is never given of the person's environment: a secret by where its value came from, whatever its format.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './fixture.js';
import { keptOutOf } from './kept-out.js';

describe('the environment kept out of workers', () => {
  it('knows each value it keeps out by the value, whatever its format: never one a worker gets, a place, or one too short to follow', async () => {
    const [home, place, other] = await Promise.all([tempDir(), tempDir(), tempDir()]), missing = join(home, 'not-there-on-disk');
    const base = {
      PATH: `/usr/bin:${missing}/bin`, HOME: home, CLOUD_SECRET: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', PLAIN_NAME: 'correct-Horse-9-battery',
      COPY_OF_PATH: missing, WORKDIR: place, SEARCH: `${place}:${other}`, NODE_ENV: 'development', SHORT: 'hunter2', WORDS: 'bun --bun src/daemon.ts',
    };
    expect(await keptOutOf(base)).toEqual([{ said: 'the value of CLOUD_SECRET', value: base.CLOUD_SECRET, variable: 'CLOUD_SECRET' }, { said: 'the value of PLAIN_NAME', value: base.PLAIN_NAME, variable: 'PLAIN_NAME' }]);
  });
});
