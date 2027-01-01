// A dropped file's copy in its project, made the one safe way. What is copied, and where, is `project-files.ts`'s.
//
// A copy, never a move and never over a file: a clone where the disk can share the bytes, a real copy with its progress
// said where it cannot (another disk) — each made whole under a hidden name beside its place, and only then given its
// own, so a stop mid-copy leaves no part of a clip under its name. What fails is taken back, and only what this copy made.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, statfs, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { err, ok, tryCatch, valuesOf, type Result } from '../core/result.js';
import { fileSize } from '../core/words.js';
import { living } from '../pid.js';
import { codeOf } from './preview.js';
import type { Placed } from './project-files.js';

/** How much of a file is read or written at a time. */
export const CHUNK = 1_048_576;
/** How many times a long copy says how far it is. */
const STEPS = 10;

/** What keeps a file from Briefy most often on a Mac, and the way past it. */
export const NOT_LET = 'macOS may be keeping it from Briefy — System Settings → Privacy & Security → Files and Folders, allow your terminal';

/** A file's error as a person acts on it, never the machine's words, which name its whole path. */
export const unreadable = (e: Error): string => {
  const code = codeOf(e);
  if (code === 'EACCES' || code === 'EPERM') return NOT_LET;
  if (code === 'ENOSPC') return 'the disk is full';
  if (code === 'EEXIST' || code === 'ENOTDIR') return 'a file in the project is in the way of its name';
  return code === 'ENOENT' ? 'it is not there any more' : 'it could not be read';
};

/** What a copy asks of the disks: which disk a path is on, and how much a disk has free. */
export type Disks = { readonly disk: (path: string) => Promise<number>; readonly free: (path: string) => Promise<number> };
/** The nearest folder that is there, at or above `path`: where a folder not made yet will be made. */
export const nearest = async (path: string): Promise<string> => {
  for (let at = path; ; at = dirname(at)) {
    if ((await tryCatch(() => stat(at))).ok || dirname(at) === at) return at;
  }
};
export const DISKS: Disks = {
  disk: async (path) => (await stat(path)).dev,
  free: async (path) => {
    const s = await statfs(path);
    return s.bavail * s.bsize;
  },
};

/** Every byte of one file into another made for it here, saying how far it is as it goes. */
const pumped = async (from: FileHandle, into: FileHandle, step: (bytes: number) => void): Promise<void> => {
  const chunk = Buffer.alloc(CHUNK);
  for (let read = await from.read(chunk, 0, CHUNK, null); read.bytesRead > 0; read = await from.read(chunk, 0, CHUNK, null)) {
    await into.write(chunk, 0, read.bytesRead);
    step(read.bytesRead);
  }
};

/** A real copy, from another disk: the new file is made by this copy (`wx`, never over one) and taken back if it fails. */
const streamed = async (source: string, to: string, step: (bytes: number) => void): Promise<void> => {
  const from = await open(source, 'r');
  try {
    const into = await open(to, 'wx');
    const wrote = await tryCatch(() => pumped(from, into, step));
    await into.close();
    if (!wrote.ok) {
      await rm(to, { force: true });
      throw wrote.error;
    }
  } finally {
    await from.close();
  }
};

/** Where a disk has no hard links it says so (exFAT: ENOTSUP, or EPERM): the name is then taken by an empty file first. */
export const NO_LINKS: ReadonlySet<string> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/** **The whole copy given its name** (the review of 2026-11-29: a stop mid-copy left part of a clip under its own name): a
 *  link, which never replaces a file (link(2): "EEXIST The link named by path2 already exists"); where the disk has no
 *  links, an empty file made only where none is (O_EXCL) and the copy renamed onto that file of Briefy's own. */
