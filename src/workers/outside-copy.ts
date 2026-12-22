// **The copy a run outside the sandbox runs in.** The task's folder is the worker's to rewrite, and what a build tool
// loads from it in turn cannot be listed, so the command runs in a copy of the whole folder made as its card comes up,
// kept in Briefy's home where no worker reads or writes: what the person may open from the card is what runs, however
// the folder changes meanwhile. A link in the copy is the copy's own way out of it, so one leading where the worker
// writes would let what the person opened change after all; `liveIn` finds those, and the line's own paths. What the run
// changed in the copy is written back to the task's folder through the worker's own jail, so a link the worker put in
// its folder leads that write nowhere the worker could not write itself.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, readdir, readlink, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { stderrOf } from '../core/git-output.js';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { BE_BUN } from '../core/runtime.js';
import type { Jail } from './jail.js';
import { MOST, namesOf } from './jail-paths.js';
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
const cloned = async (from: string, to: string): Promise<boolean> =>
  process.platform === 'darwin' && (await tryCatch(() => execOff(process.execPath, ['-e', CLONE, from, to], { env: { ...process.env, [BE_BUN]: '1' } }))).ok;

/** Where no clone can be made (another volume, a file it cannot read), a copy that keeps links as links; it says why it
 *  failed. Elsewhere than macOS a filesystem that shares blocks shares them. */
const COPY = process.platform === 'darwin' ? ['-a'] : ['-a', '--reflink=auto'];
const copied = async (from: string, to: string): Promise<Result<void, string>> => {
  if (await cloned(from, to)) return ok(undefined);
  const cleared = await dropCopy(to);
  if (!cleared.ok) return err(cleared.error.message);
  const made = await tryCatch(() => execOff('cp', [...COPY, from, to]));
  if (made.ok) return ok(undefined);
  const left = await dropCopy(to);
  return err(left.ok ? stderrOf(made.error) : `${stderrOf(made.error)}\nwhat was copied, at ${to}, could not be removed: ${left.error.message}`);
};

/** Briefy's alone: its owner's to list and change. */
const OWNER_ALL = 0o700;
/** A fresh copy of `cwd` at its place; one a stopped daemon left there goes first. */
export const copyOf = async (cwd: string): Promise<Result<string, string>> => {
  const place = copyPlaceOf(cwd);
  const ready = await tryCatch(async () => {
    const dropped = await dropCopy(place);
    if (!dropped.ok) throw dropped.error;
    await mkdir(dirname(place), { recursive: true, mode: OWNER_ALL });
  });
  if (!ready.ok) return err(ready.error.message);
  const made = await copied(cwd, place);
  return made.ok ? ok(place) : made;
};

/** The copy gone, folders a run left read-only (a Go module cache, a Bazel output) included: those are opened first,
 *  as `rm` cannot empty them. */
export const dropCopy = async (place: string): Promise<Result<void, Error>> => {
  const gone = await tryCatch(() => rm(place, { recursive: true, force: true }));
  if (gone.ok) return gone;
  const opened = await tryCatch(() => openedBelow(place));
  return opened.ok ? tryCatch(() => rm(place, { recursive: true, force: true })) : gone;
};

/** Every folder from `dir` down made the owner's to list and change, never through a link. */
const openedBelow = async (dir: string): Promise<void> => {
  await chmod(dir, OWNER_ALL);
  const names = await readdir(dir, { withFileTypes: true });
  await Promise.all(names.filter((d) => d.isDirectory()).map((d) => openedBelow(join(dir, d.name))));
};

/** Whether the worker can change what lies at `at`: its jail writes there and the disk lets its owner. A device's bytes
 *  are the kernel's whoever writes them. */
type Writes = (path: string) => boolean;
const changeable = async (at: string, writes: Writes): Promise<boolean> => {
  if (!writes(at)) return false;
  const s = await lstat(at).catch(() => null);
  if (s?.isCharacterDevice() === true || s?.isBlockDevice() === true) return false;
  return access(at, constants.W_OK).then(() => true, () => false);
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

/** **Where the worker could still change what a path leads to**: `path` walked from the run's folder name by name, links
 *  followed, as the kernel walks it — the first place on the way the worker can change (a folder it can put another
 *  entry in, or the file or folder reached), or null for none. Inside the copy every entry is Briefy's. A name that
 *  cannot be looked up, in a folder the worker cannot change, or a link loop, ends the walk where the run would fail on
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

/** A path the run would read live: as the copy or the line names it, and the place the worker could change it at. */
export type Live = { readonly named: string; readonly at: string };
const HOME = '~/';
/** A list of paths, as PATH and its kind write one. */
const LIST = ':';
/** What in the copy, and what the line names, leads where the worker can still change it: each link in the copy, and
 *  each word of the line, and each path of a list in one, as a path from the run's folder (`~/` the home, as the shell
 *  reads it). The copy is what the person is asked about; a way out of it to a place the worker writes would be read as
 *  that place is when the command runs. */
export const liveIn = async (shown: Shown, entries: ReadonlyMap<string, Entry>, words: readonly string[], writes: Writes): Promise<readonly Live[]> => {
  const links = [...entries].filter(([, e]) => e.kind === 'link').map(([rel]) => ({ named: rel, path: rel }));
  const named = words.flatMap((word) => word.split(LIST)).filter((w) => w !== '').map((word) => ({ named: word, path: word.startsWith(HOME) ? join(homedir(), word.slice(HOME.length)) : word }));
  const found = await Promise.all([...links, ...named].map(async (n) => ({ named: n.named, at: await changeableOn(n.path, shown, writes) })));
  return found.filter((f): f is Live => f.at !== null);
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
