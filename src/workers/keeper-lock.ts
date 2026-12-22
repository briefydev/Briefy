// The kernel's lock serializes holders before either removes a stale socket.
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { OWNER_ONLY } from '../core/paths.js';
import { LOCK_EX, LOCK_NB, lockAlone, native, type HeldLock } from '../core/flock.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { Place } from './keeper-place.js';

const OTHER_ACCESS = 0o077;
type LockError = { readonly kind: 'busy' | 'invalid'; readonly message: string };
export type Lifetime = { readonly fd: number; readonly close: () => void };
const invalidLock = (message: string): Result<never, LockError> => err({ kind: 'invalid', message });

/** An inherited descriptor fences the actual native owner AND its children. Never unlink a lifetime lock. */
export const lifetimeLock = async (file: string): Promise<Result<Lifetime, LockError>> => {
  if (process.platform !== 'darwin') return invalidLock('Native Codex lifetime fencing is not proven on this platform yet.');
  const lib = await native();
  if (!lib.ok) return invalidLock('Native Codex lifetime fencing is unavailable; restart Briefy on its supported runtime.');
  const fileOpened = attempt(() => openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, OWNER_ONLY));
  if (!fileOpened.ok) return invalidLock(`Briefy cannot open its native lifetime lock: ${fileOpened.error.message}`);
  const fd = fileOpened.value;
  const checked = attempt(() => {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & OTHER_ACCESS) !== 0) throw new Error('Briefy’s lifetime lock must be a private regular file owned by you. Restore that file and retry.');
    return lib.value.flock(fd, LOCK_EX | LOCK_NB);
  });
  if (!checked.ok || checked.value !== 0) {
    closeSync(fd);
    if (checked.ok && checked.value === lib.value.busy) return err({ kind: 'busy', message: 'Briefy’s Codex owner is still running or closing; wait and retry.' });
    return invalidLock(checked.ok ? `Briefy’s native lifetime fence failed (errno ${String(checked.value)}). Restore access to the profile folder and retry.` : checked.error.message);
  }
  let closed = false;
  return ok({ fd, close: () => {
    if (closed) return;
    closed = true;
    closeSync(fd);
  } });
};

/** Whether a process has this pid. */
export const alive = (pid: number): boolean => attempt(() => process.kill(pid, 0)).ok;

/** The pid a pid file names: null where there is no file, and an error where it is there and names none — which
 *  nobody may take for a holder gone. */
export const pidIn = async (file: string): Promise<Result<number | null, string>> => {
  const read = await tryCatch(() => readFile(file, 'utf8'));
  if (!read.ok) return 'code' in read.error && read.error.code === 'ENOENT' ? ok(null) : err(read.error.message);
  const pid = Number(read.value);
  return Number.isSafeInteger(pid) && pid > 0 ? ok(pid) : err(`${file} names no pid`);
};

/** **The holder's own lock** (`keeper-place.ts`): one holder of a protocol at a time, by the kernel's word, which drops
 *  the lock when its holder ends however it ends — so nothing a killed holder left is ever read to decide. Null where
 *  another holder has it. A holder from before this lock made a pid file instead (`place.lock`) and removes it as it
 *  ends: one still alive is left its rooms, by the starter that holds the kernel's lock, so no two read that file at
 *  once; a dead one's file goes. A machine that cannot lock says so and goes on: its socket is then the only word. */
export const keeperLock = async (place: Pick<Place, 'flock' | 'lock'>, log: (line: string) => void): Promise<HeldLock | null> => {
  const taken = await lockAlone(place.flock);
  if (!taken.ok) log(`${taken.error}: nothing but the socket keeps a second room holder from this home`);
  else if (taken.value === null) return null;
  const held: HeldLock = taken.ok && taken.value !== null ? taken.value : { release: () => Promise.resolve() };
  const before = await pidIn(place.lock);
  if (before.ok && (before.value === null || !alive(before.value))) {
    await rm(place.lock, { force: true });
    return held;
  }
  await held.release();
  return null;
};
