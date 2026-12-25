// **The copy a run outside the sandbox runs in.** The task's folder is the worker's to rewrite, and what a build tool
// loads from it in turn cannot be listed, so the command runs in a copy of the whole folder made as its card comes up,
// kept in Briefy's home where no worker reads or writes: what the person may open from the card is what runs, however
// the folder changes meanwhile. Git's own files for the folder lie in the worker's git dir, which it writes, so they are
// copied beside it, with the refs, config and hooks of the store Briefy pinned when it cut the checkout, and the copy's `.git` names that
// copy. A link in the copy, and git's own links, are the copy's ways out of it, so one leading where any worker writes
// would let what the person opened change after all; `liveIn` finds those, and the line's own paths. What the run changed
// in the copy is written back to the task's folder through the worker's own jail, so a link the worker put in its folder
// leads that write nowhere the worker could not write itself.
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, copyFile, lstat, mkdir, open, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { stderrOf } from '../core/git-output.js';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { codeOnRuntime } from '../core/runtime.js';
import { coded } from './ignored-aside.js';
import type { Jail } from './jail.js';
import { MOST, namesOf } from './jail-paths.js';
import type { Pin } from './git-pins.js';
import { commonNamed, ownCommonOf, ownLayout } from './checkout-common.js';
import { alive } from './keeper-lock.js';
import { execOff } from './spawn-off.js';

/** One place per task folder, the same on every run: a build tool's caches keyed by its folder's path (Bazel's output
 *  base, Xcode's derived data) are found again, and the copy's own name is the folder's. */
const KEY_CHARS = 16;
export const copyPlaceOf = (cwd: string): string =>
  join(paths.home, 'outside', createHash('sha256').update(cwd).digest('hex').slice(0, KEY_CHARS), basename(cwd));

/** macOS clones a whole tree in one call (clonefile(2)); `cp -c` clones file by file. Measured on this repository's
 *  checkout, 22,749 entries: 0.6 s against 26 s. A child process, so the call never holds the daemon's loop. */
const CLONE = `const { dlopen } = await import('bun:ffi');
const lib = dlopen('/usr/lib/libSystem.B.dylib', { clonefile: { args: ['ptr', 'ptr', 'u32'], returns: 'i32' } });
const [from, to] = process.argv.slice(1).map((p) => Buffer.from(p + '\\0'));
process.exit(lib.symbols.clonefile(from, to, 0) === 0 ? 0 : 1);`;
const cloned = async (from: string, to: string): Promise<boolean> => {
  const { file, args, env } = codeOnRuntime(CLONE, [from, to]);
  return process.platform === 'darwin' && (await tryCatch(() => execOff(file, args, { env }))).ok;
};

/** Where no clone can be made (another volume, a file it cannot read), a copy that keeps links as links; it says why it
 *  failed. Elsewhere than macOS a filesystem that shares blocks shares them. */
const COPY = process.platform === 'darwin' ? ['-a'] : ['-a', '--reflink=auto'];
export const copied = async (from: string, to: string): Promise<Result<void, string>> => {
  if (await cloned(from, to)) return ok(undefined);
  const cleared = await dropTree(to);
  if (!cleared.ok) return err(cleared.error.message);
  const made = await tryCatch(() => execOff('cp', [...COPY, from, to]));
  if (made.ok) return ok(undefined);
  const left = await dropTree(to);
  return err(left.ok ? stderrOf(made.error) : `${stderrOf(made.error)}\nwhat was copied, at ${to}, could not be removed: ${left.error.message}`);
};

/** Briefy's alone: its owner's to list and change. */
const OWNER_ALL = 0o700;
/** Git's own links, which it follows on any call as the kernel follows a link: a `.git` file names the git dir it
 *  stands for (`gitdir: <path>`), and a git dir's `commondir` names the store it shares. */
const GITFILE = '.git', GITDIR_LEAD = 'gitdir: ', COMMONDIR = 'commondir';
/** Where the copy's git dir is kept: beside the copy, in its place's folder. */
export const gitCopyOf = (place: string): string => `${place}.git`;

/** A folder of one run's own beside the copies, named by its task's key, this process and a random word: nothing an
 *  earlier run left behind can be in its way, and which process it belongs to can be told. The name is short, since a
 *  socket made in the temp folder has to fit the kernel's limit on a socket's path. */
