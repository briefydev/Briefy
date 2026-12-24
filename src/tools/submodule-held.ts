// **git's submodule verbs run git inside each submodule**, with the config its `.git` names. The git tool runs as the
// person, so it enters one only where that config is git's own: its `.git` a file that names a store in this repo's own
// `modules` folder, which the sandbox keeps from every line (`held-places.ts`).
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { SHUT } from '../harness/git-shut.js';
import { realOf, within } from '../harness/git-programs.js';
import { coded } from '../workers/ignored-aside.js';
import { gitIn } from '../workers/worktree.js';
import { gitPlaces } from './held-places.js';
import { reposThere } from './repos-aside.js';

const GITLINK = '160000 ';
const POINTS = 'gitdir: ';

/** Each submodule's folder, as the index has it. */
export const submoduleFolders = async (root: string): Promise<Result<readonly string[], string>> => {
  const staged = await gitIn(root, ['ls-files', '--stage', '-z'], { closed: SHUT });
  if (!staged.ok) return err(staged.error.message);
  return ok(staged.value.split('\0').flatMap((entry) => {
    const [head = '', path = ''] = entry.split('\t');
    return head.startsWith(GITLINK) && path !== '' ? [join(root, path)] : [];
  }));
};

/** Whether the `.git` at `at` is not there, or a file that names a store below `modules`. */
const storedHere = async (at: string, modules: string): Promise<boolean> => {
  const there = await tryCatch(() => lstat(at));
  if (!there.ok) return coded(there.error, 'ENOENT') || coded(there.error, 'ENOTDIR');
  const text = there.value.isFile() ? await tryCatch(() => readFile(at, 'utf8')) : null;
  if (text?.ok !== true || !text.value.startsWith(POINTS)) return false;
  const store = await realOf(resolve(await realOf(dirname(at)), text.value.slice(POINTS.length).trim()));
  return store !== modules && within(store, modules);
};

/** **Why a submodule verb may not run, or null**: a repo git would enter, a submodule's or one inside it, whose store is
 *  not this repo's own. `rest`, the verb's words: the folder a new one goes to, named or taken from its address. */
export const submodulesHeld = async (repo: string, rest: readonly string[]): Promise<string | null> => {
  const [folders, git] = await Promise.all([submoduleFolders(repo), gitPlaces(repo)]);
  if (!folders.ok || !git.ok) return 'not run: git could not list this repo’s submodules';
  const named = rest.flatMap((word) => [resolve(repo, word), join(repo, basename(word, '.git'))]).filter((path) => path !== repo && within(path, repo));
  const all = [...new Set([...folders.value, ...named])], modules = join(await realOf(git.value.common), 'modules');
  const gits = (await Promise.all(all.map(async (folder) => [join(folder, '.git'), ...(await reposThere(folder))]))).flat();
  const checked = await Promise.all(gits.map(async (at) => ((await storedHere(at, modules)) ? [] : [relative(repo, dirname(at))])));
  const [first] = checked.flat();
  return first === undefined ? null : `not run: ${first} holds a git repository whose store is not in this repo’s own .git/modules, so its settings may be a shell line’s, and git would run them as the user`;
};
