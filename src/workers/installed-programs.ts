// The programs your tools keep in your data folder, opened to a worker's sandbox read-only (`jail-home.ts homeLine`). A tool
// downloads its compilers there and no PATH folder names them. Apps keep logins and profiles in the same folder, so what
// opens is a file's own mode to say, never a list of tools: a regular file everyone may run, and the folders on its way.
// Looked for off the daemon's loop, as it starts and before each worker; a jail being drawn is handed what was last found.
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { INSTALLED_PROGRAMS } from '../core/budgets.js';
import { within } from '../core/files.js';
import { log } from '../core/log.js';
import { within as waitedFor } from '../core/time.js';
import { plural } from '../core/words.js';

/** The programs `found`, and as the jail opens them: each program, and each folder between the data folder and one, as
 *  written and as the disk spells it. `cut`: whether a budget ended the look early. */
export type Installed = { readonly found: number; readonly programs: readonly string[]; readonly folders: readonly string[]; readonly cut: boolean };
const NONE: Installed = { found: 0, programs: [], folders: [], cut: false };

/** The platform's per-user data folder, as its tools find it, and what in it is never looked at: away from macOS it is
 *  XDG's, which keeps the files you deleted in its `Trash`. Null where it names the home or a folder above it, which is
 *  no data folder. */
const dataFolder = (home: string, env: NodeJS.ProcessEnv): { readonly root: string; readonly closed: readonly string[] } | null => {
  if (process.platform === 'darwin') return { root: join(home, 'Library', 'Application Support'), closed: [] };
  const named = env['XDG_DATA_HOME'] ?? '', root = isAbsolute(named) ? resolve(named) : join(home, '.local', 'share');
  return within(home, root) ? null : { root, closed: [join(root, 'Trash')] };
};

const EVERYONE_RUNS = 0o111;
const runs = async (path: string): Promise<boolean> => { const s = await lstat(path).catch(() => null); return s?.isFile() === true && (s.mode & EVERYONE_RUNS) === EVERYONE_RUNS; };
/** A folder's entries in one order on every disk, so a budget ends the look at the same place each time. */
const entriesOf = async (dir: string): Promise<readonly Dirent[]> => (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1));

type Folder = { readonly dir: string; readonly way: readonly string[] };
/** What lies in the folder, level by level, so a budget is spent on every tool before it is spent on one tool's depths. A
 *  link is no folder and no file here: what one names lies elsewhere. */
const met = async function* (root: string, closed: ReadonlySet<string>): AsyncGenerator<{ readonly e: Dirent; readonly path: string; readonly way: readonly string[] }> {
  let level: readonly Folder[] = [{ dir: root, way: [] }];
  for (let depth = 1; depth <= INSTALLED_PROGRAMS.depth; depth += 1) {
    const below: Folder[] = [];
    for (const { dir, way } of level) {
      const entries = (await entriesOf(dir)).map((e) => ({ e, path: join(dir, e.name), way }));
      yield* entries;
      below.push(...entries.filter(({ e, path }) => e.isDirectory() && !closed.has(path)).map(({ path }) => ({ dir: path, way: [...way, path] })));
    }
    level = below;
  }
};

const look = async (root: string, closed: ReadonlySet<string>): Promise<Installed> => {
  const programs: string[] = [], folders = new Set<string>(), onDisk = await realpath(root).catch(() => root);
  const spelled = (paths: Iterable<string>): readonly string[] => [...new Set([...paths].flatMap((p) => [p, join(onDisk, relative(root, p))]))];
  const seen = (): Omit<Installed, 'cut'> => ({ found: programs.length, programs: spelled(programs), folders: spelled(folders) });
  let entries = 0;
  for await (const { e, path, way } of met(root, closed)) {
    if (entries >= INSTALLED_PROGRAMS.entries || programs.length >= INSTALLED_PROGRAMS.programs) return { ...seen(), cut: true };
    entries += 1;
    if (!e.isFile() || !(await runs(path))) continue;
    programs.push(path);
    for (const f of way) folders.add(f);
  }
  return { ...seen(), cut: false };
};

/** What was last found, by home; the look going on there, one at a time, so a folder that never answers holds one call and
 *  not one for each worker; and the homes whose look is late. */
const last = new Map<string, Installed>(), going = new Map<string, Promise<void>>(), late = new Set<string>();
const begun = (home: string, closed: readonly string[], env: NodeJS.ProcessEnv): Promise<void> => {
  const at = dataFolder(home, env);
  const looking = (at === null ? Promise.resolve(NONE) : look(at.root, new Set([...at.closed, ...closed])))
    .then((installed) => { last.set(home, installed); late.delete(home); })
    .finally(() => { going.delete(home); });
  going.set(home, looking);
  return looking;
};
/** **Looks for them**, but in the `closed` places, which hold logins. A look still going after its budget is no longer waited
 *  for: what was last found stands until it ends. */
export const lookForInstalled = async (home: string, closed: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<void> => {
  const looking = going.get(home) ?? begun(home, closed, env);
  if ((await waitedFor(looking.then(() => true), INSTALLED_PROGRAMS.ms)) !== null) return;
  late.add(home);
  log(`your user data folder did not answer in ${String(INSTALLED_PROGRAMS.ms)} ms: ${installedPrograms(home).found === 0 ? 'workers start without the programs in it' : `workers start with the ${plural(installedPrograms(home).found, 'program')} last found in it`} until it does`);
};
/** **The programs in your data folder**, as last found: the disk is not asked. */
export const installedPrograms = (home: string): Installed => last.get(home) ?? NONE;

/** What a worker's rules say where the last look was late, or a budget ended it. '' where neither. */
export const unreachedSaid = (home: string): string => {
  const { found, cut } = installedPrograms(home);
  if (late.has(home)) return 'Your user data folder did not answer when Briefy last looked there for programs: a tool that reads as missing may be installed.';
  return cut ? `Your sandbox opens ${String(found)} programs from the user data folder, and Briefy stopped looking there at its limit: a tool that reads as missing may be installed.` : '';
};
