// **What a folder holds that runs as the person**: the files the plan's own CLI loads each time it opens there, and what
// the person's own git runs, or reads to find it. The chat's sandbox keeps a shell line from them (`sandbox.ts`), and the
// chat's file tools ask before writing them (`own.ts heldEdit`): one list, so the tool beside the sandbox is no way past it.
import { lstat, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { within } from '../core/files.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { repoRoot } from '../core/repo.js';
import { configFiles, SHUT } from '../harness/git-shut.js';
import { CONFIG_DIR, FOLDER_SERVERS } from '../workers/own-config.js';
import { gitIn } from '../workers/worktree.js';

/** The git folder, the shared store, and the hooks folder git runs from, wherever the config points it: three paths
 *  git names from the repo's root, in one call. */
export const gitPlaces = async (root: string): Promise<Result<{ readonly gitdir: string; readonly common: string; readonly hooks: string }, string>> => {
  const said = await gitIn(root, ['rev-parse', '--absolute-git-dir', '--git-common-dir', '--git-path', 'hooks']);
  if (!said.ok) return err(said.error.message);
  const [gitdir, common, hooks] = said.value.split('\n').map((line) => resolve(root, line.trim()));
  return gitdir === undefined || common === undefined || hooks === undefined ? err(`git named no store: ${said.value}`) : ok({ gitdir, common, hooks });
};

/** Every config file the person's git reads here, and every file its includes name, there yet or not. */
const configsOf = async (root: string): Promise<Result<readonly string[], string>> => {
  const listed = await gitIn(root, ['config', '--list', '--show-origin', '-z'], { closed: SHUT });
  return listed.ok ? ok(configFiles(listed.value, root)) : err(listed.error.message);
};

/** Where git keeps submodules' stores: the shared folder's, this checkout's own, and each other linked worktree's. */
const moduleStores = async (gitdir: string, common: string): Promise<readonly string[]> => {
  const linked = await tryCatch(() => readdir(join(common, 'worktrees')));
  return [...new Set([common, gitdir, ...(linked.ok ? linked.value.map((name) => join(common, 'worktrees', name)) : [])])].map((store) => join(store, 'modules'));
};

/** A repo's stores, its hooks folders, and `held`: what its git runs or reads to find it — the hooks wherever the config
 *  points them, the config and every file it includes, each store's `commondir`, the submodules' stores, and a `.git`
 *  that is a file. */
export type GitHeld = { readonly gitdir: string; readonly common: string; readonly hooks: readonly string[]; readonly held: readonly string[] };
export const gitHeld = async (root: string): Promise<Result<GitHeld, string>> => {
  const [git, configs] = await Promise.all([gitPlaces(root), configsOf(root)]);
  if (!git.ok) return git;
  if (!configs.ok) return configs;
  const { gitdir, common, hooks } = git.value;
  const pointer = join(root, '.git'), at = await tryCatch(() => lstat(pointer));
  const file = at.ok && !at.value.isDirectory();
  const hookDirs = [...new Set([hooks, join(common, 'hooks')])];
  const own = [...configs.value, join(gitdir, 'config.worktree'), join(gitdir, 'commondir'), join(common, 'commondir'), ...(await moduleStores(gitdir, common))];
  return ok({ gitdir, common, hooks: hookDirs, held: [...hookDirs, ...own, ...(file ? [pointer] : [])] });
};

/** What the plan's own CLI runs from each folder: its settings folder whole (`FOLDER_SETTINGS` and what they point at),
 *  and the servers file (`FOLDER_SERVERS`). */
export const cliFiles = (folders: readonly string[]): readonly string[] =>
  [...new Set(folders)].flatMap((f) => [join(f, CONFIG_DIR), join(f, FOLDER_SERVERS)]);

/** The settings folder Codex reads in each folder from its project's root down to the one it opens in. */
const CODEX_DIR = '.codex';
/** `dir` and every folder above it. */
const upFrom = (dir: string): readonly string[] => (dirname(dir) === dir ? [dir] : [dir, ...upFrom(dirname(dir))]);
/** Codex's settings folders a chat in `cwd` reads, there yet or not, from `root` down where it is given: which folder is
 *  the project's root is the user's to set in Codex. None that holds `cwd` itself, as Codex's own worktrees lie in one. */
export const codexFolders = (cwd: string, root?: string): readonly string[] =>
  upFrom(cwd).filter((dir) => root === undefined || within(dir, root)).map((dir) => join(dir, CODEX_DIR)).filter((place) => !within(cwd, place));

/** **Every place in and around `cwd` that runs as the person**: the CLIs' files in the folder and its repo's root, and
 *  what the repo's git holds (`gitHeld`). An error where git could not read the repo, so nothing can be said free. */
export const heldPlaces = async (cwd: string): Promise<Result<readonly string[], string>> => {
  const top = await repoRoot(cwd);
  if (!top.ok) return top;
  if (top.value === '') return ok([...cliFiles([cwd]), ...codexFolders(cwd)]);
  const git = await gitHeld(top.value);
  return git.ok ? ok([...git.value.held, ...cliFiles([cwd, top.value]), ...codexFolders(cwd)]) : git;
};
