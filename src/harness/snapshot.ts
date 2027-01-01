// **An undo snapshot instead of a card**: the project is kept before a chat's line runs, and `^Z` puts it back
// (`core/undo.ts`). Every file but the git store and the folders git ignores whole is copied — a clone where the disk
// makes one (APFS) — under Briefy's home, and once the line has run only the copies of what it changed stay. A project
// past the cap, a folder that holds a home, or one in Briefy's own home is not kept, and the reason is said.
//
// **Putting back never follows a link and never takes the person's later work**: every path is checked from the root
// before anything is written; a folder that became a link or a file is removed as an entry, never followed; and an
// entry changed again since the line ran is kept as it is, and named.
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, readlink, rm, symlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import type { EventBus } from '../core/events.js';
import { repoRoot } from '../core/repo.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { err, ok, tryCatch, valueOr, valuesOf, type Result } from '../core/result.js';
import { realOf } from './git-programs.js';
import { daemonGit } from '../workers/daemon-git.js';
import { MAX_BYTES, MAX_ENTRIES } from './goal-external-files.js';
import { holdsAHome } from './shell.js';
import { isCode } from '../core/changes.js';

/** Where the files the chat changed are kept as they were, under Briefy's home: swept a week on (`earlier-life.ts`). */
export const EDITS = 'edits';
export const editsDir = (): string => join(paths.home, EDITS);

/** The folders git ignores whole, by their paths in `root`: left out of a snapshot. An ignored file is kept. */
const ignoredDirs = async (root: string): Promise<ReadonlySet<string>> => {
  const said = await daemonGit(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { raw: true });
  return new Set(said.ok ? said.value.split('\0').filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)) : []);
};

/** **The cap**: where the disk clones a file (APFS), a copy costs next to nothing, so an ordinary repo fits; where it
 *  copies the bytes, the cap a goal's work inputs are staged under (`goal-external-files.ts`). */
const MB = 1_048_576, CLONED = { entries: 20_000, bytes: 268_435_456 } as const;
const COPIED = { entries: MAX_ENTRIES, bytes: MAX_BYTES } as const;
/** A snapshot is swept a day on, while the daemon runs (at the next snapshot), and at once when `^Z` spends it. */
const SNAP_DAY_MS = 86_400_000;
/** A snapshot's id, as `randomUUID` makes one. */
const ID = /^[0-9a-f-]{36}$/u;

/** An entry's state, as one word: `none`, `dir`, or a file's or link's kind with its size, inode and times. */
const markOf = (s: Stats | null): string => {
  if (s === null) return 'none';
  if (s.isDirectory()) return 'dir';
  const kind = s.isSymbolicLink() ? 'link' : s.isFile() ? 'file' : 'other';
  return `${kind}:${String(s.size)}:${String(s.ino)}:${String(s.ctimeMs)}:${String(s.mtimeMs)}`;
};
const kindOfMark = (mark: string): 'file' | 'dir' | 'link' | null => {
  const kind = mark.split(':')[0];
  return kind === 'file' || kind === 'dir' || kind === 'link' ? kind : null;
};
const lstatOr = async (path: string): Promise<Stats | null> => valueOr(await tryCatch(() => lstat(path)), null);

/** Every entry under `dir` (a path in `root`) but the git store and `skip`, with its mark — at most `cap`: null past
 *  it, or where a folder cannot be read. Links are entries, never walked into. */
const listed = async (root: string, from: string, cap: { readonly entries: number; readonly bytes: number } | null, skip: ReadonlySet<string>): Promise<Map<string, string> | null> => {
  const found = new Map<string, string>();
  let bytes = 0;
  const over = (): boolean => cap !== null && (found.size > cap.entries || bytes > cap.bytes);
  /** One entry put down, and walked into where it is a folder: false where the cap is passed. */
  const one = async (at: string): Promise<boolean> => {
    const s = await lstatOr(join(root, at));
    if (s === null) return true;
    bytes += s.isFile() ? s.size : 0;
    found.set(at, markOf(s));
    return !over() && (!s.isDirectory() || walk(at));
  };
  const walk = async (rel: string): Promise<boolean> => {
    const names = await tryCatch(() => readdir(join(root, rel)));
    if (!names.ok) return false;
    for (const at of names.value.filter((n) => n !== '.git').map((n) => (rel === '' ? n : join(rel, n)))) if (!skip.has(at) && !(await one(at))) return false;
    return true;
  };
  return (await walk(from)) ? found : null;
};

