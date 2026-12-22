// **A git repository a line made below the project's root, moved aside.** The person's git reads a repo's config and
// runs its hooks wherever they work in it, so no line of the chat's own shell keeps one below the root (`sandbox.ts`).
// Neither sandbox refuses every way one comes: bubblewrap binds only paths that are there, and seatbelt's pattern
// matches the path a write names, never what a folder renamed into the root holds. So the `.git`s below the root are
// listed as a line starts, and each one there after it that was none of them, at any path, is moved into a folder of
// Briefy's home that only its owner opens (`workers/ignored-aside.ts`), never deleted. What went, and what is still
// there with why, is said in the line's answer and on the person's own row (`chat.repos`).
import { constants, type Stats } from 'node:fs';
import { chmod, lstat, open, readdir, rename, rmdir, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { realOf } from '../harness/git-programs.js';
import { coded, moved, named, privateFolder, withWhy, type Left } from '../workers/ignored-aside.js';

/** One entry as the disk has it: which it is, whether a folder, how many names it has, and which folder held it. */
type Entry = { readonly id: string; readonly folder: boolean; readonly links: number; readonly within: string };
/** The `.git`s below a root, by their path there, and each folder that could not be read with whether it is this
 *  user's, as the walk found them; `close` puts back the modes the walk opened. */
type Listing = {
  readonly root: string;
  readonly gits: ReadonlyMap<string, Entry>;
  readonly unread: ReadonlyMap<string, boolean>;
  readonly close: () => Promise<void>;
};

/** How many folders a walk reads at once. */
const AT_ONCE = 64;
const MODE = 0o7777, OWNER_RWX = 0o700, OWNER_RX = 0o500, OWNER_WX = 0o300, OWNER_R = 0o400;
/** Linux's flag for a handle that reads nothing, which any mode lets its owner open. */
const O_PATH = 0o10_000_000;
const UNSEEN = 'Briefy could not look there before the line, so it may be the user’s';
const UNREAD = 'Briefy could not look inside it after the line, so a repository there is not checked';
const CHANGED = 'it changed while Briefy moved it';

const idOf = (s: Stats): string => `${String(s.dev)}:${String(s.ino)}`;
const entryOf = (s: Stats, within: string): Entry => ({ id: idOf(s), folder: s.isDirectory(), links: s.nlink, within });
const ownedHere = (s: Stats): boolean => s.uid === process.getuid?.();
/** A disk that folds case opens `.GIT` as `.git`, so git finds a repo there too. */
const isGit = (name: string): boolean => name.toLowerCase() === '.git';
const below = (rel: string, folder: string): boolean => folder === '' || rel === folder || rel.startsWith(`${folder}/`);
const upOf = (rel: string): string => (rel.includes('/') ? dirname(rel) : '');

/** **One entry held by a handle**, its mode read and set on the entry itself, so no link swapped in on its way after
 *  it was checked turns the change elsewhere. */
type Held = { readonly stats: Stats; readonly set: (mode: number) => Promise<Result<unknown, Error>>; readonly close: () => Promise<void> };
/** `at` held where it is the entry `id` names: opened without following a link at its end, then checked. One its owner
 *  cannot read is held on Linux by a handle that reads nothing, set through that handle's own name; elsewhere no
 *  handle reaches it, and it is not held. */
const held = async (at: string, id: string): Promise<Held | null> => {
  const reading = await tryCatch(() => open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  const opened: Result<FileHandle, Error> | null = reading.ok ? reading
    : process.platform === 'linux' && coded(reading.error, 'EACCES') ? await tryCatch(() => open(at, O_PATH | constants.O_NOFOLLOW)) : null;
  if (opened?.ok !== true) return null;
  const handle = opened.value, close = async (): Promise<void> => { await tryCatch(() => handle.close()); };
  const s = await tryCatch(() => handle.stat());
  if (!s.ok || idOf(s.value) !== id) { await close(); return null; }
  const set = (mode: number): Promise<Result<unknown, Error>> => tryCatch(() => (reading.ok ? handle.chmod(mode) : chmod(`/proc/self/fd/${String(handle.fd)}`, mode)));
  return { stats: s.value, set, close };
};
/** `at`, the entry `id` names, given what its owner needs of it where it is this user's and lacks it: held to put its
 *  mode back, or null. The mode set is the entry's own, read through the handle, with the owner's bits added. */
const given = async (at: string, id: string, need: number): Promise<Held | null> => {
  const h = await held(at, id);
  if (h === null) return null;
  if (ownedHere(h.stats) && (h.stats.mode & need) !== need && (await h.set((h.stats.mode & MODE) | need)).ok) return h;
  await h.close();
  return null;
};
/** `h`'s entry given back the mode it had, and let go. */
const putBack = async (h: Held | null): Promise<void> => {
  if (h === null) return;
  await h.set(h.stats.mode & MODE);
  await h.close();
};

/** **Each `.git` below `folder`**, a folder, a file or a link, never through a link, never into a `.git` or into
 *  Briefy's own home, the root's own left out; a folder that cannot be read is listed as such. A level at a time,
 *  `AT_ONCE` folders read together. With `opening`, a folder of this user's that the walk cannot read or pass is opened
 *  to its owner first, kept so until `close`, so that nothing of theirs is unseen. */
const gitsBelow = async (folder: string, o: { readonly opening: boolean }): Promise<Listing> => {
  const [root, home] = await Promise.all([realOf(folder), realOf(paths.home)]);
  const gits = new Map<string, Entry>(), unread = new Map<string, boolean>(), opens = new Map<string, Promise<boolean>>(), kept: Held[] = [];
  /** Whether anything on the way to `rel`, or `rel` itself, was opened to its owner: its folder first, where the walk
   *  cannot pass it. Once each. */
  const openOf = (rel: string): Promise<boolean> => {
    const known = opens.get(rel);
    if (known !== undefined) return known;
    const opened = (async (): Promise<boolean> => {
      let s = await tryCatch(() => lstat(join(root, rel)));
      const up = !s.ok && rel !== '' && coded(s.error, 'EACCES') && (await openOf(upOf(rel)));
      if (up) s = await tryCatch(() => lstat(join(root, rel)));
      const h = s.ok && s.value.isDirectory() ? await given(join(root, rel), idOf(s.value), OWNER_RX) : null;
      if (h !== null) kept.push(h);
      return up || h !== null;
    })();
    opens.set(rel, opened);
    return opened;
  };
  /** What `act` gives for `rel`'s folder, tried again once that folder is opened where it was refused. */
  const tried = async <T>(rel: string, act: () => Promise<T>): Promise<Result<T, Error>> => {
    const first = await tryCatch(act);
    return !first.ok && o.opening && coded(first.error, 'EACCES') && (await openOf(rel)) ? tryCatch(act) : first;
  };
  /** The `.git` at `at` in the folder `rel`, listed with that folder. */
  const gitAt = async (rel: string, at: string): Promise<void> => {
    const [s, up] = await Promise.all([tried(rel, () => lstat(join(root, at))), tryCatch(() => lstat(join(root, rel)))]);
    if (s.ok && up.ok) gits.set(at, entryOf(s.value, idOf(up.value)));
    else unread.set(at, false);
  };
  const read = async (rel: string): Promise<readonly string[]> => {
    const entries = await tried(rel, () => readdir(join(root, rel), { withFileTypes: true }));
    if (!entries.ok) {
      const s = await tryCatch(() => lstat(join(root, rel)));
      unread.set(rel, s.ok && ownedHere(s.value));
      return [];
    }
    const folders: string[] = [];
    for (const e of entries.value) {
      const at = rel === '' ? e.name : `${rel}/${e.name}`;
      if (!isGit(e.name)) { if (e.isDirectory() && join(root, at) !== home) folders.push(at); }
      else if (rel !== '') await gitAt(rel, at);
    }
    return folders;
  };
  let level: readonly string[] = [''];
  while (level.length > 0) {
    const next: string[] = [];
    for (let n = 0; n < level.length; n += AT_ONCE) next.push(...(await Promise.all(level.slice(n, n + AT_ONCE).map(read))).flat());
    level = next;
  }
  // The deepest first, each through its own handle, whatever path reaches it now.
  const close = async (): Promise<void> => { for (const h of kept.reverse()) await putBack(h); };
  return { root, gits, unread, close };
};

/** Each `.git` below `folder` now, by its whole path: what bubblewrap binds read-only for a line (`sandbox.ts`). Read
 *  as it is, never opened: a bind needs the path open to the person as they left it. */
export const reposThere = async (folder: string): Promise<readonly string[]> => {
  const { root, gits } = await gitsBelow(folder, { opening: false });
  return [...gits.keys()].map((rel) => join(root, rel));
};

/** Every folder in `at` opened to its owner and every file of one name made readable, where they are this user's: a
 *  copy across disks reads each, and the removal after it writes each folder. Never through a link; each mode set is
 *  the entry's own with the owner's bits added. */
const openedWhole = async (at: string): Promise<void> => {
  const s = await tryCatch(() => lstat(at));
  if (!s.ok || s.value.isSymbolicLink() || (!s.value.isDirectory() && s.value.nlink > 1)) return;
  const h = await given(at, idOf(s.value), s.value.isDirectory() ? OWNER_RWX : OWNER_R);
  await h?.close();
  if (!s.value.isDirectory()) return;
  const names = await tryCatch(() => readdir(at));
  for (const name of names.ok ? names.value : []) await openedWhole(join(at, name));
};

/** Why `rel` is not the entry the walk found, in the folder it found it in, with no link on the way; `gone` where it is
 *  not there. */
const changed = async (source: string, rel: string, found: Entry): Promise<Stats | 'gone' | Left> => {
  const there = await tryCatch(() => lstat(source));
  if (!there.ok) return coded(there.error, 'ENOENT') ? 'gone' : { path: rel, why: there.error.message };
  const parent = dirname(source);
  const up = await tryCatch(() => lstat(parent));
  const same = idOf(there.value) === found.id && up.ok && idOf(up.value) === found.within && (await realOf(parent)) === parent;
  return same ? there.value : { path: rel, why: CHANGED };
};

/** **One `.git` moved aside, whatever modes the line left it**: the folder it leaves, and a folder moved itself, opened
 *  to their owner for the move where they are this user's, each through a handle on the entry the walk found — the
 *  folder left put back after, and the entry where it did not go, while one set aside stays open to its owner — and
 *  across disks the whole of it opened. */
const openedMove = async (root: string, rel: string, { there, found }: { readonly there: Stats; readonly found: Entry }, folder: string): Promise<Result<unknown, Error>> => {
  const source = join(root, rel);
  const aside = await tryCatch(() => lstat(folder));
  const up = await given(dirname(source), found.within, OWNER_WX);
  const entry = there.isDirectory() ? await given(source, found.id, OWNER_RWX) : null;
  if (aside.ok && aside.value.dev !== there.dev) await openedWhole(source);
  const r = await moved(root, rel, folder);
  await putBack(up);
  if (r.ok) await entry?.close();
  else await putBack(entry);
  return r;
};

/** **One `.git` set aside**: only the entry the walk found (`changed`); one moved that turns out to be another is put
 *  back. */
const setAside = async (root: string, rel: string, found: Entry, folder: string): Promise<'went' | 'gone' | Left> => {
  const source = join(root, rel), target = join(folder, rel);
  const there = await changed(source, rel, found);
  if (there === 'gone' || !('dev' in there)) return there;
  const r = await openedMove(root, rel, { there, found }, folder);
  if (!r.ok) return { path: rel, why: r.error.message };
  const went = await tryCatch(() => lstat(target));
  if (!went.ok || went.value.dev !== there.dev || idOf(went.value) === found.id) return 'went';
  await tryCatch(() => rename(target, source));
  return { path: rel, why: CHANGED };
};

/** What came of a line's repos: the folder they went to ('' where none went), how many went and how many are still
 *  there, and the sentence that says so, its lists cut as `named` says. */
export type ReposAside = { readonly folder: string; readonly moved: number; readonly left: number; readonly said: string };

const saidOf = (root: string, folder: string, went: readonly string[], left: readonly Left[]): string => [
  went.length === 0 ? '' : `Briefy moved aside the git repositories this line made below the project’s root, never deleting them, to ${folder}: ${named(went, `all of them are in ${folder}`)}.`,
  left.length === 0 ? '' : `Still below the project’s root, not moved: ${withWhy(root, left)}.`,
].filter((p) => p !== '').join(' ');

/** **Each `.git` there after the line that was not there before at any path** — a rename keeps the person's own, and a
 *  file with more names than it had is a link the line made to it, but where it was — to be moved. One below a folder
 *  that could not be read before is moved too where that folder is this user's, which the walk opens wherever a handle
 *  reaches it, so what was still closed then came to light in the line; below another's, it is named, as is a folder
 *  that cannot be read now and could before. */
const newSince = (before: Listing, after: Listing): { readonly made: readonly (readonly [string, Entry])[]; readonly left: readonly Left[] } => {
  const known = new Map([...before.gits.values()].map((e) => [e.id, e]));
  const theirs = (rel: string, now: Entry): boolean => {
    const was = known.get(now.id);
    return was !== undefined && (now.folder || now.links <= was.links || before.gits.get(rel)?.id === now.id);
  };
  const made: (readonly [string, Entry])[] = [], left: Left[] = [];
  for (const [rel, now] of after.gits) {
    if (theirs(rel, now)) continue;
    if ([...before.unread].some(([folder, mine]) => !mine && below(rel, folder))) left.push({ path: rel, why: UNSEEN });
    else made.push([rel, now]);
  }
  for (const rel of after.unread.keys()) if (!before.unread.has(rel)) left.push({ path: rel === '' ? '.' : rel, why: UNREAD });
  return { made, left };
};

/** Each of `made` moved into a folder of its own: those that went, and why each other did not. */
const allAside = async (root: string, made: readonly (readonly [string, Entry])[]): Promise<{ readonly folder: string; readonly went: readonly string[]; readonly left: readonly Left[] }> => {
  if (made.length === 0) return { folder: '', went: [], left: [] };
  const folder = await tryCatch(() => privateFolder(root));
  if (!folder.ok) return { folder: '', went: [], left: made.map(([rel]) => ({ path: rel, why: folder.error.message })) };
  const went: string[] = [], left: Left[] = [];
  for (const [rel, now] of made) {
    const r = await setAside(root, rel, now, folder.value);
    if (r === 'went') went.push(rel);
    else if (r !== 'gone') left.push(r);
  }
  if (went.length > 0) return { folder: folder.value, went, left };
  await tryCatch(() => rmdir(folder.value));
  return { folder: '', went, left };
};

/** **After the line**: what it made moved aside, and what is still there named with why; null where there is none.
 *  The folders the walk opened stay open until the moves through them are done. */
const settled = async (before: Listing): Promise<ReposAside | null> => {
  const after = await gitsBelow(before.root, { opening: true });
  const found = newSince(before, after);
  const aside = await allAside(before.root, found.made).finally(after.close);
  const left = [...found.left, ...aside.left];
  if (aside.went.length === 0 && left.length === 0) return null;
  return { folder: aside.folder, moved: aside.went.length, left: left.length, said: saidOf(before.root, aside.folder, aside.went, left) };
};

/** **The `.git`s below `root`, listed as a line starts**; what it answers settles them after the line (`settled`), each
 *  time it is called — after a line, and when a line left running ends — one call at a time. */
export const reposWatched = async (root: string): Promise<() => Promise<ReposAside | null>> => {
  const before = await gitsBelow(root, { opening: true });
  await before.close();
  let last: Promise<ReposAside | null> = Promise.resolve(null);
  return () => {
    last = last.catch(() => null).then(() => settled(before));
    return last;
  };
};
