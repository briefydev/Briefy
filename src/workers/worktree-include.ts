// `.worktreeinclude` (rooms P1b, task row 4; the reference's B8): a fresh checkout lacks what git ignores — `.env`
// and its kind — and a room is your own CLI on your own project, so your app has to run in it. The file sits in your
// repo's root in `.gitignore`'s own syntax; what it names *and* your repo ignores is copied from your checkout into
// the room's, the one convention Claude Code, Codex and Conductor share. A file git tracks is already there, and one
// the repo does not ignore is never copied: the list can only reach the repo's own ignored files.
import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { addAtCut } from './ignored-aside.js';

const INCLUDE = '.worktreeinclude';

const listed = (out: string): readonly string[] => out.split('\0').filter((p) => p !== '');

/** What `repo`'s `.worktreeinclude` names that `repo` ignores, copied into the checkout at `to` where it is not there
 *  already; the paths copied, `[]` where the repo keeps no such file. Cloned where the disk can, and recorded as there
 *  from the start: a copy of your own file is never set aside as the room's (`ignored-aside.ts`). */
export const copyIncluded = async (repo: string, to: string): Promise<readonly string[]> => {
  if (!existsSync(join(repo, INCLUDE))) return [];
  const named = await daemonGit(repo, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE}`], { raw: true });
  if (!named.ok || named.value === '') return [];
  // `check-ignore` says nothing, and fails, where none of them is ignored.
  const ignored = await daemonGit(repo, ['check-ignore', '-z', '--stdin'], { raw: true, input: named.value });
  const copied: string[] = [];
  for (const path of ignored.ok ? listed(ignored.value) : []) {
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
