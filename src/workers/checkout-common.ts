// **Each checkout has a common folder of its own.** A linked checkout's gitdir names, in its `commondir`, a folder inside
// that gitdir rather than your `.git`. That folder's `objects` is the checkout's own store, which reads yours behind it
// through `info/alternates`; every other entry is a link to your `.git`, so branches, config, hooks and remotes stay
// live. A worker's git writes its objects to its own store and nowhere else, with no variable needed to say so, and
// the daemon brings them in re-hashed (`store-import.ts`).
//
// The folder and `commondir` are read-only to the worker (`gitWritableOf`): git reads refs through
// `commondir` even where `GIT_COMMON_DIR` is set, so the daemon's pin (`daemon-git.ts`) holds only while that file and
// the links it leads to are Briefy's.
import type { Stats } from 'node:fs';
import { lstat, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { pinnedDirs, type Pin } from './git-pins.js';

/** The checkout's own common folder, inside its gitdir. */
const OWN_COMMON = 'own-common';
/** Every top-level name git resolves against the common dir (`path.c`, `common_list`), linked whether it is there yet or
 *  not: a `packed-refs` or `shallow` your git writes later must be read through the link from that moment on. */
const GIT_COMMON: readonly string[] = ['branches', 'common', 'config', 'gc.pid', 'hooks', 'info', 'logs', 'lost-found', 'packed-refs', 'refs', 'remotes', 'rr-cache', 'shallow', 'svn', 'worktrees'];

export const ownCommonOf = (gitdir: string): string => join(gitdir, OWN_COMMON);

/** Pinned checkouts whose git folder is being laid out again, each with that layout. */
const laying = new Map<string, Promise<Result<void, Error>>>();

/** The layout under way for a checkout, if one is: its git waits for it (`daemon-git.ts`). */
export const layingOut = (path: string): Promise<Result<void, Error>> | undefined => laying.get(resolve(path));

/** A checkout's layout recorded as under way until it settles: no worker is spawned in it before (`gitWritableOf`). */
export const markLaying = (path: string, laid: Promise<Result<void, Error>>): void => {
  const at = resolve(path);
  laying.set(at, laid);
  void laid.then(() => laying.delete(at));
};

/** Whether a checkout's gitdir is its own repo, sharing its store with no one. */
const standalone = (pin: Pin): boolean => pin.common === pin.gitdir;

/** The common dir a pinned checkout's `commondir` must name: its own folder, or none at all for a standalone one. */
export const commonNamed = (pin: Pin): string => (standalone(pin) ? pin.gitdir : ownCommonOf(pin.gitdir));

/** A file made new, never written through: whatever stood at the path, a link included, is removed first, and `wx`
 *  refuses anything put there since. */
const freshFile = async (path: string, text: string): Promise<void> => {
  await rm(path, { force: true });
  await writeFile(path, text, { flag: 'wx' });
};

/** What stands at `path`, not followed if it is a link; null where nothing does. */
const standing = (path: string): Promise<Stats | null> =>
  lstat(path).catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null;
    throw e;
  });

/** A directory at `path` that is one, never a link to one: anything else there is removed and a directory made. */
const plainDir = async (path: string): Promise<void> => {
  const at = await standing(path);
  if (at?.isDirectory() === true) return;
  if (at !== null) await rm(path, { force: true });
  await mkdir(path);
};

/** An empty `config.worktree` where there is none, so bubblewrap has a file to bind read-only; one that is a link is replaced. */
const worktreeConfig = async (gitdir: string): Promise<void> => {
  const path = join(gitdir, 'config.worktree');
  const at = await standing(path);
  if (at?.isFile() !== true) await freshFile(path, '');
};

/** The checkout's own store: its directories, and your store named behind it. */
const ownStore = async (gitdir: string, common: string): Promise<void> => {
  const objects = join(gitdir, 'objects');
  for (const dir of [objects, join(objects, 'info'), join(objects, 'pack')]) await plainDir(dir);
  await freshFile(join(objects, 'info', 'alternates'), `${join(common, 'objects')}\n`);
};

/** The common folder, built new: its `objects` the checkout's own store, every other name a link into your `.git`. */
const commonFolder = async (gitdir: string, common: string): Promise<void> => {
  const own = ownCommonOf(gitdir);
  await rm(own, { recursive: true, force: true });
  await mkdir(own);
  const names = new Set([...(await readdir(common)), ...GIT_COMMON]);
  names.delete('objects');
  await Promise.all([...names].map((name) => symlink(join(common, name), join(own, name))));
  await symlink(join('..', 'objects'), join(own, 'objects'));
};

