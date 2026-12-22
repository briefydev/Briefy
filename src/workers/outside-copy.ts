// **The copy a run outside the sandbox runs in.** The task's folder is the worker's to rewrite, and what a build tool
// loads from it in turn cannot be listed, so the command runs in a copy of the whole folder made as its card comes up,
// kept in Briefy's home where no worker reads or writes: what the person may open from the card is what runs, however
// the folder changes meanwhile. What the run changed in the copy is written back to the task's folder through the
// worker's own jail, so a link the worker put in its folder leads that write nowhere the worker could not write itself.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { stderrOf } from '../core/git-output.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { BE_BUN } from '../core/runtime.js';
import type { Jail } from './jail.js';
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
  const cleared = await tryCatch(() => rm(to, { recursive: true, force: true }));
  if (!cleared.ok) return err(cleared.error.message);
  const made = await tryCatch(() => execOff('cp', [...COPY, from, to]));
  return made.ok ? ok(undefined) : err(stderrOf(made.error));
};

/** A fresh copy of `cwd` at its place; one a stopped daemon left there goes first. */
export const copyOf = async (cwd: string): Promise<Result<string, string>> => {
  const place = copyPlaceOf(cwd);
  const ready = await tryCatch(async () => {
    await rm(place, { recursive: true, force: true });
    await mkdir(dirname(place), { recursive: true, mode: 0o700 });
  });
  if (!ready.ok) return err(ready.error.message);
  const made = await copied(cwd, place);
  return made.ok ? ok(place) : made;
};

export const dropCopy = async (place: string): Promise<Result<void, Error>> => tryCatch(() => rm(place, { recursive: true, force: true }));

type Entry = { readonly kind: 'dir' | 'file' | 'link' | 'other'; readonly stamp: string };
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