const ID_BYTES = 4;
const freshBeside = (place: string): string => `${dirname(place)}.${String(process.pid)}.${randomBytes(ID_BYTES).toString('hex')}`;
/** The folders of this process's runs still under way. */
const inUse = new Set<string>();
/** The process a name `freshBeside` made belongs to; null for any other name. */
const ownerOf = (name: string): number | null => {
  const pid = Number(name.split('.')[1]);
  return Number.isInteger(pid) ? pid : null;
};
/** **What earlier runs could not remove**, tried again: a process that outlived its run may still have been writing
 *  there. A folder of a run under way, here or in another live process, is left alone. */
const sweepLeft = async (): Promise<void> => {
  const root = join(paths.home, 'outside'), names = await tryCatch(() => readdir(root));
  if (!names.ok) return;
  const left = names.value.filter((name) => {
    const owner = ownerOf(name);
    return owner !== null && !inUse.has(join(root, name)) && (owner === process.pid || !alive(owner));
  });
  await Promise.all(left.map((name) => dropTree(join(root, name))));
};

/** A run's copy, and the temp folder of its own, empty as it starts, where no worker writes. */
type Copy = { readonly place: string; readonly temp: string };

/** A fresh copy of `cwd` at its place, and of its pinned git dir beside it where it has one (`daemon-git.ts`); what a
 *  stopped daemon left there is moved out of the way first. */
export const copyOf = async (cwd: string, git: Pin | undefined): Promise<Result<Copy, string>> => {
  const place = copyPlaceOf(cwd), copy = { place, temp: freshBeside(place) };
  inUse.add(copy.temp);
  const made = await madeAt(copy, cwd, git);
  if (made.ok) return ok(copy);
  const dropped = await dropCopy(copy);
  return dropped.ok ? made : err(`${made.error}\nwhat was copied could not be removed: ${dropped.error.message}`);
};
const madeAt = async ({ place, temp }: Copy, cwd: string, git: Pin | undefined): Promise<Result<void, string>> => {
  const ready = await tryCatch(async () => {
    await unlessGone(rename(dirname(place), freshBeside(place)));
    await sweepLeft();
    await mkdir(dirname(place), { recursive: true, mode: OWNER_ALL });
    await mkdir(temp, { mode: OWNER_ALL });
  });
  if (!ready.ok) return err(ready.error.message);
  const made = await copied(cwd, place);
  if (!made.ok || git === undefined) return made;
  const pinned = await gitCopied(place, git);
  return pinned.ok ? pinned : err(`its git dir ${git.gitdir} could not be copied: ${pinned.error}`);
};

/** What `asked` answers, or null where what it asked about is not there. */
const unlessGone = async <T>(asked: Promise<T>): Promise<T | null> => {
  const answered = await tryCatch(() => asked);
  if (answered.ok) return answered.value;
  if (coded(answered.error, 'ENOENT')) return null;
  throw answered.error;
};

/** What git reads of a store besides its objects, refs before `packed-refs` as git reads them: a ref packed between two
 *  copies is in the later one. */
const STORE: readonly string[] = ['HEAD', 'config', 'hooks', 'info', 'branches', 'remotes', 'shallow', 'refs', 'logs', 'reftable', 'packed-refs'];
/** The store's list of its checkouts, each a git dir its own worker writes. */
const WORKTREES = 'worktrees';
/** `common`'s state as it is now, in place of the links to it in the copy's common folder: a change made there meanwhile
 *  is not read, and what the run changes, a ref or a setting, stays in the copy, as the objects it makes do. The run is
 *  shown no other checkout: none is its to read or prune. */
const storeCopied = async (common: string, own: string): Promise<void> => {
  for (const name of STORE) {
    const to = join(own, name);
    await rm(to, { force: true });
    const from = await unlessGone(realpath(join(common, name)));
    if (from !== null) await taken(from, to);
  }
  await rm(join(own, WORKTREES), { force: true });
  await mkdir(join(own, WORKTREES));
};

/** One entry of a store and all below it. What goes meanwhile is passed over: git removes a ref's file once it is packed,
 *  and a lock once it is done. A link to a file is taken as that file, since a relative one would lead elsewhere from
 *  the copy; one to a folder names the folder's own place, and one that leads nowhere is kept as it is. */