/** **A pinned checkout laid out as a worker gets it**: at its cut, and for one cut in the old layout when it is pinned
 *  again after a restart. `commondir` is written last, so git turns to the new folder only once it is whole. Run only
 *  where no worker is running in the checkout. */
export const layOut = async (pin: Pin): Promise<Result<void, Error>> => {
  const laid = await tryCatch(async () => {
    await worktreeConfig(pin.gitdir);
    if (standalone(pin)) {
      await mkdir(join(pin.gitdir, 'hooks'), { recursive: true });
      return;
    }
    await ownStore(pin.gitdir, pin.common);
    await commonFolder(pin.gitdir, pin.common);
    await freshFile(join(pin.gitdir, 'commondir'), `${OWN_COMMON}\n`);
  });
  return laid.ok ? ok(undefined) : err(new Error(`the checkout's git folder could not be laid out: ${laid.error.message}`));
};

/** Your `.git`, which no jail may write: a worker's checkout reads it through links and writes
 *  none of it. `refs` and `logs` were once handed over whole, and inside the jail `git branch -f production HEAD`
 *  repointed a branch that was not even checked out, `git tag -f v1.0` moved a tag and `: > .git/logs/HEAD` erased the
 *  reflog (bugs ledger 1). Listed so they stay read-only where your repo lies under a writable root (`/tmp`): elsewhere
 *  the default already refuses them, seatbelt denying a write nothing allows and bubblewrap binding the root read-only. */
const GUARDED: readonly string[] = ['hooks', 'config', 'config.worktree', 'commondir', 'info', 'HEAD', 'index', 'description', 'packed-refs', 'shallow', 'refs', 'logs', 'objects'];
/** What a worker writes of your `.git`: the one name every `git commit` locks to drop `AUTO_MERGE`, which an `error:`
 *  line on every commit would otherwise follow. Its roll-up can never land, because `packed-refs` itself is guarded.
 *  Seatbelt grants the name alone; bubblewrap cannot bind a file not there, so on Linux the lock is refused and git
 *  says so, the commit landing all the same (`jail.ts bwrapArgs`). */
const LOCK = 'packed-refs.lock';
/** Of the checkout's own gitdir, what its git reads and Briefy's decides by: the per-worktree config, and `commondir`,
 *  through which git reads refs even where `GIT_COMMON_DIR` is set (`daemon-git.ts`). */
const GITDIR_GUARDED: readonly string[] = ['config.worktree', 'commondir'];

/** **Read from the pin, never from the checkout** (§1.51). A respawn on the same checkout — the tester handing to the
 *  builder, a rotation, a resume — rebuilt this from the `.git` the last worker could rewrite, and the path that
 *  pointer named came back as a writable root of the next jail. The pin is what Briefy recorded when it cut the
 *  checkout, or vouched for from the repo after a restart; a checkout with neither, or one still being laid out, gets
 *  no git dir at all — its worker cannot commit, which is the side to fail on.
 *
 *  A worker writes its own gitdir — its HEAD, index and reflog, and the object store its commits land in — and **no ref
 *  of yours, not even its own branch**: its HEAD is detached and the daemon moves the branch (`head.ts`). Its common
 *  folder, `commondir` and `config.worktree` stay read-only, so `git config --worktree` and `git sparse-checkout set`
 *  are refused in a repo with `extensions.worktreeConfig` on. */
export const gitWritableOf = (worktree: string): { readonly writable: readonly string[]; readonly guarded: readonly string[] } => {
  const pin = pinnedDirs(worktree);
  if (pin === undefined || laying.has(resolve(worktree))) return { writable: [], guarded: [] };
  const { gitdir, common } = pin;
  const own = GITDIR_GUARDED.map((p) => join(gitdir, p));
  // One dir for both means no store is shared with anyone: the gitdir is the whole of it, its config and hooks kept.
  if (standalone(pin)) return { writable: [gitdir], guarded: [...own, join(gitdir, 'config'), join(gitdir, 'hooks')] };
  return { writable: [gitdir, join(common, LOCK)], guarded: [...own, ownCommonOf(gitdir), ...GUARDED.map((p) => join(common, p))] };
};
