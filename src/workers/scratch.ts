// A checkout's private temporary files, across worker rotations and parked sessions. The parent is Briefy's,
// never the checkout's: even a reviewer may write here without opening the files it is reviewing.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { nearestExisting, paths, socketTooLong, toolHome } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { existing, notLink, real, realBeside, realFolders } from './jail-paths.js';
import { installedCaches } from './installed-caches.js';
import { outOfTheWay, removeBehind } from './left-behind.js';
import type { Jail } from './jail.js';
import { SOCKET_SCRATCH, socketScratch } from './jail-backend.js';

const PRIVATE = 0o700;
const KEY_CHARS = 16;
/** Leave room for a normal mkdtemp prefix, its six random characters, and the service's socket filename. */
const SOCKET_ROOM = 40;
/** In a lease, the scratch sits straight in the lease's own, its one socket grant: a test run's home lies under that
 *  too, and its tmp/<key> took 116 bytes of sun_path. A lease holds a handful of scratches, which 32 bits keep apart. */
const LEASED_KEY_CHARS = 8;

/** **A goal's files** (the owner, 2026-10-28): what one task of a goal leaves for a later one — frame dumps, renders,
 *  fixtures not for the repo. A task's TMPDIR is its checkout's alone and goes with its worker, so #2192 hunted /tmp for
 *  11 minutes for the frames #2191 drew, and was parked. This folder is the goal's, open to each of its workers by this
 *  variable, and kept until the goal ends (`dropGoalFiles`). */
export const GOAL_FILES = 'BRIEFY_GOAL_FILES';
const GOAL_ID = /^[\w-]+$/u;
export const goalFilesOf = (goalId: string, root: string = paths.goalFiles): string => {
  if (!GOAL_ID.test(goalId)) throw new Error(`goal files: ${goalId} is not a goal id`);
  return join(root, goalId);
};
/** The goal's folder, made private, off the daemon's loop: when its plan is approved and, for a goal already under way,
 *  when the daemon starts (`reclaim.ts landings`) — a worker's spawn only reads where it is. */
export const makeGoalFiles = async (goalId: string, root: string = paths.goalFiles): Promise<void> => {
  const dir = goalFilesOf(goalId, root);
  await mkdir(dir, { recursive: true, mode: PRIVATE });
  await chmod(root, PRIVATE);
  await chmod(dir, PRIVATE);
};
export const dropGoalFiles = async (goalId: string, root?: string): Promise<void> => { await outOfTheWay(goalFilesOf(goalId, root), `goal-${goalId}`); };
/** A task's goal files folder, by its id: null for a task of no goal (`goal-waits.ts goalFilesOfTask`). */
export type GoalFiles = (taskId: string) => string | null;
/** …as a worker's jail takes it (`jail.ts`: writable, and named in its environment). */
export const goalFilesIn = (files: GoalFiles | undefined, taskId: string | null): { readonly goalFiles?: string } => {
  const dir = taskId === null ? null : files?.(taskId) ?? null;
  return dir === null ? {} : { goalFiles: dir };
};

/** **One tool home, Briefy's, for every jailed command** (Homebrew builds this way). Go's modules and build cache, Cargo's registry, and pip's, uv's, bun's and yarn's caches
 *  are written there and kept warm between tasks: their defaults under the person's home are outside the jail's writable
 *  places (go-http, 2026-12-05: `go test` failed at setup), and a program put in `~/.bun/bin` would run outside the jail
 *  later. The real home stays read-only, so settings kept there for these tools (a company Go proxy) are not read. */
const toolHomeEnv = (home: string = toolHome()): Record<string, string> => ({
  GOPATH: join(home, 'go'), GOMODCACHE: join(home, 'go', 'pkg', 'mod'), GOCACHE: join(home, 'go-build'), CARGO_HOME: join(home, 'cargo'),
  PIP_CACHE_DIR: join(home, 'pip'), UV_CACHE_DIR: join(home, 'uv'), BUN_INSTALL_CACHE_DIR: join(home, 'bun'), YARN_GLOBAL_FOLDER: join(home, 'yarn'),
});
/** The names programs find their temporary folder by. */
export const tempEnv = (dir: string): Readonly<Record<string, string>> => ({ TMPDIR: dir, TMP: dir, TEMP: dir });
/** Whether there is a jail at all. Briefy's tool folders stand in for the person's, which a jail cannot write: with none, the person's are used. */
const jailed = ({ backend }: Pick<Wrapped, 'backend'>): boolean => backend !== 'off';
/** A jail that writes (a lease's scratch, or a goal branch's check that names a cache, `jail.ts jailForCheckout`) names
 *  the tool home too: the goal check runs offline, on what its tasks' runs left warm there. */