const named = async (temp: string, to: string): Promise<void> => {
  const linked = await tryCatch(() => link(temp, to));
  if (linked.ok) {
    await tryCatch(() => rm(temp, { force: true }));
    return;
  }
  if (!NO_LINKS.has(codeOf(linked.error))) throw linked.error;
  const held = await open(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
  await held.close();
  const moved = await tryCatch(() => rename(temp, to));
  if (moved.ok) return;
  await rm(to, { force: true });
  throw moved.error;
};

/** One file to its place: copied whole into a hidden temporary beside it — a clone on the same disk (the kernel's own copy
 *  where the disk cannot share bytes), a real copy with progress from another — then named (`named`). Neither replaces a
 *  file that is there, and a copy that fails leaves no temporary behind. */
const copiedOne = async (p: Placed, to: string, o: { readonly disks: Disks; readonly step: (bytes: number) => void }): Promise<void> => {
  await mkdir(dirname(to), { recursive: true });
  const temp = join(dirname(to), `.briefy-${String(process.pid)}-${randomUUID()}.part`);
  const made = await tryCatch(async () => {
    if ((await o.disks.disk(p.source)) !== (await o.disks.disk(dirname(to)))) await streamed(p.source, temp, o.step);
    else await copyFile(p.source, temp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE).then(() => { o.step(p.bytes); });
    await named(temp, to);
  });
  if (made.ok) return;
  await rm(temp, { force: true });
  throw made.error;
};

/** The files a copy-in copies into the project. */
export const copying = (placed: readonly Placed[]): readonly Placed[] => placed.filter((p) => p.copy);

/** A copy's hidden temporary, as `copiedOne` names it and a save of a made file does (`kept-saved.ts`):
 *  `.briefy-<pid>-<id>.part` — never counted as a file of the project's, never shown. */
const TEMP = /^\.briefy-(\d+)-[\da-f-]+\.part$/u;
/** The names in a folder, or none where it cannot be listed. */
export const namesIn = async (folder: string): Promise<readonly string[]> => valuesOf(await tryCatch(() => readdir(folder)));
/** **What a copy cut short left** (the review of 2026-11-29): a temporary whose daemon is gone — a quit, a crash, a restart
 *  mid-copy — as a plain file. One of this daemon's, or of any living one, is a copy still going, and stays. */
export const leftOver = async (at: string): Promise<boolean> => {
  const pid = Number(TEMP.exec(basename(at))?.[1] ?? 0);
  if (pid <= 0 || pid === process.pid || living(pid)) return false;
  const seen = await tryCatch(() => lstat(at));
  return seen.ok && seen.value.isFile();
};
/** Each of these folders' temporaries a copy cut short left, removed — nothing else in them. */
const swept = async (folders: readonly string[]): Promise<void> => {
  for (const folder of folders) for (const name of await namesIn(folder)) if (await leftOver(join(folder, name))) await tryCatch(() => rm(join(folder, name), { force: true }));
};

/** The temporaries a copy cut short left in these folders, where each is a folder of the project's (never `.git`) that
 *  holds nothing else; null where anything else is there. */
const onlyLeftOvers = async (dirs: readonly string[]): Promise<readonly string[] | null> => {
  const found: string[] = [];
  for (const dir of dirs) {
    const seen = await tryCatch(() => lstat(dir));
    if (basename(dir) === '.git' || !seen.ok || !seen.value.isDirectory()) return null;
    const inside = (await namesIn(dir)).map((name) => join(dir, name));
    for (const at of inside) if (!(await leftOver(at))) return null;
    found.push(...inside);
  }
  return found;
};

/** **A project folder that holds nothing but what a copy cut short left, taken back** (the review of 2026-11-29: a quit
 *  mid-copy left `Spring Sale` looking empty with 1.6 GB hidden in it, and the next line was offered `Spring Sale 2`): no
 *  `.git` in it, and in each of its folders only temporaries whose daemon is gone. Those are removed, then each folder only
 *  while empty. True where the folder is gone, so its name is free again; anything else there, and nothing is touched. */
export const leftBehind = async (folder: string): Promise<boolean> => {
  const dirs = (await namesIn(folder)).map((name) => join(folder, name));
  const temps = await onlyLeftOvers(dirs);
  if (temps === null || temps.length === 0) return false;
  await Promise.all(temps.map((at) => rm(at, { force: true })));
  for (const dir of dirs) await tryCatch(() => rmdir(dir));
  return (await tryCatch(() => rmdir(folder))).ok;
};

/** How a copy-in goes: who hears how far a long copy is, and the disks it asks (the machine's own, but in a test). */
type Copying = { readonly progress?: (text: string) => void; readonly disks?: Disks; /** The call's stop, heard before each file. */ readonly signal?: AbortSignal };

/** What a copy-in stopped before it was kept answers (`project-files.ts`): its copies are taken back. */
export const COPY_STOPPED = 'tool call cancelled — nothing was copied';

/** The files copied in, each to its place, once each folder they go into has lost what a copy cut short left (`swept`).
 *  One that fails takes back every copy this call made — never a file it did not make — and says which and why. */
export const copiedInto = async (project: string, placed: readonly Placed[], o: Copying = {}): Promise<Result<number, string>> => {
  const total = copying(placed).reduce((n, p) => n + p.bytes, 0);
  await swept([...new Set(copying(placed).map((p) => dirname(join(project, p.at))))]);
  const made: string[] = [];
  let done = 0;
  let said = 0;
  for (const p of copying(placed)) {
    // **The copy hears the stop**: between files, and every copy made so far is taken back.
    if (o.signal?.aborted === true) {
      await Promise.all(made.map((m) => rm(m, { force: true })));
      return err(COPY_STOPPED);
    }
    const to = join(project, p.at);
    const copied = await tryCatch(() => copiedOne(p, to, { disks: o.disks ?? DISKS, step: (bytes) => {
      done += bytes;
      const step = total === 0 ? STEPS : Math.floor((done / total) * STEPS);
      if (step > said && step < STEPS) o.progress?.(`copying ${basename(p.source)} · ${fileSize(done)} of ${fileSize(total)}`);
      said = Math.max(said, step);
    } }));
    if (!copied.ok) {
      await Promise.all(made.map((m) => rm(m, { force: true })));
      return err(`${basename(p.source)} could not be copied — ${unreadable(copied.error)}; nothing was copied`);
    }
    made.push(to);
  }
  return ok(made.length);
};

/** A first commit that failed for good in a folder Briefy made, taken back: the `.git` git made there a moment ago, and the
 *  ignore file Briefy wrote — while it still holds what Briefy wrote (`ignore`). */
const unborn = async (folder: string, ignore: string): Promise<void> => {
  await rm(join(folder, '.git'), { recursive: true, force: true });
  const kept = await tryCatch(() => readFile(join(folder, '.gitignore'), 'utf8'));
  if (kept.ok && ignore !== '' && kept.value === ignore) await rm(join(folder, '.gitignore'), { force: true });
};

/** **A project folder made a moment ago, taken back** where filling it failed, or its first commit did for good
 *  (`made-project.ts`, `ignore`: that birth's ignore file): what Briefy made there — its safety net, then the copies — then
 *  each folder in it, only while empty, so nothing anyone put there meanwhile goes. True where the folder is gone. */
export const emptied = async (folder: string, placed: readonly Placed[], o: { readonly copied: boolean; readonly ignore?: string }): Promise<boolean> => {
  if (o.ignore !== undefined) await unborn(folder, o.ignore);
  if (o.copied) await Promise.all(copying(placed).map((p) => rm(join(folder, p.at), { force: true })));
  for (const dir of new Set(placed.map((p) => dirname(p.at)))) await tryCatch(() => rmdir(join(folder, dir)));
  const gone = await tryCatch(() => rmdir(folder));
  return gone.ok || codeOf(gone.error) === 'ENOENT';
};
