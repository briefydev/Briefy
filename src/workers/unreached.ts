// What a sandbox lacks because a folder of yours did not answer in time (`bounded-look.ts`), as a worker's rules and its
// task's start line both say it.
import { homedir } from 'node:os';
import { movedLate } from './agent-homes.js';
import { cachesLate } from './cache-logins.js';
import { installedLate, unreachedSaid } from './installed-programs.js';

const saidOf = (home: string, asked: readonly ((home: string) => string)[]): readonly string[] => asked.map((said) => said(home)).filter((said) => said !== '');
/** Each look that was late, for the task's start line. */
export const lateLooks = (home: string = homedir()): readonly string[] => saidOf(home, [installedLate, movedLate, cachesLate]);
/** The same for the worker's rules, and a look its budget ended. */
export const unreachedRules = (home: string = homedir()): readonly string[] => saidOf(home, [unreachedSaid, movedLate, cachesLate]);
