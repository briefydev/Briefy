// `.worktreeinclude` (rooms P1b, task row 4; the reference's B8): a fresh checkout lacks what git ignores — `.env`
// and its kind — and a room is your own CLI on your own project, so your app has to run in it. The file sits in your
// repo's root in `.gitignore`'s own syntax; what it names *and* your repo ignores is copied from your checkout into
// the room's, the one convention Claude Code, Codex and Conductor share. A file git tracks is already there, and one
// the repo does not ignore is never copied: the list can only reach the repo's own ignored files.
import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { attempt, tryCatch } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { addAtCut } from './ignored-aside.js';
import { jailWritten } from './jail-written.js';

const INCLUDE = '.worktreeinclude';

const listed = (out: string): readonly string[] => out.split('\0').filter((p) => p !== '');

/** What `repo`'s `.worktreeinclude` names that `repo` ignores; none where it keeps no such file or git could not say. */
const includedIn = async (repo: string): Promise<readonly string[]> => {
  const named = await daemonGit(repo, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE}`], { raw: true });
  if (!named.ok || named.value === '') return [];
  // `check-ignore` says nothing, and fails, where none of them is ignored.
  const ignored = await daemonGit(repo, ['check-ignore', '-z', '--stdin'], { raw: true, input: named.value });
  return ignored.ok ? listed(ignored.value) : [];
};

/** What `repo`'s `.worktreeinclude` names that `repo` ignores, copied into the checkout at `to` where it is not there
 *  already; the paths copied, `[]` where the repo keeps no such file. Cloned where the disk can, and recorded as there
 *  from the start: a copy of your own file is never set aside as the room's (`ignored-aside.ts`). */
export const copyIncluded = async (repo: string, to: string): Promise<readonly string[]> => {
  if (!existsSync(join(repo, INCLUDE))) return [];
  const copied: string[] = [];
  for (const path of await includedIn(repo)) {
    const target = join(to, path);
    if (existsSync(target)) continue;
    const made = attempt(() => {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(repo, path), target, constants.COPYFILE_FICLONE);
    });
    if (made.ok) copied.push(path);
  }
  await addAtCut(to, copied);
  return copied;
};

/** Whether the checkout's `rel` holds your own file's bytes: a plain file there, read never through a link and no
 *  further than its bound (`jail-written.ts`), and yours read only where it is as long. */
const holdsYours = async (repo: string, cwd: string, rel: string): Promise<boolean> => {
  const there = await jailWritten(dirname(join(cwd, rel)), cwd).read(basename(rel));
  const yours = there.ok ? await tryCatch(() => stat(join(repo, rel))) : null;
  if (!there.ok || yours?.ok !== true || yours.value.size !== there.value.bytes.length) return false;
  const bytes = await tryCatch(() => readFile(join(repo, rel)));
  return bytes.ok && bytes.value.equals(there.value.bytes);
};

/** **Of `paths` in the checkout at `cwd`, the copies `.worktreeinclude` made that still hold your file as `repo` keeps
 *  it**: what Briefy placed there, which the work did not make. One the work changed is not among them. */
export const includedAsYours = async (repo: string, cwd: string, paths: readonly string[]): Promise<readonly string[]> => {
  const named = new Set(await includedIn(repo));
  const held = await Promise.all(paths.filter((path) => named.has(path)).map(async (path) => ((await holdsYours(repo, cwd, path)) ? [path] : [])));
  return held.flat();
};
