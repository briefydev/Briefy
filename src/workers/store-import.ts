// **A worker's git objects reach the shared store re-hashed.** Inside the jail git writes objects to the checkout's own
// store (`checkout-common.ts`), never to the shared one: git believes a file in an object store is the object its name
// says, without hashing it, so a file a worker could put there would stand in for any object of your repo. Before the
// daemon reads a checkout, the objects of its own store — its loose objects and what each of its packs indexes, never
// what it reads behind it through `info/alternates` — that the shared store lacks are listed and packed by processes
// confined as its worker is, so no link the worker left leads the daemon anywhere a worker cannot read, and taken in by
// `git index-pack`, which names each object by its own hash.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { detectJailBackend, jailForCheckout, real, realBeside, type JailBackend } from './jail.js';
import { withoutSecrets } from './env.js';
import { execOff } from './spawn-off.js';
import type { Pin } from './git-pins.js';

/** Bounds for one import: a fetch's worth of objects is packed and taken in well inside them. */
const IMPORT_MS = 300_000;
const LISTING_BYTES = 268_435_456;

/** Each checkout's store as it stood when last taken in, and the import running for it: one at a time. */
const taken = new Map<string, string>();
const running = new Map<string, Promise<Result<void, Error>>>();

let backend: JailBackend | undefined;
const backendNow = (): JailBackend => {
  if (backend === undefined) {
    const found = detectJailBackend();
    backend = found.ok ? found.value : 'off';
  }
  return backend;
};

/** The store's folders with their change times, which a new loose object or pack changes; empty while it holds
 *  neither — no folder of loose objects and nothing in `pack` — so a checkout whose git wrote nothing costs no process. */
const stampOf = async (dir: string): Promise<string> => {
  const names = await readdir(dir).catch(() => null);
  if (names === null) return '';
  const packs = names.includes('pack') ? await readdir(join(dir, 'pack')).catch(() => []) : [];
  if (packs.length === 0 && names.every((n) => n === 'pack' || n === 'info')) return '';
  const times = await Promise.all([dir, ...names.map((n) => join(dir, n))].map((p) => stat(p, { bigint: true }).then((s) => `${p} ${String(s.mtimeNs)}`, () => p)));
  return times.join('\n');
};

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** The objects the store in `$1` holds itself, one line each in `git show-index`'s shape, the name second: each loose
 *  object, named by its two-character folder and its file, and every entry of a pack's index. A file not named as an
 *  object is git's own (`tmp_obj_…`) and left out; an index git cannot read fails the listing. So does a folder its jail
 *  shows empty or does not show: the store holds something (`stampOf`), and unread is never "nothing to take in". */
const OWN_OBJECTS = [
  'cd "$1" 2>/dev/null && [ -n "$(ls -A 2>/dev/null)" ] || { echo "the sandbox may not read $1" >&2; exit 1; }',
  'for d in [0-9a-f][0-9a-f]; do [ -d "$d" ] || continue; for f in "$d"/*; do n="${f#*/}"; case "$n" in *[!0-9a-f]*|"") ;; *) echo "- $d$n" ;; esac; done; done',
  'for i in pack/*.idx; do [ -f "$i" ] || continue; git show-index < "$i" || exit 1; done',
].join('\n');

/** The object names of such a listing. */
const namesIn = (listing: string): string => listing.split('\n').flatMap((line) => {
  const name = line.split(' ').at(1);
  return name === undefined ? [] : [`${name}\n`];
}).join('');

/** An import that failed, with the objects of the checkout's own store your store lacked, where the listing got that
 *  far; null where it did not. */
export class ImportFailed extends Error {
  constructor(message: string, readonly lacked: readonly string[] | null) {
    super(message);
  }
}

/** The daemon's environment without its secret-shaped names, but with the settings it gives git whole, since git stops
 *  where their count names one that is gone. */
const gitsEnv = (): NodeJS.ProcessEnv => ({ ...withoutSecrets(), ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^GIT_CONFIG_KEY_\d+$/u.test(name))) });

const takeIn = async (at: string, pin: Pin, closed: readonly string[]): Promise<Result<void, Error>> => {
  const own = join(pin.gitdir, 'objects');
  const stamp = await stampOf(own);
  if (stamp === '' || taken.get(pin.gitdir) === stamp) return ok(undefined);
  // It reads the checkout's git dirs as its worker reads them (`gitWritableOf`), and writes nothing: the gitdir its
  // worker writes resolved beside itself, never through a link put in its place (`jail-home.ts Owned`).
  const reader = jailForCheckout(backendNow(), at, { writable: [], guarded: [], linked: [realBeside(pin.gitdir), real(pin.common)] });
  // The checkout's own store, for the pack: `--local` leaves out whatever its alternate lends.
  const view = { GIT_DIR: pin.gitdir, GIT_COMMON_DIR: pin.common, GIT_OBJECT_DIRECTORY: own };
  const listing = reader.wrap('/bin/sh', ['-c', OWN_OBJECTS, 'sh', own]);
  let lacked: readonly string[] | null = null;
  const run = await tryCatch(async () => {
    const held = namesIn((await execOff(listing.file, listing.args, { cwd: at, env: { ...gitsEnv(), ...view }, timeout: IMPORT_MS, maxBuffer: LISTING_BYTES })).stdout);
    if (held === '') return;
    const known = (await execOff('git', ['--git-dir', pin.common, 'cat-file', '--batch-check=%(objectname)'], { input: held, timeout: IMPORT_MS, maxBuffer: LISTING_BYTES })).stdout;
    const missing = known.split('\n').filter((line) => line.endsWith(' missing')).map((line) => line.slice(0, -' missing'.length));
    lacked = missing;
    if (missing.length === 0) return;
    const pack = reader.wrap('git', [...closed, 'pack-objects', '--local', '-q', '--stdout']);
    const packed = ['env', ...Object.entries(view).map(([name, value]) => `${name}=${value}`), pack.file, ...pack.args].map(quoted).join(' ');
    // A pack cut short, or none, is refused by index-pack, so the line fails wherever either side does.
    await execOff('/bin/sh', ['-c', `${packed} | git --git-dir=${quoted(pin.common)} index-pack --stdin`], { cwd: at, env: gitsEnv(), input: `${missing.join('\n')}\n`, timeout: IMPORT_MS });
  });
  if (!run.ok) return err(new ImportFailed(`the checkout's git objects could not be taken into the shared store: ${run.error.message}`, lacked));
  taken.set(pin.gitdir, stamp);
  return ok(undefined);
};

/** The checkout's own objects in the shared store, before the daemon reads the checkout. */
export const storeTakenIn = (at: string, pin: Pin, closed: readonly string[]): Promise<Result<void, Error>> => {
  const next = (running.get(pin.gitdir) ?? Promise.resolve(ok(undefined))).then(() => takeIn(at, pin, closed));
  running.set(pin.gitdir, next);
  return next;
};
