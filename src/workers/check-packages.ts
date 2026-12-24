// The packages a check's own checkout runs on (`harness/throwaway.ts checkoutAt`): the main checkout's where they are the
// ones its lockfile names, else an install Briefy made from that lockfile in a checkout it cut itself, else, said on the
// verdict, the main checkout's as they are. No other checkout's are ever taken: where the main one has none to give, the
// check is said to be one that could not run.
//
// Two stores, each entry an install Briefy made and nothing but checks read. Each is known by all its package manager
// reads of the tree (`READ`), the lockfile among it:
//  · `landed`: made from a commit work lands on;
//  · `tried`: one for a tree, made from work that has not landed, and given to that same tree alone. It becomes a landed
//    one once its tree is the one work lands on.
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { LOCK_FILES } from '../core/changes.js';
import { cloned, INSTALLED_FROM, installsFor, keyOf, linkInto, lockOf, madeFor, markOf, SPREAD, type Git, type Lock } from './deps.js';
import { real } from './jail.js';
import { keep, lockIn, ownFolder, prune, there } from './kept-install.js';
import { keptInstalls } from './worktree.js';

/** What a repo installs and never commits. */
export const INSTALLED: readonly string[] = [SPREAD, '.venv'];

/** What npm, pnpm, yarn and bun are documented to read of a project as they install, at the root or in a workspace: the
 *  manifests, the lockfiles, their settings and hooks, and the patches they apply. */
const READ: readonly string[] = [
  'package.json', 'package.json5', 'package.yaml', 'pnpm-workspace.yaml', 'binding.gyp',
  ...LOCK_FILES, 'npm-shrinkwrap.json', 'bun.lockb',
  '.npmrc', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.pnpmfile.cjs', '.pnpmfile.mjs', '*.patch', '.yarn/**',
].map((name) => `:(glob)**/${name}`);

/** What a checkout was given: `said` is what a reader of its checks is told of it, '' where its packages are the ones its
 *  lockfile names; `bare` where it lacks packages it needs, so no check of it says anything of the project. */
type Packages = { readonly said: string; readonly bare: boolean };
const RIGHT: Packages = { said: '', bare: false };

type Cut = { readonly dir: string; readonly drop: () => Promise<void> };
type At = {
  readonly git: Git<string>;
  readonly repo: string;
  readonly dir: string;
  /** A clean install of a checkout from its own lockfile. */
  readonly install: (dir: string) => Promise<boolean>;
  /** For a checkout just cut, which holds its commit and nothing else: only its install is kept. `base` is the commit its
   *  work lands on; `cut` makes one more checkout, with no packages. */
  readonly fresh?: { readonly base?: string | undefined; readonly cut: (ref: string) => Promise<Result<Cut, string>> };
};

/** A link into a checkout under Briefy's home leads where no jail reads. */
const linkable = (repo: string): boolean => {
  const [at, briefy] = [real(repo), real(paths.home)];
  return at !== briefy && !at.startsWith(`${briefy}${sep}`);
};

/** One installed folder of `from` into `dir`: linked, or a copy whose install held still while it was taken. */
const given = async (from: string, dir: string, name: string, o: { readonly link: boolean }): Promise<boolean> => {
  if (o.link) return linkInto(from, dir, name);
  const before = markOf(from, name);
  if ((await cloned(join(from, name), join(dir, name), { full: true })) && before !== null && markOf(from, name) === before) return true;
  await rm(join(dir, name), { recursive: true, force: true });
  return false;
};

/** The main checkout's own installed folder, where an install finished there. */
const mains = async (at: At, name: string): Promise<boolean> =>
  markOf(at.repo, name) !== null && (await ownFolder(join(at.repo, name))) && given(at.repo, at.dir, name, { link: linkable(at.repo) });

const idOf = async (at: At, name: string): Promise<string | null> => {
  const read = await at.git(at.dir, ['rev-parse', '--verify', '--quiet', name]);
  return read.ok && read.value.trim() !== '' ? read.value.trim() : null;
};

/** Whether a package manager reads the same in both: `args` names the two for git. */
const readsSame = async (at: At, dir: string, args: readonly string[]): Promise<boolean> => {
  const moved = await at.git(dir, [...args, '--', ...READ]);
  return moved.ok && moved.value.trim() === '';
};

/** Whether the main checkout's packages are the ones this tree installs. */
const current = async (at: At, lock: Lock): Promise<boolean> => {
  const head = await idOf(at, 'HEAD');
  return head !== null && (await madeFor(at.repo, SPREAD, lock)) && readsSame(at, at.repo, ['diff', '--name-only', '--no-ext-diff', '--no-renames', head]);
};

/** The install in `dir` kept at `entry`. One that wrote anywhere past the packages' folder is not: a copy of that folder
 *  alone would lack the rest. */
const keptAt = async (at: At, entry: string, dir: string): Promise<boolean> => {
  const wrote = await at.git(dir, ['ls-files', '--others', '--directory']);
  if (wrote.ok && wrote.value.trim() === `${SPREAD}/`) await keep(dirname(entry), basename(entry), dir, { full: true });
  return there(entry);
};

/** Where the commit work lands on installs the same: that commit, and its tree. */
const landing = async (at: At): Promise<{ readonly base: string; readonly tree: string } | null> => {
  const base = at.fresh?.base;
  if (base === undefined || !(await readsSame(at, at.dir, ['diff-tree', '-r', '--name-only', '--no-renames', base, 'HEAD']))) return null;
  const tree = await idOf(at, `${base}^{tree}`);
  return tree === null ? null : { base, tree };
};

/** The install tried for a tree that landed since, a landed one from now on. */
const promoted = async (from: string, entry: string): Promise<boolean> => {
  const moved = await tryCatch(async () => {
    await mkdir(dirname(entry), { recursive: true });
    await rename(from, entry);
  });
  if (moved.ok) await prune(dirname(entry));
  return moved.ok && there(entry);
};

/** Entries whose install failed, or for `landed` could not be kept: not made again while this daemon runs. */
const failed = new Set<string>();

/** An install made in one more checkout of `base`, kept at `entry`; one that fails is not tried for that tree again, `tried`. */
const madeAt = async (at: At, base: string, o: { readonly entry: string; readonly tried: string }): Promise<boolean> => {
  const cut = await at.fresh?.cut(base);
  if (cut?.ok !== true) return false;
  try {
    if (await at.install(cut.value.dir)) return await keptAt(at, o.entry, cut.value.dir);
    failed.add(o.tried);
    return false;
  } finally { await cut.value.drop(); }
};

/** Whether `landed` holds the entry, made first where the commit work lands on installs the same. */
const landedAt = (at: At, o: { readonly entry: string; readonly tried: string }): Promise<boolean> => oneAtATime(`install:${o.entry}`, async () => {
  if (await there(o.entry)) return true;
  const on = await landing(at);
  if (on === null) return false;
  if (await promoted(`${o.tried}-${on.tree}`, o.entry)) return true;
  if (failed.has(o.entry)) return false;
  const made = await madeAt(at, on.base, { entry: o.entry, tried: `${o.tried}-${on.tree}` });
  if (!made) failed.add(o.entry);
  return made;
});

/** A clean install in the checkout itself, or a copy of the one made for this same tree. */
const triedFor = async (at: At, tried: string): Promise<boolean> => {
  const tree = at.fresh === undefined ? null : await idOf(at, 'HEAD^{tree}');
  if (tree === null) return at.install(at.dir);
  const entry = `${tried}-${tree}`;
  return oneAtATime(`install:${entry}`, async () => {
    if ((await there(entry)) && (await cloned(entry, join(at.dir, SPREAD), { full: true }))) return true;
    if (failed.has(entry)) return false;
    if (!(await at.install(at.dir))) {
      failed.add(entry);
      return false;
    }
    await keptAt(at, entry, at.dir);
    return true;
  });
};

/** What an install of the checkout is known by. Unread, it is this checkout's alone. */
const keyFor = async (at: At, lock: Lock): Promise<string> => {
  const read = await at.git(at.dir, ['ls-files', '--stage', '--', ...READ]);
  return keyOf({ file: lock.file, text: `${lock.text}\n${read.ok ? read.value : at.dir}` });
};

/** The packages `lock` names, into the checkout; what is said where they could not be had. */
const named = async (at: At, lock: Lock): Promise<string> => {
  if ((await current(at, lock)) && (await mains(at, SPREAD))) return '';
  const spread = join(at.dir, SPREAD), stores = keptInstalls(at.repo), key = await keyFor(at, lock);
  // Half a folder a link left would be copied into, not over.
  await rm(spread, { recursive: true, force: true });
  const tried = join(`${stores}.tried`, key), entry = join(`${stores}.landed`, key);
  if ((await landedAt(at, { entry, tried })) && (await cloned(entry, spread, { full: true }))) return '';
  if (await triedFor(at, tried)) return '';
  await rm(spread, { recursive: true, force: true });
  const why = `a clean install from ${basename(lock.file)} failed`;
  return (await mains(at, SPREAD)) ? `${why}: the checks ran on the main checkout's packages, which may not be the ones it names` : `${why}: the checks ran without the packages it names`;
};

