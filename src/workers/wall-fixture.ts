// A home and a worktree for the tests of what reaches a CLI outside the jail (`mention-wall.ts`): a key and a login file
// the jail keeps, a file of the worker's own and a link in its worktree to the key, and a picture in Briefy's drops.
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { jailFor, type Jail } from './jail.js';
import { plainSpec } from './jail-fixture.js';

export const KEPT_WORDS = 'kept-login-words', OWN_WORDS = 'own-code-words';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** `named`: how the home's folder name begins. */
export const wallWorld = (named = 'briefy-wall-'): { readonly home: string; readonly worktree: string; readonly drop: string; readonly jail: Jail } => {
  const home = mkdtempSync(join(tmpdir(), named)), worktree = join(home, 'wt'), drops = join(paths.home, 'drops');
  for (const dir of [join(home, '.ssh'), worktree, drops]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_test'), 'key');
  writeFileSync(join(home, '.netrc'), KEPT_WORDS);
  writeFileSync(join(worktree, 'a.ts'), OWN_WORDS);
  symlinkSync(join(home, '.ssh', 'id_test'), join(worktree, 'notes.md'));
  const drop = join(drops, `wall-${String(process.pid)}-${String(Date.now())}.png`);
  writeFileSync(drop, PIXEL);
  return { home, worktree, drop, jail: jailFor(plainSpec(home, { worktree })) };
};
