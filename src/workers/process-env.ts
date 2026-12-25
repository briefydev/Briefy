// macOS `ps -E` joins argv and environ with spaces, so an argument can impersonate an environment owner mark.
// KERN_PROCARGS2 keeps the boundary: argc, executable path, padding, exactly argc arguments, then environ.
// Read only the requested variable; never expose the process environment to callers or logs.
import { readFile } from 'node:fs/promises';
import { err, mapOk, ok, tryCatch, type Result } from '../core/result.js';

const CTL_KERN = 1;
const KERN_ARGMAX = 8;
const KERN_PROCARGS2 = 49;
const INT_BYTES = Int32Array.BYTES_PER_ELEMENT;

/** What one process's environment says of the variables asked for: empty where it was read and holds none of them. */
export type Variables = ReadonlyMap<string, string>;

/** One nul-terminated entry after another; the last empty entry ends the environment. Null where there is no entry at
 *  all: the kernel answers a protected program's arguments and leaves its environment out. */
const variablesIn = (bytes: Uint8Array, from: number, names: readonly string[]): Variables | null => {
  const wanted = names.map((name) => ({ name, prefix: Buffer.from(`${name}=`) }));
  const found = new Map<string, string>();
  let at = from;
  while (at < bytes.length && bytes[at] !== 0) {
    const end = bytes.indexOf(0, at);
    if (end < 0) return found.size > 0 ? found : null;
    const entry = Buffer.from(bytes.subarray(at, end));
    const hit = wanted.find(({ name, prefix }) => !found.has(name) && entry.subarray(0, prefix.length).equals(prefix));
    if (hit !== undefined) found.set(hit.name, entry.subarray(hit.prefix.length).toString());
    at = end + 1;
  }
  return at > from ? found : null;
};

/** The requested environment entries after the kernel's argument count; malformed/truncated data authorizes nothing. */
const processVariables = (bytes: Uint8Array, names: readonly string[]): Variables | null => {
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
  return variablesIn(bytes, at, names);
};

/** Only these variables for each readable process. One reused, cleared buffer bounds memory regardless of table size.
 *  A failed read of one (another user's, one that ended, a protected program) leaves the process out; where none can be read
 *  at all, that is an error. */
const darwinEnvironments = async (pids: readonly number[], names: readonly string[]): Promise<Result<ReadonlyMap<number, Variables>, string>> => {
  const found = new Map<number, Variables>();
  if (process.platform !== 'darwin') return ok(found);
  const opened = await tryCatch(async () => {
    const { dlopen } = await import('bun:ffi');
    return dlopen('/usr/lib/libSystem.B.dylib', { sysctl: { args: ['ptr', 'u32', 'ptr', 'ptr', 'ptr', 'u64'], returns: 'i32' } });
  });
  if (!opened.ok) return err(`the environments of processes could not be read: ${opened.error.message}`);
  const lib = opened.value;
  const maximum = new Uint32Array(1);
  const size = new BigUint64Array([BigInt(INT_BYTES)]);
  const mib = new Int32Array([CTL_KERN, KERN_ARGMAX]);
  let bytes = new Uint8Array(0);
  try {
    if (lib.symbols.sysctl(mib, mib.length, maximum, size, null, 0) !== 0 || maximum[0] === undefined || maximum[0] < INT_BYTES) return err('the environments of processes could not be read: the system did not say how long one can be');
    bytes = new Uint8Array(maximum[0]);
    const query = new Int32Array([CTL_KERN, KERN_PROCARGS2, 0]);
    for (const pid of pids) {
      query[2] = pid;
      size[0] = BigInt(bytes.length);
      const said = lib.symbols.sysctl(query, query.length, bytes, size, null, 0) === 0 ? processVariables(bytes.subarray(0, Number(size[0])), names) : null;
      bytes.fill(0);
      if (said !== null) found.set(pid, said);
    }
  } finally {
    bytes.fill(0);
    lib.close();
  }
  return ok(found);
};

/** One variable's value for each process whose environment could be read, null where it has none. Linux uses /proc in owned.ts. */
export const darwinVariables = async (pids: readonly number[], name: string): Promise<Result<ReadonlyMap<number, string | null>, string>> =>
  mapOk(await darwinEnvironments(pids, [name]), (read) => new Map([...read].map(([pid, said]) => [pid, said.get(name) ?? null] as const)));

const procEnvironment = async (pid: number, names: readonly string[]): Promise<Variables | null> => {
  const read = await tryCatch(() => readFile(`/proc/${String(pid)}/environ`, 'utf8'));
  if (!read.ok || read.value === '') return null;
  const words = read.value.split('\0');
  return new Map(names.flatMap((name) => { const word = words.findLast((w) => w.startsWith(`${name}=`)); return word === undefined ? [] : [[name, word.slice(name.length + 1)] as const]; }));
};

/** What the environment of each of `pids` says of `names`; a process whose environment could not be read is not in it. */
export const environmentsOf = async (pids: readonly number[], names: readonly string[]): Promise<ReadonlyMap<number, Variables>> => {
  if (process.platform !== 'linux') { const all = await darwinEnvironments(pids, names); return all.ok ? all.value : new Map(); }
  const read = await Promise.all(pids.map(async (pid) => [pid, await procEnvironment(pid, names)] as const));
  return new Map(read.flatMap(([pid, said]) => (said === null ? [] : [[pid, said] as const])));
};
