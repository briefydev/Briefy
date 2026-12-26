// **What git ignores and a task made, moved aside before its checkout goes.** `git worktree remove` deletes ignored
// files without a word, and the check for uncommitted work never counts them (`worktree.ts uncommittedWork`): an `.env`
// a task was asked to write, an `out/` folder, a film went with the checkout. So what git ignores is listed when the
// checkout is cut and recorded, each file with its stamp, where no worker can write; when it goes, whatever git ignores
// beyond that, and each recorded file whose stamp changed (the `.env` a room's start copied in, then edited), is moved
// into a folder of Briefy's home that only its owner can open (`paths.setAside`, beside a room's say files), and the
// caller says how many files, how big, and where. Where the removal is then refused, the checkout stays and all of it
// is put back (`keptThrough`).
//
// So is each repo of its own the task made in the checkout (a clone, a `git init`), whole: git commits only a pointer to
// one, so its files and its own commits are nowhere else.
//
// Not moved, and said: a dependency install with the lockfile that makes it again beside it, tracked by git
// (`deps.ts INSTALLED_FROM`: `node_modules` beside npm's, pnpm's, yarn's or bun's, `.venv` beside uv's or poetry's), a
// folder that declares itself a cache by the Cache Directory Tagging spec's `CACHEDIR.TAG` (cargo's `target/`, pytest's
// and mypy's caches), and a bulk folder: one git ignores whole that holds more than `BULK` files and folders (a
// build's `.next/` or `target/`). Any smaller folder — `out/`, `dist/`, `venv/` — and any single file, however large,
// is kept.
//
// The daemon reads here what a worker could write: through `ignored-read.ts`, and never through a link (a link is moved
// as itself).
import { access, chmod, cp, lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { log } from '../core/log.js';
import { bare, BULK, excludesOf, inCheckout, inEmptyStore, isBulk, isFolder, remade, stampOf, unsaidIn, walked, type Git } from './ignored-read.js';
import { removeTree } from '../core/files.js';
import { dropPlugins, OWN_FILES } from './own-files.js';
import { checkoutFile, checkoutRecord } from './unfaithful.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { fileSize, plural } from '../core/words.js';
import { gitSaid } from '../core/sentences.js';
import { shownOf } from '../core/fit.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';

const BULK_WHY = `a bulk folder, more than ${BULK.toLocaleString('en-US')} files and folders`;
/** How many entries of what was moved are counted for its line: past it, the line says "at least". */
const COUNTED_MAX = 100_000;
/** How many paths a line names before it says how many more, and where they all are. */
const NAMED = 8;
const PRIVATE_DIR = 0o700;

// --- What was there at the cut ---------------------------------------------------------------------------------

/** A path there at the cut: a file or link with its stamp, or a folder recorded whole (`stamp` null). */
const atCutEntry = z.object({ path: z.string(), stamp: z.string().nullable() });
type AtCut = z.infer<typeof atCutEntry>;
/** What was there, and the repo's own exclude list, for a checkout whose git no longer answers at its end. */
const record = z.object({ at: z.array(atCutEntry), excludes: z.string().default('') });
type CutRecord = z.infer<typeof record>;
const recordOf = (dir: string): Promise<string> => checkoutFile(paths.ignoredAtCut, dir);

/** One path git ignores at the cut, as the record keeps it: a file with its stamp, a folder whole where it is remade
 *  or bulk, or every file under a folder with its stamp. A folder that cannot be read is not recorded: all of it is
 *  taken for the task's at the end, the side that loses nothing. */
const atCutOf = async (root: string, rel: string, git: Git): Promise<readonly AtCut[]> => {
  if (!isFolder(rel)) {
    const stamp = await stampOf(join(root, rel));
    return stamp === null ? [] : [{ path: rel, stamp }];
  }
  if ((await remade(root, rel, git)) !== null) return [{ path: rel, stamp: null }];
  const under: AtCut[] = [];
  const walk = await walked(root, bare(rel), BULK, async (p) => {
    const stamp = await stampOf(join(root, p));
    if (stamp !== null) under.push({ path: p, stamp });
  });
  if (walk === 'bound') return [{ path: rel, stamp: null }];
  if (walk === 'whole') return under;
  log(`${join(root, rel)} could not be read at its cut, so all of it is taken for its task's when it goes`);
  return [];
};

const atCutAll = async (path: string, rels: readonly string[]): Promise<readonly AtCut[]> => {
  const git = inCheckout(path), at: AtCut[] = [];
  for (const rel of rels) at.push(...(await atCutOf(path, rel, git)));
  return at;
};

/** **What git ignores in a checkout just cut, recorded before anyone works in it** — the installs linked in, the rules
 *  files, what `.worktreeinclude` copies — so none of it is ever taken for a task's. Where it cannot be listed, the
 *  record is empty — over one an earlier checkout at this path left — so the cut is still known (`cutRecorded`) and
 *  everything git ignores at the end is moved aside: the side that loses nothing. */
export const recordAtCut = async (path: string): Promise<void> => {
  const [listed, excludes] = await Promise.all([unsaidIn(path, inCheckout(path)), excludesOf(path)]);
  if (!listed.ok) log(`what git ignores in ${path} could not be listed at its cut, so all of it is kept aside when it goes: ${listed.error.message}`);
  await written(path, { at: listed.ok ? await atCutAll(path, listed.value.ignored) : [], excludes });
};

/** The record written whole; a path recorded twice keeps its last stamp. */
const written = async (path: string, { at, excludes }: { readonly at: readonly AtCut[]; readonly excludes: string }): Promise<void> => {
  await mkdir(paths.ignoredAtCut, { recursive: true, mode: PRIVATE_DIR });
  await writeOwnerOnly(await recordOf(path), JSON.stringify({ at: [...new Map(at.map((a) => [a.path, a])).values()], excludes }));
};

let adding: Promise<unknown> = Promise.resolve();
/** Paths that are there from the start, added to the record with their stamps: what a room's start copies in after
 *  its cut. */
export const addAtCut = (path: string, rels: readonly string[]): Promise<void> => {
  const added = async (): Promise<void> => {
    if (rels.length === 0) return;
    const had = await atCut(path);
    await written(path, { at: [...(had?.at ?? []), ...(await atCutAll(path, rels))], excludes: had?.excludes ?? '' });
  };
  // Two that read the record together would each lose the other's paths.
  const mine = adding.then(added);
  adding = mine.catch(() => undefined);
  return mine;
};

/** The record, or null where the checkout has none (cut before there was one, or its listing failed). */
const atCut = async (path: string): Promise<CutRecord | null> => checkoutRecord(await recordOf(path), record);

/** Whether Briefy cut a checkout at `dir` and has not seen it go: its record of the cut is there. */
export const cutRecorded = async (dir: string): Promise<boolean> => (await tryCatch(async () => access(await recordOf(dir)))).ok;

/** Asked while the checkout's folder still resolves; what it answers forgets the record. */
const atCutForgetter = async (path: string): Promise<() => Promise<void>> => {
  const file = await recordOf(path);
  return async () => {
    const gone = await tryCatch(() => rm(file, { force: true }));
    if (!gone.ok) log(`the record of what git ignored at the cut of ${path} could not be removed: ${gone.error.message}`);
  };
};

// --- What goes aside at the end ---------------------------------------------------------------------------------

export type Left = { readonly path: string; readonly why: string };
type Plan = { readonly move: string[]; readonly left: Left[] };
/** The record of a cut: each path's stamp by its name (null for a folder recorded whole), and those folders. */
type Cut = { readonly stamps: ReadonlyMap<string, string | null>; readonly folders: readonly string[] };

const cutOf = (at: readonly AtCut[]): Cut => ({
  stamps: new Map(at.map((a) => [bare(a.path), a.stamp])),
  folders: at.filter((a) => a.stamp === null && isFolder(a.path)).map((a) => a.path),
});
/** A folder some path of the cut lies under: only what is new or changed inside it moves. */
const holdsCut = (cut: Cut, name: string): boolean => [...cut.stamps.keys()].some((p) => p.startsWith(`${name}/`));

/** Briefy's own files, which the rules write again at every start, are never a task's. */
const own = (name: string): boolean => !name.includes('/') && OWN_FILES.includes(name);

/** One checkout being sorted: its root, the record of its cut, and the git that reads it. */
type Sorting = { readonly root: string; readonly cut: Cut; readonly git: Git };

/** There at the cut as it is now: under a folder recorded whole, or a file whose stamp is still the one recorded. */
const unchanged = async (s: Sorting, name: string): Promise<boolean> => {
  if (s.cut.folders.some((f) => name.startsWith(f))) return true;
  const stamp = s.cut.stamps.get(name);
  return stamp === null || (stamp !== undefined && stamp === (await stampOf(join(s.root, name))));
};

/** Where one ignored path goes: nowhere (there at the cut unchanged, Briefy's own), left with its reason (remade,
 *  bulk), into the folders it holds (a folder the cut had files in), or aside. */
const sortOne = async (s: Sorting, rel: string, plan: Plan): Promise<void> => {
  const { root, cut } = s;
  const name = bare(rel);
  if (own(name) || (await unchanged(s, name))) return;
  const why = await remade(root, rel, s.git);
  if (why !== null) {
    plan.left.push({ path: rel, why });
    return;
  }
  if (isFolder(rel) && holdsCut(cut, name)) {
    const entries = await tryCatch(() => readdir(join(root, name), { withFileTypes: true }));
    if (!entries.ok) plan.left.push({ path: rel, why: `could not be read: ${entries.error.message}` });
    else for (const e of entries.value) await sortOne(s, `${name}/${e.name}${e.isDirectory() ? '/' : ''}`, plan);
    return;
  }
  if (await isBulk(root, rel)) plan.left.push({ path: rel, why: BULK_WHY });
  else plan.move.push(name);
};

/** Whether the error is the system's `code`. */
export const coded = (e: Error, code: string): boolean => 'code' in e && e.code === code;

/** The first link on the way down to `name` under `root`, its own name left out: what a move must never pass through.
 *  A folder not there yet is none: the move makes it, or finds nothing to move. */
const linkOnTheWay = async (root: string, name: string): Promise<string | null> => {
  const parts = name.split('/').slice(0, -1);
  for (let n = 1; n <= parts.length; n += 1) {
    const at = parts.slice(0, n).join('/');
    const found = await tryCatch(() => lstat(join(root, at)));
    if (!found.ok) return coded(found.error, 'ENOENT') ? null : at;
    if (!found.value.isDirectory()) return at;
  }
  return null;
};

/** `name` moved from under `from` to the same place under `to`: never over anything there, never through a link on either
 *  side, a link moved as itself. A rename; across disks a copy, links as links, then the removal. */
export const moved = async (from: string, name: string, to: string): Promise<Result<unknown, Error>> => {
  for (const root of [from, to]) {
    const link = await linkOnTheWay(root, name);
    if (link !== null) return err(new Error(`${link} on its way is not a folder`));
  }
  const source = join(from, name), target = join(to, name);
  if ((await tryCatch(() => lstat(target))).ok) return err(new Error(`${target} is there already`));
  const made = await tryCatch(() => mkdir(dirname(target), { recursive: true, mode: PRIVATE_DIR }));
  if (!made.ok) return made;
  const renamed = await tryCatch(() => rename(source, target));
  if (renamed.ok || !coded(renamed.error, 'EXDEV')) return renamed;
  const copied = await tryCatch(() => cp(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false }));
  return copied.ok ? tryCatch(() => rm(source, { recursive: true, force: true })) : copied;
};

