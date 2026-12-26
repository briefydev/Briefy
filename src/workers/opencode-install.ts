// OpenCode installs its plugin package as it starts, in each config folder that lacks it, and loads no plugin before that is
// done, Briefy's among them. Whether a start in a checkout does so is read here by OpenCode 1's own rule, from its folders, its
// locks and the variables of the terminal. Nothing is written.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PTY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { isObject, recordOf } from '../core/schema.js';
import type { RoomDoor } from './adapter.js';
import { wholeWritten } from './jail-written.js';
import { isThere } from './opencode-config.js';

const NAME = 'opencode', FOLDER = '.opencode', PLUGIN = '@opencode-ai/plugin';
/** Where a package file, and the root entry of its lock file, list what they name. */
const LISTS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
/** OpenCode takes over a lock that its holder has not touched for this long. */
const LOCK_LEFT_MS = 60_000;
const MINUTE_MS = 60_000;
const ON: ReadonlySet<string> = new Set(['1', 'true']);

export const INSTALLS = 'OpenCode installs its own plugin package first: it does this once for each of its config folders, which can take a few minutes. You can close the tab at any time';
export const LOCKED = 'it first waits for the lock of an OpenCode start before this one, for up to a minute if that one was closed';
export const CUT_OFF = `OpenCode’s own install of its plugin package was not done in ${String(PTY.installMs / MINUTE_MS)} minutes and was cut off. The next tab with no sandbox starts it again`;

type At = Parameters<NonNullable<RoomDoor['slowStart']>>[0];
const setIn = (env: NodeJS.ProcessEnv, name: string, usual: string): string => { const named = env[name] ?? ''; return named === '' ? usual : named; };

/** `from` and the folders above it, up to the root of its checkout, or of the disk where it is in none. */
const upFrom = async (from: string): Promise<readonly string[]> =>
  (dirname(from) === from || await isThere(join(from, '.git')) ? [from] : [from, ...await upFrom(dirname(from))]);
/** The config folders a start reads. OpenCode makes the user's own and the one a variable names where they are missing. */
const foldersOf = async ({ cwd, env }: At, home: string): Promise<readonly string[]> => {
  const above = ON.has((env['OPENCODE_DISABLE_PROJECT_CONFIG'] ?? '').toLowerCase()) ? [] : await upFrom(cwd), named = env['OPENCODE_CONFIG_DIR'] ?? '';
  const found = await Promise.all([...above, home].map(async (dir) => (await isThere(join(dir, FOLDER)) ? [join(dir, FOLDER)] : [])));
  return [...new Set([join(setIn(env, 'XDG_CONFIG_HOME', join(home, '.config')), NAME), ...found.flat(), ...(named === '' ? [] : [named])])];
};

const jsonIn = async (file: string): Promise<unknown> => {
  const read = await tryCatch(async () => recordOf(String(await wholeWritten(await realpath(file)))));
  return read.ok ? read.value : null;
};
const at = (value: unknown, key: string): unknown => (isObject(value) ? value[key] : undefined);
const listedIn = (value: unknown): readonly string[] => LISTS.flatMap((list) => { const named = at(value, list); return isObject(named) ? Object.keys(named) : []; });
/** Whether OpenCode installs in this folder: one it can write, with no `node_modules`, or a lock file that lacks a package named. */
const installsIn = async (dir: string): Promise<boolean> => {
  if (!(await isThere(dir))) return true;
  if (!(await tryCatch(() => access(dir, constants.W_OK))).ok) return false;
  if (!(await isThere(join(dir, 'node_modules')))) return true;
  const locked = new Set(listedIn(at(at(await jsonIn(join(dir, 'package-lock.json')), 'packages'), '')));
  return [PLUGIN, ...listedIn(await jsonIn(join(dir, 'package.json')))].some((name) => !locked.has(name));
};

/** Whether another start holds the lock of an install in `dir`, or left it so lately that OpenCode still waits for it. */
const lockedIn = async (locks: string, dir: string): Promise<boolean> => {
  const lock = join(locks, `${createHash('sha1').update(`npm-install:${dir}`).digest('hex')}.lock`);
  const seen = await Promise.all(['heartbeat', 'meta.json', '.'].map((name) => tryCatch(() => stat(join(lock, name))))), last = seen.find((each) => each.ok);
  return last?.ok === true && Date.now() - last.value.mtimeMs <= LOCK_LEFT_MS;
};

/** `RoomDoor.slowStart` of OpenCode 1. */
export const installWait: NonNullable<RoomDoor['slowStart']> = async ({ cwd, env }) => {
  const home = setIn(env, 'HOME', homedir()), real = await tryCatch(() => realpath(cwd)), from = real.ok ? real.value : cwd;
  const folders = await foldersOf({ cwd: from, env }, home), installs = await Promise.all(folders.map((dir) => installsIn(resolve(from, dir))));
  const lacking = folders.filter((_, i) => installs[i] === true);
  if (lacking.length === 0) return null;
  const locks = resolve(from, setIn(env, 'XDG_STATE_HOME', join(home, '.local', 'state')), NAME, 'locks');
  const waits = (await Promise.all(lacking.map((dir) => lockedIn(locks, dir)))).includes(true);
  return { waitMs: PTY.installMs, said: waits ? `${INSTALLS} · ${LOCKED}` : INSTALLS, cut: CUT_OFF };
};
