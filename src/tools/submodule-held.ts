// **git's submodule verbs run git inside each submodule**, with that submodule's own settings. The git tool runs as the
// person, so before such a verb: each repository git would enter keeps its store in this repo's own `modules` folder,
// closed to every line (`held-places.ts`); its settings are read as this repo's own are (`git-shut.ts`), none from a
// file a line writes, and a program they name that a line could change is shut or refused.
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { configFiles, SHUT } from '../harness/git-shut.js';
import { programsOf, realOf, within, writablePlaces } from '../harness/git-programs.js';
import { coded } from '../workers/ignored-aside.js';
import { gitIn } from '../workers/worktree.js';
import { isOption, optionsFirst } from './git-options.js';
import { gitPlaces } from './held-places.js';
import { replacedSaid } from './hooks-passed.js';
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

/** git's options of `add` and `update` whose value is the next word (`git submodule -h`). */
const VALUES: readonly string[] = ['--branch', '--name', '--reference', '--depth', '--filter', '--ref-format', '--jobs'];
/** `-b` and `-j` end their word where their value is the next one. */
const takesNext = (word: string): boolean => /^-[^-bj]*[bj]$/u.test(word) || (!word.includes('=') && isOption(word, VALUES));
/** The subverb, and its words past the options and their values. */
const submoduleLine = (rest: readonly string[]): { readonly sub: string; readonly words: readonly string[] } => {
  const words: string[] = [];
  for (let left = optionsFirst(rest, takesNext).names; left.length > 0; left = optionsFirst(left.slice(1), takesNext).names) words.push(left[0] ?? '');
  const [sub = '', ...others] = words;
  return { sub, words: others };
};
/** Whether the line fetches from an address, or checks out what came. */
const submoduleReaches = (rest: readonly string[]): boolean => ['add', 'update', 'clone'].includes(submoduleLine(rest).sub);

/** The folder git makes for an address with none named: its last part, past `/` or a host's `:`, without `.git`. */
const folderOf = (address: string): string => {
  const parts = address.split(/[/:\s]/u).filter((part) => part !== '');
  const last = parts.pop() ?? '';
  return basename(last === '.git' ? parts.pop() ?? '' : last, '.git');
};
/** The folder an `add` fills, which may hold a repository already. */
const addedAt = (root: string, rest: readonly string[]): readonly string[] => {
  const { sub, words: [address, path] } = submoduleLine(rest);
  // git may take a word that looks like an option for the folder, past the address.
  return sub !== 'add' || address === undefined ? [] : [path ?? folderOf(address), ...rest.filter((word) => word.startsWith('-'))].map((folder) => resolve(root, folder));
};

/** What stands at a `.git`: nothing, a file that names a store below one of `stores` (that store), or anything else. */
const storeAt = async (at: string, stores: readonly string[]): Promise<string> => {
  const there = await tryCatch(() => lstat(at));
  if (!there.ok) return coded(there.error, 'ENOENT') || coded(there.error, 'ENOTDIR') ? 'none' : 'elsewhere';
  const text = there.value.isFile() ? await tryCatch(() => readFile(at, 'utf8')) : null;
  if (text?.ok !== true || !text.value.startsWith(POINTS)) return 'elsewhere';
  const store = await realOf(resolve(await realOf(dirname(at)), text.value.slice(POINTS.length).trim()));
  return stores.some((held) => store !== held && within(store, held)) ? store : 'elsewhere';
};
/** Every submodule's store below a `modules` folder, one inside another too. A name may hold `/`, so a folder that is
 *  no store may hold some. */
const storesBelow = async (modules: string): Promise<readonly string[]> => {
  const inside = await tryCatch(() => readdir(modules, { withFileTypes: true }));
  if (!inside.ok) return [];
  if (inside.value.some((entry) => entry.name === 'HEAD' && !entry.isDirectory())) return [modules, ...(await storesBelow(join(modules, 'modules')))];
  return (await Promise.all(inside.value.filter((entry) => entry.isDirectory()).map((entry) => storesBelow(join(modules, entry.name))))).flat();
};
/** The settings files of each store no folder uses now. */
const unusedSettings = async (stores: readonly string[], used: ReadonlyMap<string, string>): Promise<readonly string[]> => {
  const unused = (await Promise.all(stores.map(storesBelow))).flat().filter((store) => !used.has(store));
  const files = unused.flatMap((store) => [join(store, 'config'), join(store, 'config.worktree')]);
  return (await Promise.all(files.map(async (file) => ((await tryCatch(() => lstat(file))).ok ? [file] : [])))).flat();
};

