// A hooks folder whose files git could not run is no folder to push from.
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { hooksFolder } from './push-hooks.js';
import { tempDir } from '../workers/fixture.js';

vi.mock('node:fs/promises', { spy: true });

it('is refused, with the reason, where its files cannot be run once they are written', async () => {
  // What a volume that runs no programs answers.
  vi.mocked(access).mockRejectedValue(new Error('EACCES'));
  await expect(hooksFolder({ git: join(await tempDir(), 'no-git'), env: {}, folder: await tempDir() })).rejects.toThrow('cannot be read back or run there, so git would not ask at a push');
});