/** What was moved aside, read where no worker can write any more: how many files, and their bytes. `atLeast` where
 *  the count stopped at its bound, or a size could not be read. */
type Count = { files: number; bytes: number; atLeast: boolean };
const counted = async (at: string, into: Count): Promise<void> => {
  const add = async (file: string): Promise<void> => {
    const s = await tryCatch(() => lstat(file));
    into.files += 1;
    if (s.ok) into.bytes += s.value.size;
    else into.atLeast = true;
  };
  const top = await tryCatch(() => lstat(at));
  if (!top.ok || !top.value.isDirectory()) return add(at);
  if ((await walked(at, '.', COUNTED_MAX, (rel) => add(join(at, rel)))) !== 'whole') into.atLeast = true;
};

/** What one checkout's end set aside: the checkout and the folder, what went into it, which of that is a repo of its own,
 *  and what did not go, each with why. `files` and `bytes` count what git ignores. */
type Aside = { readonly root: string; readonly folder: string; readonly moved: readonly string[]; readonly repos: readonly string[]; readonly files: number; readonly bytes: number; readonly atLeast: boolean; readonly left: readonly Left[]; readonly failed: readonly Left[] };

/** A folder of its own for one setting-aside, the owner's alone as the home is: `mkdtemp` makes it 0700, and never one there. */
export const privateFolder = async (path: string): Promise<string> => {
  await mkdir(paths.setAside, { recursive: true, mode: PRIVATE_DIR });
  await chmod(paths.setAside, PRIVATE_DIR);
  return mkdtemp(join(paths.setAside, `${basename(path)}-${String(Date.now())}-`));
};

