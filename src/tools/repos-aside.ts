// **A git repository a line made below the project's root, moved aside.** The person's git reads a repo's config and
// runs its hooks wherever they work in it, so no line of the chat's own shell keeps one below the root (`sandbox.ts`).
// Neither sandbox refuses every way one comes: bubblewrap binds only paths that are there, and seatbelt's pattern
// matches the path a write names, never what a folder renamed into the root holds. So the `.git`s below the root are
// listed as a line starts, and each one there after it that was none of them, at any path, is moved into a folder of
// Briefy's home that only its owner opens (`workers/ignored-aside.ts`), never deleted. What went, and what is still
// there with why, is said in the line's answer and on the person's own row (`chat.repos`).
import type { Stats } from 'node:fs';
import { chmod, lstat, readdir, rename, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { realOf } from '../harness/git-programs.js';
import { coded, moved, named, privateFolder, withWhy, type Left } from '../workers/ignored-aside.js';

/** One entry as the disk has it: which it is, whether a folder, and how many names it has. */
type Entry = { readonly id: string; readonly folder: boolean; readonly links: number };
/** The `.git`s below a root, by their path there, and the folders that could not be read, as the walk found them. */
type Listing = { readonly root: string; readonly gits: ReadonlyMap<string, Entry>; readonly unread: ReadonlySet<string> };

/** How many folders a walk reads at once. */
const AT_ONCE = 64;
const MODE = 0o7777, OWNER_RWX = 0o700, OWNER_WX = 0o300, OWNER_R = 0o400;
const UNSEEN = 'Briefy could not look there before the line, so it may be the user’s';
const UNREAD = 'Briefy could not look inside it after the line, so a repository there is not checked';
const CHANGED = 'it changed while Briefy moved it';

const entryOf = (s: Stats): Entry => ({ id: `${String(s.dev)}:${String(s.ino)}`, folder: s.isDirectory(), links: s.nlink });
/** A disk that folds case opens `.GIT` as `.git`, so git finds a repo there too. */
const isGit = (name: string): boolean => name.toLowerCase() === '.git';
const below = (rel: string, folder: string): boolean => folder === '' || rel === folder || rel.startsWith(`${folder}/`);

/** **Each `.git` below `folder`**, a folder, a file or a link, never through a link, never into a `.git` or into
 *  Briefy's own home, the root's own left out; a folder that cannot be read is listed as such. A level at a time,
 *  `AT_ONCE` folders read together. */
const gitsBelow = async (folder: string): Promise<Listing> => {
  const [root, home] = await Promise.all([realOf(folder), realOf(paths.home)]);
  const gits = new Map<string, Entry>(), unread = new Set<string>();
  const read = async (rel: string): Promise<readonly string[]> => {
    const entries = await tryCatch(() => readdir(join(root, rel), { withFileTypes: true }));
    if (!entries.ok) { unread.add(rel); return []; }
    const folders: string[] = [];
    for (const e of entries.value) {
      const at = rel === '' ? e.name : `${rel}/${e.name}`;
      if (!isGit(e.name)) { if (e.isDirectory() && join(root, at) !== home) folders.push(at); continue; }
      if (rel === '') continue;
      const s = await tryCatch(() => lstat(join(root, at)));
      if (s.ok) gits.set(at, entryOf(s.value));
      else unread.add(at);
    }
    return folders;
  };
  let level: readonly string[] = [''];
  while (level.length > 0) {
    const next: string[] = [];
    for (let n = 0; n < level.length; n += AT_ONCE) next.push(...(await Promise.all(level.slice(n, n + AT_ONCE).map(read))).flat());
    level = next;
  }
  return { root, gits, unread };
};

/** Each `.git` below `folder` now, by its whole path: what bubblewrap binds read-only for a line (`sandbox.ts`). */
export const reposThere = async (folder: string): Promise<readonly string[]> => {
  const { root, gits } = await gitsBelow(folder);
  return [...gits.keys()].map((rel) => join(root, rel));
};

const ownedHere = (s: Stats): boolean => s.uid === process.getuid?.();
/** `at` given what its owner needs of it, where it is this user's and lacks it: its mode as it was, or null. */
const given = async (at: string, s: Stats, need: number): Promise<number | null> => {
  if (!ownedHere(s) || (s.mode & need) === need) return null;
  return (await tryCatch(() => chmod(at, (s.mode & MODE) | need))).ok ? s.mode & MODE : null;
};
/** Every folder in `at` opened to its owner and every file made readable, where they are this user's: a copy across
 *  disks reads each, and the removal after it writes each folder. Never through a link. */
const openedWhole = async (at: string): Promise<void> => {
  const s = await tryCatch(() => lstat(at));
  if (!s.ok || s.value.isSymbolicLink()) return;
  await given(at, s.value, s.value.isDirectory() ? OWNER_RWX : OWNER_R);
  if (!s.value.isDirectory()) return;
  const names = await tryCatch(() => readdir(at));
  for (const name of names.ok ? names.value : []) await openedWhole(join(at, name));
};

/** Why `rel` is not the entry the walk found, at its place with no link on the way; `gone` where it is not there. */
const changed = async (source: string, rel: string, found: Entry): Promise<Stats | 'gone' | Left> => {
  const there = await tryCatch(() => lstat(source));
  if (!there.ok) return coded(there.error, 'ENOENT') ? 'gone' : { path: rel, why: there.error.message };
  const parent = dirname(source);
  return entryOf(there.value).id === found.id && (await realOf(parent)) === parent ? there.value : { path: rel, why: CHANGED };
};

/** **One `.git` moved aside, whatever modes the line left it**: the folder it leaves, and a folder moved itself, opened
 *  to their owner for the move where they are this user's — the folder left put back after, and the entry where it did
 *  not go, while one set aside stays open to its owner — and across disks the whole of it opened. */
const openedMove = async (root: string, rel: string, there: Stats, folder: string): Promise<Result<unknown, Error>> => {
  const source = join(root, rel), parent = dirname(source);
  const [up, aside] = await Promise.all([tryCatch(() => lstat(parent)), tryCatch(() => lstat(folder))]);
  const parentWas = up.ok ? await given(parent, up.value, OWNER_WX) : null;
  const entryWas = there.isDirectory() ? await given(source, there, OWNER_RWX) : null;
  if (aside.ok && aside.value.dev !== there.dev) await openedWhole(source);
  const r = await moved(root, rel, folder);
  if (parentWas !== null) await tryCatch(() => chmod(parent, parentWas));
  if (entryWas !== null && !r.ok) await tryCatch(() => chmod(source, entryWas));
  return r;
};

/** **One `.git` set aside**: only the entry the walk found (`changed`); one moved that turns out to be another is put
 *  back. */
const setAside = async (root: string, rel: string, found: Entry, folder: string): Promise<'went' | 'gone' | Left> => {
  const source = join(root, rel), target = join(folder, rel);
  const there = await changed(source, rel, found);
  if (there === 'gone' || !('dev' in there)) return there;
  const r = await openedMove(root, rel, there, folder);
  if (!r.ok) return { path: rel, why: r.error.message };
  const went = await tryCatch(() => lstat(target));
  if (!went.ok || went.value.dev !== there.dev || entryOf(went.value).id === found.id) return 'went';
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
 *  file with more names than it had is a link the line made to it, but where it was — to be moved; one below a folder
 *  that could not be read before, and a folder that cannot be read now and could before, named. */
const newSince = (before: Listing, after: Listing): { readonly made: readonly (readonly [string, Entry])[]; readonly left: readonly Left[] } => {
  const known = new Map([...before.gits.values()].map((e) => [e.id, e]));
  const theirs = (rel: string, now: Entry): boolean => {
    const was = known.get(now.id);
    return was !== undefined && (now.folder || now.links <= was.links || before.gits.get(rel)?.id === now.id);
  };
  const made: (readonly [string, Entry])[] = [], left: Left[] = [];
  for (const [rel, now] of after.gits) {
    if (theirs(rel, now)) continue;
    if ([...before.unread].some((folder) => below(rel, folder))) left.push({ path: rel, why: UNSEEN });
    else made.push([rel, now]);
  }
  for (const rel of after.unread) if (!before.unread.has(rel)) left.push({ path: rel === '' ? '.' : rel, why: UNREAD });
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

/** **After the line**: what it made moved aside, and what is still there named with why; null where there is none. */
const settled = async (before: Listing): Promise<ReposAside | null> => {
  const found = newSince(before, await gitsBelow(before.root));
  const aside = await allAside(before.root, found.made);
  const left = [...found.left, ...aside.left];
  if (aside.went.length === 0 && left.length === 0) return null;
  return { folder: aside.folder, moved: aside.went.length, left: left.length, said: saidOf(before.root, aside.folder, aside.went, left) };
};

/** **The `.git`s below `root`, listed as a line starts**; what it answers settles them after the line (`settled`), each
 *  time it is called — after a line, and when a line left running ends — one call at a time. */
export const reposWatched = async (root: string): Promise<() => Promise<ReposAside | null>> => {
  const before = await gitsBelow(root);
  let last: Promise<ReposAside | null> = Promise.resolve(null);
  return () => {
    last = last.catch(() => null).then(() => settled(before));
    return last;
  };
};