export const scratchEnv = ({ backend, scratch, goalFiles, cache }: Pick<Wrapped, 'backend' | 'scratch' | 'goalFiles' | 'cache'>): Record<string, string> => ({
  ...(scratch === undefined ? {} : { ...tempEnv(scratch), [SOCKET_SCRATCH]: scratch }),
  ...(jailed({ backend }) && (scratch !== undefined || cache !== undefined) ? toolHomeEnv() : {}),
  ...(goalFiles === undefined ? {} : { [GOAL_FILES]: goalFiles }),
});

/** npm's downloaded packages and its index of them, under a home. */
export const NPM_CONTENT = join('.npm', '_cacache');
/** pnpm's store under a home, where its folder is there. */
export const PNPM_STORE = join('.local', 'share', 'pnpm', 'store');
const npmHome = (): string => join(toolHome(), 'npm');
/** Whether a jail writes the tool home: there is one, and it was given no `temps` of its own. */
const ownsCaches = (s: Wrapped): boolean => s.temps === undefined && jailed(s);
/** **The package managers' caches made ready for a jail**, before it is drawn: a jail opens only what is there. npm's cache
 *  folder is one of the tool home's, so what `npx` installs and npm's logs are the jails' own; the packages in it are a
 *  link to yours where you have any, and otherwise a folder npm makes there itself, which is then kept. pnpm's store is
 *  made where pnpm's folder is, as its first install would. */
export const readyCaches = (s: Wrapped): void => {
  if (!ownsCaches(s)) return;
  const yours = join(s.home, NPM_CONTENT), ours = join(npmHome(), basename(NPM_CONTENT));
  attempt(() => { mkdirSync(join(s.home, PNPM_STORE)); });
  attempt(() => {
    realFolders(paths.home, npmHome());
    // A link to packages that are gone leads nowhere, and npm makes no folder through it.
    if (!notLink(ours) && real(ours) !== real(yours)) rmSync(ours);
    if (existing([yours]).length > 0) symlinkSync(yours, ours);
  });
};
/** Whether a jail reaches anything past this machine: over https, or through a proxy that is listening. A gate's checks do
 *  not (`local`), nor does a run task (`loopback`). */
const reachesOut = (s: Wrapped): boolean => s.net === 'https' || (s.net === 'proxied' && (s.proxy ?? 0) > 0);
/** npm told of its cache folder, over any you name: no other is written in a jail. With no way to a registry, what the cache holds is
 *  taken as it is: npm asks the registry again first, and waits a minute for no answer. */
const npmEnv = (s: Wrapped): Record<string, string> =>
  !ownsCaches(s) ? {} : { npm_config_cache: npmHome(), ...(reachesOut(s) ? {} : { npm_config_prefer_offline: 'true' }) };

/** With lease scratch, hide the daemon's temp files too: read-only host sockets still accept connections. */
const inheritedTemp = (scratch?: string): { readonly own: readonly string[]; readonly hidden: readonly string[] } =>
  scratch === undefined ? { own: [tmpdir()], hidden: [] } : { own: [], hidden: [tmpdir()] };

/** **The temp places a jail writes**: the lease's or the process's own, and the package managers' home folders — or, for
 *  a jail given `temps` (a typed chat line's, `jail.ts JailSpec.temps`), those alone. */
export const jailTemps = (s: { readonly temps?: readonly string[]; readonly scratch?: string }, vendor: () => readonly string[]): { readonly own: readonly string[]; readonly hidden: readonly string[]; readonly vendor: readonly string[] } =>
  s.temps === undefined ? { ...inheritedTemp(s.scratch), vendor: vendor() } : { own: s.temps, hidden: [], vendor: [] };

/** **XDG's cache for what runs in the jail** is its jail's own: a task's in its scratch, that task's alone and gone with
 *  it; a jail given its own `temps` (a typed chat line's) in the first of them, the one place it writes. A jail with
 *  neither — the daemon's own: a merge's gate, a goal's check, an install, the chat's look — runs the branch's code, so
 *  each command it runs has a fresh one, removed when it ends: no gate leaves in it what a
 *  later one runs (`FRESH`). Never your own `~/.cache`, where tools keep logins and pre-commit the hooks your next commit
 *  runs (`jail-home.ts`): what you installed there is named by its tool's own variable instead (`installedCaches`). Named
 *  by the jail's own wrapping alone, never in a CLI's environment: a CLI that runs outside the jail would read a cache
 *  its workers write. */