const taken = async (from: string, to: string): Promise<void> => {
  const found = await unlessGone(lstat(from));
  if (found === null) return;
  const at = found.isSymbolicLink() ? await unlessGone(stat(from)) : found;
  if (at?.isFile() === true) return fileTaken(from, to, at.mode);
  if (found.isSymbolicLink()) {
    const led = await unlessGone(at === null ? readlink(from) : realpath(from));
    return led === null ? undefined : symlink(led, to);
  }
  if (!found.isDirectory()) return;
  await mkdir(to);
  const names = (await unlessGone(readdir(from))) ?? [];
  await Promise.all(names.map((name) => taken(join(from, name), join(to, name))));
};
/** The mode set again: a hook git may not start is passed over. */
const fileTaken = async (from: string, to: string, mode: number): Promise<void> => {
  const made = await unlessGone(copyFile(from, to).then(() => true));
  if (made === true) await chmod(to, mode);
};

/** Git's lock on a file, which no ref's name may end in. One copied would hold that file against the run for good. */
const LOCK = '.lock';
const unlocked = async (dir: string, how: { readonly below: boolean }): Promise<void> => {
  for (const name of (await unlessGone(readdir(dir, { recursive: how.below }))) ?? []) {
    if (name.endsWith(LOCK)) await rm(join(dir, name), { force: true });
  }
};

/** `gitdir`, a checkout's or a copy's of the pinned one, given that store's state as its own: what git writes from there, a
 *  branch or a setting, stays in it. */
export const ownState = async (gitdir: string, git: Pin): Promise<void> => {
  const own = commonNamed(git) === git.gitdir ? gitdir : ownCommonOf(gitdir);
  if (own !== gitdir) {
    await ownLayout(gitdir, git.common);
    await storeCopied(git.common, own);
  }
  for (const dir of new Set([gitdir, own])) await unlocked(dir, { below: false });
  for (const name of ['refs', 'reftable']) await unlocked(join(own, name), { below: true });
};

/** The checkout's git dir copied beside the copy, laid out over the store Briefy pinned (`ownLayout`) with that store's
 *  state copied too, and the copy's `.git` naming it: what is written to either after the card reaches no git the run
 *  calls, and the worker's commits are read as they were at the card. A standalone git dir is a store itself. Each
 *  file is put in place of what the copy held there, never written through it. */
const gitCopied = async (place: string, git: Pin): Promise<Result<void, string>> => {
  const copy = gitCopyOf(place);
  const made = await copied(git.gitdir, copy);
  if (!made.ok) return made;
  const put = await tryCatch(async () => {
    await ownState(copy, git);
    await fileIn(join(place, GITFILE), `${GITDIR_LEAD}${copy}\n`);
  });
  return put.ok ? ok(undefined) : err(put.error.message);
};
const fileIn = async (file: string, text: string): Promise<void> => {
  await rm(file, { recursive: true, force: true });
  await writeFile(file, text, { flag: 'wx' });
};

/** The copy, its git dir and its archive gone, the place's whole folder, and the run's temp folder. The place is moved
 *  away first, so the next run finds it free whatever still writes there; what cannot be removed now is tried again
 *  (`sweepLeft`). */
export const dropCopy = async ({ place, temp }: Copy): Promise<Result<void, Error>> => {
  const aside = freshBeside(place);
  inUse.add(aside);
  const moved = await tryCatch(() => unlessGone(rename(dirname(place), aside)));
  const [copy, scratch] = await Promise.all([dropTree(moved.ok ? aside : dirname(place)), dropTree(temp)]);
  for (const done of [aside, temp]) inUse.delete(done);
  return copy.ok ? scratch : copy;
};

/** A tree gone, folders a run left read-only (a Go module cache, a Bazel output) included: those are opened first,
 *  as `rm` cannot empty them. */
export const dropTree = async (at: string): Promise<Result<void, Error>> => {
  const gone = await tryCatch(() => rm(at, { recursive: true, force: true }));
  if (gone.ok) return gone;
  const opened = await tryCatch(() => openedBelow(at));
  return opened.ok ? tryCatch(() => rm(at, { recursive: true, force: true })) : gone;
};

/** Every folder from `dir` down made the owner's to list and change, never through a link. */
const openedBelow = async (dir: string): Promise<void> => {
  await chmod(dir, OWNER_ALL);
  const names = await readdir(dir, { withFileTypes: true });
  await Promise.all(names.filter((d) => d.isDirectory()).map((d) => openedBelow(join(dir, d.name))));
};