/** A submodule's own command in place of git's checkout (`git help config`, submodule.<name>.update). */
const COMMAND = /^submodule\.[^\n]+\.update\n\s*!/iu;
type Around = { readonly root: string; readonly own: readonly string[]; readonly reaches: boolean };
/** Settings to read: git's in `folder`, or those of one `file` alone. `stores`: where they may lie, closed to a line. */
type Settings = { readonly folder: string; readonly stores: readonly string[]; readonly file?: string };
/** The first of `files` a line writes: in `written` or a place every line may write, and in none of `stores`. */
const openFile = async (files: readonly string[], stores: readonly string[], written: readonly string[]): Promise<string | undefined> => {
  const places = [...written, ...(await writablePlaces())];
  const real = await Promise.all(files.map(realOf));
  return files.find((_, at) => !stores.some((store) => within(real[at] ?? '', store)) && places.some((place) => within(real[at] ?? '', place)));
};
/** **What these settings run**: the options that shut each driver a line could change, or why git may not run. */
const settingsOf = async ({ folder, stores, file }: Settings, { root, own, reaches }: Around): Promise<Result<readonly string[], string>> => {
  const only = file === undefined ? [] : ['--file', file, '--includes'];
  const listed = await gitIn(folder, ['config', ...only, '--list', '--show-origin', '-z'], { closed: SHUT });
  const name = relative(root, file ?? folder) || 'this repo';
  if (!listed.ok) return err(`not run: git could not list the settings of ${name}: ${listed.error.message}`);
  const open = await openFile(configFiles(listed.value, folder), stores, [root, ...own]);
  if (open !== undefined) return err(`not run: the git settings of ${name} read ${open}, where a shell line writes`);
  if (reaches && listed.value.split('\0').some((field) => COMMAND.test(field))) return err(`not run: the git settings of ${name} run a command of their own to update a submodule: run that git yourself`);
  const { overrides, reacher } = await programsOf(folder, { tree: root, file: only });
  return reaches && reacher !== null ? err(`not run in ${name}: ${reacher}`) : ok(overrides);
};

/** Each repository git would enter from `folders`, theirs and those inside them, by its store, or why it may not enter one. */
const entered = async (root: string, folders: readonly string[], stores: readonly string[]): Promise<Result<ReadonlyMap<string, string>, string>> => {
  const gits = [...new Set((await Promise.all(folders.map(async (folder) => [join(folder, '.git'), ...(await reposThere(folder))]))).flat())];
  const found = await Promise.all(gits.map(async (at) => ({ folder: dirname(at), store: await storeAt(at, stores) })));
  const other = found.find(({ store }) => store === 'elsewhere');
  if (other !== undefined) return err(`not run: ${relative(root, other.folder)} holds a git repository whose store is not among this repo’s own submodules, so its settings may be a shell line’s, and git would run them as the user`);
  return ok(new Map(found.flatMap(({ folder, store }) => (store === 'none' ? [] : [[store, folder] as const]))));
};

/** **What a submodule verb runs with**: git's options that shut the drivers of every submodule it enters, or why it may
 *  not run. `rest`, the verb's words. */
const submodulesShut = async (repo: string, rest: readonly string[]): Promise<Result<readonly string[], string>> => {
  const [folders, git, root] = await Promise.all([submoduleFolders(repo), gitPlaces(repo), realOf(repo)]);
  if (!folders.ok || !git.ok) return err('not run: git could not list this repo’s submodules');
  const own = await Promise.all([git.value.common, git.value.gitdir].map(realOf)), stores = own.map((store) => join(store, 'modules'));
  const inside = await entered(root, [...folders.value.map((folder) => join(root, relative(repo, folder))), ...addedAt(root, rest)], stores);
  if (!inside.ok) return inside;
  const reaches = submoduleReaches(rest), options: string[] = [];
  const read: Settings[] = [{ folder: root, stores: own }, ...[...inside.value.values()].map((folder) => ({ folder, stores }))];
  // Read from their files: git does not start in a store whose folder is gone, as `git rm` leaves one.
  if (reaches) read.push(...(await unusedSettings(stores, inside.value)).map((file) => ({ folder: root, stores, file })));
  for (const settings of read) {
    const shut = await settingsOf(settings, { root, own, reaches });
    if (!shut.ok) return shut;
    options.push(...shut.value);
  }
  return ok(options);
};

/** What git runs for a line, and what its answer adds. */
export type Shut = { readonly args: readonly string[]; readonly note: string };
/** **A submodule line as the tool runs it.** Where git may not enter a submodule, one that only `reads` answers from this
 *  repo alone, with the reason. */
export const submoduleRun = async (repo: string, { args, rest, reads }: { readonly args: readonly string[]; readonly rest: readonly string[]; readonly reads: boolean }): Promise<Result<Shut, string>> => {
  const shut = await submodulesShut(repo, rest);
  if (shut.ok) return ok({ args: [...shut.value, ...args], note: reads ? '' : replacedSaid(shut.value) });
  const folders = reads ? await submoduleFolders(repo) : shut;
  if (!folders.ok || folders.value.length === 0) return shut;
  return ok({
    args: ['--literal-pathspecs', 'ls-files', '--stage', '--', ...folders.value.map((folder) => relative(repo, folder))],
    note: `\nThis is the commit this repo records for each submodule, not what is checked out in it: git did not enter them (${shut.error}).`,
  });
};
