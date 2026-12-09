// **A check keeps the files it makes.** Work whose result is a file — a rendered video, a built workbook, a deck — left
// nothing behind: Briefy saves a task's work as commits, a finished file is not one, and its worktree is removed. So a
// check in `.briefy.json` may name the files a green run leaves in the checkout (`keeps`), and each is copied into
// Briefy's own store under the SHA-256 of its bytes (`paths.artifacts`) and said on the check's verdict
// (`task.verified`, `kept`). The verdict then names that exact file: the fingerprint is where it is kept.
//
// **The file is the worker's code's word, and the daemon reads it outside the jail.** A process the check left behind,
// or the worker itself while the progress watch runs the gate, can change what a path names between one look and the
// next: a link to a key file put where the video stood would be copied into the store as "the video" (the review of
// this change, 2026-11-28). So the file is opened once, never through a link, and everything after is asked of that
// one open file: that it is a plain file with no second name, small enough, and the very file the checkout holds at
// that path. Its bytes are then read once — hashed and written as they are read — so what is stored is what the
// fingerprint names, and it is the stored copy that is measured, never the checkout's file again.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, stat, utimes, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { featureOff, FILES_OFF } from '../core/config.js';
import type { KeptFacts, KeptFile } from '../core/events.js';
import { paths } from '../core/paths.js';
import type { DeclaredKeep } from '../core/prefer.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { inSeries } from '../core/series.js';
import { oneAtATime } from '../core/serialize.js';
import { fileSize, keptMiss } from '../core/words.js';
import type { DeclaredCheck } from './checks.js';
import { codeOf } from './preview.js';
import { declaresMeasures, factsOf, measurable, measuresFit, missesOf, SHEET, sheetOf, type Probe } from './kept-facts.js';
import type { Check } from './verify.js';

const KB = 1024;
const GB = KB * KB * KB;
/** The most one kept file may weigh. A guess, not a measurement: an hour of 1080p video at a delivery bitrate is 3 to
 *  4 GB, and a file past this is more likely a mistake in the build than a deliverable. */
const KEPT_MAX_GB = 8;
const KEPT_MAX_BYTES = KEPT_MAX_GB * GB;
/** The first letters of a fingerprint, as a folder: a store of many files stays listable. */
const FAN = 2;
/** Where a copy is written before its fingerprint is known, inside the store so the move into place is one rename. */
const PARTS = 'parts';
/** How much of a file is read, hashed and written at a time. */
const CHUNK_BYTES = KB * KB;
/** A stored file and its parts are the owner's alone. */
const OWNER_ONLY = 0o600;

const within = (root: string, path: string): boolean => path === root || path.startsWith(`${root}${sep}`);

/** A path as the declaration wrote it, or why it cannot name a file of the checkout. */
const named = (path: string): Result<string, string> => {
  const plain = normalize(path);
  return isAbsolute(plain) || plain === '..' || plain.startsWith(`..${sep}`) ? err(`its declaration names ${path}, which is not a path inside the checkout`) : ok(plain);
};

/** Where kept files go and the most one may weigh — Briefy's own store and limit, or a test's — and how a file is
 *  measured: a program run in a jail of the stored copy's own (`kept-facts.ts`). With no probe nothing is measured. */
type Keeping = { readonly store?: string; readonly maxBytes?: number; readonly probe?: Probe; /** Briefy's own config unless a test names another. */ readonly config?: string };

/** A declared entry as the path with what it is declared to be: a bare path declares nothing more. */
const keepOf = (entry: string | DeclaredKeep): DeclaredKeep => (typeof entry === 'string' ? { file: entry } : entry);

/** **Whether the open file may be kept** — asked of the file that is open, never of its path again: a plain file, with
 *  no second name anywhere (a hard link to a file outside the checkout reads as a file of it), small enough, and the
 *  very file the checkout's own path leads to once every link on the way is followed. null where it may. */
const refusal = async (o: { readonly cwd: string; readonly file: string; readonly path: string; readonly maxBytes: number }, handle: FileHandle): Promise<string | null> => {
  const at = await handle.stat();
  if (!at.isFile()) return `${o.path} is not a file; only a plain file is kept`;
  if (at.nlink !== 1) return `${o.path} has a second name elsewhere; only a file that is the checkout’s alone is kept`;
  if (at.size > o.maxBytes) return `${o.path} is ${fileSize(at.size)}, past the ${fileSize(o.maxBytes)} a kept file may be`;
  const there = await tryCatch(async () => { const [root, real] = [await realpath(o.cwd), await realpath(o.file)]; return { root, real, is: await stat(real) }; });
  return there.ok && within(there.value.root, there.value.real) && there.value.is.dev === at.dev && there.value.is.ino === at.ino ? null : `${o.path} does not lie in the checkout itself; only a file of the checkout is kept`;
};

