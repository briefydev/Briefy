// **A repo that is gone leaves no checkouts behind** (tasks 2026-09-17 row 14). The boot sweep failed the rows of a
// deleted repo and forgot it, but its worktrees stayed under `$BRIEFY_HOME/worktrees/<name>-<hash>` for good: three
// checkouts of `~/Documents/dev/ni`, deleted on 17 September, were still on disk a week later, and the row that
// filed them trusted "the next boot" to clear them. Nothing did — the reclaim walks tasks, and a gone repo's
// checkout belongs to no task anyone can reach.
//
// Which repo a checkout belongs to is written in it: its `.git` file says `gitdir: <repo>/.git/worktrees/<name>`.
// A repo root goes only when **every** checkout under it names a repo that is not on disk while its parent folder is — its branches and
// objects went with that repo, so nothing left there can be merged, resumed or read back.
//
// **And only when no row still points into it** (tasks 2026-09-25 row 7). The disk cannot tell a repo deleted from one
// renamed, moved, put in the Trash or refused a look by macOS: each is a folder gone from a parent that is there.
// Only the repo's `briefy.id` can, at the attach that finds it again — and this sweep runs at boot, before any. A
// stopped task's checkout keeps its row pointing at it and may hold the only copy of its work (`heldCheckouts`), so
// its root waits for the owner's word; the spares and the checkouts no row names are pure disk, and still go.
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { wholeWritten } from '../workers/jail-written.js';
import { heldUnder, type Held } from './repo-holdings.js';
import { sweptWhole } from '../workers/gone-whole.js';

/** How deep a checkout can sit under a repo root: a branch of `a/b/c` is three folders down. */
const DEPTH = 4;
const GITDIR = /^gitdir: (.+?)\/\.git\/worktrees\//mu;

/** The repo each checkout under `dir` names, walking branch-shaped folders until one holds a `.git` file. */
const reposUnder = async (dir: string, depth: number): Promise<readonly string[]> => {
  const git = await tryCatch(() => wholeWritten(join(dir, '.git')));
  if (git.ok) return [GITDIR.exec(String(git.value))?.[1] ?? ''];
  if (depth === 0) return [];
  const entries = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  if (!entries.ok) return [];
  const nested = await Promise.all(entries.value.filter((e) => e.isDirectory()).map((e) => reposUnder(join(dir, e.name), depth - 1)));
  return nested.flat();
};

/** Deleted, not out of reach: the repo is not on disk **but the folder it lived in is**. A repo on a drive that is
 *  not mounted has no parent either, and its checkouts may hold work nobody committed — that one is left alone. */
export const deleted = (repo: string, exists: (path: string) => boolean): boolean => repo !== '' && !exists(repo) && exists(dirname(repo));

/** Remove every repo root under `worktrees` whose checkouts all name a repo that is gone and that no row in `held`
 *  points into, what git ignores that a task made there set aside first (`sweptWhole`); the roots it removed. A
 *  checkout whose `.git` names no repo is not known to be gone, so its root stays. */
export const sweepCheckouts = async (worktrees: string, exists: (path: string) => boolean, held: readonly Held[]): Promise<readonly string[]> => {
  const roots = await tryCatch(() => readdir(worktrees, { withFileTypes: true }));
  const removed: string[] = [];
  for (const root of roots.ok ? roots.value.filter((e) => e.isDirectory()) : []) {
    const path = join(worktrees, root.name);
    const repos = await reposUnder(path, DEPTH);
    if (repos.length === 0 || !repos.every((repo) => deleted(repo, exists)) || heldUnder(held, path).length > 0) continue;
    if (await sweptWhole(path)) removed.push(root.name);
  }
  return removed;
};
