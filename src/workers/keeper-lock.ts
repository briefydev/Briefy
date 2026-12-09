// An exclusive owner file serializes holders before either removes a stale socket.
import { closeSync, constants, fstatSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { OWNER_ONLY } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';

const OTHER_ACCESS = 0o077;
const LOCK_EX = 2;
const LOCK_NB = 4;
const WOULD_BLOCK = 35;
type LockError = { readonly kind: 'busy' | 'invalid'; readonly message: string };
export type Lifetime = { readonly fd: number; readonly close: () => void };
const invalidLock = (message: string): Result<never, LockError> => err({ kind: 'invalid', message });

/** An inherited descriptor fences the actual native owner AND its children. Never unlink a lifetime lock. */
export const lifetimeLock = async (file: string): Promise<Result<Lifetime, LockError>> => {
  if (process.platform !== 'darwin') return invalidLock('Native Codex lifetime fencing is not proven on this platform yet.');
  const opened = await tryCatch(async () => {
    const { dlopen, read } = await import('bun:ffi');
    const lib = dlopen('/usr/lib/libSystem.B.dylib', { flock: { args: ['i32', 'i32'], returns: 'i32' }, __error: { args: [], returns: 'ptr' } });
    return { lib, read };
  });
  if (!opened.ok) return invalidLock('Native Codex lifetime fencing is unavailable; restart Briefy on its supported runtime.');
  const { lib, read } = opened.value;
  const fileOpened = attempt(() => openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, OWNER_ONLY));
  if (!fileOpened.ok) { lib.close(); return invalidLock(`Briefy cannot open its native lifetime lock: ${fileOpened.error.message}`); }
  const fd = fileOpened.value;
  const checked = attempt(() => {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & OTHER_ACCESS) !== 0) throw new Error('Briefy’s lifetime lock must be a private regular file owned by you. Restore that file and retry.');
    return lib.symbols.flock(fd, LOCK_EX | LOCK_NB) === 0 ? 0 : read.i32(lib.symbols.__error());
  });
  if (!checked.ok || checked.value !== 0) {
    closeSync(fd); lib.close();
    if (checked.ok && checked.value === WOULD_BLOCK) return err({ kind: 'busy', message: 'Briefy’s Codex owner is still running or closing; wait and retry.' });
    return invalidLock(checked.ok ? `Briefy’s native lifetime fence failed (errno ${String(checked.value)}). Restore access to the profile folder and retry.` : checked.error.message);
  }
  let closed = false;
  return ok({ fd, close: () => {
    if (closed) return;
    closed = true;
    closeSync(fd); lib.close();
  } });
};

/** The holder's own lock (`keeper-place.ts`): one holder of a protocol at a time. */
export const keeperLock = (file: string): (() => void) | null => {
  const take = (): boolean => {
    const opened = attempt(() => openSync(file, 'wx', OWNER_ONLY));
    if (!opened.ok) return false;
    writeSync(opened.value, String(process.pid));
    closeSync(opened.value);
    return true;
  };
  if (!take()) {
    const previous = attempt(() => Number(readFileSync(file, 'utf8')));
    if (!previous.ok || !Number.isSafeInteger(previous.value) || previous.value <= 0) return null;
    if (attempt(() => process.kill(previous.value, 0)).ok) return null;
    rmSync(file, { force: true });
    if (!take()) return null;
  }
  return () => {
    const held = attempt(() => readFileSync(file, 'utf8'));
    if (held.ok && held.value === String(process.pid)) rmSync(file, { force: true });
  };
};