/** Why the file could not be opened, in the words a check's line says. */
const unopened = (path: string, error: Error): string =>
  codeOf(error) === 'ENOENT' ? `it made no ${path}` : codeOf(error) === 'ELOOP' ? `${path} is a link; only a plain file is kept` : `${path} could not be opened: ${error.message}`;

/** The declared file, opened once and found fit to keep, or why not. Never through a link at its own name, and never
 *  waiting on a pipe put there in its place: both fail here, at the open. */
const opened = async (cwd: string, path: string, maxBytes: number): Promise<Result<{ readonly handle: FileHandle; readonly plain: string }, string>> => {
  const plain = named(path);
  if (!plain.ok) return plain;
  const file = join(cwd, plain.value);
  const handle = await tryCatch(() => open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  if (!handle.ok) return err(unopened(path, handle.error));
  const why = await tryCatch(() => refusal({ cwd, file, path, maxBytes }, handle.value));
  if (why.ok && why.value === null) return ok({ handle: handle.value, plain: plain.value });
  await handle.value.close();
  return err(why.ok ? why.value ?? '' : `${path} could not be read: ${why.error.message}`);
};

/** The open file's bytes, read once: hashed and written to `part` as they are read, and never past `maxBytes` — a file
 *  that grows under the read stops there. What comes back is what was written: its fingerprint and its size. */
const copied = async (from: FileHandle, part: string, maxBytes: number): Promise<Result<{ readonly sha256: string; readonly bytes: number }, string>> => {
  const to = await open(part, 'wx', OWNER_ONLY);
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  const each = async (): Promise<Result<number, string>> => {
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await from.read(buffer, 0, CHUNK_BYTES, null);
      if (bytesRead === 0) return ok(bytes);
      bytes += bytesRead;
      if (bytes > maxBytes) return err(`grew past the ${fileSize(maxBytes)} a kept file may be while it was read`);
      hash.update(buffer.subarray(0, bytesRead));
      const { bytesWritten } = await to.write(buffer, 0, bytesRead);
      if (bytesWritten !== bytesRead) return err(`could not be kept: ${String(bytesWritten)} of ${String(bytesRead)} bytes were written`);
    }
  };
  const bytes = await tryCatch(each);
  const closed = await tryCatch(() => to.close());
  if (!bytes.ok || !closed.ok) return err(`could not be kept: ${(bytes.ok ? closed.ok ? '' : closed.error.message : bytes.error.message)}`);
  return bytes.value.ok ? ok({ sha256: hash.digest('hex'), bytes: bytes.value.value }) : bytes.value;
};

/** **The copy's own measures, held against the declaration.** No facts for a kind Briefy does not measure; a
 *  declaration of measures nobody can take here is the check's failure too, since nothing stood behind it. */
const measured = async (keep: DeclaredKeep, part: string, probe: Probe | undefined): Promise<Result<{ readonly facts?: KeptFacts }, string>> => {
  const asked = declaresMeasures(keep);
  if (probe === undefined || !measurable(keep.file) || !measuresFit(keep)) return asked ? err(`${keep.file} is declared with measures Briefy cannot take of this kind of file`) : ok({});
  const facts = await factsOf(probe, part);
  if (!facts.ok) return asked ? err(`${keep.file} ${facts.error}`) : ok({});
  const misses = missesOf(facts.value, keep);
  return misses.length === 0 ? ok({ facts: facts.value }) : err(`${keep.file} ${misses.join('; ')}`);
};

/** **One fingerprint's folder, one at a time** (the review of PR #514): a keep's look at it and its new time (`placed`),
 *  and the store's sweep's last look at it and its removal (`kept-retention.ts removed`). Keyed by the fingerprint, never
 *  by a path, which each side spells its own way: the store's own, or its real one. The lock order: this lock is the
 *  innermost. Neither side takes another lock while it holds this one, and the sweep holds none around it, so no wait
 *  can go round in a circle, whatever lock a keep's caller holds. Whichever side comes first finishes whole: a keep first
 *  makes the folder new, and the sweep, reading its time again, leaves it; a sweep first removes the folder, and the keep
 *  finds it gone and moves its own copy in. */
export const keptLock = <T>(sha256: string, work: () => Promise<T>): Promise<T> => oneAtATime(`kept\0${sha256}`, work);

/** One file moved to where its fingerprint keeps it, unless one is there already: the same bytes, or an earlier sheet of
 *  them, and neither is replaced. Only a plain file is moved — the sheet is a jailed program's. Bytes kept again make
 *  their folder's time now: the store's sweep never takes a folder its own time puts inside the month
 *  (`kept-retention.ts`), so a task that keeps them again is not swept from under before its verdict is written. The look
 *  and the new time are one step under the folder's lock (`keptLock`); a folder gone by then takes this copy, and a time
 *  that cannot be set otherwise keeps the file all the same. */