/** Whether a worker can change what lies at `at`: a worker's jail writes there, and its owner is the person, whose rights
 *  every worker has (a mode bit is no pin: the owner sets it back), or the disk lets the person write it now. A device's
 *  bytes are the kernel's whoever writes them. */
type Writes = (path: string) => boolean;
const changeable = async (at: string, writes: Writes): Promise<boolean> => {
  if (!writes(at)) return false;
  const s = await lstat(at).catch(() => null);
  if (s === null || s.isCharacterDevice() || s.isBlockDevice()) return false;
  return s.uid === process.getuid?.() || access(at, constants.W_OK).then(() => true, () => false);
};

/** **Where the run finds its folder**: `at`, as the run names it, holds `copy`, as the disk has it — the same place
 *  where the run is simply started in the copy, the task's folder where a view shows the copy there (`jail-view.ts`). */
export type Shown = { readonly at: string; readonly copy: string };
/** The run's folder for the copy at `place`: the copy's own path, or `cwd` where a view shows the copy there; both as the
 *  disk has them, as the kernel and bubblewrap take them. */
export const shownOf = async (place: string, cwd: string | null): Promise<Shown> => {
  const copy = await realpath(place);
  return { copy, at: cwd === null ? copy : await realpath(cwd) };
};
/** Where a path the run names lies on the disk. */
const diskOf = (shown: Shown, path: string): string => (within(path, shown.at) ? join(shown.copy, relative(shown.at, path)) : path);

/** **Where a worker could still change what a path leads to**: `path` walked from the run's folder name by name, links
 *  followed, as the kernel walks it — the first place on the way a worker can change (a folder it can put another
 *  entry in, or the file or folder reached), or null for none. Inside the copy every entry is Briefy's. A name that
 *  cannot be looked up, in a folder no worker can change, or a link loop, ends the walk where the run would fail on
 *  it too. */
const changeableOn = async (path: string, shown: Shown, writes: Writes): Promise<string | null> => {
  const its = (at: string): Promise<boolean> => { const disk = diskOf(shown, at); return within(disk, shown.copy) ? Promise.resolve(false) : changeable(disk, writes); };
  const walk: Walk = { at: isAbsolute(path) ? sep : shown.at, todo: namesOf(path), links: 0, shown };
  for (let name = walk.todo.pop(); name !== undefined; name = walk.todo.pop()) {
    if (name === '..') { walk.at = dirname(walk.at); continue; }
    if (await its(walk.at)) return walk.at;
    if (!(await onTo(walk, name))) return null;
  }
  return (await its(walk.at)) ? walk.at : null;
};

/** A walk under way: the folder it is in, as the run names it, the names still to take, the next one last, the links
 *  followed so far, and where the run finds its folder. */
type Walk = { at: string; readonly todo: string[]; links: number; readonly shown: Shown };
/** `name` taken from where the walk is; false where the walk ends there. */
const onTo = async (walk: Walk, name: string): Promise<boolean> => {
  const next = join(walk.at, name), disk = diskOf(walk.shown, next), s = await lstat(disk).catch(() => null);
  if (s === null) return false;
  if (!s.isSymbolicLink()) { walk.at = next; return true; }
  const to = await readlink(disk).catch(() => null);
  if (to === null || (walk.links += 1) > MOST.links) return false;
  walk.todo.push(...namesOf(to));
  if (isAbsolute(to)) walk.at = sep;
  return true;
};

/** A path the run would read live: as the copy or the line names it, and the place a worker could change it at. */
export type Live = { readonly named: string; readonly at: string };
/** Something the run could follow out of the copy, and the paths it may stand for: one for a link, every tail for a
 *  word of the line. */
type Named = { readonly named: string; readonly paths: readonly string[] };
const HOME = '~/';
/** A list of paths, as PATH and its kind write one. */
const LIST = ':';
/** Every path a piece of a word may stand for: a program takes a path glued to its flag (`-f/x`, `-I/x`, `-Wl,/x`), so
 *  each tail of it is one, `~/` the home as the shell reads it. */
const tailsOf = (piece: string): readonly string[] =>
  Array.from({ length: piece.length }, (_, from) => piece.slice(from)).map((tail) => (tail.startsWith(HOME) ? join(homedir(), tail.slice(HOME.length)) : tail));
