// What the daemon's start clears of an earlier life (`harness/earlier-life.ts`): the entries of one of Briefy's own folders,
// never through a link where that folder stood.
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setAsideAt, trashOf } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { notLink } from './jail-paths.js';
import { removeLeft } from './jail-written.js';
import { ASIDE } from './kept-install.js';

/** Every entry of `dir` that `spent` names, removed; the names removed. A folder that cannot be read has none. */
export const removeWhere = async (dir: string, spent: (name: string) => Promise<boolean> | boolean): Promise<readonly string[]> => {
  if (!notLink(dir)) return [];
  const names = await tryCatch(() => readdir(dir));
  const gone: string[] = [];
  for (const name of names.ok ? names.value : []) {
    if ((await spent(name)) && (await tryCatch(() => removeLeft(join(dir, name)))).ok) gone.push(name);
  }
  return gone;
};

/** What Briefy set aside and could not remove, or was stopped before it did: its trash, and what checkouts held before their
 *  installs. Only what was set aside before `since`, by its own name: this life may still put one of its own back. */
export const setAsideBefore = async (home: string, since: number): Promise<readonly string[]> => {
  const installs = join(home, 'installs'), found = await tryCatch(async () => ((await lstat(installs)).isDirectory() ? readdir(installs) : []));
  const dirs = [trashOf(home), ...(found.ok ? found.value.filter((name) => name.endsWith(ASIDE)).map((name) => join(installs, name)) : [])];
  return (await Promise.all(dirs.map((dir) => removeWhere(dir, (name) => setAsideAt(name) < since)))).flat();
};