/** A repo of its own moved aside, an empty folder left in its place: git reads the pointer to one as changed where its
 *  folder is gone, and would refuse to remove the checkout. */
const repoMoved = async (path: string, name: string, folder: string): Promise<Result<unknown, Error>> => {
  const r = await moved(path, name, folder);
  return r.ok ? tryCatch(() => mkdir(join(path, name))) : r;
};

/** Each of `names` moved by `move`: those that went, and why each other did not. */
const eachMoved = async (names: readonly string[], move: (name: string) => Promise<Result<unknown, Error>>): Promise<{ readonly went: readonly string[]; readonly failed: readonly Left[] }> => {
  const went: string[] = [], failed: Left[] = [];
  for (const name of names) {
    const r = await move(name);
    if (r.ok) went.push(name);
    else failed.push({ path: name, why: r.error.message });
  }
  return { went, failed };
};

/** **What git ignores in `path` that its task made, and each repo of its own there, moved aside** before the checkout goes. An error where git could
 *  not say what it ignores: then nothing may go, or what it ignores would go unread. */
const setIgnoredAside = async (path: string, git: Git): Promise<Result<Aside, Error>> => {
  await dropPlugins(path);
  const listed = await unsaidIn(path, git);
  if (!listed.ok) return err(new Error(`what git ignores in it could not be listed: ${listed.error.message}`));
  const cut = cutOf((await atCut(path))?.at ?? []);
  const plan: Plan = { move: [], left: [] };
  for (const rel of listed.value.ignored) await sortOne({ root: path, cut, git }, rel, plan);
  const count: Count = { files: 0, bytes: 0, atLeast: false };
  const all = [...plan.move, ...listed.value.repos], none = { root: path, folder: '', moved: [], repos: [], ...count, left: plan.left };
  if (all.length === 0) return ok({ ...none, failed: [] });
  const made = await tryCatch(() => privateFolder(path));
  if (!made.ok) return ok({ ...none, failed: all.map((p) => ({ path: p, why: made.error.message })) });
  const folder = made.value;
  const ignored = await eachMoved(plan.move, (name) => moved(path, name, folder));
  for (const name of ignored.went) await counted(join(folder, name), count);
  const repos = await eachMoved(listed.value.repos, (name) => repoMoved(path, name, folder));
  return ok({ root: path, folder, moved: [...ignored.went, ...repos.went], repos: repos.went, ...count, left: plan.left, failed: [...ignored.failed, ...repos.failed] });
};

