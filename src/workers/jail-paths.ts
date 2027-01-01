// The paths a jail draws its lines by, as the disk has them (split from `jail.ts` at its cap, task row 119): what is there,
// what a path really is, a writable root resolved beside itself, a link left where a root was.
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, type Stats } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { givenAt } from './place-answers.js';

/** Every folder from `home` down to `dir`, `home` first. */
export const foldersDown = (home: string, dir: string): readonly string[] =>
  relative(home, dir)
    .split(sep)
    .filter((part) => part !== '')
    .reduce<readonly string[]>((made, part) => [...made, join(made.at(-1) ?? home, part)], [home]);

/** What is at a path Briefy writes through and must go: a link, or — where its file goes — anything but a file. */
const misplaced = (kind: Stats, o: { readonly file: boolean }): boolean => kind.isSymbolicLink() || (o.file ? !kind.isFile() : !kind.isDirectory());

/** A link where Briefy writes — or, where its file goes, anything but a file — is put away: planted there, it would
 *  take what Briefy writes somewhere else. */
export const putAway = (path: string, o: { readonly file: boolean }): void => {
  const found = attempt(() => lstatSync(path));
  if (found.ok && misplaced(found.value, o)) rmSync(path, { recursive: true, force: true });
};

/** Every folder from `home` down to `dir` made a folder of its own: a link left in the place of one is put away. */
export const realFolders = (home: string, dir: string): void => {
  for (const folder of foldersDown(home, dir)) {
    putAway(folder, { file: false });
    mkdirSync(folder, { recursive: true });
  }
};

/** `putAway`, off the daemon's loop (design §4.1): the same line, each call awaited. */
export const putAwayAsync = async (path: string, o: { readonly file: boolean }): Promise<void> => {
  const found = await tryCatch(() => lstat(path));
  if (found.ok && misplaced(found.value, o)) await rm(path, { recursive: true, force: true });
};

/** `realFolders`, off the daemon's loop: each folder, from the home down, made only once the one above it is. */
export const realFoldersAsync = async (home: string, dir: string): Promise<void> => {
  for (const folder of foldersDown(home, dir)) {
    await putAwayAsync(folder, { file: false });
    await mkdir(folder, { recursive: true });
  }
};

export const existing = (dirs: readonly string[]): readonly string[] => dirs.filter((d) => existsSync(d));
/** The kernel matches the path a file really has: `/var/folders` is `/private/var/folders` to seatbelt, and a
 *  rule written for the symlink matches nothing (E55 found it: ten escapes through a tmp-rooted "outside").
 *  **Asked once, never `existsSync` and then `realpathSync`** (1.43): those are two syscalls with a gap, and one
 *  of the paths every spawn resolves is `packed-refs.lock` — a file that exists only while a git command holds
 *  it, and which `gitWritableOf` guards. A worker spawning as any git process dropped that
 *  lock saw the file, then failed to resolve it, and the ENOENT left `realpathSync` uncaught: the daemon, or the
 *  eval, died over a lock file that had done its job. A path that will not resolve is used as written — what the
 *  `existsSync` arm already meant — so what the profile says is unchanged. */
export const real = (path: string): string => {
  const resolved = attempt(() => realpathSync(path));
  return resolved.ok ? resolved.value : path;
};
export const reals = (paths: readonly string[]): readonly string[] => paths.map(real);
/** **A path the worker may write, resolved beside itself**: its parent real-pathed, its own name never (§1.51).
 *  Each root the jail grants — the checkout, its gitdir, the store's corners, the vendor home — is one the worker
 *  can delete and put a symlink in the place of, and the next spawn followed that link: `ln -s / <gitdir>` in one
 *  leg was the whole disk writable in the next. The parent is Briefy's or git's, never the worker's to replace, so
 *  resolving it is what the kernel's own spelling needs (`/var` is `/private/var`) and all it gets. */
export const realBeside = (path: string): string => join(real(dirname(path)), basename(path));
/** Not a link the worker left where a root it writes used to be: bubblewrap binds a link's target, whatever the
 *  spelling, so a root that has become one is not bound at all. */
