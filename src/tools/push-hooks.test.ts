// A hooks folder whose files git could not run is no folder to push from, and one that is gone ends no run with an error.
import { access, chmod, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import { hooksFolder } from './push-hooks.js';
import { tempDir } from '../workers/fixture.js';

vi.mock('node:fs/promises', { spy: true });
/** A place of this file's own: the folder is shared by every process of one home, those of other test files too. */
Object.assign(paths, { pushHooks: join(paths.home, 'push-hooks-test', 'push-hooks') });

it('is let go without an error where it was deleted while a run had it, and is made again for the next run', async () => {
  const at = { git: null, env: {}, folder: await tempDir() }, { dir, close } = await hooksFolder(at);
  await chmod(dir, 0o700);
  await rm(paths.pushHooks, { recursive: true });
  await expect(close()).resolves.toBeUndefined();
  const next = await hooksFolder(at);
  expect([next.dir, (await readdir(dir)).includes('pre-push')]).toEqual([dir, true]);
  await next.close();
});

it('is refused, with the reason, where its files cannot be run once they are written', async () => {
  // What a volume that runs no programs answers.
  vi.mocked(access).mockRejectedValue(new Error('EACCES'));
  await expect(hooksFolder({ git: join(await tempDir(), 'no-git'), env: {}, folder: await tempDir() })).rejects.toThrow('cannot be read back or run there, so git would not ask at a push');
  // Nothing says that this process has runs from it.
  expect((await readdir(paths.pushHooks)).filter((name) => name.endsWith(`.${String(process.pid)}`))).toEqual([]);
});
