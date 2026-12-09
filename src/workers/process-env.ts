// macOS `ps -E` joins argv and environ with spaces, so an argument can impersonate an environment owner mark.
// KERN_PROCARGS2 keeps the boundary: argc, executable path, padding, exactly argc arguments, then environ.
// Read only the requested variable; never expose the process environment to callers or logs.
import { tryCatch } from '../core/result.js';

const CTL_KERN = 1;
const KERN_ARGMAX = 8;
const KERN_PROCARGS2 = 49;
const INT_BYTES = Int32Array.BYTES_PER_ELEMENT;

/** One nul-terminated entry after another; the last empty entry ends the environment. */
const variableIn = (bytes: Uint8Array, from: number, name: string): string | null => {
  const prefix = Buffer.from(`${name}=`);
  let at = from;
  while (at < bytes.length && bytes[at] !== 0) {
    const end = bytes.indexOf(0, at);
    if (end < 0) return null;
    if (Buffer.from(bytes.subarray(at, at + prefix.length)).equals(prefix)) return Buffer.from(bytes.subarray(at + prefix.length, end)).toString();
    at = end + 1;
  }
  return null;
};

/** The requested environment entry after the kernel's argument count; malformed/truncated data authorizes nothing. */
const processVariable = (bytes: Uint8Array, name: string): string | null => {
  if (bytes.length < INT_BYTES) return null;
  const argc = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true);
  if (argc < 1 || argc > bytes.length) return null;
  let at = bytes.indexOf(0, INT_BYTES);
  if (at < 0) return null;
  while (bytes[at] === 0) at += 1;
  for (let arg = 0; arg < argc; arg += 1) {
    const end = bytes.indexOf(0, at);
    if (end < 0) return null;
    at = end + 1;
  }
  return variableIn(bytes, at, name);
};

/** Only this variable for each readable process. One reused, cleared buffer bounds memory regardless of table size.
 *  Failed native reads (other users, exits, a jail) leave the process unmarked. Linux uses /proc in owned.ts. */
export const darwinVariables = async (pids: readonly number[], name: string): Promise<ReadonlyMap<number, string>> => {
  const found = new Map<number, string>();
  if (process.platform !== 'darwin') return found;
  const opened = await tryCatch(async () => {
    const { dlopen } = await import('bun:ffi');
    return dlopen('/usr/lib/libSystem.B.dylib', { sysctl: { args: ['ptr', 'u32', 'ptr', 'ptr', 'ptr', 'u64'], returns: 'i32' } });
  });
  if (!opened.ok) return found;
  const lib = opened.value;
  const maximum = new Uint32Array(1);
  const size = new BigUint64Array([BigInt(INT_BYTES)]);
  const mib = new Int32Array([CTL_KERN, KERN_ARGMAX]);
  let bytes = new Uint8Array(0);
  try {
    if (lib.symbols.sysctl(mib, mib.length, maximum, size, null, 0) !== 0 || maximum[0] === undefined || maximum[0] < INT_BYTES) return found;
    bytes = new Uint8Array(maximum[0]);
    const query = new Int32Array([CTL_KERN, KERN_PROCARGS2, 0]);
    for (const pid of pids) {
      query[2] = pid;
      size[0] = BigInt(bytes.length);
      const mark = lib.symbols.sysctl(query, query.length, bytes, size, null, 0) === 0 ? processVariable(bytes.subarray(0, Number(size[0])), name) : null;
      bytes.fill(0);
      if (mark !== null) found.set(pid, mark);
    }
  } finally {
    bytes.fill(0);
    lib.close();
  }
  return found;
};