/** Whether the commit work lands on names what goes in `name` by a lockfile this tree has no longer, or not as a file. */
const lost = async (at: At, name: string): Promise<boolean> => {
  const base = at.fresh?.base, locks = INSTALLED_FROM.get(name) ?? [];
  if (base === undefined || lockOf(at.dir, locks) !== null) return false;
  const ids = await Promise.all(locks.map((file) => Promise.all([idOf(at, `${base}:${file}`), idOf(at, `HEAD:${file}`)])));
  return ids.some(([was, now]) => was !== null && was !== now);
};

/** An installed folder no clean install is known for: the main checkout's, which no worker writes, or none. */
const borrowed = async (at: At, name: string): Promise<Packages> => {
  if (await mains(at, name)) {
    const lock = lockOf(at.dir, INSTALLED_FROM.get(name));
    if (lock !== null && (await madeFor(at.repo, name, lock))) return RIGHT;
    return { said: `the checks ran on the main checkout's ${name}, which may not be the one this work names`, bare: false };
  }
  // A project with none of it anywhere runs its checks as they are: nothing says they need any.
  const { any } = await installsFor(at.git, at.repo, { name, dir: at.dir });
  if (any === null && !(await lost(at, name))) return RIGHT;
  return { said: `the main checkout has no finished ${name}; install it there, then try again`, bare: true };
};

/** What the checkout has not got of its installed folders, given. */
export const packagesFor = async (at: At): Promise<Packages> => {
  const lock = await lockIn(at.dir), each: Packages[] = [];
  for (const name of INSTALLED) {
    if (await there(join(at.dir, name))) continue;
    each.push(name === SPREAD && lock !== null ? { said: await named(at, lock), bare: false } : await borrowed(at, name));
  }
  const bare = each.filter((one) => one.bare), said = (bare.length > 0 ? bare : each).map((one) => one.said).filter((one) => one !== '').join('; ');
  if (said !== '') log(`a check's checkout of ${at.repo}: ${said}`);
  return { said, bare: bare.length > 0 };
};
