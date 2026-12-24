// **Packages of a folder below the project's top that a checkout has not got.** A checkout is given the packages at the
// top (`deps.ts`, `kept-install.ts`). A folder below it with packages of its own — a workspace member on another version
// of a tool, a nested project — starts without them, and Node then finds whatever is installed above it: a check passes
// on a version the user does not run, and nothing fails. So the folders are found and named: in the worker's rules, on
// the task's start line and on its verdict. Nothing is installed, moved or written here; both trees are only read.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '../core/log.js';
import { gitSaid } from '../core/sentences.js';
import { tryCatch } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { SPREAD, type Git, type Installed } from './deps.js';
import { listed, NAMED, rulesFor } from './unfaithful.js';

const MANIFEST = 'package.json';
/** The manifests git tracks below the top, read from the index: no walk of the user's tree. */
const BELOW: readonly string[] = ['ls-files', '-z', '--', `:(glob)*/**/${MANIFEST}`, `:(exclude,glob)**/${SPREAD}/**`];

const there = async (path: string): Promise<boolean> => (await tryCatch(() => stat(path))).ok;

/** The names an installed folder may hold packages under, a scope's (`@app/ui`) one by one; none where it is not there. */
const namesIn = async (dir: string): Promise<readonly string[]> => {
  const entries = await tryCatch(() => readdir(dir));
  const names = (entries.ok ? entries.value : []).filter((name) => !name.startsWith('.'));
  const each = await Promise.all(names.map(async (name) => (name.startsWith('@') ? (await namesIn(join(dir, name))).map((inside) => `${name}/${inside}`) : [name])));
  return each.flat();
};

type Pair = { /** The user's own checkout. */ readonly repo: string; /** The checkout made of it. */ readonly dir: string };

/** Whether the user's checkout has a package in `folder` that this one has not. Each is looked for by its manifest, so a
 *  folder half filled, or holding links to nothing, is not taken for a whole one. */
const lacks = async (o: Pair, folder: string): Promise<boolean> => {
  const at = join(folder, SPREAD), names = await namesIn(join(o.repo, at));
  if (names.length === 0 || !(await there(join(o.dir, folder, MANIFEST)))) return false;
  for (const name of names) {
    const manifest = join(at, name, MANIFEST);
    if ((await there(join(o.repo, manifest))) && !(await there(join(o.dir, manifest)))) return true;
  }
  return false;
};

/** The folders below the top whose packages the user's checkout has and this one has not, as both stand now. */
const lackedBelow = async (git: Git<Error>, o: Pair): Promise<readonly string[]> => {
  const tracked = await git(o.repo, BELOW);
  if (!tracked.ok) log(`the packages below the top of ${o.dir} were not looked at: ${gitSaid(tracked.error.message)}`);
  const folders = (tracked.ok ? tracked.value.split('\0') : []).filter((path) => path !== '').map((path) => path.slice(0, -MANIFEST.length - 1));
  const lacking = await Promise.all(folders.map((folder) => lacks(o, folder)));
  return folders.filter((_, i) => lacking[i] === true);
};

const RUNS_ON = 'a command run there uses what is installed above it, which can be another version';
const fact = (names: readonly string[]): string => `${listed(names)} ${names.length === 1 ? 'has' : 'have'} installed packages in the main checkout that are not in this one: ${RUNS_ON}`;

/** What each checkout lacked as its rules were written, for the start line, which reads no file. */
const found = new Map<string, readonly string[]>();

/** A checkout's rules as it is handed over (`unfaithful.ts rulesFor`), with the folders it lacks packages for. */
export const rulesWithLacked = async (git: Git<Error>, o: Pair, rules: Compiled, installed: Installed): Promise<Compiled> => {
  const [own, names] = [await rulesFor(rules, o.dir, installed), await lackedBelow(git, o)];
  if (names.length === 0) {
    found.delete(o.dir);
    return own;
  }
  found.set(o.dir, names);
  return { ...own, rules: `${own.rules}\n- When this checkout was set up: ${fact(names)}. Say so in your report where a result rests on it.` };
};

/** The task's start line, from the look its rules were written on; '' where it lacks none. */
export const lackedNotice = (dir: string): string => {
  const names = found.get(dir) ?? [];
  return names.length === 0 ? '' : fact(names);
};

/** The verdict's words, looked at as the checks start; '' where it lacks none. Past the names a line holds, all of them
 *  are on the line under it. */
export const lackedSaid = async (git: Git<Error>, o: Pair): Promise<string> => {
  const names = await lackedBelow(git, o);
  if (names.length === 0) return '';
  return `as the checks started, ${fact(names)}${names.length > NAMED ? `\nall of them: ${names.join(', ')}` : ''}`;
};
