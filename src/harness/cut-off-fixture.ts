// Test-only: a phone cut off while a push of Briefy's reads its commits for secrets.
import { onTestFinished, vi } from 'vitest';
import type { Store } from '../memory/store.js';
import * as landedSecrets from '../workers/landed-secrets.js';
import { markCutOff } from './fixture.js';

/** The phone that started `id` is cut off once a push has begun to read what it would publish, for this test. */
export const cutOffAsPushReads = (store: Pick<Store, 'nextSeq' | 'appendEvent'>, id: () => string): void => {
  const push = landedSecrets.pushChecked;
  const spy = vi.spyOn(landedSecrets, 'pushChecked').mockImplementation((git, cwd, o) => {
    markCutOff(store, id());
    return push(git, cwd, o);
  });
  onTestFinished(() => { spy.mockRestore(); });
};
