// A checkout's private temporary files, across worker rotations and parked sessions. The parent is Briefy's,
// never the checkout's: even a reviewer may write here without opening the files it is reviewing.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, renameSync } from 'node:fs';
import { chmod, mkdir, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { nearestExisting, paths, socketTooLong, toolHome } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { existing, real, realBeside, realFolders, realFoldersAsync } from './jail-paths.js';
import { installedCaches } from './installed-caches.js';
import type { Jail, Jailed } from './jail.js';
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
export const dropGoalFiles = (goalId: string, root?: string): Promise<void> => rm(goalFilesOf(goalId, root), { recursive: true, force: true });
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
/** A jail that writes (a lease's scratch, or a goal branch's check that names a cache, `jail.ts jailForCheckout`) names
 *  the tool home too: the goal check runs offline, on what its tasks' runs left warm there. */
export const scratchEnv = (scratch?: string, goalFiles?: string, cache?: string): Record<string, string> => ({
  ...(scratch === undefined ? {} : { TMPDIR: scratch, TMP: scratch, TEMP: scratch, [SOCKET_SCRATCH]: scratch }),
  ...(scratch === undefined && cache === undefined ? {} : toolHomeEnv()),
  ...(goalFiles === undefined ? {} : { [GOAL_FILES]: goalFiles }),
});

/** npm's downloaded packages under a home, each read back by its hash. */
export const NPM_CONTENT = join('.npm', '_cacache');
const npmHome = (): string => join(toolHome(), 'npm');
/** **npm's cache folder for what runs in a jail**, in the tool home: what `npx` installs there and npm's logs are the
 *  jails' own, and the packages in it are a link to yours, so an install finds what you have downloaded already. Made as
 *  the pool starts, where you have such a cache; a link that is there is left. */
export const npmHomeMade = async (home: string = homedir()): Promise<void> => {
  const yours = join(home, NPM_CONTENT);
  if (existing([yours]).length === 0) return;
  await tryCatch(async () => {
    await realFoldersAsync(paths.home, npmHome());
    await symlink(yours, join(npmHome(), basename(NPM_CONTENT)));
  });
};
/** npm told of it: by a jail that writes the tool home, where its packages are this home's, and never over another cache
 *  folder you name (`npm run` names its own default to what it starts). */
const npmEnv = (s: Pick<Wrapped, 'home' | 'temps'>): Record<string, string> => {
  const named = process.env['npm_config_cache'] ?? '';
  if (s.temps !== undefined || (named !== '' && named !== join(s.home, dirname(NPM_CONTENT)))) return {};
  const packages = existing([join(npmHome(), basename(NPM_CONTENT))]).map(real);
  return packages.includes(real(join(s.home, NPM_CONTENT))) ? { npm_config_cache: npmHome() } : {};
};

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
type Wrapped = { readonly home: string; readonly scratch?: string | undefined; readonly goalFiles?: string | undefined; readonly cache?: string | undefined; readonly temps?: readonly string[] | undefined };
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

/** Wrapped commands include checks spawned by the daemon, whose own environment has another TMPDIR. A command, a check and
 *  a CLI spawned off a terminal take the jail's XDG cache; a CLI on one (`kept`) takes it where it names none. */
export const inScratch = (wrap: Jail['wrap'], s: Wrapped, o: { readonly kept: boolean }): Jail['wrap'] => {
  const xdg = cacheHome(s), installed = installedCaches(s.home).flatMap((c) => (c.name === undefined ? [] : [[c.name, c.dir] as const]));
  const set = [...installed, ...Object.entries(npmEnv(s)), ...Object.entries(scratchEnv(s.scratch, s.goalFiles, s.cache)), ...(xdg === null || o.kept ? [] : [['XDG_CACHE_HOME', xdg] as const])].map(([k, v]) => `${k}=${v}`);
  const named = (file: string, args: readonly string[]): Jailed => (set.length === 0 ? { file, args } : { file: '/usr/bin/env', args: [...set, file, ...args] });
  const shell = (line: string, zero: string): Jail['wrap'] => (file, args) => { const n = named(file, args); return wrap('/bin/sh', ['-c', line, zero, n.file, ...n.args]); };
  if (xdg === null) return shell(FRESH, o.kept ? 'kept' : 'own');
  if (o.kept) return shell(CACHE_DEFAULT, xdg);
  return set.length === 0 ? wrap : (file, args) => { const n = named(file, args); return wrap(n.file, n.args); };
};

export type Scratches = { readonly for: (checkout: string) => string; readonly drop: (checkout: string) => void; readonly close: () => void };

type Where = { readonly root?: string | undefined; readonly env?: NodeJS.ProcessEnv; readonly home?: string };

/** A checkout's scratch folder's name under Briefy's home: stable across daemon restarts too — a resident keeper may still
 *  hold this checkout and its jail — so a boot knows which of them a row still names (`earlier-life.ts afterBoot`). */
export const scratchKey = (checkout: string, chars: number = KEY_CHARS): string => createHash('sha256').update(checkout).digest('hex').slice(0, chars);

/** A checkout's scratch taken off the disk, whoever made it — this daemon's pool or one that crashed (`drop-work.ts`). */
export const dropScratch = async (checkout: string): Promise<void> => {
  const at = attempt(() => scratchOf(checkout));
  if (at.ok) await rm(at.value.dir, { recursive: true, force: true });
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
  void npmHomeMade();
  /** Moved aside at once, so the checkout's next scratch starts empty, and deleted behind it: a worker's folder of installs
   *  held the daemon, and every window with it, for 2.5 s (2026-12-16). One a stopped daemon left goes at the next boot. */
  const drop = (checkout: string): void => {
    const dir = held.get(checkout);
    if (dir === undefined) return;
    held.delete(checkout);
    const aside = `${dir}.${randomUUID()}`;
    if (attempt(() => { renameSync(dir, aside); }).ok) void rm(aside, { recursive: true, force: true }).catch(() => undefined);
  };
  return {
    for: (checkout) => {
      const { dir, leased } = scratchOf(checkout, { root: rootPath }), root = dirname(dir);
      realFolders(root, dir);
      // The tool home a jail opens is there before the jail is built: one that never existed would be left closed.
      realFolders(paths.home, toolHome());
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
