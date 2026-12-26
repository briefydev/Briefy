// What Briefy needs in a file of the user's own where a CLI takes it from nowhere else, there only while a session needs it.
// Sessions of several Briefy processes share it: each holds a lock the kernel drops with its process, and the last one takes
// the entry out. A process that ended without that leaves its mark, by which the next one sees that the entry is still there.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lockAlone, lockHeld, type HeldLock } from '../core/flock.js';
import { OWNER_ONLY_DIR, paths, writeWholeWhile } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { isMissing } from './goose-providers.js';
import { isThere } from './own-links.js';
import { readIn } from './room-home.js';

/** A text of null is no file. Undefined: there is no telling how, so nothing is written. */
export type LentEntry = {
  /** Whose it is, as a folder's name. */
  readonly cli: string;
  readonly file: string;
  readonly put: (text: string | null) => string | undefined;
  readonly cut: (text: string) => string | null | undefined;
};
export type Lent = {
  /** Taken out with the last session that needs it; why where it could not be. */
  readonly close: () => Promise<Result<void, string>>;
  /** Put back where another program wrote the file without it. */
  readonly back: () => Promise<Result<void, string>>;
};

const HELD = '.held';
/** How long a change waits for another process's, and how often it looks. */
const WAIT_MS = 5000, LOOK_MS = 20;
/** How often the file is read again where another program wrote it meanwhile. */
const READS = 5;

const placeOf = ({ cli }: Pick<LentEntry, 'cli'>): string => join(paths.home, 'lent', cli);
/** One change at a time, whichever process makes it. */
const alone = async <T>(e: LentEntry, change: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const made = await tryCatch(() => mkdir(placeOf(e), { recursive: true, mode: OWNER_ONLY_DIR }));
  if (!made.ok) return err(made.error.message);
  for (let waited = 0; waited <= WAIT_MS; waited += LOOK_MS) {
    const lock = await lockAlone(join(placeOf(e), 'change.lock'));
    if (!lock.ok) return lock;
    if (lock.value === null) { await delay(LOOK_MS); continue; }
    const done = await tryCatch(change);
    await lock.value.release();
    return done.ok ? done.value : err(done.error.message);
  }
  return err('another Briefy is changing it');
};

/** The file's text, null for no file. A link that leads nowhere is not read as none: a file would take its place. */
const textOf = async (file: string): Promise<Result<string | null, string>> => {
  const read = await tryCatch(() => readFile(file, 'utf8'));
  if (read.ok) return read;
  return isMissing(read.error) && !(await tryCatch(() => lstat(file))).ok ? ok(null) : err(read.error.message);
};
/** Read in the same step as the write that follows, so no other work of this process comes between the two. */
const same = (file: string, text: string | null): boolean => { const now = readIn(file); return now.ok ? now.value === text : text === null && isMissing(now.error); };
/** The file as `to` makes it, and nothing of what another program wrote meanwhile lost. Whether it changed. */
const changed = async (file: string, to: (text: string | null) => string | null | undefined): Promise<Result<boolean, string>> => {
  for (let n = 0; n < READS; n += 1) {
    const read = await textOf(file);
    if (!read.ok) return read;
    const now = read.value, next = to(now);
    if (next === undefined) return err('it is not written as Briefy knows it');
    if (next === now) return ok(false);
    const written = await tryCatch(async () => {
      if (next !== null) return writeWholeWhile(file, next, () => same(file, now));
      if (!same(file, now)) return false;
      await rm(file);
      return true;
    });
    if (!written.ok) return err(written.error.message);
    if (written.value) return ok(true);
  }
  return err('another program keeps writing it');
};
const putIn = (e: LentEntry): Promise<Result<boolean, string>> => changed(e.file, e.put);
const takenOut = (e: LentEntry): Promise<Result<boolean, string>> => changed(e.file, (text) => (text === null ? null : e.cut(text)));

const marksIn = async (place: string): Promise<readonly string[]> => {
  const names = await tryCatch(() => readdir(place));
  return names.ok ? names.value.filter((name) => name.endsWith(HELD)).map((name) => join(place, name)) : [];
};
/** The entry taken out where no session is left, and then the marks of those that ended. They stay where it could not be, so
 *  the next start tries again. */
const settled = async (e: LentEntry): Promise<Result<void, string>> => {
  const marks = await marksIn(placeOf(e));
  // One that cannot be asked about counts as held.
  for (const mark of marks) if (await lockHeld(mark) !== false) return ok(undefined);
  if (marks.length === 0) return ok(undefined);
  const out = await takenOut(e);
  if (!out.ok) return out;
  for (const mark of marks) await rm(mark, { force: true });
  return ok(undefined);
};

/** The entry put in for one session. */
export const lend = async (e: LentEntry): Promise<Result<Lent, string>> => {
  const mark = join(placeOf(e), `${randomUUID()}${HELD}`);
  const release = async (held: HeldLock): Promise<Result<void, string>> => { await held.release(); return settled(e); };
  const lent = await alone(e, async (): Promise<Result<HeldLock, string>> => {
    const held = await lockAlone(mark);
    if (!held.ok) return held;
    if (held.value === null) return err(`${mark} is taken`);
    const put = await putIn(e);
    if (put.ok) return ok(held.value);
    await held.value.release();
    await rm(mark, { force: true });
    return put;
  });
  if (!lent.ok) return lent;
  let closed: Promise<Result<void, string>> | null = null;
  return ok({
    close: () => closed ??= alone(e, () => release(lent.value)),
    back: async () => {
      const read = await textOf(e.file);
      if (closed !== null || (read.ok && e.put(read.value) === read.value)) return ok(undefined);
      const put = await alone(e, () => (closed === null ? putIn(e) : Promise.resolve(ok(false))));
      return put.ok ? ok(undefined) : put;
    },
  });
};

/** Takes out what a Briefy that ended without a word left in the file. */
export const lentBack = async (e: LentEntry): Promise<Result<void, string>> => (await isThere(placeOf(e)) && (await marksIn(placeOf(e))).length > 0 ? alone(e, () => settled(e)) : ok(undefined));
