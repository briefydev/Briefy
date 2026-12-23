// **What git ignores in a task checkout, read where a worker could write** (`ignored-aside.ts`): listed with git, walked
// with `lstat` and never through a link, no file's bytes read but the first line of a cache tag, every walk bounded.
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { nulPaths } from '../core/files.js';
import { log } from '../core/log.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { daemonGit, LISTING_BYTES, withEmptyStore, type Bounds } from './daemon-git.js';
import { INSTALLED_FROM } from './deps.js';
import { writtenText } from './jail-written.js';

/** What git ignores, a folder whose every entry it ignores named once with its `/`, an empty one not at all. It never
 *  looks inside an untracked folder that also holds a file git does not ignore, so `MATCHED` reads those. */
const FOLDED: readonly string[] = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory'];
/** Every path git ignores, inside untracked folders too, a folder a rule ignores whole named once with its `/`. Status
 *  also names untracked files, which are dropped on the process thread; it takes no lock a checkout's git could meet. */
const MATCHED: readonly string[] = ['--no-optional-locks', 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'];
const IGNORED_MARK = '!! ', UNTRACKED_MARK = '?? ';
/** What the index holds, each with its mode, of which only a repo's pointer is kept. */
const STAGED: readonly string[] = ['ls-files', '-z', '--stage'];
const POINTER = '160000 ';
/** How many files and folders a folder git ignores whole holds before it is bulk: recorded whole at the cut, and at
 *  the end not kept, and said. */
export const BULK = 1_000;
/** The spec's signature, the first bytes of every `CACHEDIR.TAG` (bford.info/cachedir). */
const CACHE_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55';
const CACHE = 'a cache by its CACHEDIR.TAG';

/** A path git ignores, from the checkout's root, `/`-joined; a folder ends in `/`. */
export const isFolder = (rel: string): boolean => rel.endsWith('/');
export const bare = (rel: string): string => (isFolder(rel) ? rel.slice(0, -1) : rel);

/** Git over one checkout, answering paths from its root as git wrote them; `committed`, the `ls-files` flags that name
 *  what the checkout's commit holds. */
export type Git = { readonly run: (args: readonly string[], bounds?: Bounds) => Promise<Result<string, Error>>; readonly committed: readonly string[] };
export const inCheckout = (path: string): Git => ({ run: (args, bounds = {}) => daemonGit(path, args, { ...bounds, raw: true }), committed: ['--cached'] });

/** **Git over a checkout whose own git is gone or refused** (`daemon-git.ts withEmptyStore`), with the `excludes` its repo
 *  had. Nothing is tracked in an empty store, so what the checkout holds that git does not ignore stands for its commit. */
export const inEmptyStore = <T>(path: string, excludes: string, use: (git: Git) => Promise<Result<T, Error>>): Promise<Result<T, Error>> =>
  withEmptyStore(path, excludes, (run) => use({ run, committed: ['--others', '--exclude-standard'] }));

/** A folder listed with each path under it too: the folder alone is enough. */
const topmost = (listed: readonly string[]): readonly string[] => {
  const folders = new Set(listed.filter(isFolder));
  const under = (rel: string): boolean => {
    for (let cut = bare(rel).lastIndexOf('/'); cut > 0; cut = rel.lastIndexOf('/', cut - 1)) if (folders.has(rel.slice(0, cut + 1))) return true;
    return false;
  };
  return [...new Set(listed)].filter((rel) => !under(rel));
};

/** The repo's own exclude list as the checkout's git reads it now; '' where there is none, or it cannot be read. */
export const excludesOf = async (path: string): Promise<string> => {
  const at = await inCheckout(path).run(['rev-parse', '--git-path', 'info/exclude']);
  return at.ok ? (writtenText(resolve(path, at.value.trimEnd())) ?? '') : '';
};

/** What a checkout holds that its removal would delete without a word: everything git ignores, each path once, a folder
 *  whose every entry git ignores named whole, and an ignored path inside a folder that also holds untracked work named
 *  itself; and `repos`, each folder with a `.git` folder of its own that git does not ignore. */
type Unsaid = { readonly ignored: readonly string[]; readonly repos: readonly string[] };

/** The folders of `at` that are repos of their own: a `.git` folder in each. A submodule's `.git` is a file, its store
 *  in the checkout's own git. */
const ownRepos = async (root: string, at: readonly string[]): Promise<readonly string[]> => {
  const held = await Promise.all(at.map(async (rel) => {
    const [folder, git] = await Promise.all([join(root, rel), join(root, rel, '.git')].map((p) => tryCatch(() => lstat(p))));
    return folder?.ok === true && folder.value.isDirectory() && git?.ok === true && git.value.isDirectory();
  }));
  return at.filter((_, n) => held[n]);
};

/** `Unsaid` of the checkout at `root`. Git names an untracked folder whole, among its untracked files, only where it is a
 *  repo of its own; one it commits is a pointer in the index, and its files are in no commit. */
export const unsaidIn = async (root: string, git: Git): Promise<Result<Unsaid, Error>> => {
  const folded = await git.run(FOLDED);
  if (!folded.ok) return folded;
  const matched = await git.run(MATCHED, { keep: String.raw`^(?:!! |\?\? [\s\S]*/$)`, maxBuffer: LISTING_BYTES });
  if (!matched.ok) return matched;
  const staged = await git.run(STAGED, { keep: `^${POINTER}`, maxBuffer: LISTING_BYTES });
  if (!staged.ok) return staged;
  const under = (mark: string): readonly string[] => nulPaths(matched.value).filter((r) => r.startsWith(mark)).map((r) => r.slice(mark.length));
  const pointed = nulPaths(staged.value).map((r) => r.slice(r.indexOf('\t') + 1));
  const repos = await ownRepos(root, [...new Set([...under(UNTRACKED_MARK).map(bare), ...pointed])]);
  return ok({ ignored: topmost([...nulPaths(folded.value), ...under(IGNORED_MARK)]), repos });
};

/** How a walk ended: every entry seen, stopped past its bound, or a folder could not be read. */
type Walk = 'whole' | 'bound' | 'unread';

/** Each file and link under `dir`, `/`-joined from the root, handed to `each`; never through a link, never past `max`
 *  entries. */
export const walked = async (root: string, dir: string, max: number, each: (rel: string) => Promise<void>): Promise<Walk> => {
  const pending = [dir];
  let seen = 0;
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const entries = await tryCatch(() => readdir(join(root, at), { withFileTypes: true }));
    if (!entries.ok) return 'unread';
    for (const e of entries.value) {
      seen += 1;
      if (seen > max) return 'bound';
      if (e.isDirectory()) pending.push(posix.join(at, e.name));
      else await each(posix.join(at, e.name));
    }
  }
  return 'whole';
};

