// **Where any worker may write**, for a run outside every jail (`outside-copy.ts`): what a person was asked about must not
// read a place a worker can change after the yes, and that is any worker's place, not only the asking one's. Every jail
// this daemon builds records its own writable roots as it is built (`jail.ts jailRules`): a checkout, its git dir and
// its corner of the shared store, its scratch, its goal's files, its CLI home and the tool home. The chat's own jails
// record nothing (`JailSpec.chat`): they write the person's own folder and package caches, which are no worker's places.
// A root stays recorded for the daemon's life, since a jail's processes can outlive the object that built them.
// A daemon just started has built no jail for the tasks it found, so their places are known without one too: by the
// folders Briefy makes them in, and by the git dirs it pinned.
import { dirname, join } from 'node:path';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { pins } from './git-pins.js';
import { socketScratch } from './jail-backend.js';
import { real, reals } from './jail-paths.js';

const roots = new Set<string>();

/** A jail's own writable roots, as the disk has them. */
export const recordWritten = (own: readonly string[]): void => {
  for (const root of own) roots.add(root);
};

/** The git dir of each linked checkout pinned, which its worker writes. One of its own repo is that repo's `.git`, a
 *  worker's only where a jail recorded it; a closed one is no worker's. */
const pinnedGitdirs = (): readonly string[] =>
  [...pins.values()].flatMap((pin) => (pin === null || pin.closed === true || pin.gitdir === pin.common ? [] : [real(pin.gitdir)]));

/** Every root known to be a worker's: what a run's view makes read-only (`jail-view.ts`), beside `placeHomes`. */
export const writtenRoots = (): readonly string[] => [...roots, ...pinnedGitdirs()];

/** The folders Briefy makes workers' places in: every checkout, every goal's files, every CLI home and scratch. */
export const placeHomes = (): readonly string[] => [paths.worktrees, paths.goalFiles, join(paths.home, 'vendor'), join(paths.home, 'tmp'), ...[socketScratch()].filter((s) => s !== undefined)];

const rootHolds = (known: ReadonlySet<string>, at: string): boolean => known.has(at) || (dirname(at) !== at && rootHolds(known, dirname(at)));

/** Whether a jail this daemon built writes at `at`, as the disk has it: a recorded root or a place in one. */
export const anyWorkerWrites = (at: string): boolean => rootHolds(roots, at);

/** **Whether some worker writes at a place**, as the disk has it, for a run of the task in `cwd`: in a root known to be a
 *  worker's, or inside a folder workers' places are made in, but for the folders `cwd` itself lies in, which hold
 *  places and are none. */
export const workerWritesFor = (cwd: string): ((at: string) => boolean) => {
  const known = new Set(writtenRoots()), homes = reals(placeHomes()), own = real(cwd);
  const holdsOwn = (at: string): boolean => at !== own && within(own, at);
  return (at) => rootHolds(known, at) || (homes.some((home) => at !== home && within(at, home)) && !holdsOwn(at));
};