export const notLink = (path: string): boolean => {
  const found = attempt(() => lstatSync(path));
  return !found.ok || !found.value.isSymbolicLink();
};
/** What a folder holds now, by name: nothing where it cannot be listed. */
export const namesIn = (dir: string): readonly string[] => { const listed = attempt(() => readdirSync(dir)); return listed.ok ? listed.value : []; };
export const under = (home: string, names: readonly string[]): readonly string[] => names.map((n) => join(home, n));
/** Folders each made a mount of itself on bubblewrap, parents first: a mount is never renamed or removed, and what lies
 *  in it is written as before (task rows 119 and 124). */
export const selfMounts = (dirs: readonly string[]): readonly string[] => [...dirs].sort((a, b) => a.length - b.length).flatMap((d) => ['--bind', d, d]);

/** A path as the disk has it: links followed, and every name in the case it was made in — a case-blind disk (macOS)
 *  opens `~/.SSH/id_rsa` as the key, and the kernel's rules match the disk's own names, not what a caller typed. */
const onDisk = (path: string): string => resolvedAt(path) ?? path;
/** The same, or null for one that is not there: as the place just answered off the thread, where it did
 *  (`place-answers.ts givenWhile`), since the async lookup is the same native call. */
const resolvedAt = (path: string): string | null => {
  const answer = givenAt(path);
  if (answer !== undefined) return answer;
  const resolved = attempt(() => realpathSync.native(path));
  return resolved.ok ? resolved.value : null;
};

/** A path as the disk has it, or as written where the disk has none, asked without holding up the daemon. */
export const foundOnDisk = async (path: string): Promise<string> => {
  const found = await tryCatch(() => realpath(path));
  return found.ok ? found.value : path;
};

/** `at` with the folder it lies in as the disk has it, its own name as written: a checkout's own folder is its
 *  worker's to replace with a link, and is never followed. */
export const besideItself = async (at: string): Promise<string> => join(await foundOnDisk(dirname(at)), basename(at));

/** More links than any kernel follows in one path (macOS 32, Linux 40), and more names and letters than one can hold: past any the
 *  walk ends, at once and nowhere, as the kernel's own open does. */
export const MOST = { links: 64, names: 4096, chars: 16_384 } as const;
/** Where a link points, or null where there is none. */
const linkAt = (path: string): string | null => {
  const read = attempt(() => readlinkSync(path));
  return read.ok ? read.value : null;
};
/** A path's names as a walk takes them, the next one last. */
export const namesOf = (path: string): string[] => path.split(sep).filter((name) => name !== '' && name !== '.').reverse();
/** One walk of a path that is not all there, name by name as the kernel walks it, so `..` after a link leaves the place the
 *  link led to: where it ends, and each link it went through. Null past `MOST`. */
const walked = (path: string): { readonly at: string; readonly through: readonly string[] } | null => {
  if (path.length > MOST.chars) return null;
  const { root } = parse(path), through: string[] = [];
  // The names still to walk, the next one last: a link's target goes on top of what followed it.
  const todo = namesOf(path);
  let at = root;
  for (let names = 0; todo.length > 0; names += 1) {
    const name = todo.pop() ?? '';
    if (names > MOST.names || todo.length > MOST.names || through.length > MOST.links) return null;
    if (name === '..') { at = dirname(at); continue; }
    const next = join(at, name), to = linkAt(next);
    if (to === null) { at = next; continue; }
    through.push(join(onDisk(at), name));
    todo.push(...namesOf(to));
    if (isAbsolute(to)) at = root;
  }
  return { at, through };
};
/** A place that holds no link, spelled as the disk has it as far as it exists. */
const spelled = (at: string): string => {
  const missing: string[] = [];
  let there = at, had = resolvedAt(there);
  while (had === null && dirname(there) !== there) { missing.unshift(basename(there)); there = dirname(there); had = resolvedAt(there); }
  return join(had ?? there, ...missing);
};
/** A path as the disk has it as far as it exists — a file about to be made is its folder's real path and its own name —
 *  so `/tmp/new` is `/private/tmp/new`, as the kernel will spell it once it is made. **A link to what is not there yet is
 *  its target** (2026-11-24): a write through it makes that file, wherever it lies; `through` names each such link by its
 *  own place, which a guard on the link itself still holds. A walk with no end leads to the root, no one's to write. */
export const placeOnDisk = (path: string): { readonly at: string; readonly through: readonly string[] } => {
  const whole = resolvedAt(path);
  if (whole !== null) return { at: whole, through: [] };
  const walk = walked(path);
  return walk === null ? { at: parse(path).root, through: [] } : { at: spelled(walk.at), through: walk.through };
};
export const onDiskSoFar = (path: string): string => placeOnDisk(path).at;