/** Why a project root may not be kept and put back, or null: a real folder, none that holds a home, none in Briefy's own home. */
const unkeptWhy = async (root: string): Promise<string | null> => {
  const [real, own] = await Promise.all([realOf(root), realOf(paths.home)]);
  if (real !== root || (await lstatOr(root))?.isDirectory() !== true || real === own || real.startsWith(`${own}${sep}`)) return 'the project is no folder of the user’s own';
  return (await holdsAHome(real)) ? 'the project holds a home folder' : null;
};
const pastCap = (cap: { readonly entries: number; readonly bytes: number }): string => `the project holds more than ${cap.entries.toLocaleString('en-US')} files or ${String(cap.bytes / MB)} MB, or a folder that cannot be read`;

/** **Sweep**: each snapshot older than a day, its copies and its manifest. A `^Z` after that says it is gone. */
const sweepOld = async (now: number): Promise<void> => {
  for (const name of valuesOf(await tryCatch(() => readdir(editsDir())))) {
    const id = name.replace(/\.json$/u, '');
    if (!ID.test(id)) continue;
    const s = await lstatOr(join(editsDir(), name));
    const snap = s !== null && (s.isDirectory() || name.endsWith('.json'));
    if (snap && now - s.mtimeMs >= SNAP_DAY_MS) await rm(join(editsDir(), name), { recursive: true, force: true });
  }
};

/** A project kept before a line runs: its root, its entries' marks, and where their copies are. */
export type Snap = { readonly id: string; readonly root: string; readonly dir: string; readonly was: ReadonlyMap<string, string>; readonly skip: ReadonlySet<string> };

/** The copies, made in `dir`: the first file cloned or not says which cap holds. Why none were, past it or where one failed. */
const copied = async (root: string, dir: string, was: ReadonlyMap<string, string>, skip: ReadonlySet<string>): Promise<string | null> => {
  const first = [...was].find(([, mark]) => kindOfMark(mark) === 'file')?.[0];
  const clones = first === undefined || (await tryCatch(async () => {
    await mkdir(dirname(join(dir, first)), { recursive: true });
    await copyFile(join(root, first), join(dir, first), constants.COPYFILE_FICLONE_FORCE);
  })).ok;
  if (!clones && (await listed(root, '', COPIED, skip)) === null) return pastCap(COPIED);
  const made = await tryCatch(async () => {
    await mkdir(dir, { recursive: true });
    for (const [rel, mark] of was) {
      const kind = kindOfMark(mark);
      if (kind === 'dir') await mkdir(join(dir, rel), { recursive: true });
      else if (kind === 'link') await symlink(await readlink(join(root, rel)), join(dir, rel));
      else if (kind === 'file' && (rel !== first || !clones)) await copyFile(join(root, rel), join(dir, rel), constants.COPYFILE_FICLONE);
    }
  });
  return made.ok ? null : `the copy failed: ${made.error.message}`;
};

/** **The project kept before a line runs**, or why it was not: past the cap, a folder that holds a home, or a copy that
 *  failed — and then the line takes its card. The project is the checkout `cwd` is in, or `cwd` where there is none. */
export const takeSnap = async (cwd: string, now = Date.now()): Promise<Result<Snap, string>> => {
  await sweepOld(now);
  const top = await repoRoot(cwd);
  const root = await realOf(top.ok && top.value !== '' ? top.value : cwd);
  const unkept = await unkeptWhy(root);
  if (unkept !== null) return err(unkept);
  const skip = await ignoredDirs(root);
  const was = await listed(root, '', CLONED, skip);
  if (was === null) return err(pastCap(CLONED));
  const id = randomUUID(), dir = join(editsDir(), id);
  const failed = await copied(root, dir, was, skip);
  if (failed === null) return ok({ id, root, dir, was, skip });
  await rm(dir, { recursive: true, force: true });
  return err(failed);
};