const placed = async (from: string, to: string, sha256: string): Promise<boolean> => {
  const made = await tryCatch(() => lstat(from));
  if (!made.ok || !made.value.isFile()) return false;
  return keptLock(sha256, async () => {
    if ((await tryCatch(() => lstat(to))).ok) {
      const now = new Date(), touched = await tryCatch(() => utimes(dirname(to), now, now));
      if (touched.ok || codeOf(touched.error) !== 'ENOENT') return true;
    }
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    return true;
  });
};

/** Where a film's fingerprint puts it and its sheet, as the verdict says them: paths under the store, never the
 *  machine's own — an event travels to every client, a phone among them, and a home folder's path names its owner.
 *  A take's save finds a record with no `at` by it too (`kept-saved.ts`). */
export const placeOf =(file: Pick<KeptFile, 'path' | 'sha256'>): { readonly at: string; readonly sheet: string } => {
  const folder = join(file.sha256.slice(0, FAN), file.sha256);
  return { at: join(folder, basename(file.path)), sheet: join(folder, SHEET) };
};

/** **One open file, kept.** Copied once into a room of this keeping's own, measured there — the copy readable to the
 *  measuring programs and never writable (`kept-probe.ts`) — and moved to where its fingerprint puts it only once it is
 *  accepted. A file refused leaves the store as it was: the room goes, and no other keeping's folder is touched (the
 *  second read of this change, 2026-11-29: a refusal that removed the fingerprint's folder took with it the same
 *  bytes another task had kept). */
const keptFrom = async (keep: DeclaredKeep, from: { readonly handle: FileHandle; readonly plain: string }, { store = paths.artifacts, maxBytes = KEPT_MAX_BYTES, probe }: Keeping): Promise<Result<KeptFile, string>> => {
  const room = join(store, PARTS, randomUUID()), part = join(room, basename(from.plain));
  await mkdir(room, { recursive: true });
  const kept = await tryCatch(async (): Promise<Result<KeptFile, string>> => {
    const copy = await copied(from.handle, part, maxBytes);
    if (!copy.ok) return err(`${keep.file} ${copy.error}`);
    const seen = await measured(keep, part, probe);
    if (!seen.ok) return seen;
    const sheet = seen.value.facts === undefined || probe === undefined ? null : await sheetOf(probe, part, seen.value.facts);
    const place = placeOf({ path: from.plain, sha256: copy.value.sha256 });
    await placed(part, join(store, place.at), copy.value.sha256);
    const sheeted = sheet !== null && (await placed(sheet, join(store, place.sheet), copy.value.sha256));
    return ok({ path: from.plain, ...copy.value, at: place.at, ...seen.value, ...(sheeted ? { sheet: place.sheet } : {}) });
  });
  await rm(room, { recursive: true, force: true });
  return kept.ok ? kept.value : err(`${keep.file} could not be kept: ${kept.error.message}`);
};

/** One declared file, kept: its fingerprint, its size, its measures and the copy in the store — or why it is not kept. */
const keepOne = async (cwd: string, keep: DeclaredKeep, o: Keeping): Promise<Result<KeptFile, string>> => {
  const from = await opened(cwd, keep.file, o.maxBytes ?? KEPT_MAX_BYTES);
  if (!from.ok) return from;
  const kept = await keptFrom(keep, from.value, o);
  await from.value.handle.close();
  return kept;
};

/** **A green check, with the files it is declared to keep.** Untouched where it keeps none, did not pass, ran nothing
 *  or was not run, and where a receipt already carries what that run kept. One file not kept turns the check red, in
 *  the check's own name: its command exited 0 and the work it stands for is not there. Made files off: none kept, said. */
export const keeping = async (cwd: string, declared: Pick<DeclaredCheck, 'name' | 'keeps'>, ran: Check, o: Keeping = {}): Promise<Check> => {
  if (declared.keeps === undefined || !ran.ok || ran.ungated === true || ran.unrun === true || ran.notChecked === true || ran.kept !== undefined) return ran;
  if (await featureOff('files', o.config)) return { ...ran, evidence: `${ran.evidence}\n· ${FILES_OFF}` };
  const each = await inSeries(declared.keeps, (entry) => keepOne(cwd, keepOf(entry), o));
  const kept = each.flatMap((one) => (one.ok ? [one.value] : []));
  const [missed] = each.flatMap((one) => (one.ok ? [] : [one.error]));
  return missed === undefined ? { ...ran, kept } : { ...ran, ok: false, evidence: `${keptMiss(declared.name, missed)}\n${ran.evidence}` };
};

/** Whether every file a pass says it kept is still in the store: a receipt whose files are gone proves nothing kept
 *  (`receipts.ts`), so its check runs again and keeps them anew. */
export const stillKept = async (kept: readonly KeptFile[], store: string = paths.artifacts): Promise<boolean> =>
  (await Promise.all(kept.map(async (file) => (await tryCatch(() => lstat(join(store, file.at ?? placeOf(file).at)))).ok))).every(Boolean);
