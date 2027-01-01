// Where the copies `^Z` puts a project back from are kept (`harness/snapshot.ts`), what each snapshot's manifest records,
// and how long and how much of the disk they hold: folders and sizes, read from the manifests, never a walk of the disk.
import { z } from 'zod';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { access, copyFile, lstat, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { paths, writeOwnerOnly } from './paths.js';
import { tryCatch, valueOr, valuesOf, type Result } from './result.js';

/** Where the files the chat changed are kept as they were, under Briefy's home: swept a week on (`earlier-life.ts`). */
export const EDITS = 'edits';
export const editsDir = (): string => join(paths.home, EDITS);

/** **The disk the copies of one project's changed files may hold**, by their sizes as last listed: past it, the oldest
 *  snapshots' copies are let go, never the newest, which holds only what stood before its line. */
const KEPT_BYTES = 2_147_483_648;
/** A snapshot is swept a day on, while the daemon runs (at the next snapshot), and at once when `^Z` spends it. */
const SNAP_DAY_MS = 86_400_000;
/** A snapshot's id, as `randomUUID` makes one. */
export const ID = /^[0-9a-f-]{36}$/u;
/** The snapshots a `^Z` is putting back now: neither the sweep nor the bound touches them. */
const backNow = new Set<string>();
/** The id a snapshot's copies folder or manifest is named by. */
const idOf = (name: string): string => name.replace(/\.json$/u, '');

export const kindOfMark = (mark: string): 'file' | 'dir' | 'link' | null => {
  const kind = mark.split(':')[0];
  return kind === 'file' || kind === 'dir' || kind === 'link' ? kind : null;
};
export const sizeOf = (mark: string): number => (kindOfMark(mark) === 'file' ? Number(mark.split(':')[1]) : 0);

/** A folder of the project that cannot be listed, as its mark: left out of the copies and named, as a file past the cap is. */
export const UNREAD = 'unread';
/** A file or folder the user's own permissions or flags keep Briefy from reading, or from removing. */
const refused = (e: Error): boolean => 'code' in e && (e.code === 'EACCES' || e.code === 'EPERM');

const exec = promisify(execFile);
/** How long `chflags` may take on one snapshot's copies. */
const UNFLAG_MS = 10_000;
/** The flags a person sets (Finder's Locked is `uchg`), cleared on Briefy's own copies only: a clone keeps them. */
const unflagged = async (path: string): Promise<void> => {
  // -R walks the copy, never a link in it (-P), and -h clears a link named here rather than what it points at.
  await tryCatch(() => exec('/usr/bin/chflags', ['-R', '-P', '-h', 'nouchg,nouappnd', path], { timeout: UNFLAG_MS }));
};
const inEdits = (path: string): boolean => resolve(path).startsWith(`${resolve(editsDir())}${sep}`);

/** **Briefy's own copies, removed**, whatever flag the clone carried over from the user's file: a locked copy refuses `rm`
 *  with EPERM, and node has no call that clears a flag, so only then, and only under `editsDir`, `chflags` clears the
 *  person's flags on the copy, and `rm` runs once more. Never throws: what stays is swept again at the next snapshot. */
export const removeKept = async (path: string): Promise<boolean> => {
  const gone = async (): Promise<Result<void, Error>> => tryCatch(() => rm(path, { recursive: true, force: true }));
  const first = await gone();
  if (first.ok) return true;
  if (!refused(first.error) || !inEdits(path) || process.platform !== 'darwin') return false;
  await unflagged(path);
  return (await gone()).ok;
};

/** **Sweep**: each snapshot older than a day, its copies and its manifest, at each snapshot and each start. A `^Z` after
 *  that says it is gone. */
export const sweepOld = async (now: number): Promise<void> => {
  for (const name of valuesOf(await tryCatch(() => readdir(editsDir())))) {
    if (!ID.test(idOf(name)) || backNow.has(idOf(name))) continue;
    const s = await tryCatch(() => lstat(join(editsDir(), name)));
    const snap = s.ok && (s.value.isDirectory() || name.endsWith('.json'));
    if (snap && now - s.value.mtimeMs >= SNAP_DAY_MS) await removeKept(join(editsDir(), name));
  }
};

/** Files named as `^Z` names them: the first few, and how many more. */
const NAMED = 3;
export const namesOf = (files: readonly string[]): string => `${files.slice(0, NAMED).join(', ')}${files.length > NAMED ? ` (+${String(files.length - NAMED)} more)` : ''}`;

/** What `^Z` reads to put a project back, kept beside the copies, never taken from the request that asks: each entry
 *  the line changed, as it was (`was`) and as the line left it (`after`) — and for a folder the line made, or made of a file, everything
 *  in it as the line left it (`held`), so later work in it is never taken. */
const entry = z.object({ path: z.string(), was: z.string(), after: z.string(), held: z.record(z.string(), z.string()).optional() });
/** `uncopied`: what the line changed of the files left out. `gone`: its copies were let go to bound the disk. */
export const manifest = z.object({ root: z.string(), command: z.string(), entries: z.array(entry), uncopied: z.array(z.string()).optional(), gone: z.literal(true).optional() });
export type Entry = z.infer<typeof entry>;
type Manifest = z.infer<typeof manifest>;
export const manifestOf = (id: string): string => join(editsDir(), `${id}.json`);

/** The bytes one manifest's copies hold, by the sizes its entries were listed at: none once they are let go. */
const keptBytes = (m: Manifest): number => (m.gone === true ? 0 : m.entries.reduce((n, e) => n + sizeOf(e.was), 0));
/** Every settled snapshot of `root` whose copies are still kept, oldest first. One being made or settled has no manifest yet. */
const keptOf = async (root: string): Promise<readonly { readonly id: string; readonly m: Manifest }[]> => {
  const names = valuesOf(await tryCatch(() => readdir(editsDir()))).filter((n) => n.endsWith('.json') && ID.test(idOf(n)));
  const read = await Promise.all(names.map(async (n) => tryCatch(async () => ({ id: idOf(n), at: (await lstat(join(editsDir(), n))).mtimeMs, m: manifest.parse(JSON.parse(await readFile(join(editsDir(), n), 'utf8'))) }))));
  return read.flatMap((r) => (r.ok ? [r.value] : [])).filter((r) => r.m.root === root && r.m.gone !== true).sort((a, b) => a.at - b.at);
};
/** **The bound on the disk**: while `root`'s kept copies add up past `KEPT_BYTES`, the oldest snapshot's go, and its
 *  manifest says so first, so its `^Z` says why. The newest stays, whatever it holds, and one being put back. */
export const letGo = async (root: string): Promise<void> => {
  const kept = await keptOf(root);
  let total = kept.reduce((n, k) => n + keptBytes(k.m), 0);
  for (const { id, m } of kept.slice(0, -1).filter((k) => !backNow.has(k.id))) {
    if (total <= KEPT_BYTES) return;
    total -= keptBytes(m);
    await writeOwnerOnly(manifestOf(id), JSON.stringify({ ...m, gone: true }));
    await removeKept(join(editsDir(), id));
  }
};

/** `rel` cloned into `dir`, forced: `unclonable` where the disk will not, `unread` where the file cannot be read, and then
 *  no half file is left. */
export const cloned = async (root: string, dir: string, rel: string): Promise<'kept' | 'unclonable' | 'unread'> => {
  const to = join(dir, rel);
  const made = await tryCatch(async () => {
    await mkdir(dirname(to), { recursive: true });
    await copyFile(join(root, rel), to, constants.COPYFILE_FICLONE_FORCE);
  });
  if (made.ok) return 'kept';
  await removeKept(to);
  // EPERM may be the disk refusing a clone of a file that reads fine: `copiedWhole` finds out.
  return 'code' in made.error && made.error.code === 'EACCES' ? 'unread' : 'unclonable';
};
/** `from` copied whole to `to`, cloned where the disk can: false where `from` cannot be read, which then has no copy. */
export const copiedWhole = async (from: string, to: string): Promise<boolean> => {
  const made = await tryCatch(() => copyFile(from, to, constants.COPYFILE_FICLONE));
  if (made.ok) return true;
  if (!refused(made.error)) throw made.error;
  await removeKept(to);
  return false;
};
/** The first of `rels` in `root` that can be read: the one that proves whether the disk clones. */
export const firstReadable = async (root: string, rels: readonly string[]): Promise<string | undefined> => {
  for (const rel of rels) if ((await tryCatch(() => access(join(root, rel), constants.R_OK))).ok) return rel;
  return undefined;
};
/** Whether `e`'s copy is there as it was listed: a link as a link, a file as a file of at least its listed size. A file
 *  can grow between its listing and its copy (a log being written), so a larger copy is held; one cut short or emptied
 *  is not. */
export const copyHeld = async (dir: string, e: Entry): Promise<boolean> => {
  const kind = kindOfMark(e.was), copy = kind === 'file' || kind === 'link' ? valueOr(await tryCatch(() => lstat(join(dir, e.path))), null) : undefined;
  return copy === undefined || (kind === 'link' ? copy?.isSymbolicLink() === true : copy?.isFile() === true && copy.size >= sizeOf(e.was));
};
/** `run`, a `^Z` of snapshot `id`, with the sweep and the bound kept off that snapshot until it ends. */
export const whileBack = async <T>(id: string, run: () => Promise<T>): Promise<T> => {
  backNow.add(id);
  try {
    return await run();
  } finally {
    backNow.delete(id);
  }
};

/** **What was, put back at `at`**: `make` writes it beside `at`, so a copy gone or cut short stops it with `at`
 *  untouched and no half file left, and it is renamed over `at`, so `at` is never missing; only a folder in the way
 *  goes first. Where the rename fails with `at` gone, the side file is the only version left, so it stays and the
 *  error names it. */
export const swapIn = async (at: string, make: (beside: string) => Promise<void>): Promise<void> => {
  const beside = join(dirname(at), `.${randomUUID()}`), there = await tryCatch(() => lstat(at));
  const made = await tryCatch(() => make(beside));
  if (!made.ok) await rm(beside, { force: true });
  if (!made.ok) throw made.error;
  const moved = await tryCatch(async () => {
    if (there.ok && there.value.isDirectory()) await rm(at, { recursive: true, force: true });
    // The side file is Briefy's own: where a lock came along with its copy, it is cleared there, never on `at`.
    const first = await tryCatch(() => rename(beside, at));
    if (first.ok) return;
    if (!refused(first.error) || process.platform !== 'darwin') throw first.error;
    await unflagged(beside);
    await rename(beside, at);
  });
  if (moved.ok) return;
  const stands = (await tryCatch(() => lstat(at))).ok;
  if (stands) await rm(beside, { force: true });
  throw new Error(stands ? moved.error.message : `${moved.error.message}; what was there is kept at ${beside}`);
};
