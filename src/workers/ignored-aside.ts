// **What git ignores and a task made, moved aside before its checkout goes.** `git worktree remove` deletes ignored
// files without a word, and the check for uncommitted work never counts them (`worktree.ts uncommittedWork`): an `.env`
// a task was asked to write, an `out/` folder, a film went with the checkout. So what git ignores is listed when the
// checkout is cut and recorded where no worker can write; when it goes, whatever git ignores beyond that is moved into a
// folder of Briefy's home that only its owner can open (`paths.setAside`, beside a room's say files), and the caller
// says how many files, how big, and where. Where the removal is then refused, the checkout stays and all of it is put
// back (`keptThrough`).
//
// Not moved, and said: a dependency install with the lockfile that makes it again beside it, tracked by git
// (`deps.ts INSTALLED_FROM`: `node_modules` beside npm's, pnpm's, yarn's or bun's, `.venv` beside uv's or poetry's), and
// a folder that declares itself a cache by the Cache Directory Tagging spec's `CACHEDIR.TAG` (cargo's `target/`,
// pytest's and mypy's caches). Both are made again by the tool that made them. Any other installed folder — `vendor/`,
// `venv/`, an install with no lockfile — and a build's output — `out/`, `dist/`, `build/` — is kept.
//
// The daemon reads here what a worker could write: it lists with git and `lstat`, never through a link (a link is
// moved as itself), reads no file's bytes but the first line of a cache tag, and stops every walk at a bound.
import { constants } from 'node:fs';
import { access, chmod, cp, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { log } from '../core/log.js';
import { daemonGit, withEmptyStore } from './daemon-git.js';
import { INSTALLED_FROM } from './deps.js';
import { removeTree } from '../core/files.js';
import { OWN_FILES } from './own-files.js';
import { checkoutFile } from './unfaithful.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { fileSize, plural } from '../core/words.js';
import { gitSaid } from '../core/sentences.js';
import { shownOf } from '../core/fit.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';

/** Everything git ignores, a folder it ignores whole named once with its `/`, an empty one not at all. */
const LISTING: readonly string[] = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory'];
/** How many paths the record of a cut holds before a folder is recorded whole: past it, nothing in that folder moves. */
const AT_CUT_MAX = 10_000;
/** How many entries of what was moved are counted for its line: past it, the line says "at least". */
const COUNTED_MAX = 100_000;
/** How many paths a line names before it says how many more, and where they all are. */
const NAMED = 8;
const PRIVATE_DIR = 0o700;
/** The spec's signature, the first bytes of every `CACHEDIR.TAG` (bford.info/cachedir). */
const CACHE_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55';
const CACHE = 'a cache by its CACHEDIR.TAG';

/** A path git ignores, from the checkout's root, `/`-joined; a folder ends in `/`. */
const isFolder = (rel: string): boolean => rel.endsWith('/');
const bare = (rel: string): string => (isFolder(rel) ? rel.slice(0, -1) : rel);

/** Git over one checkout, answering paths from its root as git wrote them; `committed`, the `ls-files` flags that name
 *  what the checkout's commit holds. */
type Git = { readonly run: (args: readonly string[]) => Promise<Result<string, Error>>; readonly committed: readonly string[] };
const inCheckout = (path: string): Git => ({ run: (args) => daemonGit(path, args, { raw: true }), committed: ['--cached'] });

/** **Git over a checkout whose own git is gone or refused** (`daemon-git.ts withEmptyStore`). Nothing is tracked in an
 *  empty store, so what the checkout holds that git does not ignore stands for its commit. */
const inEmptyStore = <T>(path: string, use: (git: Git) => Promise<Result<T, Error>>): Promise<Result<T, Error>> =>
  withEmptyStore(path, (run) => use({ run, committed: ['--others', '--exclude-standard'] }));

const ignoredIn = async (git: Git): Promise<Result<readonly string[], Error>> => {
  const said = await git.run(LISTING);
  return said.ok ? ok(said.value.split('\0').filter((p) => p !== '')) : said;
};

/** Each file and link under `dir`, `/`-joined from the root, handed to `each`; never through a link. False past `max`
 *  entries, or where a folder could not be read. */
const walked = async (root: string, dir: string, max: number, each: (rel: string) => Promise<void>): Promise<boolean> => {
  const pending = [dir];
  let seen = 0;
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const entries = await tryCatch(() => readdir(join(root, at), { withFileTypes: true }));
    if (!entries.ok) return false;
    for (const e of entries.value) {
      seen += 1;
      if (seen > max) return false;
      if (e.isDirectory()) pending.push(posix.join(at, e.name));
      else await each(posix.join(at, e.name));
    }
  }
  return true;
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
const remade = async (root: string, rel: string, git: Git): Promise<string | null> => {
  if (!isFolder(rel)) return null;
  const lock = await lockBeside(git, rel);
  if (lock !== null) return `a dependency install, made again from ${lock}`;
  return (await cacheTagged(join(root, bare(rel)))) ? CACHE : null;
};

// --- What was there at the cut ---------------------------------------------------------------------------------

const record = z.object({ at: z.array(z.string()) });
const recordOf = (dir: string): Promise<string> => checkoutFile(paths.ignoredAtCut, dir);

/** One path git ignored at the cut, as the record keeps it: a file, a folder whole where it is remade or too large,
 *  or every file under a folder. */
const atCutOf = async (root: string, rel: string, room: number, git: Git): Promise<readonly string[]> => {
  if (!isFolder(rel) || (await remade(root, rel, git)) !== null) return [rel];
  const under: string[] = [];
  const whole = await walked(root, bare(rel), room, (p) => { under.push(p); return Promise.resolve(); });
  return whole ? under : [rel];
};

/** **What git ignores in a checkout just cut, recorded before anyone works in it** — the installs linked in, the rules
 *  files, what `.worktreeinclude` copies — so none of it is ever taken for a task's. Where it cannot be listed, the
 *  record is empty — over one an earlier checkout at this path left — so the cut is still known (`cutRecorded`) and
 *  everything git ignores at the end is moved aside: the side that loses nothing. */
export const recordAtCut = async (path: string): Promise<void> => {
  const git = inCheckout(path);
  const listed = await ignoredIn(git);
  if (!listed.ok) {
    log(`what git ignores in ${path} could not be listed at its cut, so all of it is kept aside when it goes: ${listed.error.message}`);
    await written(path, []);
    return;
  }
  const at: string[] = [];
  for (const rel of listed.value) at.push(...(await atCutOf(path, rel, Math.max(1, AT_CUT_MAX - at.length), git)));
  await written(path, at);
};

const written = async (path: string, at: readonly string[]): Promise<void> => {
  await mkdir(paths.ignoredAtCut, { recursive: true, mode: PRIVATE_DIR });
  await writeOwnerOnly(await recordOf(path), JSON.stringify({ at: [...new Set(at)] }));
};

/** Paths that are there from the start, added to the record: what a room's start copies in after its cut. */
export const addAtCut = async (path: string, at: readonly string[]): Promise<void> => {
  if (at.length > 0) await written(path, [...((await atCut(path)) ?? []), ...at]);
};

/** The record, or null where the checkout has none (cut before there was one, or its listing failed). */
const atCut = async (path: string): Promise<readonly string[] | null> => {
  const text = await tryCatch(async () => readFile(await recordOf(path), 'utf8'));
  const parsed = text.ok ? attempt(() => record.safeParse(JSON.parse(text.value))) : text;
  return parsed.ok && parsed.value.success ? parsed.value.data.at : null;
};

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

type Left = { readonly path: string; readonly why: string };
type Plan = { readonly move: string[]; readonly left: Left[] };
type Cut = { readonly exact: ReadonlySet<string>; readonly folders: readonly string[] };

const cutOf = (at: readonly string[]): Cut => ({ exact: new Set(at.map(bare)), folders: at.filter(isFolder) });
/** There at the cut: the path itself, or under a folder recorded whole. */
const wasThere = (cut: Cut, name: string): boolean => cut.exact.has(name) || cut.folders.some((f) => name.startsWith(f));
/** A folder some path of the cut lies under: only what is new inside it moves. */
const holdsCut = (cut: Cut, name: string): boolean => [...cut.exact].some((p) => p.startsWith(`${name}/`));

/** Briefy's own files, which the rules write again at every start, are never a task's. */
const own = (name: string): boolean => !name.includes('/') && OWN_FILES.includes(name);

/** One checkout being sorted: its root, the record of its cut, and the git that reads it. */
type Sorting = { readonly root: string; readonly cut: Cut; readonly git: Git };

/** Where one ignored path goes: nowhere (there at the cut, Briefy's own), left with its reason (remade), into the
 *  folders it holds (a folder the cut had files in), or aside. */
const sortOne = async (s: Sorting, rel: string, plan: Plan): Promise<void> => {
  const { root, cut } = s;
  const name = bare(rel);
  if (own(name) || wasThere(cut, name)) return;
  const why = await remade(root, rel, s.git);
  if (why !== null) {
    plan.left.push({ path: rel, why });
    return;
  }
  if (!isFolder(rel) || !holdsCut(cut, name)) {
    plan.move.push(name);
    return;
  }
  const entries = await tryCatch(() => readdir(join(root, name), { withFileTypes: true }));
  if (!entries.ok) plan.left.push({ path: rel, why: `could not be read: ${entries.error.message}` });
  else for (const e of entries.value) await sortOne(s, `${name}/${e.name}${e.isDirectory() ? '/' : ''}`, plan);
};

/** Git lists a folder whose every file it ignores and each of those files too: the folder alone is enough. */
const topmost = (listed: readonly string[]): readonly string[] => {
  const folders = listed.filter(isFolder);
  return listed.filter((rel) => !folders.some((f) => f !== rel && rel.startsWith(f)));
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
const moved = async (from: string, name: string, to: string): Promise<Result<unknown, Error>> => {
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
  if (!(await walked(at, '.', COUNTED_MAX, (rel) => add(join(at, rel))))) into.atLeast = true;
};

/** What one checkout's end set aside: the checkout and the folder, what went into it, and what did not, each with why. */
type Aside = { readonly root: string; readonly folder: string; readonly moved: readonly string[]; readonly files: number; readonly bytes: number; readonly atLeast: boolean; readonly left: readonly Left[]; readonly failed: readonly Left[] };

/** A folder of its own for this removal, the owner's alone as the home is: `mkdtemp` makes it 0700, and never one there. */
const privateFolder = async (path: string): Promise<string> => {
  await mkdir(paths.setAside, { recursive: true, mode: PRIVATE_DIR });
  await chmod(paths.setAside, PRIVATE_DIR);
  return mkdtemp(join(paths.setAside, `${basename(path)}-${String(Date.now())}-`));
};

/** **What git ignores in `path` that its task made, moved aside** before the checkout goes. An error where git could
 *  not say what it ignores: then nothing may go, or what it ignores would go unread. */
const setIgnoredAside = async (path: string, git: Git): Promise<Result<Aside, Error>> => {
  const listed = await ignoredIn(git);
  if (!listed.ok) return err(new Error(`what git ignores in it could not be listed: ${listed.error.message}`));
  const cut = cutOf((await atCut(path)) ?? []);
  const plan: Plan = { move: [], left: [] };
  for (const rel of topmost(listed.value)) await sortOne({ root: path, cut, git }, rel, plan);
  const count: Count = { files: 0, bytes: 0, atLeast: false };
  const went: string[] = [], failed: Left[] = [];
  if (plan.move.length === 0) return ok({ root: path, folder: '', moved: [], ...count, left: plan.left, failed });
  const made = await tryCatch(() => privateFolder(path));
  if (!made.ok) return ok({ root: path, folder: '', moved: [], ...count, left: plan.left, failed: plan.move.map((p) => ({ path: p, why: made.error.message })) });
  const folder = made.value;
  for (const name of plan.move) {
    const r = await moved(path, name, folder);
    if (!r.ok) failed.push({ path: name, why: r.error.message });
    else {
      went.push(name);
      await counted(join(folder, name), count);
    }
  }
  return ok({ root: path, folder, moved: went, ...count, left: plan.left, failed });
};

/** The first paths of a list, and how many of how many they are and where the rest is (`fit.ts shownOf`). */
const named = (list: readonly string[], more: string): string =>
  list.length <= NAMED ? list.join(', ') : `${list.slice(0, NAMED).join(', ')} ${shownOf({ shown: NAMED, total: list.length, unit: 'paths', more })}`;
/** Paths of `root` with why each, cut as `named`; the whole list goes to the daemon's log where it is cut. */
const withWhy = (root: string, list: readonly Left[]): string => {
  const all = list.map((l) => `${l.path} (${l.why})`);
  if (all.length > NAMED) log(`${root}: ${all.join(', ')}`);
  return named(all, `all of them are in ${paths.log}`);
};

/** The line a task's end says of it: what was kept and where, and what was not and why; null where nothing was. */
const asideLine = (a: Aside): string | null => {
  const said = [
    a.moved.length === 0 ? '' : `kept ${a.atLeast ? 'at least ' : ''}${plural(a.files, 'file')} git ignores (${a.atLeast ? 'at least ' : ''}${fileSize(a.bytes)}) in ${a.folder}: ${named(a.moved, `all of them are in ${a.folder}`)}`,
    a.left.length === 0 ? '' : `not kept: ${withWhy(a.root, a.left)}`,
  ].filter((p) => p !== '');
  return said.length === 0 ? null : said.join(' · ');
};

/** What was set aside put back where it was, for its checkout stays: what could not be, with why. Its folder goes once
 *  nothing is left in it. */
const putBack = async (a: Aside): Promise<readonly Left[]> => {
  const failed: Left[] = [];
  for (const name of a.moved) {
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
  const aside = own.ok ? own : await inEmptyStore(path, (git) => setIgnoredAside(path, git));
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
