// **Each checkout has a common folder of its own.** A linked checkout's gitdir names, in its `commondir`, a folder inside
// that gitdir rather than your `.git`. That folder's `objects` is the checkout's own store, which reads yours behind it
// through `info/alternates`; every other entry is a link to your `.git`, so branches, config, hooks and remotes stay
// live. A worker's git writes its objects to its own store and nowhere else, with no variable needed to say so, and
// the daemon brings them in re-hashed (`store-import.ts`).
//
// The folder and `commondir` are read-only to the worker (`gitWritableOf`): git reads refs through
// `commondir` even where `GIT_COMMON_DIR` is set, so the daemon's pin (`daemon-git.ts`) holds only while that file and
// the links it leads to are Briefy's.
import { asAnswered } from '../core/git-output.js';
import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readlink, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { log } from '../core/log.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { pinOf, type Pin } from './git-pins.js';
import { linkedOf } from './deps.js';
import { wholeWritten } from './jail-written.js';
import type { JailSpec } from './jail.js';
import { execOff } from './spawn-off.js';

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

/** A checkout's layout recorded as under way until it settles: its jail is granted no git dir before (`gitWritableOf`). */
export const markLaying = (path: string, laid: Promise<Result<void, Error>>): void => {
  const at = resolve(path);
  laying.set(at, laid);
  void laid.then(() => laying.delete(at));
};

/** Whether a checkout's gitdir is its own repo, sharing its store with no one. */
const standalone = (pin: Pin): boolean => pin.common === pin.gitdir;

/** Whether a linked checkout keeps your store as its own, never laid out as a worker's: one on a branch (`Pin.shared`),
 *  where a commit moves a branch of yours and so must land in your store; and a closed one, a gate's throwaway, whose
 *  git dir no jail writes and whose commits (a merge's trial, `merge-into.ts landHere`) must outlive it. */
const yoursAlone = (pin: Pin): boolean => pin.closed === true || pin.shared === true;

/** Whether a pinned checkout has a store of its own, which goes with its git dir. */
export const ownStoreOf = (pin: Pin): boolean => !standalone(pin) && !yoursAlone(pin);

/** The common dir a pinned checkout's `commondir` must name: its own folder; none at all for a standalone one; your
 *  `.git` for one whose store is yours. */
export const commonNamed = (pin: Pin): string => {
  if (standalone(pin)) return pin.gitdir;
  return yoursAlone(pin) ? pin.common : ownCommonOf(pin.gitdir);
};

/** A file made new, never written through: whatever stood at the path, a link included, is removed first, and `wx`
 *  refuses anything put there since. */
const freshFile = async (path: string, text: string): Promise<void> => {
  await rm(path, { force: true });
  await writeFile(path, text, { flag: 'wx' });
};