/** A name in another case: in capitals, or where it is in capitals already, in small letters. */
const otherCase = (name: string): string => (name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase());
/** Whether `folder` opens `name` in the other case as the same entry, or null where that cannot be asked. */
const foldsIn = async (folder: string, name: string): Promise<boolean | null> => {
  const other = otherCase(name);
  if (other === name) return null;
  const self = await tryCatch(() => lstat(join(folder, name)));
  if (!self.ok) return null;
  const twin = await tryCatch(() => lstat(join(folder, other)));
  return twin.ok && self.value.dev === twin.value.dev && self.value.ino === twin.value.ino;
};
/** **Whether the volume `dir` lies on tells names apart by case**, asked of that volume and never of the platform: a name
 *  on it, spelled in the other case, is the same entry or none. Where no name there can be asked, it is said to be
 *  case-blind, so a comparison by it holds more paths, never fewer. Off the daemon's loop (design §4.1). */
const caseBlind = async (dir: string): Promise<boolean> => {
  const volume = await tryCatch(() => lstat(dir));
  if (!volume.ok) return true;
  for (let at = dir; dirname(at) !== at; at = dirname(at)) {
    const up = await tryCatch(() => lstat(dirname(at)));
    // A name is looked up on the volume of the folder it is in: past the volume's own root, another volume answers.
    if (!up.ok || up.value.dev !== volume.value.dev) break;
    const folds = await foldsIn(dirname(at), basename(at));
    if (folds !== null) return folds;
  }
  // At the volume's root, a name it holds.
  const names = await tryCatch(() => readdir(dir));
  for (const name of names.ok ? names.value : []) {
    const folds = await foldsIn(dir, name);
    if (folds !== null) return folds;
  }
  return true;
};
/** The deepest part of `at` that is there. */
const thereSoFar = async (at: string): Promise<string> => ((await tryCatch(() => lstat(at))).ok || dirname(at) === at ? at : thereSoFar(dirname(at)));
/** **A path as its disk tells names apart** (`onDiskSoFar`): where the volume a name not made yet would be made on is
 *  case-blind, in one case and one Unicode form, since there `.MCP.json` once made is what `.mcp.json` opens. Two paths
 *  name one place where these are equal, whatever case each was typed in. */
export const matchedOnDisk = async (path: string): Promise<string> => {
  const at = onDiskSoFar(path);
  return (await caseBlind(await thereSoFar(at))) ? at.normalize('NFD').toLowerCase() : at;
};

/** The folders above `path`, outermost first, the root left out: `/a/b/c` → `/a`, `/a/b`. */
export const foldersAbove = (path: string): readonly string[] => { const up = dirname(path); return up === path || up === sep ? [] : [...foldersAbove(up), up]; };

/** A process's own files, as Linux shows them: `/proc/<pid>`, `/proc/self` and `/proc/thread-self`, and the names that
 *  lead there (`/dev/fd`, `/dev/stdin` and the like). The rest of `/proc` is the machine's, not a process's. */
const OWN_PROCESS = /^\/(?:proc\/(?:\d+|self|thread-self)|dev\/(?:fd|stdin|stdout|stderr))(?:\/|$)/u;
export const ownProcess = (path: string): boolean => OWN_PROCESS.test(resolve(path));

/** **The person's scratch past the project**: the package managers' own download caches, beside the system temp folders
 *  every jail writes (`jail.ts scratchDirs`). Written by a line the dial lets write the project, with no snapshot: what is
 *  there is a cache, rebuilt by the tool that keeps it. Only these: never a cache folder whole, a tool's installs
 *  (pipx, uv's tools and Pythons), a virtualenv home — a venv belongs in the project or in temp — a build
 *  cache, a browser's or the system's. Never a cache that holds Briefy's own home. Only those that are there: bubblewrap
 *  opens the folder above a missing one. */
const CACHES: readonly string[] = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
export const toolCaches = (home: string = homedir()): readonly string[] => {
  const briefy = real(paths.home);
  return existing(CACHES.map((c) => join(home, c))).filter((c) => !`${briefy}${sep}`.startsWith(`${real(c)}${sep}`));
};