const wordsNamed = (words: readonly string[]): readonly Named[] =>
  [...new Set(words.flatMap((word) => word.split(LIST)).filter((w) => w !== ''))].map((piece) => ({ named: piece, paths: tailsOf(piece) }));

/** A tree copied in Briefy's home: where it lies, and how a path the run names reaches it — '' for the task's folder,
 *  named from the run's folder, or the tree's own place for one named by its absolute path. */
export type Tree = { readonly root: string; readonly from: string; readonly entries: ReadonlyMap<string, Entry> };
const pathIn = (tree: Tree, rel: string): string => (tree.from === '' ? rel : join(tree.from, rel));

const linksIn = (tree: Tree): readonly Named[] =>
  [...tree.entries].filter(([, e]) => e.kind === 'link').map(([rel]) => ({ named: pathIn(tree, rel), paths: [pathIn(tree, rel)] }));

/** The first line of a small file of the copy, or of a git dir no worker can change, never through a link at its own
 *  name; null where it cannot be opened, as git then reads nothing there either. */
const firstLineOf = async (file: string): Promise<string | null> => {
  const opened = await tryCatch(() => open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  if (!opened.ok) return null;
  const bytes = Buffer.alloc(MOST.chars);
  const read = await tryCatch(() => opened.value.read(bytes, 0, MOST.chars, 0)).finally(() => opened.value.close());
  if (!read.ok) throw read.error;
  return bytes.subarray(0, read.value.bytesRead).toString('utf8').split('\n')[0]?.trim() ?? null;
};
/** Where a git link in `folder` (a path the run names) leads, as git reads `text`: from that folder. */
const ledFrom = (folder: string, text: string): string => (isAbsolute(text) ? text : `${folder}${sep}${text}`);
/** The path one git link's file holds, from the folder it lies in; null for a file that is not one. */
const gitLinkOf = async (disk: string, named: string): Promise<Named | null> => {
  const name = basename(named), text = name === GITFILE || name === COMMONDIR ? await firstLineOf(disk) : null;
  if (text === null || text === '') return null;
  const to = name === COMMONDIR ? text : text.startsWith(GITDIR_LEAD) ? text.slice(GITDIR_LEAD.length).trim() : null;
  return to === null ? null : { named, paths: [ledFrom(dirname(named), to)] };
};
/** Git's links in a tree: each `.git` file and each `commondir`. */
const gitLinksIn = async (tree: Tree): Promise<readonly Named[]> => {
  const files = [...tree.entries].filter(([rel, e]) => e.kind === 'file' && [GITFILE, COMMONDIR].includes(basename(rel)));
  const found = await Promise.all(files.map(([rel]) => gitLinkOf(join(tree.root, rel), pathIn(tree, rel))));
  return found.filter((f) => f !== null);
};
/** The `commondir` of each git dir a `.git` file in the copies names outside them: git reads it there too. */
const commonsOf = async (shown: Shown, gitfiles: readonly Named[], trees: readonly Tree[]): Promise<readonly Named[]> => {
  const outside = gitfiles.filter((g) => basename(g.named) === GITFILE).flatMap((g) => g.paths).map((p) => (isAbsolute(p) ? p : `${shown.at}${sep}${p}`));
  const there = outside.filter((p) => !trees.some((t) => within(diskOf(shown, p), t.root)));
  const found = await Promise.all(there.map((p) => gitLinkOf(diskOf(shown, `${p}${sep}${COMMONDIR}`), `${p}${sep}${COMMONDIR}`)));
  return found.filter((f) => f !== null);
};

/** The first of `named` that leads where a worker can still change it. */
const liveOf = async (named: readonly Named[], shown: Shown, writes: Writes): Promise<readonly Live[]> => {
  const found = await Promise.all(named.map(async (n) => {
    const ats = await Promise.all(n.paths.map((path) => changeableOn(path, shown, writes)));
    const at = ats.find((a) => a !== null);
    return at === undefined ? null : { named: n.named, at };
  }));
  return found.filter((f) => f !== null);
};

/** What in the copies, and what the line names, leads where a worker can still change it: each link in them, each of
 *  git's own links and the store a git dir they name shares, and each path a word of the line, or a path of a list in
 *  one, may stand for. The copy is what the person is asked about; a way out of it to a place a worker writes would be
 *  read as that place is when the command runs. Git's links are followed once the rest are found pinned, since a git
 *  dir is read only where no worker can change it. */
export const liveIn = async (shown: Shown, trees: readonly Tree[], words: readonly string[], writes: Writes): Promise<readonly Live[]> => {
  const gitLinks = (await Promise.all(trees.map(gitLinksIn))).flat();
  const first = await liveOf([...trees.flatMap(linksIn), ...gitLinks, ...wordsNamed(words)], shown, writes);
  const found = first.length > 0 ? first : await liveOf(await commonsOf(shown, gitLinks, trees), shown, writes);
  return found.filter((f, n) => found.findIndex((g) => g.named === f.named) === n);
};

export type Entry = { readonly kind: 'dir' | 'file' | 'link' | 'other'; readonly stamp: string };
/** Every entry under `root` by its path from there, never through a link. Any write changes ctime, which no program sets,
 *  and a file put in another's place has another inode, so the stamp tells every change apart. */
export const entriesOf = async (root: string): Promise<ReadonlyMap<string, Entry>> => {
  const seen = new Map<string, Entry>();
  const walk = async (rel: string): Promise<void> => {
    const names = await readdir(join(root, rel));
    await Promise.all(names.map(async (name) => {
      const path = join(rel, name), s = await lstat(join(root, path), { bigint: true });
      const kind = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : 'other';
      seen.set(path, { kind, stamp: `${String(s.ino)}:${String(s.size)}:${String(s.mtimeNs)}:${String(s.ctimeNs)}:${String(s.mode)}` });
      if (kind === 'dir') await walk(path);
    }));
  };
  await walk('');
  return seen;
};

/** What a run did to its copy: the paths gone or turned into another kind, and the paths new or changed. A folder that
 *  stayed one is carried by what changed inside it. */
export type Changes = { readonly removed: readonly string[]; readonly written: readonly string[] };
export const changesOf = (before: ReadonlyMap<string, Entry>, after: ReadonlyMap<string, Entry>): Changes => ({
  removed: [...before].filter(([path, was]) => after.get(path)?.kind !== was.kind).map(([path]) => path),
  written: [...after].filter(([path, now]) => {
    const was = before.get(path);
    return was?.kind !== now.kind || (now.kind !== 'dir' && was.stamp !== now.stamp);
  }).map(([path]) => path).sort(),
});

/** NUL-ended names for `-T` and `xargs -0`. Each starts `./`, so tar never reads one as its `-C` or as an option. */
const listOf = (rels: readonly string[]): string => rels.map((rel) => `./${rel}\0`).join('');

/** The run's changes, made in the task's folder by processes inside `jail`: removals first, then what it wrote, carried
 *  as one archive built from the copy. A shell outside the jail feeds that archive to the jailed tar, since the jail
 *  hides Briefy's home. */
export const writeBack = async (place: string, cwd: string, jail: Jail, changes: Changes): Promise<Result<void, string>> => {
  if (changes.removed.length > 0) {
    const removing = jail.wrap('xargs', ['-0', 'rm', '-rf', '--']);
    const gone = await tryCatch(() => execOff(removing.file, removing.args, { cwd, input: listOf(changes.removed) }));
    if (!gone.ok) return err(stderrOf(gone.error));
  }
  if (changes.written.length === 0) return ok(undefined);
  const put = await archived(place, cwd, jail, changes.written);
  const archive = archiveOf(place), cleared = await tryCatch(() => rm(archive, { force: true }));
  if (cleared.ok) return put;
  const note = `its archive ${archive} could not be removed: ${cleared.error.message}`;
  return err(put.ok ? note : `${put.error}\n${note}`);
};

const archiveOf = (place: string): string => `${place}.tar`;
const archived = async (place: string, cwd: string, jail: Jail, written: readonly string[]): Promise<Result<void, string>> => {
  const archive = archiveOf(place);
  const made = await tryCatch(() => execOff('tar', ['-c', '-f', archive, '--no-recursion', '--null', '-T', '-'], { cwd: place, input: listOf(written) }));
  if (!made.ok) return err(stderrOf(made.error));
  const tar = jail.wrap('tar', ['-x', '-p', '-f', '-']);
  const put = await tryCatch(() => execOff('/bin/sh', ['-c', 'exec "$@" < "$0"', archive, tar.file, ...tar.args], { cwd }));
  return put.ok ? ok(undefined) : err(stderrOf(put.error));
};