/** Whether a path git ignores is a folder holding more than `BULK` files and folders. */
export const isBulk = async (root: string, rel: string): Promise<boolean> =>
  isFolder(rel) && (await walked(root, bare(rel), BULK, () => Promise.resolve())) === 'bound';

/** A file's or link's stamp, as git's index keeps one: any write, replacement or change of its mode changes it, and
 *  its change time is the kernel's to set. Null where it is not there. */
export const stampOf = async (file: string): Promise<string | null> => {
  const s = await tryCatch(() => lstat(file, { bigint: true }));
  return s.ok ? [s.value.ino, s.value.size, s.value.mtimeNs, s.value.ctimeNs].map(String).join(':') : null;
};

/** Whether the folder declares itself a cache: its `CACHEDIR.TAG` a plain file that begins with the spec's signature. */
const cacheTagged = async (dir: string): Promise<boolean> => {
  const tag = join(dir, 'CACHEDIR.TAG');
  const at = await tryCatch(() => lstat(tag));
  if (!at.ok || !at.value.isFile()) return false;
  const read = await tryCatch(async () => {
    const file = await open(tag, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const head = Buffer.alloc(CACHE_SIGNATURE.length);
      const { bytesRead } = await file.read(head, 0, head.length, 0);
      return head.subarray(0, bytesRead).toString('latin1');
    } finally {
      await file.close();
    }
  });
  return read.ok && read.value === CACHE_SIGNATURE;
};

/** The lockfile the checkout's commit holds beside an installed folder, that a clean install makes it again from; null
 *  where none. */
const lockBeside = async (git: Git, rel: string): Promise<string | null> => {
  const name = bare(rel);
  const locks = INSTALLED_FROM.get(posix.basename(name));
  if (locks === undefined) return null;
  const beside = locks.map((l) => posix.join(posix.dirname(name), l));
  const tracked = await git.run(['ls-files', '-z', ...git.committed, '--', ...beside.map((p) => `:(literal)${p}`)]);
  // Unread, it is taken for an install with no lockfile, and kept: the side that loses nothing.
  if (!tracked.ok) log(`the lockfiles beside ${name} could not be read, so it is kept: ${tracked.error.message}`);
  const listed = new Set(tracked.ok ? tracked.value.split('\0') : []);
  return beside.find((p) => listed.has(p)) ?? null;
};

/** Made again by the tool that made it: an install beside its tracked lockfile, or a folder tagged as a cache. Null
 *  where neither. */
export const remade = async (root: string, rel: string, git: Git): Promise<string | null> => {
  if (!isFolder(rel)) return null;
  const lock = await lockBeside(git, rel);
  if (lock !== null) return `a dependency install, made again from ${lock}`;
  return (await cacheTagged(join(root, bare(rel)))) ? CACHE : null;
};
