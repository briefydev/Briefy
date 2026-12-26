// A home for each test file (vitest `setupFiles`, before the file's own imports read it). Files run side by side, so in
// one home a file reads, lists or removes what another keeps there: a socket, a login folder, what was set aside.
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt } from './core/result.js';

const RADIX = 36, CHARS = 3, NAMES = RADIX ** CHARS, TRIES = 100;
/** A new folder beside the run's home, its name no longer than that one's: a socket path leaves no more room. */
const newHome = (root: string, tries = TRIES): string => {
  if (tries === 0) throw new Error(`no free name for a test file’s home in ${root}`);
  const home = join(root, `h${randomInt(NAMES).toString(RADIX).padStart(CHARS, '0')}`);
  return attempt(() => { mkdirSync(home); }).ok ? home : newHome(root, tries - 1);
};

const { BRIEFY_HOME: shared } = process.env;
if (shared === undefined) throw new Error('vitest.config.ts sets BRIEFY_HOME for every test');
process.env['BRIEFY_HOME'] = newHome(dirname(shared));
