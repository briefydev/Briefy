import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { lockAlone } from './core/flock.js';
import { makeHome, paths } from './core/paths.js';
import { connectOrStart } from './start.js';

// A daemon that lives and answers nothing owns its home all the same: the client waits on it and says so. Started
// beside it, a second daemon would run on the same store.
it('starts no daemon beside one that owns the home and does not answer, and says who holds it', async () => {
  await makeHome();
  const owner = await lockAlone(paths.lock);
  expect(owner.ok && owner.value !== null).toBe(true);
  const reached = await connectOrStart({ to: { write: () => undefined }, attempts: 2 });
  expect(reached.ok ? '' : reached.error).toContain(`holds ${paths.lock} and does not answer`);
  // Nothing was started: a daemon opens its log before anything else.
  expect(existsSync(paths.log)).toBe(false);
  if (owner.ok) await owner.value?.release();
});