/** What `^Z` reads to put a project back, kept beside the copies, never taken from the request that asks: each entry
 *  the line changed, as it was (`was`) and as the line left it (`after`) — and for a folder the line made, or made of a file, everything
 *  in it as the line left it (`held`), so later work in it is never taken. */
const entry = z.object({ path: z.string(), was: z.string(), after: z.string(), held: z.record(z.string(), z.string()).optional() });
const manifest = z.object({ root: z.string(), command: z.string(), entries: z.array(entry) });
type Entry = z.infer<typeof entry>;
const manifestOf = (id: string): string => join(editsDir(), `${id}.json`);

/** One changed path; a folder that was none before is one entry with all the line left in it, as `^Z` removes it whole. */
const entryOf = (path: string, was: string, now: ReadonlyMap<string, string>): Entry => {
  const after = now.get(path) ?? 'none';
  return after === 'dir' ? { path, was, after, held: Object.fromEntries([...now].filter(([r]) => r.startsWith(`${path}${sep}`))) } : { path, was, after };
};

/** What the line made, but not what is inside a folder that is an entry already. */
const madeOf = (was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): readonly Entry[] => {
  const made = new Set([...now.keys()].filter((rel) => !was.has(rel)));
  return [...made].filter((r) => !made.has(dirname(r)) && (was.get(dirname(r)) ?? 'dir') === 'dir').map((rel) => entryOf(rel, 'none', now));
};

/** **After the line ran**: what it changed, deleted or made, compared with the project kept. The copies of what it
 *  left alone go; a line that changed nothing keeps nothing. Said as `chat.ran`, so `^Z` reaches it. The count of
 *  entries changed, or 0. */
export const settleSnap = async (snap: Snap, command: string, { bus, turnId, asYou, cliOwn }: { readonly bus: EventBus; readonly turnId: string; /** The person's own session ran it. */ readonly asYou?: true | undefined; /** A command the CLI began on its own ran it. */ readonly cliOwn?: boolean }): Promise<number> => {
  // A folder git came to ignore whole while the line ran (an install's, a build's) is no change of the person's.
  const now = (await listed(snap.root, '', null, new Set([...snap.skip, ...(await ignoredDirs(snap.root))]))) ?? new Map<string, string>();
  const entries: Entry[] = [];
  for (const [rel, was] of snap.was) {
    const after = now.get(rel) ?? 'none';
    if (after !== was) entries.push(entryOf(rel, was, now));
    else if (was !== 'dir') await rm(join(snap.dir, rel), { force: true });
  }
  entries.push(...madeOf(snap.was, now));
  if (entries.length === 0) {
    await rm(snap.dir, { recursive: true, force: true });
    return 0;
  }
  await writeOwnerOnly(manifestOf(snap.id), JSON.stringify({ root: snap.root, command, entries }));
  bus.emit({ type: 'chat.ran', turnId, id: snap.id, command, root: snap.root, changed: entries.length, code: entries.some((e) => isCode(e.path)), ...(asYou === true ? { own: true } : {}), ...(cliOwn === true ? { cliOwn: true } : {}) });
  return entries.length;
};

/** A path the manifest names, as its parts inside the root: never `..`, absolute, or in a git store. */
const partsOf = (rel: string): readonly string[] | null => {
  const at = normalize(rel);
  const parts = at.split(sep);
  return at === '' || at === '.' || isAbsolute(at) || parts.some((p) => p === '..' || p === '.git' || p === '') ? null : parts;
};

/** **An entry's mark now, never through a link**: each folder on its way from the root must be a real folder, else the
 *  entry cannot be there — `none`. */
const markNow = async (root: string, parts: readonly string[]): Promise<string> => {
  for (let i = 1; i < parts.length; i += 1) if ((await lstatOr(join(root, ...parts.slice(0, i))))?.isDirectory() !== true) return 'none';
  return markOf(await lstatOr(join(root, ...parts)));
};

