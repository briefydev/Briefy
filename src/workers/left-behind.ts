// Folders of Briefy's own put out of the way of the work, and what the daemon's start clears of the ones an earlier life
// left (`harness/earlier-life.ts`): never through a link where one of its folders stood.
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from '../core/files.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { attempt, toError, tryCatch } from '../core/result.js';
import { notLink } from './jail-paths.js';
import { removeLeft } from './jail-written.js';

const saidLeft = (path: string, e: unknown): void => { attempt(() => { log(`could not remove ${path}, which Briefy had set aside: ${toError(e).message}`); }); };
/** **A folder Briefy set aside, removed behind the work that set it aside.** Nobody waits for it, so it never rejects:
 *  one that cannot be removed stays, the daemon's log names it and the reason, and the next start clears it
 *  (`earlier-life.ts afterBoot`). */
export const removeBehind = (path: string): void => { void removeTree(path).catch((e: unknown) => { saidLeft(path, e); }); };

/** Briefy's own trash under `home`, and when something was set aside, as the end of its name says. */
const trashOf = (home: string): string => join(home, 'trash');
export const asideName = (label: string): string => `${label}-${String(Date.now())}`;
const setAsideAt = (name: string): number => Number(/-(\d+)$/u.exec(name)?.[1] ?? Number.NaN);
/** **A folder out of the way at once** — renamed into Briefy's own trash, same disk — and removed behind the work; where
 *  the rename cannot be made, as of a read-only one, removed where it stands. Whether its place is clear: it never rejects, since what waits for
 *  it is a task's start, its checks or its end, and a folder that will not go is no reason to stop one. */
export const outOfTheWay = async (dir: string, label: string): Promise<boolean> => {
  const trash = trashOf(paths.home), moved = join(trash, asideName(label));
  const aside = await tryCatch(async () => { await mkdir(trash, { recursive: true }); await rename(dir, moved); });
  if (aside.ok) removeBehind(moved);
  const gone = aside.ok ? aside : await tryCatch(() => removeLeft(dir));
  if (!gone.ok) saidLeft(dir, gone.error);
  return gone.ok;
};

/** The folder of what checkouts held before an install, by its end: one a stopped daemon left is cleared at the next start. */
export const ASIDE = '.aside';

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
