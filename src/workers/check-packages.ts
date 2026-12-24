// The packages a check's own checkout runs on (`harness/throwaway.ts checkoutAt`): the main checkout's where they are the
// ones its lockfile names, else an install Briefy made from that lockfile in a checkout it cut itself, else, said on the
// verdict, the main checkout's as they are.
//
// Two stores, each entry an install Briefy made and nothing but checks read:
//  · `landed`: one for a lockfile, made from a commit work lands on;
//  · `tried`: one for a lockfile and a tree, made from work that has not landed, and given to that same tree alone. It
//    becomes the lockfile's once its tree is the one work lands on.
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { cloned, installsFor, keyOf, linkInto, madeFor, markOf, SPREAD, type Git, type Lock } from './deps.js';
import { real } from './jail.js';
import { keep, lockIn, ownFolder, prune, there } from './kept-install.js';
import { keptInstalls } from './worktree.js';

/** What a repo installs and never commits. */
export const INSTALLED: readonly string[] = [SPREAD, '.venv'];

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

/** The main checkout's packages, where an install finished there; with a `lock`, only the ones it names. */
const mains = async (at: At, lock?: Lock): Promise<boolean> =>
  markOf(at.repo, SPREAD) !== null && (await ownFolder(join(at.repo, SPREAD))) && (lock === undefined || (await madeFor(at.repo, SPREAD, lock)))
  && given(at.repo, at.dir, SPREAD, { link: linkable(at.repo) });

const idOf = async (at: At, name: string): Promise<string | null> => {
  const read = await at.git(at.dir, ['rev-parse', '--verify', '--quiet', name]);
  return read.ok && read.value.trim() !== '' ? read.value.trim() : null;
};

/** The install in `dir` kept at `entry`. One that wrote anywhere past the packages' folder is not: a copy of that folder
 *  alone would lack the rest. */
const keptAt = async (at: At, entry: string, dir: string): Promise<boolean> => {
  const wrote = await at.git(dir, ['ls-files', '--others', '--directory']);
  if (wrote.ok && wrote.value.trim() === `${SPREAD}/`) await keep(dirname(entry), basename(entry), dir, { full: true });
  return there(entry);
};

/** Where the commit work lands on has this same lockfile: that commit, and its tree. */
const landing = async (at: At, file: string): Promise<{ readonly base: string; readonly tree: string } | null> => {
  const base = at.fresh?.base;
  if (base === undefined) return null;
  const [theirs, ours, tree] = await Promise.all([idOf(at, `${base}:${file}`), idOf(at, `HEAD:${file}`), idOf(at, `${base}^{tree}`)]);
  return theirs === null || theirs !== ours || tree === null ? null : { base, tree };
};

/** The install tried for a tree that landed since, the lockfile's from now on. */
const promoted = async (from: string, entry: string): Promise<boolean> => {
  const moved = await tryCatch(async () => {
    await mkdir(dirname(entry), { recursive: true });
    await rename(from, entry);
  });
  if (moved.ok) await prune(dirname(entry));
  return moved.ok && there(entry);
};

/** An install made in one more checkout of `base`, kept at `entry`. */
const madeAt = async (at: At, base: string, entry: string): Promise<boolean> => {
  const cut = await at.fresh?.cut(base);
  if (cut?.ok !== true) return false;
  try { return (await at.install(cut.value.dir)) && (await keptAt(at, entry, cut.value.dir)); } finally { await cut.value.drop(); }
};

/** Lockfiles whose install failed on the commit work lands on, or could not be kept: not made again only to be kept. */
const unkept = new Set<string>();

/** Whether `landed` holds the lockfile's entry, made first where the commit work lands on has the same lockfile. */
const landedAt = (at: At, lock: Lock, o: { readonly entry: string; readonly tried: string }): Promise<boolean> => oneAtATime(`install:${o.entry}`, async () => {
  if (await there(o.entry)) return true;
  const on = await landing(at, basename(lock.file));
  if (on === null) return false;
  if (await promoted(`${o.tried}-${on.tree}`, o.entry)) return true;
  if (unkept.has(o.entry)) return false;
  const made = await madeAt(at, on.base, o.entry);
  if (!made) unkept.add(o.entry);
  return made;
});

/** A clean install in the checkout itself, or a copy of the one made for this same tree. */
const triedFor = async (at: At, tried: string): Promise<boolean> => {
  const tree = at.fresh === undefined ? null : await idOf(at, 'HEAD^{tree}');
  if (tree === null) return at.install(at.dir);
  const entry = `${tried}-${tree}`;
  return oneAtATime(`install:${entry}`, async () => {
    if ((await there(entry)) && (await cloned(entry, join(at.dir, SPREAD), { full: true }))) return true;
    if (!(await at.install(at.dir))) return false;
    await keptAt(at, entry, at.dir);
    return true;
  });
};

/** The packages `lock` names, into the checkout; what is said where they could not be had. */
const named = async (at: At, lock: Lock): Promise<string> => {
  if (await mains(at, lock)) return '';
  const spread = join(at.dir, SPREAD), stores = keptInstalls(at.repo), key = keyOf(lock);
  // Half a folder a link left would be copied into, not over.
  await rm(spread, { recursive: true, force: true });
  const tried = join(`${stores}.tried`, key), entry = join(`${stores}.landed`, key);
  if ((await landedAt(at, lock, { entry, tried })) && (await cloned(entry, spread, { full: true }))) return '';
  if (await triedFor(at, tried)) return '';
  await rm(spread, { recursive: true, force: true });
  const failed = `a clean install from ${basename(lock.file)} failed`;
  return (await mains(at)) ? `${failed}: the checks ran on the main checkout's packages, which may not be the ones it names` : `${failed}: the checks ran without the packages it names`;
};

/** An installed folder no clean install is known for: one made for the same lockfile, else any that finished. */
const borrowed = async (at: At, name: string): Promise<string> => {
  const has = await installsFor(at.git, at.repo, { name, dir: at.dir }), from = has.exact ?? has.any;
  if (from === null || !(await given(from, at.dir, name, { link: from === at.repo && linkable(at.repo) }))) return '';
  return from === at.repo ? '' : `${name} is a copy of another checkout's: Briefy knows no clean install for it here`;
};

/** What the checkout has not got of its installed folders, given; what a reader of its checks is told of them, '' where
 *  they are the ones its lockfile names. */
export const packagesFor = async (at: At): Promise<string> => {
  const lock = await lockIn(at.dir), said: string[] = [];
  for (const name of INSTALLED) {
    if (await there(join(at.dir, name))) continue;
    said.push(name === SPREAD && lock !== null ? await named(at, lock) : await borrowed(at, name));
  }
  const note = said.filter((one) => one !== '').join('; ');
  if (note !== '') log(`a check's checkout of ${at.repo}: ${note}`);
  return note;
};
