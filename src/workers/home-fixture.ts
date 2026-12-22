// Test-only: a Briefy home of one test's own.
import { afterEach, beforeEach } from 'vitest';
import { paths } from '../core/paths.js';
import { tempDir } from './fixture.js';

/** Gives each test of the calling file a new empty Briefy home. Every file of a run shares one home, so what one test
 *  keeps there, a yes to commit a file say, would otherwise reach another file's reads. */
export const ownHomeEach = (): void => {
  const original = paths.home;
  beforeEach(async () => { Object.defineProperty(paths, 'home', { value: await tempDir() }); });
  afterEach(() => { Object.defineProperty(paths, 'home', { value: original }); });
};
