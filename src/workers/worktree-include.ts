// `.worktreeinclude` (rooms P1b, task row 4; the reference's B8): a fresh checkout lacks what git ignores — `.env`
// and its kind — and a room is your own CLI on your own project, so your app has to run in it. The file sits in your
// repo's root in `.gitignore`'s own syntax; what it names *and* your repo ignores is copied from your checkout into
// the room's, the one convention Claude Code, Codex and Conductor share. A file git tracks is already there, and one
// the repo does not ignore is never copied: the list can only reach the repo's own ignored files.
import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { lstat, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { nulPaths, placeInside } from '../core/files.js';
import { attempt, tryCatch } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { addAtCut } from './ignored-aside.js';
import { jailWritten } from './jail-written.js';
import { PLUGIN_LINE } from './own-files.js';
import { ownPaths } from './worktree.js';

const INCLUDE = '.worktreeinclude';

/** The first part of `path` beneath `to` that is no folder of its own: what stands in the way of a file there. */
const inTheWay = async (to: string, path: string): Promise<string> => {
  let top = '';
  for (const part of path.split('/')) {
    top = posix.join(top, part);
    const at = await tryCatch(() => lstat(join(to, top)));
    if (at.ok && !at.value.isDirectory()) return top;
  }
  return path;
};
/** Each thing in the way once, with the number of files it keeps out. */
const inTheWaySaid = (blocked: readonly { readonly path: string; readonly top: string }[]): readonly string[] =>
  [...Map.groupBy(blocked, ({ top }) => top)].map(([top, kept]) => (kept.length === 1 ? `${kept[0]?.path ?? top} (a link or a file stands on its path)` : `${top} (${String(kept.length)} files: a link or a file stands on their path)`));

/** What `repo`'s `.worktreeinclude` names that `repo` ignores; none where it keeps no such file or git could not say. */
const includedIn = async (repo: string): Promise<readonly string[]> => {
  const named = await daemonGit(repo, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE}`], { raw: true });
  if (!named.ok || named.value === '') return [];
  // `check-ignore` says nothing, and fails, where none of them is ignored.
  const ignored = await daemonGit(repo, ['check-ignore', '-z', '--stdin'], { raw: true, input: named.value });
  return ignored.ok ? nulPaths(ignored.value) : [];
};

/** What `repo`'s `.worktreeinclude` names that `repo` ignores, copied into the checkout at `to` where it is not there
 *  already: the paths copied, and each one `left` out, with why; none where the repo keeps no such file. Cloned where the disk can, and recorded as there
 *  from the start: a copy of your own file is never set aside as the room's (`ignored-aside.ts`). */
export const copyIncluded = async (repo: string, to: string): Promise<{ readonly copied: readonly string[]; readonly left: readonly string[] }> => {
  const copied: string[] = [], failed: string[] = [], blocked: { readonly path: string; readonly top: string }[] = [];
  if (!existsSync(join(repo, INCLUDE))) return { copied, left: [] };
  for (const path of await includedIn(repo)) {
    if (existsSync(join(to, path))) continue;
    const target = await placeInside(to, path);
    if (target === null) { blocked.push({ path, top: await inTheWay(to, path) }); continue; }
    const made = attempt(() => {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(repo, path), target, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    });
    if (made.ok) copied.push(path);
    else failed.push(`${path} (${made.error.message})`);
  }
  await addAtCut(to, copied);
  return { copied, left: [...inTheWaySaid(blocked), ...failed] };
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

/** What Briefy put in a checkout itself (`worktree.ts ownPaths`), and the plugin of a tab there, as patterns of git's. */
export const asideIn = async (cwd: string): Promise<readonly string[]> => [...await ownPaths(cwd), PLUGIN_LINE];
