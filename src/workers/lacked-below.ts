// **A folder below the project's top that gets other package versions in a checkout.** A checkout is given the packages
// at the top (`deps.ts`, `kept-install.ts`). A folder below it with packages of its own — a workspace member on another
// version of a tool, a nested project — starts without them, and Node then finds whatever is installed above it: a check
// passes on a version the user does not run, and nothing fails. So each package such a folder asks for, or has of its own
// in the user's checkout, is looked up from that folder in both checkouts as Node looks it up, and a difference is said
// with both versions: in the worker's rules, on the task's start line, on its verdict. Both trees are only read.
import { open, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { gitSaid } from '../core/sentences.js';
import type { Compiled } from '../memory/compile.js';
import { SPREAD, within, type Git, type Installed } from './deps.js';
import { READING } from './jail-written.js';
import { listed, rulesFor } from './unfaithful.js';
import { meets } from './version-asked.js';

const MANIFEST = 'package.json';
const MANIFEST_BYTES = 1_048_576;
/** The manifests git tracks below the top, read from the index: no walk of the user's tree. */
const BELOW: readonly string[] = ['ls-files', '-z', '--', `:(glob)*/**/${MANIFEST}`, `:(exclude,glob)**/${SPREAD}/**`];
/** A package's name and version as npm spells them. Anything else is no path to look under and no words to repeat. */
const NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u;
const VERSION = /^[\w.+-]{1,64}$/u;

/** A manifest's object; null where there is none. A pipe is never waited on, and a package may be a hard link to its
 *  manager's store, so its number of names says nothing. */
const manifestIn = async (dir: string): Promise<Record<string, unknown> | null> => {
  const text = await tryCatch(async () => {
    const file = await open(join(dir, MANIFEST), READING);
    try {
      const stat = await file.stat();
      return stat.isFile() && stat.size <= MANIFEST_BYTES ? await file.readFile('utf8') : '';
    } finally {
      await file.close();
    }
  });
  const read = text.ok ? attempt((): unknown => JSON.parse(text.value)) : null;
  return read?.ok === true && isObject(read.value) ? read.value : null;
};

/** What a manifest asks for, by name. */
const asksOf = (manifest: Record<string, unknown>): Readonly<Record<string, unknown>> =>
  Object.fromEntries(['optionalDependencies', 'devDependencies', 'dependencies'].map((group) => manifest[group]).filter(isObject).flatMap((group) => Object.entries(group)));

/** The names an installed folder may hold packages under, a scope's (`@app/ui`) one by one; none where it is not there. */
const namesIn = async (dir: string): Promise<readonly string[]> => {
  const entries = await tryCatch(() => readdir(dir));
  const names = (entries.ok ? entries.value : []).filter((name) => !name.startsWith('.')).sort();
  const each = await Promise.all(names.map(async (name) => (name.startsWith('@') ? (await namesIn(join(dir, name))).map((inside) => `${name}/${inside}`) : [name])));
  return each.flat();
};

type Pair = { /** The user's own checkout. */ readonly repo: string; /** The checkout made of it. */ readonly dir: string };
/** The version a command run in `folder` of one checkout finds: the nearest package above it, as far as the checkout's
 *  top. Null where there is none, '' where it says none or lies where this look does not read. */
type Resolve = (folder: string, name: string) => Promise<string | null>;

/** `roots`: the folders a package may lie in to be read. A worker can leave a link in its checkout to anywhere. */
const resolverIn = (root: string, roots: readonly string[] | null): Resolve => {
  const seen = new Map<string, Promise<string | null>>();
  const look = async (path: string): Promise<string | null> => {
    const at = await tryCatch(() => realpath(path));
    if (!at.ok) return null;
    if (roots !== null && !roots.some((r) => within(r, at.value))) return '';
    const manifest = await manifestIn(at.value), version = manifest?.['version'];
    if (manifest === null) return null;
    return typeof version === 'string' && VERSION.test(version) ? version : '';
  };
  const once = (path: string): Promise<string | null> => {
    const looked = seen.get(path) ?? look(path);
    seen.set(path, looked);
    return looked;
  };
  const from: Resolve = async (folder, name) => {
    const found = await once(join(root, folder, SPREAD, name));
    return found !== null || folder === '.' ? found : from(dirname(folder), name);
  };
  return from;
};

/** How many are looked at together: a workspace has hundreds of folders and a nested project hundreds of packages, and
 *  each is a file held open. */
const AT_ONCE = 8;
const bounded = async <T, R>(items: readonly T[], each: (item: T) => Promise<R>): Promise<readonly R[]> => {
  const out: R[] = [], next = items.entries();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const [i, item] of next) out[i] = await each(item);
  }));
  return out;
};

