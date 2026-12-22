// **Where any worker may write**, for a run outside every jail (`outside-copy.ts`): what a person was asked about must not
// read a place a worker can change after the yes, and that is any worker's place, not only the asking one's. Every jail
// this daemon builds records its own writable roots as it is built (`jail.ts jailRules`): a checkout, its git dir and
// its corner of the shared store, its scratch, its goal's files, its CLI home and the tool home. The chat's own jails
// record nothing (`JailSpec.chat`): they write the person's own folder and package caches, which are no worker's places.
// A root stays recorded for the daemon's life, since a jail's processes can outlive the object that built them.
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { socketScratch } from './jail-backend.js';

const roots = new Set<string>();

/** A jail's own writable roots, as the disk has them. */
export const recordWritten = (own: readonly string[]): void => {
  for (const root of own) roots.add(root);
};

/** Every root recorded: what a run's view makes read-only (`jail-view.ts`). */
export const writtenRoots = (): readonly string[] => [...roots];

/** The folders Briefy makes workers' places in: every checkout, every goal's files, every CLI home and scratch. */
export const placeHomes = (): readonly string[] => [paths.worktrees, paths.goalFiles, join(paths.home, 'vendor'), join(paths.home, 'tmp'), ...[socketScratch()].filter((s) => s !== undefined)];

/** Whether some worker's jail writes at `at`, as the disk has it: a recorded root or a place in one. */
export const anyWorkerWrites = (at: string): boolean => {
  for (let p = at; ; p = dirname(p)) {
    if (roots.has(p)) return true;
    if (dirname(p) === p) return false;
  }
};