/** What stands at `path`, not followed if it is a link (`look`, unless told to); null where nothing does. */
export const standing = (path: string, look: (path: string) => Promise<Stats> = lstat): Promise<Stats | null> =>
  look(path).catch((e: unknown) => {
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

/** An empty `config.worktree` where there is none, so bubblewrap has a file to bind read-only; one that is a link is
 *  replaced. For a standalone checkout, whose gitdir is your own `.git`: its file is yours and kept. */
const ownWorktreeConfig = async (gitdir: string): Promise<void> => {
  const path = join(gitdir, 'config.worktree');
  const at = await standing(path);
  if (at?.isFile() !== true) await freshFile(path, '');
};

const gitOff = (args: readonly string[], at: Parameters<typeof execOff>[2]): ReturnType<typeof execOff> => execOff('git', args, at);

/** `git config` on one file alone, run from your common dir: no checkout's own config is read along with it. */
const configIn = async (common: string, file: string, args: readonly string[]): Promise<string> =>
  asAnswered(args, (await gitOff(['config', '--file', file, ...args], { cwd: common })).stdout);

const isTrue = async (common: string, file: string, key: string): Promise<boolean> =>
  (await configIn(common, file, ['--type=bool', '--default=false', '--get', key])) === 'true';

/** **A linked checkout's `config.worktree`, made again from yours** as `git worktree add` makes it
 *  (`copy_filtered_worktree_config`): with `extensions.worktreeConfig` on, a copy of your `config.worktree` without a
 *  true `core.bare` or any `core.worktree`; otherwise empty. Never kept as found: the daemon's git reads this file,
 *  and a checkout cut in the old layout had it writable to its worker. */
const worktreeConfig = async ({ gitdir, common }: Pin): Promise<void> => {
  const to = join(gitdir, 'config.worktree'), from = join(common, 'config.worktree');
  await rm(to, { force: true });
  const yours = (await standing(from, stat))?.isFile() === true && (await isTrue(common, join(common, 'config'), 'extensions.worktreeConfig'));
  if (!yours) {
    await writeFile(to, '', { flag: 'wx' });
    return;
  }
  await copyFile(from, to, constants.COPYFILE_EXCL);
  if (await isTrue(common, from, 'core.bare')) await configIn(common, to, ['--unset-all', 'core.bare']);
  const names = (await configIn(common, from, ['--name-only', '--list', '-z'])).split('\0');
  if (names.includes('core.worktree')) await configIn(common, to, ['--unset-all', 'core.worktree']);
};

/** The checkout's own store: its directories, and your store named behind it. */
const ownStore = async (gitdir: string, common: string): Promise<void> => {
  const objects = join(gitdir, 'objects');
  for (const dir of [objects, join(objects, 'info'), join(objects, 'pack')]) await plainDir(dir);
  await freshFile(join(objects, 'info', 'alternates'), `${join(common, 'objects')}\n`);
};

/** Where the common folder's `objects` leads: to the checkout's own store, as a worker's does, or to yours. */
const OWN_STORE = join('..', 'objects');
type Dirs = Pick<Pin, 'gitdir' | 'common'>;
const storeLink = (gitdir: string): string => join(ownCommonOf(gitdir), 'objects');
/** **Whether a checkout's git writes to your store**: that of a session with no sandbox does. Its branches are yours, so a
 *  commit it makes on one is read from your checkout at once, also while no daemon runs to take objects in. */
const writesYours = async ({ gitdir, common }: Dirs): Promise<boolean> => (await readlink(storeLink(gitdir)).catch(() => null)) === join(common, 'objects');
/** Has a checkout's git write to its own store or to yours, from one command to the next. */
export const storeTo = async ({ gitdir, common }: Dirs, to: 'own' | 'yours'): Promise<void> => {
  const link = storeLink(gitdir), leads = to === 'own' ? OWN_STORE : join(common, 'objects');
  if ((await readlink(link)) === leads) return;
  const next = `${link}.next`;
  await rm(next, { force: true });
  await symlink(leads, next);
  await rename(next, link);
};

/** **A checkout as git in the sandbox needs it**: its objects go to its own store, and HEAD is on no branch. A branch checked
 *  out is yours, which the sandbox does not write, so a commit on it would fail. HEAD stays at its commit. */
export const forSandbox = async (dirs: Dirs): Promise<void> => {
  await storeTo(dirs, 'own');
  const { gitdir } = dirs;
  if (!(await wholeWritten(join(gitdir, 'HEAD'))).toString().startsWith('ref: ')) return;
  const detached = await tryCatch(() => gitOff(['-c', 'core.hooksPath=/dev/null', 'update-ref', '--no-deref', 'HEAD', 'HEAD'], { cwd: gitdir, env: { ...process.env, GIT_DIR: gitdir } }));
  // A branch with no commit yet names nothing to stay at.
  if (!detached.ok) log(`${gitdir}: HEAD stays on its branch, where git in the sandbox cannot commit: ${detached.error.message}`);
};

/** The common folder, built new: its `objects` the checkout's own store, every other name a link into your `.git`. */
const commonFolder = async (gitdir: string, common: string): Promise<void> => {
  const own = ownCommonOf(gitdir);
  await rm(own, { recursive: true, force: true });
  await mkdir(own);
  const names = new Set([...(await readdir(common)), ...GIT_COMMON]);
  names.delete('objects');
  await Promise.all([...names].map((name) => symlink(join(common, name), join(own, name))));
  await symlink(OWN_STORE, join(own, 'objects'));
};

/** A git dir given its own store and common folder over `common`: a checkout's, or a copy's for one run outside the
 *  sandbox (`outside-copy.ts`). `commondir` is written last, so git turns to the new folder only once it is whole. */
export const ownLayout = async (gitdir: string, common: string): Promise<void> => {
  await ownStore(gitdir, common);
  await commonFolder(gitdir, common);
  await freshFile(join(gitdir, 'commondir'), `${OWN_COMMON}\n`);
};

/** **A pinned checkout laid out as a worker gets it**: at its cut, and for one cut in the old layout when it is pinned
 *  again after a restart. Run only where no worker is running in the checkout. `keeps`: git that writes to your store goes
 *  on so, for a session with no sandbox outlives the daemon. */
export const layOut = async (pin: Pin, { keeps }: { readonly keeps?: 'store' } = {}): Promise<Result<void, Error>> => {
  const laid = await tryCatch(async () => {
    if (standalone(pin)) {
      await ownWorktreeConfig(pin.gitdir);
      await mkdir(join(pin.gitdir, 'hooks'), { recursive: true });
      return;
    }
    await worktreeConfig(pin);
    if (yoursAlone(pin)) return;
    const yours = keeps === 'store' && (await writesYours(pin));
    await ownLayout(pin.gitdir, pin.common);
    if (yours) await storeTo(pin, 'yours');
  });
  return laid.ok ? ok(undefined) : err(new Error(`the checkout's git folder could not be laid out: ${laid.error.message}`));
};

/** **Your `.git`, whole, which no jail may write** but for the checkout's own gitdir inside it (`jail-guards.ts
 *  openedIn`): a worker's checkout reads it through links. Guarded as one folder and never by the names in it: a name git
 *  has not made yet, a lock included, is held with the rest, and so is every other checkout's gitdir. It is named for
 *  where your repo lies under a folder the jail writes (`/tmp`): elsewhere the default already refuses those writes.
 *  `packed-refs.lock` is in it too: a worker holding it would stall every ref deletion and `pack-refs` of yours. Each
 *  worker commit then prints git's error that it could not take that lock to drop `AUTO_MERGE`, and lands all the same;
 *  the worker is told so once (`rules-files.ts HANDS_OFF`). */
const storeGuards = (worktree: string, common: string): readonly string[] => [common, join(worktree, POINTER)];
/** The file that names a linked checkout's gitdir. git run by hand in the folder follows it, so a worker never writes it. */
const POINTER = '.git';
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
 *  are refused in a repo with `extensions.worktreeConfig` on. No lock of yours is writable either, `packed-refs.lock`
 *  among them. What it reads of your repo and never writes is named in `linked`: the git dir it shares, and the
 *  installed folders of the repo it was cut from (`deps.ts linkedOf`); the rest of the home stays closed. A gate's
 *  throwaway (`closed`) writes none of its git dir, reads the same, and has the same guards. */
export const gitWritableOf = (worktree: string): Grants => {
  const pin = pinOf(worktree);
  if (pin === undefined) return { writable: [], guarded: [] };
  if (pin.closed === true) return { writable: [], guarded: storeGuards(worktree, pin.common), linked: linkedOf(pin) };
  const { writable, guarded, linked } = grantsOf(worktree, pin);
  // The boot waits for its layouts before any jail is built (`restart.ts afterRestart`); one built meanwhile writes no
  // git, and its guards stand.
  return laying.has(resolve(worktree)) ? { writable: [], guarded, linked } : { writable, guarded, linked };
};

type Grants = Pick<JailSpec, 'writable' | 'guarded' | 'linked'>;

const grantsOf = (worktree: string, pin: Pin): Required<Grants> => {
  const { gitdir, common } = pin;
  const own = GITDIR_GUARDED.map((p) => join(gitdir, p));
  // One dir for both means no store is shared with anyone: the gitdir is the whole of it, its config and hooks kept.
  if (standalone(pin)) return { writable: [gitdir], guarded: [...own, join(gitdir, 'config'), join(gitdir, 'hooks')], linked: linkedOf({ from: pin.from }) };
  return { writable: [gitdir], guarded: [...own, ownCommonOf(gitdir), ...storeGuards(worktree, common)], linked: linkedOf(pin) };
};
