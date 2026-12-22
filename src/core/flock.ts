// flock(2) through the C library: the one lock the kernel itself drops when its holder ends, however it ends. A file
// made with O_EXCL outlives a killed holder, and a bound socket path does too; SQLite's exclusive lock let several
// processes of this runtime in at once. Node and Bun offer no flock of their own.
import { close, constants, open } from 'node:fs';
import { promisify } from 'node:util';
import { OWNER_ONLY } from './paths.js';
import { err, ok, tryCatch, type Result } from './result.js';

const LOCK_SH = 1;
export const LOCK_EX = 2;
export const LOCK_NB = 4;
const LOCK_UN = 8;

/** `flock` as this platform's C library has it: 0, or the errno it set. `busy` is the errno of a lock another holds. */
type Native = { readonly flock: (fd: number, operation: number) => number; readonly busy: number };

const DARWIN_BUSY = 35;
const LINUX_BUSY = 11;

const darwin = async (): Promise<Native> => {
  const { dlopen, read } = await import('bun:ffi');
  const lib = dlopen('/usr/lib/libSystem.B.dylib', { flock: { args: ['i32', 'i32'], returns: 'i32' }, __error: { args: [], returns: 'ptr' } });
  return { flock: (fd, operation) => (lib.symbols.flock(fd, operation) === 0 ? 0 : read.i32(lib.symbols.__error())), busy: DARWIN_BUSY };
};

const linux = async (): Promise<Native> => {
  const { dlopen, read } = await import('bun:ffi');
  const lib = dlopen('libc.so.6', { flock: { args: ['i32', 'i32'], returns: 'i32' }, __errno_location: { args: [], returns: 'ptr' } });
  return { flock: (fd, operation) => (lib.symbols.flock(fd, operation) === 0 ? 0 : read.i32(lib.symbols.__errno_location())), busy: LINUX_BUSY };
};

let loaded: Promise<Result<Native, string>> | null = null;
/** This machine's flock, loaded once; an error where this runtime or platform has none to load. */
export const native = (): Promise<Result<Native, string>> => {
  loaded ??= (async () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return err(`no flock on ${process.platform}`);
    const made = await tryCatch(process.platform === 'darwin' ? darwin : linux);
    return made.ok ? ok(made.value) : err(`flock could not be loaded (${made.error.message})`);
  })();
  return loaded;
};

/** A lock held until `release`, or until this process ends. */
export type HeldLock = { readonly release: () => Promise<void> };

/** The lock file opened, never through a link. A bare descriptor, not a file handle: a handle nothing refers to is
 *  collected and closed, and the lock would go with it. */
const opened = (file: string): Promise<Result<number, Error>> =>
  tryCatch(() => promisify(open)(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, OWNER_ONLY));

/** `file` locked for this process alone, without waiting: the lock, null where another process holds it, or an error
 *  where this machine cannot lock at all. */
export const lockAlone = async (file: string): Promise<Result<HeldLock | null, string>> => {
  const lib = await native();
  if (!lib.ok) return lib;
  const fd = await opened(file);
  if (!fd.ok) return err(`${file} cannot be opened (${fd.error.message})`);
  const failed = lib.value.flock(fd.value, LOCK_EX | LOCK_NB);
  if (failed === 0) return ok({ release: () => promisify(close)(fd.value) });
  await promisify(close)(fd.value);
  return failed === lib.value.busy ? ok(null) : err(`${file} cannot be locked (errno ${String(failed)})`);
};

/** Whether another process holds `file` locked alone, asked of the kernel each call without taking the lock from it:
 *  a shared lock is refused exactly while an exclusive one is held, and is given back at once. Its one descriptor
 *  stays open for the process's life. Null where this machine cannot ask. */
export const lockWatch = async (file: string): Promise<(() => boolean) | null> => {
  const lib = await native();
  if (!lib.ok) return null;
  const fd = await opened(file);
  if (!fd.ok) return null;
  return () => {
    const failed = lib.value.flock(fd.value, LOCK_SH | LOCK_NB);
    if (failed === 0) lib.value.flock(fd.value, LOCK_UN);
    return failed === lib.value.busy;
  };
};

/** Whether another process holds `file` locked alone, asked of the kernel once: false where none does or there is no
 *  such file, null where this machine cannot ask. Never makes the file. */
export const lockHeld = async (file: string): Promise<boolean | null> => {
  const lib = await native();
  if (!lib.ok) return null;
  const fd = await tryCatch(() => promisify(open)(file, constants.O_RDONLY | constants.O_NOFOLLOW));
  if (!fd.ok) return false;
  const failed = lib.value.flock(fd.value, LOCK_SH | LOCK_NB);
  await promisify(close)(fd.value);
  return failed === lib.value.busy;
};