/** The first paths of a list, and how many of how many they are and where the rest is (`fit.ts shownOf`). */
export const named = (list: readonly string[], more: string): string =>
  list.length <= NAMED ? list.join(', ') : `${list.slice(0, NAMED).join(', ')} ${shownOf({ shown: NAMED, total: list.length, unit: 'paths', more })}`;
/** Paths of `root` with why each, cut as `named`; the whole list goes to the daemon's log where it is cut. */
export const withWhy = (root: string, list: readonly Left[]): string => {
  const all = list.map((l) => `${l.path} (${l.why})`);
  if (all.length > NAMED) log(`${root}: ${all.join(', ')}`);
  return named(all, `all of them are in ${paths.log}`);
};

/** The line a task's end says of it: what was kept and where, and what was not and why; null where nothing was. */
const asideLine = (a: Aside): string | null => {
  const ignored = a.moved.filter((name) => !a.repos.includes(name));
  const said = [
    ignored.length === 0 ? '' : `kept ${a.atLeast ? 'at least ' : ''}${plural(a.files, 'file')} git ignores (${a.atLeast ? 'at least ' : ''}${fileSize(a.bytes)}) in ${a.folder}: ${named(ignored, `all of them are in ${a.folder}`)}`,
    a.repos.length === 0 ? '' : `kept ${plural(a.repos.length, 'git repo')} the task made, whose files its branch does not hold, in ${a.folder}: ${named(a.repos, `all of them are in ${a.folder}`)}`,
    a.left.length === 0 ? '' : `not kept: ${withWhy(a.root, a.left)}`,
  ].filter((p) => p !== '');
  return said.length === 0 ? null : said.join(' · ');
};

/** What was set aside put back where it was, for its checkout stays: what could not be, with why. Its folder goes once
 *  nothing is left in it. */
const putBack = async (a: Aside): Promise<readonly Left[]> => {
  const failed: Left[] = [];
  for (const name of a.moved) {
    // Only an empty folder goes: the one left in a repo's place.
    if (a.repos.includes(name)) await tryCatch(() => rmdir(join(a.root, name)));
    const r = await moved(a.folder, name, a.root);
    if (!r.ok) failed.push({ path: name, why: r.error.message });
  }
  if (failed.length > 0 || a.folder === '') return failed;
  const emptied = await tryCatch(() => removeTree(a.folder));
  if (!emptied.ok) log(`${a.folder} is empty, all of it put back in ${a.root}, and could not be removed: ${emptied.error.message}`);
  return failed;
};