type Wrapped = { readonly home: string; readonly backend?: string | undefined; readonly net?: string | undefined; readonly proxy?: number | undefined; readonly scratch?: string | undefined; readonly goalFiles?: string | undefined; readonly cache?: string | undefined; readonly temps?: readonly string[] | undefined };
const cacheHome = (s: Wrapped): string | null => {
  if (s.temps !== undefined) return s.temps[0] === undefined ? null : join(s.temps[0], 'cache');
  return s.scratch === undefined ? null : join(s.scratch, 'cache');
};

/** A room's CLI on a terminal may name a cache folder of its own (`room-home.ts xdgRoom`): the jail's is its default, set
 *  where the CLI's environment names none. */
const CACHE_DEFAULT = ': "${XDG_CACHE_HOME:=$0}"; export XDG_CACHE_HOME; exec "$@"';
/** **One command's own cache**, made inside the jail and removed when the command ends, killed or not. The command is
 *  exec'd, so a caller that stops it by its pid (a timeout) stops the command itself. What removes the folder is a
 *  process of its own, detached in a group of its own (`set -m`) so a stop sent to the command's group spares it, that
 *  waits on a pipe the command holds open (fd 9): the pipe ends with the command and every process it started. In
 *  `/tmp`, which bubblewrap makes the jail's own tmpfs, gone with it. The system's own tools (`command -p`): a jail
 *  whose home is closed cannot run one your PATH puts there. `$0` says whether a cache the environment names is kept (a
 *  CLI on a terminal). */
const FRESH = [
  '[ "$0" = kept ] && [ -n "${XDG_CACHE_HOME:-}" ] && exec "$@"',
  'p=$(command -p mktemp -d /tmp/briefy-cache.XXXXXX) && command -p mkfifo "$p/end" && command -p mkdir "$p/cache" || exit 1',
  '( set -m; (read _ <"$p/end"; command -p rm -rf "$p") </dev/null >/dev/null 2>&1 & )',
  'exec 9>"$p/end"',
  'XDG_CACHE_HOME=$p/cache; export XDG_CACHE_HOME; exec "$@"',
].join('\n');

/** `wrap` around a command that `env` starts with these variables, or around the command alone where there are none. */
const naming = (wrap: Jail['wrap'], set: readonly (readonly [string, string])[]): Jail['wrap'] =>
  set.length === 0 ? wrap : (file, args) => wrap('/usr/bin/env', [...set.map(([k, v]) => `${k}=${v}`), file, ...args]);

/** Wrapped commands include checks spawned by the daemon, whose own environment has another TMPDIR. A command, a check and
 *  a CLI spawned off a terminal take the jail's XDG cache; a CLI on one (`kept`) takes it where it names none. With no jail
 *  each keeps the person's, and what is installed there needs no naming. */
export const inScratch = (wrap: Jail['wrap'], s: Wrapped, o: { readonly kept: boolean }): Jail['wrap'] => {
  if (!jailed(s)) return naming(wrap, Object.entries(scratchEnv(s)));
  const xdg = cacheHome(s), installed = installedCaches(s.home).flatMap((c) => (c.name === undefined ? [] : [[c.name, c.dir] as const]));
  const set = [...installed, ...Object.entries(npmEnv(s)), ...Object.entries(scratchEnv(s)), ...(xdg === null || o.kept ? [] : [['XDG_CACHE_HOME', xdg] as const])];
  const shell = (line: string, zero: string): Jail['wrap'] => naming((file, args) => wrap('/bin/sh', ['-c', line, zero, file, ...args]), set);
  if (xdg === null) return shell(FRESH, o.kept ? 'kept' : 'own');
  if (o.kept) return shell(CACHE_DEFAULT, xdg);
  return naming(wrap, set);
};

/** **The pictures goals took of their pages, a folder for each asker** under Briefy's home, which is closed: a page may be
 *  one the person is signed in to, so its picture is read by the jail that asked for it (`JailSpec.reads`) and by no other.
 *  A worker's is its checkout's, kept and dropped with its scratch: a warm spare's jail is drawn before it has a task. */
export const CHECKOUT_PICTURES = join('shots', 'pages');
export const picturesOf = (checkout: string): string => join(paths.home, CHECKOUT_PICTURES, scratchKey(checkout));
/** The certificates a sandboxed command is told to trust (`code-host-door.ts codeHostTrust`): in the daemon's temp folder, which
 *  a lease's jail hides, so each jail opens these files of it alone. Public, and named for this daemon. `java`: the same
 *  certificates in the key store a JVM reads. */