/** What one entry needs, read before anything is written: put back, or kept (the person changed it since). */
type Step = { readonly e: Entry; readonly parts: readonly string[] };
const stillAsLeft = async (root: string, s: Step): Promise<boolean> => {
  if (await markNow(root, s.parts) !== s.e.after) return false;
  if (s.e.held === undefined) return true;
  const inside = await listed(root, join(...s.parts), null, await ignoredDirs(root));
  return inside !== null && JSON.stringify([...inside].sort()) === JSON.stringify(Object.entries(s.e.held).sort());
};
/** Each folder on a step's way: a real folder now, or one this `^Z` puts back as a folder first. */
const wayClear = async (root: string, s: Step, dirs: ReadonlySet<string>): Promise<boolean> => {
  for (let i = 1; i < s.parts.length; i += 1) {
    const up = join(...s.parts.slice(0, i));
    if (!dirs.has(up) && (await lstatOr(join(root, up)))?.isDirectory() !== true) return false;
  }
  return true;
};

/** Each folder from the root to `parts`' folder, at the moment of writing: a real folder, or the write stops. */
const guardWay = async (root: string, parts: readonly string[]): Promise<void> => {
  for (let i = 1; i < parts.length; i += 1) {
    if ((await lstatOr(join(root, ...parts.slice(0, i))))?.isDirectory() !== true) throw new Error(`${join(...parts.slice(0, i))} is no longer a folder`);
  }
};
/** One step written: what is there now goes (a link removed as a link, never followed), and what was comes back. */
const putOne = async (root: string, dir: string, s: Step): Promise<void> => {
  await guardWay(root, s.parts);
  const at = join(root, ...s.parts);
  const kind = kindOfMark(s.e.was);
  if (kind === 'dir' && (await lstatOr(at))?.isDirectory() === true) return;
  await rm(at, { recursive: true, force: true });
  if (kind === 'dir') await mkdir(at);
  else if (kind === 'link') await symlink(await readlink(join(dir, s.e.path)), at);
  else if (kind === 'file') await copyFile(join(dir, s.e.path), at, constants.COPYFILE_EXCL);
};

/** **Every step read before any is written**: shallow before deep, and the entries kept — changed since, or with a
 *  way to them that is no real folder and none this `^Z` makes one. */
const planOf = async (root: string, entries: readonly Entry[]): Promise<{ readonly steps: readonly Step[]; readonly kept: ReadonlySet<string> }> => {
  const steps = entries.flatMap((e) => { const parts = partsOf(e.path); return parts === null ? [] : [{ e, parts }]; }).sort((a, b) => a.parts.length - b.parts.length);
  const kept = new Set<string>();
  for (const s of steps) if (!(await stillAsLeft(root, s))) kept.add(s.e.path);
  const dirs = new Set(steps.filter((s) => !kept.has(s.e.path) && s.e.was === 'dir').map((s) => s.e.path));
  for (const s of steps) if (!kept.has(s.e.path) && !(await wayClear(root, s, dirs))) kept.add(s.e.path);
  return { steps, kept };
};

/** **`^Z` on a line run with a snapshot** (`core/undo.ts`): every entry checked first — the way to it, and that it is
 *  still as the line left it — then, shallow before deep, what the line made removed and what it changed or deleted put
 *  back. What the person changed since is kept and named. Read from Briefy's own copy, by its id alone. Answers the
 *  words naming what was kept, or nothing. */
export const putProjectBack = async (params: unknown, bus: EventBus): Promise<Result<string, string>> => {
  const id = z.object({ id: z.string().regex(ID) }).safeParse(params);
  if (!id.success) return err('chat.unrun needs {id}');
  const read = await tryCatch(async () => manifest.parse(JSON.parse(await readFile(manifestOf(id.data.id), 'utf8'))));
  if (!read.ok) return err('the snapshot of that line is gone, so it cannot be put back');
  const { root, entries } = read.value;
  if ((await unkeptWhy(root)) !== null) return err(`${root} is no project Briefy puts back`);
  const dir = join(editsDir(), id.data.id);
  const { steps, kept } = await planOf(root, entries);
  const done = await tryCatch(async () => { for (const s of steps) if (!kept.has(s.e.path)) await putOne(root, dir, s); });
  if (!done.ok) return err(`the project was not wholly put back: ${done.error.message}`);
  await rm(dir, { recursive: true, force: true });
  await rm(manifestOf(id.data.id), { force: true });
  bus.emit({ type: 'chat.unran', id: id.data.id });
  return ok(kept.size === 0 ? '' : `kept as you changed them: ${[...kept].sort().join(', ')}`);
};