/** What a checkout that stays says of what was set aside from it: back in it, or what could not be put back and where
 *  it is. */
const backLine = (a: Aside, failed: readonly Left[]): string =>
  failed.length === 0 ? `what was set aside is back in it` : `${withWhy(a.root, failed)} could not be put back, and stay in ${a.folder}`;

/** Where a line about a checkout is said: its task's note where there is one, else the daemon's log. */
export type Said = (line: string) => void;
export const toLog: Said = (line) => { log(line); };
export const toTask = (bus: Pick<EventBus, 'emit'> | undefined, taskId: string | null): Said =>
  bus === undefined || taskId === null || taskId === '' ? toLog : (detail) => { bus.emit({ type: 'task.alert', taskId, kind: 'kept', detail }); };

/** Each set-aside put back, for its checkout stays: said, with git's reason, where its keeping was said; and wherever
 *  something could not be put back. */
const allBack = async (taken: readonly Aside[], said: Said, why: Error | null): Promise<void> => {
  for (const a of taken.filter((t) => t.moved.length > 0)) {
    const failed = await putBack(a);
    if (why !== null || failed.length > 0) said(`${a.root} stays${why === null ? '' : ` (${gitSaid(why.message)})`}: ${backLine(a, failed)}`);
  }
};

/** The refusals of `keptThrough` that came before any removal: something could not be set aside. */
const notKeptFor = new WeakSet<Error>();
export const notKept = (e: Error): boolean => notKeptFor.has(e);

/** One checkout's set-aside, read by its own git, else — gone or refused, its repo moved or deleted, its `.git` gone
 *  with a removal that stopped partway, where git would look for a repo above it — an empty store's
 *  (`withEmptyStore`): the side that loses nothing. An error where git could not say what it ignores, or something
 *  could not be set aside: what was is put back, and the checkout stays. */
const asideOf = async (path: string): Promise<Result<Aside, Error>> => {
  // Its own folder is its worker's to replace with a link, which is never followed.
  const top = await tryCatch(() => lstat(path));
  if (!top.ok || !top.value.isDirectory()) return err(new Error(`${path} is not a folder of its own (a link, say), so nothing in it is looked into and it stays`));
  const hasGit = (await tryCatch(() => lstat(join(path, '.git')))).ok;
  const own = hasGit ? await setIgnoredAside(path, inCheckout(path)) : err(new Error('it holds no .git'));
  const aside = own.ok ? own : await inEmptyStore(path, (await atCut(path))?.excludes ?? '', (git) => setIgnoredAside(path, git));
  if (!aside.ok) return err(new Error(`${aside.error.message}, so the checkout stays`));
  if (aside.value.failed.length === 0) return aside;
  const back = await putBack(aside.value);
  return err(new Error(`could not keep ${withWhy(path, aside.value.failed)}, so the checkout stays${back.length === 0 ? '' : `; ${backLine(aside.value, back)}`}`));
};

/** **The one keep step every removal of task checkouts takes, and a checkout made a warm slot**: what git ignores that
 *  each one's task made set aside from `checkouts` and said, then `remove` run, and their records of the cut forgotten
 *  once it has. Nothing is removed where something could not be set aside (`notKept`), and what was is put back. Where
 *  `remove` refuses, the checkouts stay, so what was set aside is put back, and that is said. A checkout already gone
 *  has nothing in it to keep. */
export const keptThrough = async <T>(checkouts: readonly string[], said: Said, remove: () => Promise<Result<T, Error>>): Promise<Result<T, Error>> => {
  const forgets = await Promise.all(checkouts.map(atCutForgetter));
  const taken: Aside[] = [];
  for (const path of checkouts) {
    if (!(await tryCatch(() => access(path))).ok) continue;
    const one = await asideOf(path);
    if (!one.ok) {
      await allBack(taken, said, null);
      notKeptFor.add(one.error);
      return one;
    }
    taken.push(one.value);
  }
  for (const line of taken.map(asideLine)) if (line !== null) said(line);
  const gone = await remove();
  if (gone.ok) await Promise.all(forgets.map((forget) => forget()));
  else await allBack(taken, said, gone.error);
  return gone;
};
