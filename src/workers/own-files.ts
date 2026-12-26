// What Briefy writes into a checkout that is never the work: the compiled rules files (`rules-files.ts`) and a room's
// `.briefy-branch` (task row 123) — kept out of git by the repo's own `info/exclude`, so a worker's `git add -A` never
// commits one. The branch file is where a room's CLI reads its branch and the branch it lands on, kept current by Briefy:
// the branch is named after your first request, and you may land the work elsewhere (`/into`), long after the CLI read its
// rules; every CLI can read a file in its own folder (one of them reads none outside it).
import { readFile, appendFile, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tryCatch } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { BRANCH_FILE, RULES_FILES, writeOwnFile } from './rules-files.js';

/** **The whole checkpoint, where the next worker reads it** (owner 2026-10-27): the brief's handoff segment holds 1.5k
 *  tokens (`BRIEF.handoff`), and research task #2085's checkpoint was ~10k — each fresh worker got the to-do without
 *  the audit already done, read its way back to it, and seven of them in an hour wrote no line of the document. */
export const HANDOFF_FILE = '.briefy-handoff.md';

/** Every file of Briefy's a checkout may hold. */
export const OWN_FILES: readonly string[] = [...RULES_FILES, BRANCH_FILE, HANDOFF_FILE];

/** Where Goose finds a checkout's plugins, and what Briefy's own is called there while a tab of the user's own Goose runs
 *  (`goose-own.ts`): a name that is no other plugin's. */
export const PLUGINS = '.agents/plugins', PLUGIN = 'briefy-tab-';
export const PLUGIN_NAME = /^briefy-tab-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
export const PLUGIN_FOLDERS = [dirname(PLUGINS), PLUGINS] as const;
/** The line that has git leave it out, and whether a path of git's lies in it. */
export const PLUGIN_LINE = `${PLUGINS}/${PLUGIN}*`;
export const inPlugin = (path: string): boolean => path.startsWith(`${PLUGINS}/${PLUGIN}`);
/** The first of those folders that is a link, so that what is written or removed there would be elsewhere. */
export const pluginsLinked = async (root: string): Promise<string | undefined> => {
  for (const folder of PLUGIN_FOLDERS) {
    const at = await tryCatch(() => lstat(join(root, folder)));
    if (at.ok && at.value.isSymbolicLink()) return folder;
  }
  return undefined;
};
/** Removes what a tab that ended with its machine left of it in a checkout that goes. */
export const dropPlugins = async (root: string): Promise<void> => {
  const names = await pluginsLinked(root) === undefined ? await tryCatch(() => readdir(join(root, PLUGINS))) : undefined;
  for (const name of names?.ok === true ? names.value.filter((each) => PLUGIN_NAME.test(each)) : []) await tryCatch(() => rm(join(root, PLUGINS, name), { recursive: true, force: true }));
};

/** Files Briefy keeps out of a task's change into the repo's info/exclude, once each; that cannot reach a file the repo tracks, which git is told to
 *  leave alone instead (`rules-files.ts keepRulesOut`, row 52). Pinned like every daemon-git in a checkout (§1.51): a
 *  rewritten `.git` would resolve this to another repo's `info/exclude` and Briefy would append to *that*. `names` is
 *  another set: the project's `Exports/` (`harness/kept-saved.ts`), which saves nothing unless this says every name is
 *  excluded now, or what a CLI writes there for itself (`aider-room.ts`). */
export const excludeOwnFiles = async (worktree: string, names: readonly string[] = OWN_FILES): Promise<boolean> => {
  const where = await daemonGit(worktree, ['rev-parse', '--git-path', 'info/exclude']);
  if (!where.ok) return false;
  const file = resolve(worktree, where.value);
  const read = await tryCatch(() => readFile(file, 'utf8'));
  const current = read.ok ? read.value : '';
  const missing = names.filter((name) => !current.split('\n').includes(`/${name}`));
  if (missing.length === 0) return true;
  await mkdir(dirname(file), { recursive: true });
  return (await tryCatch(() => appendFile(file, `${current.endsWith('\n') || current === '' ? '' : '\n'}# briefy: files it keeps out of the change of a task\n${missing.map((n) => `/${n}`).join('\n')}\n`))).ok;
};

/** The branch file's words: the branch, and where it lands — none yet where the work opened with your checkout on none. */
const branchFileText = (o: { readonly branch: string; readonly landsOn: string }): string =>
  [`branch: ${o.branch}`, `lands on: ${o.landsOn === '' ? 'no branch yet — the developer picks one' : o.landsOn} (when the developer merges it)`, '', 'Kept current by Briefy. Answer from here when asked which branch you are on or where your work goes.', ''].join('\n');

/** The branch file written, kept out of git first — a checkout cut before it existed has no line for it yet. Never through
 *  a link the worker planted (`writeOwnFile`). Whether it was written. */
export const writeBranchFile = async (dir: string, o: { readonly branch: string; readonly landsOn: string }): Promise<boolean> => {
  await excludeOwnFiles(dir);
  return (await tryCatch(() => writeOwnFile(join(dir, BRANCH_FILE), branchFileText(o)))).ok;
};

/** The handoff written whole into the checkout, kept out of git first, under the commit it was proven at. That commit
 *  ('' where git cannot say), or null where it could not be written: the old file goes first, so a pointer is never
 *  to a checkpoint older than this one. Never through a link the worker planted (`writeOwnFile`). */
export const writeHandoffFile = async (dir: string, text: string): Promise<string | null> => {
  const file = join(dir, HANDOFF_FILE);
  if (!(await tryCatch(() => rm(file, { force: true }))).ok) return null;
  await excludeOwnFiles(dir);
  const head = await daemonGit(dir, ['rev-parse', '--short', 'HEAD']);
  const at = head.ok ? head.value.trim() : '';
  const body = `# Your predecessor's checkpoint, written by Briefy${at === '' ? '' : ` at commit ${at}`}\n\n${text}\n`;
  return (await tryCatch(() => writeOwnFile(file, body))).ok ? at : null;
};
