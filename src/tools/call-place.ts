// **Where a call of the person's own session runs**: the CLI's own working folder can move while it works, into a worktree
// of the project or a folder under it. A relative path is read from there.
import { dirname, join, resolve } from 'node:path';
import { within } from '../core/files.js';
import { pointerNow } from '../core/git-pointer.js';
import { mainCheckoutOf, repoRoot } from '../core/repo.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { gitDirsNow } from '../workers/worktree.js';

/** The main checkout that `top` was cut from, where that repository lists it as its worktree; else `top` itself. */
const mainOf = async (top: string): Promise<string> => {
  const place = onDiskSoFar(top), main = onDiskSoFar(mainCheckoutOf(top));
  if (main === place) return place;
  const [entry = ''] = await gitDirsNow(top);
  if (onDiskSoFar(dirname(entry)) !== onDiskSoFar(join(main, '.git', 'worktrees'))) return place;
  // Whole, or from the entry's own folder.
  const listed = await pointerNow(join(entry, 'gitdir'));
  return listed !== null && onDiskSoFar(dirname(resolve(entry, listed))) === place ? main : place;
};
/** The top of the checkout a folder lies in, or null where it lies in none. */
const topOf = async (folder: string): Promise<string | null> => {
  const top = await repoRoot(folder);
  return top.ok && top.value !== '' && within(onDiskSoFar(folder), onDiskSoFar(top.value)) ? top.value : null;
};
/** The checkouts two folders are in, where both are of one repo; else null. */
const sharedTops = async (cwd: string, from: string): Promise<{ readonly there: string; readonly own: string } | null> => {
  const [there, own] = await Promise.all([topOf(from), topOf(cwd)]);
  if (there === null || own === null) return null;
  return there === own || (await mainOf(there)) === (await mainOf(own)) ? { there, own } : null;
};

/** The project a call made in `from` works on, whose files `^Z` keeps: the worktree `from` is in, where it is one of the
 *  repo `cwd` is in, else `cwd`. */
export const projectAt = async (cwd: string, from: string | undefined): Promise<string> => {
  const tops = from === undefined ? null : await sharedTops(cwd, from);
  return tops === null || tops.there === tops.own ? cwd : tops.there;
};
/** Whether `from` is the chat's folder, or lies in the repo `cwd` is in or in a worktree of it. */
export const sameProject = async (cwd: string, from: string): Promise<boolean> => onDiskSoFar(from) === onDiskSoFar(cwd) || (await sharedTops(cwd, from)) !== null;