/** A folder on other versions, and what is said of it: its first such package, both versions, and how many more. */
type Other = { readonly folder: string; readonly said: string };
/** What one folder gets otherwise than in the user's checkout; null where nothing. A difference counts where this
 *  checkout's version is not the one the folder asks for and the user's is, or where the user's folder has the package of
 *  its own and asks for the same as here: one the task itself changed is its work. No difference is claimed where a
 *  version was not read. */
const otherIn = async (o: Pair, find: { readonly theirs: Resolve; readonly here: Resolve }, folder: string): Promise<Other | null> => {
  const [mine, users, own] = await Promise.all([manifestIn(join(o.dir, folder)), manifestIn(join(o.repo, folder)), namesIn(join(o.repo, folder, SPREAD))]);
  if (mine === null || users === null) return null;
  const asks = asksOf(mine), kept = new Set(JSON.stringify(asks) === JSON.stringify(asksOf(users)) ? own : []);
  const names = [...new Set([...Object.keys(asks), ...kept])].filter((name) => NAME.test(name));
  const others = await bounded(names, async (name) => {
    const [theirs, here] = await Promise.all([find.theirs(folder, name), find.here(folder, name)]);
    if (theirs === null || theirs === '' || here === '' || here === theirs) return '';
    const broke = here !== null && meets(theirs, asks[name]) && !meets(here, asks[name]);
    return broke || kept.has(name) ? `${name} ${here ?? 'not installed'}, there ${theirs}` : '';
  });
  const [first, ...more] = others.filter((said) => said !== '');
  return first === undefined ? null : { folder, said: `${folder} (${first}${more.length === 0 ? '' : `, and ${String(more.length)} more`})` };
};

/** The folders below the top that get other versions in this checkout, as both stand now. */
const othersBelow = async (git: Git<Error>, o: Pair): Promise<readonly Other[]> => {
  const tracked = await git(o.repo, BELOW);
  if (!tracked.ok) log(`the packages below the top of ${o.dir} were not looked at: ${gitSaid(tracked.error.message)}`);
  const folders = (tracked.ok ? tracked.value.split('\0') : []).filter((path) => path !== '').map(dirname);
  const roots = await Promise.all([o.repo, o.dir].map((root) => realpath(root).catch(() => root)));
  const find = { theirs: resolverIn(o.repo, null), here: resolverIn(o.dir, roots) };
  return (await bounded(folders, (folder) => otherIn(o, find, folder))).filter((other) => other !== null);
};

const IN = 'other package versions than the main checkout in';
/** How many folders a line on the screen names; the rules name more (`listed`). */
const SHOWN = 3;

/** What was found as each checkout's rules were written, for the start line, which reads no file. */
const found = new Map<string, readonly string[]>();

/** A checkout's rules as it is handed over (`unfaithful.ts rulesFor`), with the folders on other versions. */
export const rulesWithLacked = async (git: Git<Error>, o: Pair, rules: Compiled, installed: Installed): Promise<Compiled> => {
  const own = await rulesFor(rules, o.dir, installed), said = (await othersBelow(git, o)).map((other) => other.said);
  if (said.length === 0) {
    found.delete(o.dir);
    return own;
  }
  found.set(o.dir, said);
  return { ...own, rules: `${own.rules}\n- This checkout was set up with ${IN} ${listed(said)}. Say so in your report where a result rests on it.` };
};

/** The task's start line: how its checkout was set up, for its worker may have installed since; '' where the same. */
export const lackedNotice = (dir: string): string => {
  const said = found.get(dir) ?? [];
  return said.length === 0 ? '' : `set up with ${IN} ${listed(said, SHOWN)}`;
};

type Note = { readonly name: string; readonly ok: true; readonly warning: true; readonly evidence: string };
const NOTE = 'nested packages';
/** Whether a verdict's row is this note: no check found it, and nothing in the change is to be fixed for it. */
export const lackedIn = (c: { readonly name: string; readonly warning?: true }): boolean => c.name === NOTE && c.warning === true;
const noteOf = (evidence: string): Note => ({ name: NOTE, ok: true, warning: true, evidence });

/** The verdict's note, looked at as the checks start, never a refusal; none where there is nothing to say. Past the
 *  folders its line holds, all of them are on the line under it. */
export const lackedRow = async (git: Git<Error>, o: { readonly repo: string | undefined; readonly dir: string }): Promise<readonly Note[]> => {
  const said = o.repo === undefined ? [] : (await othersBelow(git, { repo: o.repo, dir: o.dir })).map((other) => other.said);
  return said.length === 0 ? [] : [noteOf(`warning: the checks started on ${IN} ${listed(said, SHOWN)}${said.length > SHOWN ? `\nall of them: ${said.join(', ')}` : ''}`)];
};

/** The merge's note, on one line with its checks: the folders alone. The task's own verdict has said the versions. */
export const lackedShort = async (git: Git<Error>, o: Pair): Promise<readonly Note[]> => {
  const others = await othersBelow(git, o);
  return others.length === 0 ? [] : [noteOf(listed(others.map((other) => other.folder), SHOWN))];
};
