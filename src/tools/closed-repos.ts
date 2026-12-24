// **What a failed command is told where it met a repository the sandbox closes**: a submodule's store, or a `.git` below
// the root. Which paths are closed is the sandbox's own list (`sandbox.ts`), asked of each path the command's answer
// names, so every program that meets one is told the same.
import { resolve } from 'node:path';
import { realOf } from '../harness/git-programs.js';

/** What stands between the paths in a program's output. */
const BETWEEN = /[\s'"`‘’“”]+/u;

/** Whether `said` names a path one of the `closed` patterns holds, read from the folder `cwd`. */
export const namesClosed = async (said: string, cwd: string, closed: readonly string[]): Promise<boolean> => {
  const words = [...new Set(said.split(BETWEEN))].filter((word) => word.includes('.git') && !URL.canParse(word));
  if (words.length === 0) return false;
  const from = await realOf(cwd), held = closed.map((pattern) => new RegExp(pattern, 'u'));
  return words.map((word) => resolve(from, word.replace(/:$/u, ''))).some((path) => held.some((pattern) => pattern.test(path)));
};