export const trustBundles = (): { readonly pem: string; readonly java: string } => {
  const at = join(tmpdir(), `briefy-code-hosts-${String(process.pid)}`);
  return { pem: `${at}.pem`, java: `${at}.jks` };
};

/** …and the chat's. */
export const CHAT_PICTURES = join('shots', 'chat');
export const chatPictures = (): string => join(paths.home, CHAT_PICTURES);
/** What showed a task's work, for the person alone: no jail reads it. */
export const taskShots = (taskId: string): string => join(paths.home, 'shots', taskId);

export type Scratches = { readonly for: (checkout: string) => string; readonly drop: (checkout: string) => void; readonly close: () => void };

type Where = { readonly root?: string | undefined; readonly env?: NodeJS.ProcessEnv; readonly home?: string };

/** A checkout's scratch folder's name under Briefy's home: stable across daemon restarts too — a resident keeper may still
 *  hold this checkout and its jail — so a boot knows which of them a row still names (`earlier-life.ts afterBoot`). */
export const scratchKey = (checkout: string, chars: number = KEY_CHARS): string => createHash('sha256').update(checkout).digest('hex').slice(0, chars);

/** A checkout's scratch taken off the disk, whoever made it — this daemon's pool or one that crashed (`drop-work.ts`). */
export const dropScratch = async (checkout: string): Promise<void> => {
  const key = scratchKey(checkout), at = attempt(() => scratchOf(checkout));
  await outOfTheWay(picturesOf(checkout), `pages-${key}`);
  if (at.ok) await outOfTheWay(at.value.dir, `scratch-${key}`);
};

/** Where a checkout's scratch goes, refused before anything is made when a socket in it would not fit. `leased` when it
 *  lies in a lease's own scratch, the host's folder to keep private. */
export const scratchOf = (checkout: string, o: Where = {}): { readonly dir: string; readonly leased: boolean } => {
  const lease = o.root === undefined ? socketScratch(o.env) : undefined;
  const root = realBeside(o.root ?? lease ?? join(o.home ?? paths.home, 'tmp'));
  const dir = join(root, scratchKey(checkout, lease === undefined ? KEY_CHARS : LEASED_KEY_CHARS));
  const long = socketTooLong(join(dir, 's'.repeat(SOCKET_ROOM)));
  if (long !== '') throw new Error(`worker scratch: ${long}`);
  return { dir, leased: lease !== undefined };
};

/** Check the home's full worker socket reservation before boot, even when the daemon itself fits.
 *  A lease can shorten an individual worker's path; it does not change what this home must support. */
export const homeSocketTooLong = (home: string): string => {
  const parent = nearestExisting(home);
  const canonical = join(real(parent), relative(parent, home));
  const scratch = attempt(() => scratchOf('', { home: canonical, env: {} }));
  // The fix is `socketTooLong`'s own sentence, already in the message: said once, as the daemon's socket says it.
  return scratch.ok ? '' : scratch.error.message;
};

export const createScratches = (rootPath?: string): Scratches => {
  const held = new Map<string, string>();
  /** Moved aside at once, so the checkout's next scratch starts empty, and deleted behind it: a worker's folder of installs
   *  held the daemon, and every window with it, for 2.5 s (2026-12-16). One a stopped daemon left goes at the next boot. */
  const drop = (checkout: string): void => {
    const dir = held.get(checkout);
    if (dir === undefined) return;
    held.delete(checkout);
    for (const spent of [dir, picturesOf(checkout)]) {
      const aside = `${spent}.${randomUUID()}`;
      if (attempt(() => { renameSync(spent, aside); }).ok) removeBehind(aside);
    }
  };
  return {
    for: (checkout) => {
      const { dir, leased } = scratchOf(checkout, { root: rootPath }), root = dirname(dir);
      realFolders(root, dir);
      // The tool home a jail opens is there before the jail is built: one that never existed would be left closed.
      realFolders(paths.home, toolHome());
      // So is its pictures' folder: bubblewrap binds only what is there when the jail starts.
      realFolders(paths.home, picturesOf(checkout));
      // A lease's own scratch is the host's, made private there: the jail refuses it a mode change.
      if (!leased) chmodSync(root, PRIVATE);
      chmodSync(dir, PRIVATE);
      const at = realBeside(dir);
      held.set(checkout, at);
      return at;
    },
    drop,
    close: () => { for (const checkout of held.keys()) drop(checkout); },
  };
};
