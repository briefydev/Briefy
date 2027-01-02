// git run by the **daemon** inside a **worker's** checkout — a directory the worker owns and may rewrite (§1.51,
// R20 pass 7). The worktree add/branch/prune the daemon runs in the *repo* are not here: that directory is
// Briefy's, and gitIn (`worktree.ts`) stays their one owner. This is the other side of the fence — the verifier's
// `status`, the give-back's `checkout`, the branch advance's `update-ref` — every command the daemon points at a
// directory the worker has had time to write. It exists so "the daemon ran git in a directory the worker owns"
// can never become "the worker chose where that git ran, or what program it ran".
//
// Two escapes it closes, both proven by mutation in `daemon-git.test.ts`:
//
//  1. **The signpost.** A linked worktree's `.git` is a *file* naming the real git dir, and that git dir's
//     `commondir` is a file naming the shared store — both under paths the worker can write. Rewrite either and a
//     plain `git -C <checkout>` follows it: to the developer's main checkout, to a decoy repo, anywhere. The
//     commondir rewrite is the worse of the two, because the store it redirects to is one whose *config* the
//     worker fully controls — which turns escape (1) into escape (2). Closed by pinning `GIT_DIR` and
//     `GIT_COMMON_DIR` (and `GIT_WORK_TREE`) to the paths Briefy recorded the one moment they were honest — right
//     after its own `git worktree add`, before any worker ran — never by reading the worker's `.git` at command
//     time. The env wins over both files, so even a rewrite racing this call is simply ignored; the on-disk
//     pointer is still *read*, but only to refuse-and-report a checkout that no longer names Briefy's git dir.
//
//  2. **A program named by config or attributes.** `.gitattributes` is the worker's to write and can name a
//     `filter`/`diff`/`merge` driver; `core.hooksPath` can aim hooks at an in-tree `.husky/_` an ignored file
//     lets the worker fill; `hook.<id>.command` config hooks run on checkout and are **not** stopped by
//     `core.hooksPath` (measured on git 2.55). The closure is deliberately **not** "enumerate every program key" —
//     git keeps adding them and a driver's name is the attacker's to choose. It is: **the daemon's git reads no
//     config the worker can write.** After the pin, the only config in reach is the shared store's (guarded
//     read-only by the jail — the developer's, trusted) and per-worktree `config.worktree` (unread unless the
//     developer themselves turned on `extensions.worktreeConfig`, which lives in that guarded store, and guarded too). WORKER_CLOSED
//     covers what the pin cannot: hook and fsmonitor programs at in-tree paths, and submodules, whose config is the worker's.
//
// **Which pin answers.** A path is the checkout that holds it: its own pin, or the nearest folder above it with one, so
// a store a worker makes in a folder of its checkout is never the one git opens. A throwaway is pinned from the repo's
// side as it is cut (`cutClosed`); a folder under Briefy's worktrees that nothing pinned is refused. Only a tree
// Briefy did not cut, the developer's own, is run as it stands. `test-policy.test.ts` counts every other way git is
// run, file by file.
import { asAnswered, BUFFER_BYTES } from '../core/git-output.js';
import { constants } from 'node:fs';
import { access, lstat, open, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { removeTree } from '../core/files.js';
import { POINTER_BYTES } from '../core/git-pointer.js';
import { log } from '../core/log.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { commonDirOf } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { writtenText } from './jail-written.js';
import { repoKey, spelledInside } from '../core/same-path.js';
import { oneAtATime } from '../core/serialize.js';
import { real, realBeside } from './jail.js';
import { besideItself, foundOnDisk } from './jail-paths.js';
import { execOff } from './spawn-off.js';
import { pinOf, pins, reached, type Pin } from './git-pins.js';
import { noteReached } from './deps.js';
import { ImportFailed, storeTakenIn } from './store-import.js';
import { commonNamed, layingOut, forSandbox, layOut, markLaying, ownStoreOf } from './checkout-common.js';
import { ownTemp } from './own-temp.js';
export { pinnedGitdir, pinnedDirs } from './git-pins.js';

/** The most of a listing of a checkout's files git writes, read on the process thread where only the records a caller
 *  keeps cross (`Io.keep`): about a hundred bytes a file, so some ten million files. */
export const LISTING_BYTES = 1_073_741_824;

/** No hook or fsmonitor program at an in-tree path. Command-line `-c` wins over every config file, `config.worktree` too. */
export const CLOSED: readonly string[] = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
/** A worker's checkout also keeps git out of its submodules, whose config the worker writes. */
const WORKER_CLOSED: readonly string[] = [...CLOSED, '-c', 'diff.ignoreSubmodules=all', '-c', 'submodule.recurse=false'];

/** Record where a checkout's git *actually* lives, read from git at creation — before the worker exists, so the
 *  `.git` file it reads is still Briefy's own. Called by `createWorktree` the moment after `git worktree add`.
 *  `common` falls back to `gitdir` for a standalone (non-linked) checkout, which shares its store with no one. */
export const pinCheckout = (path: string, gitdir: string, common: string, { from, shared }: { readonly from: string } & Pick<Pin, 'shared'>): Pin => {
  const pin = { gitdir: resolve(gitdir), common: resolve(common), from: resolve(from), ...(shared === undefined ? {} : { shared }) };
  pins.set(resolve(path), pin);
  return pin;
};

/** A checkout `git worktree move`d by Briefy (a finished task's, made a warm slot — `slots.ts slotFrom`): its git dir
 *  is the one it had, so its pin goes with it. A refused pin moves refused; a path with none moves nothing. */
export const movePin = (from: string, to: string): void => {
  const at = resolve(from);
  if (!pins.has(at)) return;
  pins.set(resolve(to), pins.get(at) ?? null);
  pins.delete(at);
};

/** **A checkout made a warm slot is a worker's** (`slots.ts slotFrom`): detached, with a store of its own, whatever it
 *  was cut as. One cut on a branch kept your store (`Pin.shared`); its pin says so no longer, so the layout the caller
 *  writes next is the one its git is held to (`checkout-common.ts commonNamed`). Undefined where it has no pin, or a
 *  refused or closed one, which no layout is written for. */
export const slotPin = (path: string): Pin | undefined => {
  const at = resolve(path);
  const pin = pins.get(at);
  if (pin === undefined || pin === null || pin.closed === true) return undefined;
  const own: Pin = { gitdir: pin.gitdir, common: pin.common, ...(pin.from === undefined ? {} : { from: pin.from }) };
  pins.set(at, own);
  return own;
};

export const SIGNPOST_MOVED = 'the checkout no longer names Briefy git dir';

/** Why a checkout a previous process made was pinned as refused. */
const UNVOUCHED = 'no git dir of its repo names this checkout back';

/** **A checkout a previous process made** — on the board after a restart, and the boot's to put back in reach
 *  (`restart.ts`). Its pin died with that process, and its `.git` has been a worker's to rewrite ever since, so
 *  it is vouched for from the **repo's** side: the common dir is read from the repo Briefy recorded, never from
 *  the checkout, and the gitdir is that common dir's own `worktrees/<name>` — the name the checkout gives is
 *  only a key — taken only where that gitdir names this checkout back. Anything else is pinned as refused, so
 *  every `daemonGit` there answers SIGNPOST_MOVED and its jail opens no git dir (`gitWritableOf`), rather than
 *  following a pointer nobody can vouch for. A checkout this process pinned itself keeps that pin.
 *  A vouched checkout's git folder is laid out again (`checkout-common.ts`), which converts one cut in the old layout;
 *  until that is done its git waits, and where it fails the pin is refused and the answer says why. */
export const pinFromRepo = (path: string, repo: string, how: Pick<Pin, 'shared'> = {}): Promise<Result<void, Error>> => {
  const at = resolve(path);
  // What the repo's installs name in its tree died with that process too: read again, off the boot's path.
  if (repo !== '' && !reached.has(resolve(repo))) void noteReached(repo);
  if (pins.has(at)) return layingOut(at) ?? Promise.resolve(ok(undefined));
  const vouch = vouched(at, repo);
  const pin = vouch === null ? null : { ...vouch, ...how };
  pins.set(at, pin);
  if (pin === null) return Promise.resolve(ok(undefined));
  const laid = layOut(pin, { keeps: 'store' }).then((r) => {
    if (!r.ok) pins.set(at, null);
    return r;
  });
  markLaying(at, laid);
  return laid;
};

/** The pin the repo vouches for, or null. The checkout is resolved beside itself (`realBeside`): its own directory is
 *  the worker's to replace with a link, and a link there must not borrow another checkout's word. */
const vouched = (at: string, repo: string): Pin | null => {
  const store = repo === '' ? null : commonDirOf(repo);
  const named = namedBy(at);
  if (store?.ok !== true || named === null) return null;
  const common = real(store.value);
  const gitdir = join(common, 'worktrees', basename(named));
  const back = readText(join(gitdir, 'gitdir'));
  return back !== null && resolve(gitdir, back) === join(realBeside(at), '.git') ? { gitdir, common, from: resolve(repo) } : null;
};

/** The gitdir a checkout's `.git` file names, or null where it names none. */
const namedBy = (path: string): string | null => {
  const dotgit = readText(join(path, '.git'));
  return dotgit?.startsWith('gitdir: ') === true ? resolve(path, dotgit.slice('gitdir: '.length)) : null;
};

/** How the on-disk signpost differs from what Briefy recorded, or null if it still matches. Read here only to
 *  *report* — never to decide where git runs; the pin does that. A worker that rewrote `.git` or `commondir` is
 *  named, not followed. `commondir` names the checkout's own common folder (`checkout-common.ts`), the one file git
 *  reads refs through whatever the pin says. Best-effort: an unreadable file reads as moved, which is the safe direction. */
const signpostMoved = (path: string, pin: Pin): string | null => {
  const named = namedBy(path);
  if (named !== pin.gitdir) return `.git names ${named ?? '(no gitdir file)'}, not ${pin.gitdir}`;
  const cd = readText(join(pin.gitdir, 'commondir'));
  const common = cd === null ? pin.gitdir : resolve(pin.gitdir, cd);
  const want = commonNamed(pin);
  if (common !== want) return `commondir names ${common}, not ${want}`;
  return null;
};

/** A pointer file a worker can write: never through a link, and no more of it than a pointer holds. */
const readText = (file: string): string | null => writtenText(file, POINTER_BYTES)?.trim() ?? null;

/** **A detached checkout of `ref` cut for code nobody has read** (a gate's throwaway, `harness/throwaway.ts`), on the
 *  caller's runner. Cut with every hook off: `git worktree add` runs post-checkout, and where `core.hooksPath` is a
 *  folder the repo tracks the hook is the branch's own, and would run as the user, unjailed. Pinned from the repo's
 *  side before anything runs in it, and `closed`: code nobody has read runs in it, so no jail is given its git dir
 *  and the daemon's git there never reads the `.git` it holds. Its store is yours, never laid out as a
 *  worker's is (`checkout-common.ts commonNamed`). */
export const cutClosed = async <E>(git: Run<E>, repo: string, dir: string, ref: string): Promise<Result<string, E>> => {
  const cut = await cutAt(git, repo, { dir, ref }, (pin) => ({ ...pin, closed: true }));
  return cut.ok ? ok(cut.value.said) : cut;
};
type Run<E> = (cwd: string, args: readonly string[]) => Promise<Result<string, E>>;
const cutAt = async <E>(git: Run<E>, repo: string, { dir, ref }: { readonly dir: string; readonly ref: string }, how: (pin: Pin) => Pin): Promise<Result<{ readonly said: string; readonly pin: Pin | null }, E>> => {
  const cut = await git(repo, [...CLOSED, 'worktree', 'add', '--detach', dir, ref]);
  if (!cut.ok) return cut;
  // Keyed as the disk spells it, which every other spelling of the path is looked up by (`heldAt`).
  const at = await besideItself(resolve(dir)), found = vouched(at, repo), pin = found === null ? null : how(found);
  pins.set(at, pin);
  return ok({ said: cut.value, pin });
};
/** **One cut for a check that runs with no sandbox** (`shared-checks.ts`), as `cutClosed` cuts, but laid out as a worker's.
 *  Its store's state is still to be made its own (`outside-copy.ts ownState`). */
export const cutOwn = async (git: Run<string>, repo: string, dir: string, ref: string): Promise<Result<Pin, string>> => {
  const cut = await cutAt(git, repo, { dir, ref }, (pin) => pin);
  if (!cut.ok) return cut;
  const { pin } = cut.value;
  if (pin === null) return err(UNVOUCHED);
  const laid = await layOut(pin);
  return laid.ok ? ok(pin) : err(laid.error.message);
};

/** **One removal at a time in a repository, however its path is spelled**: `git worktree remove` first reads the record of
 *  every checkout, and dies where another removal deletes one as it reads. Never asked for inside another's turn, nor from
 *  inside the repo's line at git, which a removal may wait for. */
export const removalTurn = <T>(repo: string, work: () => Promise<T>): Promise<T> => {
  const common = commonDirOf(repo);
  return oneAtATime(`worktree remove:${repoKey(common.ok ? common.value : repo)}`, work);
};

/** That checkout removed, and its pin with it. */
export const uncut = async <E>(git: Run<E>, repo: string, dir: string): Promise<Result<string, E>> => {
  const gone = await removalTurn(repo, () => git(repo, ['worktree', 'remove', '--force', dir]));
  pins.delete(await besideItself(resolve(dir)));
  return gone;
};

/** The pin a checkout has under either spelling of its path; undefined where it has none. */
const pinEitherWay = async (at: string): Promise<Pin | null | undefined> => {
  for (const key of [at, await besideItself(at)]) if (pins.has(key)) return pins.get(key) ?? null;
  return undefined;
};

/** What a removal drops where an import failed, said in the daemon log: removing the checkout is not held, since what
 *  its own store holds is its worker's to make unreadable. */
const sayDropped = (what: string, e: Error): void => {
  const lacked = e instanceof ImportFailed ? e.lacked : null;
  const held = lacked === null ? 'whatever its own git store held, which could not be listed' : `the ${String(lacked.length)} objects of its own git store your store lacked: ${lacked.join(' ')}`;
  log(`${what} goes with ${held} (${e.message})`);
};

/** **A checkout's own objects taken into your store before git removes it** (`removeWorktree`, and the sweeps of what a
 *  previous process left): its own store goes with its git dir, so what its worker wrote is kept where git's own
 *  recovery (`git fsck --lost-found`) finds it, as before each checkout had a store of its own. Read through its pin, or
 *  one its repo vouches for (`repo`, '' where the caller knows none). A checkout nobody vouches for has no store Briefy
 *  may read, and one whose import fails is removed all the same: either is logged with what it drops. A folder already
 *  gone with no pin leaves its git dir to the prune, which takes its store in first (`worktreesPruned`). */
export const takenInBeforeRemoval = async (path: string, repo: string): Promise<void> => {
  const at = resolve(path);
  const there = (await tryCatch(() => access(at))).ok;
  const known = await pinEitherWay(at);
  if (known === undefined && !there) return;
  const pin = known === undefined ? vouched(at, repo) : known;
  if (pin === null) {
    log(`${at} goes with whatever its own git store held: no git dir of its repo vouches for it, so nothing there is read`);
    return;
  }
  if (!ownStoreOf(pin)) return;
  const laid = await (layingOut(at) ?? ok(undefined));
  // The import's jail and folder are the checkout's while it is there, its git dir's once it is gone.
  const taken = laid.ok ? await storeTakenIn(there ? at : pin.gitdir, pin, WORKER_CLOSED) : laid;
  if (!taken.ok) sayDropped(at, taken.error);
};

/** The git dirs under your common dir's `worktrees` that hold a store of their own, as plain folders, each with its
 *  pin; none where the common dir cannot be read. */
const ownStoresIn = async (common: string): Promise<readonly Pin[]> => {
  const listed = await tryCatch(() => readdir(join(common, 'worktrees'), { withFileTypes: true }));
  if (!listed.ok) return [];
  const dirs = listed.value.filter((d) => d.isDirectory()).map((d) => join(common, 'worktrees', d.name));
  const stores = await Promise.all(dirs.map(async (gitdir) => {
    const objects = await tryCatch(() => lstat(join(gitdir, 'objects')));
    return objects.ok && objects.value.isDirectory() ? [{ gitdir, common }] : [];
  }));
  return stores.flat();
};

/** **Whether `git worktree prune` keeps a git dir**: its `gitdir` file names a `.git` that is there, as git asks
 *  (`should_prune_worktree`). The file is its worker's to write, so it is read only as itself, never through a link,
 *  and a path's worth at most; one not read so counts as pruned, and its store is taken in. */
const keptByPrune = async (gitdir: string): Promise<boolean> => {
  const named = await tryCatch(async () => {
    const file = await open(join(gitdir, 'gitdir'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const { bytesRead, buffer } = await file.read(Buffer.alloc(POINTER_BYTES), 0, POINTER_BYTES, 0);
      return buffer.subarray(0, bytesRead).toString('utf8').trim();
    } finally {
      await file.close();
    }
  });
  return named.ok && named.value !== '' && (await tryCatch(() => access(resolve(gitdir, named.value)))).ok;
};

/** **`git worktree prune`, every store it could drop taken in first.** The prune deletes the git dir of a checkout whose
 *  folder is gone, and its own store with it. The git dirs are read from your common dir, never from a checkout, and each
 *  that holds a store of its own and that the prune does not keep is taken in by the jailed import; one that fails is
 *  logged with what it drops. Run on the caller's runner, as git's other work in the repo is. */
export const worktreesPruned = async <E>(git: (cwd: string, args: readonly string[]) => Promise<Result<string, E>>, repo: string): Promise<Result<string, E>> => {
  const common = await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const stores = common.ok ? await ownStoresIn(common.value.trim()) : [];
  for (const pin of stores) {
    if (await keptByPrune(pin.gitdir)) continue;
    const taken = await storeTakenIn(pin.gitdir, pin, WORKER_CLOSED);
    if (!taken.ok) sayDropped(pin.gitdir, taken.error);
  }
  return git(repo, ['worktree', 'prune']);
};

/** A pin and the checkout it is for. */
type Held = { readonly root: string; readonly pin: Pin | null };

/** The pin `at` or a folder above it has, as that path is spelled. */
const pinAbove = (at: string): Held | undefined => {
  for (let dir = at; ; dir = dirname(dir)) {
    if (pins.has(dir)) return { root: dir, pin: pins.get(dir) ?? null };
    if (dirname(dir) === dir) return undefined;
  }
};

/** **The checkout a path is in, however it is spelled**: its own pin or that of a folder above it, as written and then
 *  as the disk spells it. A folder inside a checkout is that checkout's — git is never left to find a `.git` from a
 *  folder its worker made — and a second spelling of one is not read as a tree nobody pinned. */
const heldAt = async (at: string): Promise<Held | undefined> => pinAbove(at) ?? pinAbove(await besideItself(at));

/** Whether a path with no pin lies where only Briefy cuts checkouts, for workers: nobody vouches for one there. Asked
 *  of the path as written and beside itself, so a link left in a checkout's place is not followed out of there. */
const cutByBriefy = async (at: string): Promise<boolean> => spelledInside(at, paths.worktrees) || spelledInside(await besideItself(at), await foundOnDisk(paths.worktrees));

/** Whether the daemon's git at `path` must be `daemonGit`: a checkout Briefy cut for a worker, or a folder in one. */
export const workerTree = async (path: string): Promise<boolean> => (await heldAt(resolve(path))) !== undefined || cutByBriefy(resolve(path));

/** The daemon's one door into a tree a worker can write (R7): a task's checkout, a gate's throwaway, and any folder
 *  inside one. Its git dir is pinned to what was recorded when Briefy cut it, a moved signpost is refused and
 *  reported, and the in-tree program keys are closed. A checkout under Briefy's own worktrees with no pin — one a
 *  previous process left that the boot did not vouch for (`pinFromRepo`) — is refused: there is nothing to pin to, and
 *  its `.git` is never followed. Any other path is a tree Briefy did not cut, the developer's own, whose config is
 *  theirs: git runs there with the same program keys closed. */
export const daemonGit = async (path: string, args: readonly string[], io: Io = {}): Promise<Result<string, Error>> => {
  const at = resolve(path);
  const held = await heldAt(at);
  if (held === undefined) return (await cutByBriefy(at)) ? err(new Error(`${SIGNPOST_MOVED}: ${UNVOUCHED}`)) : runIn(['-C', at, ...WORKER_CLOSED, ...args], {}, io);
  const { root, pin } = held;
  const laid = await (layingOut(root) ?? ok(undefined));
  if (!laid.ok) return laid;
  if (pin === null) return err(new Error(`${SIGNPOST_MOVED}: ${UNVOUCHED}`));
  const moved = signpostMoved(root, pin);
  if (moved !== null) return err(new Error(`${SIGNPOST_MOVED}: ${moved}`));
  const taken = await storeTakenIn(root, pin, WORKER_CLOSED);
  if (!taken.ok) return taken;
  return runIn([...WORKER_CLOSED, ...args], { cwd: at, env: { GIT_DIR: pin.gitdir, GIT_COMMON_DIR: pin.common, GIT_WORK_TREE: root } }, io);
};

/** **Where a session's git writes its objects**, for the holder that starts it (`keeper-opening.ts`): the git dirs of its
 *  checkout, and whether what its own store holds is all in yours, so that git may leave that store. Null for a checkout
 *  with no store of its own. */
export type StoreAt = { readonly gitdir: string; readonly common: string; readonly takenIn: boolean };
export const storeAt = async (path: string): Promise<StoreAt | null> => {
  const pin = pinOf(path);
  if (pin === undefined || !ownStoreOf(pin)) return null;
  // Any read by the daemon takes the store in first.
  return { gitdir: pin.gitdir, common: pin.common, takenIn: (await daemonGit(path, ['rev-parse', '--git-dir'])).ok };
};
/** A checkout a session with no sandbox was in, as a worker has it (`checkout-common.ts forSandbox`). */
export const asWorkers = async (path: string): Promise<void> => {
  const pin = pinOf(path);
  if (pin !== undefined && ownStoreOf(pin)) await forSandbox(pin);
};

/** Git over a worker's tree with a store of Briefy's: stdout as git wrote it. */
export type StoreGit = (args: readonly string[], bounds?: Bounds) => Promise<Result<string, Error>>;

/** **A worker's tree read with an empty store of Briefy's**, for a checkout whose own git is gone or refused (its repo
 *  moved or deleted, its `.git` gone with a removal that stopped partway). `GIT_DIR` is pinned to that store, so what
 *  the tree ignores is read from its own `.gitignore` files, the user's global excludes and `excludes`, its repo's own
 *  list, and no config, hook or program of the tree's is. The store goes once `use` is done. */
export const withEmptyStore = async <T>(path: string, excludes: string, use: (run: StoreGit) => Promise<Result<T, Error>>): Promise<Result<T, Error>> => {
  const store = await tryCatch(() => ownTemp('empty-store'));
  if (!store.ok) return store;
  try {
    const made = await runIn(['init', '--bare', '-q', store.value], {}, {});
    if (!made.ok) return made;
    const listed = await tryCatch(() => writeOwnerOnly(join(store.value, 'info', 'exclude'), excludes));
    if (!listed.ok) return listed;
    return await use((args, bounds = {}) => runIn([...WORKER_CLOSED, ...args], { cwd: path, env: { GIT_DIR: store.value, GIT_WORK_TREE: path } }, { ...bounds, raw: true }));
  } finally {
    await removeTree(store.value);
  }
};

/** How one call runs, for the readers that need more than a trimmed line: `raw` hands stdout back as git wrote it
 *  (a porcelain reading without `-z`, where a leading space is data, or a file's own bytes; a `-z` reading keeps its
 *  front without it, `git-output.ts asAnswered`), `input` is written to git's
 *  stdin (a patch), `index` is an index file of the caller's own in place of the checkout's (the turn ledger's
 *  snapshots, `room-ledger.ts`: your staging is never touched), and the two bounds are the caller's own, as they
 *  were before it came through here. */
type Io = { readonly raw?: boolean; readonly input?: string; readonly index?: string; readonly maxBuffer?: number; readonly timeout?: number; /** Only stdout's NUL-separated records matching this pattern are answered (`spawn-wire.ts keep`). */ readonly keep?: string };
/** A listing's own bounds: how much git may write, and which records cross back. */
export type Bounds = Pick<Io, 'maxBuffer' | 'keep'>;

const runIn = async (args: readonly string[], where: { readonly cwd?: string; readonly env?: Record<string, string> }, io: Io): Promise<Result<string, Error>> => {
  const { input, raw, index, ...bounds } = io;
  // Started on the process thread (`spawn-off.ts`), never on the daemon's loop; it writes `input` and closes git's stdin.
  const r = await tryCatch(() => execOff('git', args, { maxBuffer: BUFFER_BYTES, ...bounds, ...(where.cwd === undefined ? {} : { cwd: where.cwd }), ...(input === undefined ? {} : { input }), env: { ...process.env, ...where.env, ...(index === undefined ? {} : { GIT_INDEX_FILE: index }) } }));
  if (!r.ok) return err(r.error);
  return ok(raw === true ? r.value.stdout : asAnswered(args, r.value.stdout));
};

/** The default branch as GitHub has it: `origin/HEAD`, else `main`. One reading for every asker, so no two name
 *  different branches main. */
export const defaultBranch = async (path: string): Promise<string> => {
  const head = await daemonGit(path, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  return head.ok && head.value !== '' ? head.value.replace(/^origin\//u, '') : 'main';
};

