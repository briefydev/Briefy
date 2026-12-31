// The packages a check's own checkout runs on (`harness/throwaway.ts checkoutAt`): the main checkout's where they are the
// ones its lockfile names, else an install Briefy made from that lockfile in a checkout it cut itself. Where it can make
// none, said on the verdict: the main checkout's as they are, else the ones in the work's own checkout, never in another
// task's. A check that fails with none at all is one that could not be checked.
//
// Two stores, each entry an install Briefy made and nothing but checks read. Each is known by all its package manager
// reads of the tree (`READ`), the lockfile among it:
//  · `landed`: made from a commit work lands on;
//  · `tried`: one for a tree, made from work that has not landed, and given to that same tree alone. It becomes a landed
//    one once its tree is the one work lands on.
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { couldNotStart } from '../core/words.js';
import { removeTree } from '../core/files.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { LOCK_FILES } from '../core/changes.js';
import { cloned, INSTALLED_FROM, installsFor, installStamp, keyOf, linkInto, lockOf, madeFor, markOf, SPREAD, type Git, type Lock } from './deps.js';
import { real } from './jail.js';
import { failedLately, failedNow, keep, lockIn, ownFolder, prune, there } from './kept-install.js';
import { execOff } from './spawn-off.js';
import { keptInstalls } from './worktree.js';

/** What a repo installs and never commits. */
const INSTALLED: readonly string[] = [SPREAD, '.venv'];

/** What npm, pnpm, yarn and bun are documented to read of a project as they install, at the root or in a workspace: the
 *  manifests, the lockfiles, their settings and hooks, and the patches they apply. */
const READ: readonly string[] = [
  'package.json', 'package.json5', 'package.yaml', 'pnpm-workspace.yaml', 'binding.gyp',
  ...LOCK_FILES, 'npm-shrinkwrap.json', 'bun.lockb',
  '.npmrc', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.pnpmfile.cjs', '.pnpmfile.mjs', '*.patch', '.yarn/**',
].map((name) => `:(glob)**/${name}`);

/** What a checkout was given: `said` is what a reader of its checks is told of it, '' where its packages are the ones its
 *  lockfile names; `without` where it needs packages and has none, so a check that fails there says nothing of the project. */
export type Packages = { readonly said: string; readonly without: boolean; /** What names them in every checkout given the same, and how they stood as they were given (`deps.ts installStamp`). */ readonly stamp?: string; readonly laid?: readonly string[] };
/** What a pass on them may stand for (`harness/receipts.ts`): `checks`, a merge's or a pull request's; `goal`, that
 *  goal's check alone; `borrowed`, none. */
export type Stood = Pick<Packages, 'stamp' | 'laid'> & { readonly on: 'checks' | 'goal' | 'borrowed' };
export const stoodOn = ({ said, stamp, laid }: Packages): Stood => (said !== '' ? { on: 'borrowed' } : { on: 'checks', ...(stamp === undefined || laid === undefined ? {} : { stamp, laid }) });
/** A check that failed with no packages to run on: the one kind of not checked no repair can mend. */
export const lacking = (c: { readonly notChecked?: true; readonly packages?: string }): boolean => c.notChecked === true && c.packages !== undefined;
/** A check's row, with what its packages were. */
export const onPackages = <C extends { readonly ok: boolean; readonly evidence: string; readonly packages?: string; readonly notChecked?: true; readonly exit?: number | null }>(row: C, has: Packages): C => {
  // A check whose program could not start is told by the missing packages; one not checked for any other reason keeps its own.
  const held = row.notChecked === true && !(has.without && couldNotStart(row.exit));
  if (has.said === '' || row.packages !== undefined || held) return row;
  if (row.ok || !has.without) return { ...row, packages: has.said };
  return { ...row, notChecked: true, packages: `could not be checked for want of packages: ${has.said}` };
};

/** One installed folder: what is said of it, whether the checkout has it, null where nothing says it needs one, and its
 *  part of the stamp, absent where nothing names it. */
type Given = { readonly said: string; readonly got: boolean | null; readonly stamp?: string };
const right = (stamp: string): Given => ({ said: '', got: true, stamp });
/** The main checkout's, by its install's mark and its packages as they stand there. */
const rightOfMain = async (at: At, name: string): Promise<Given> => right(JSON.stringify([markOf(at.repo, name), await installStamp(at.repo)]));
const OWN: Given = { said: 'checked with the packages this task installed; Briefy could not install them itself', got: true };

type Cut = { readonly dir: string; readonly drop: () => Promise<void> };
type At = {
  readonly git: Git<string>;
  readonly repo: string;
  readonly dir: string;
  /** The checkout of the work itself, where it has one; empty once that checkout is gone. */
  readonly own?: string | null | undefined;
  /** A clean install of a checkout from its own lockfile, with the caches it is to use. */
  readonly install: (dir: string, caches: string) => Promise<boolean>;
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

/** The installed folder of the checkout `from`, where an install finished there. */
const takenFrom = async (at: At, from: string, name: string): Promise<boolean> =>
  markOf(from, name) !== null && (await ownFolder(join(from, name))) && given(from, at.dir, name, { link: from === at.repo && linkable(from) });
const mains = (at: At, name: string): Promise<boolean> => takenFrom(at, at.repo, name);
const works = async (at: At, name: string): Promise<boolean> => typeof at.own === 'string' && at.own !== '' && at.own !== at.repo && takenFrom(at, at.own, name);

/** An install for checks, with package caches kept for them: `kept`, for work that landed, else ones that go with it. */
const installed = async (at: At, dir: string, kept?: string): Promise<boolean> => {
  await mkdir(kept ?? paths.checks, { recursive: true });
  const caches = kept ?? await mkdtemp(join(paths.checks, 'briefy-checkout-caches-'));
  try { return await at.install(dir, caches); } finally { if (kept === undefined) await removeTree(caches); }
};

const idOf = async (at: At, name: string): Promise<string | null> => {
  const read = await at.git(at.dir, ['rev-parse', '--verify', '--quiet', name]);
  return read.ok && read.value.trim() !== '' ? read.value.trim() : null;
};

/** Whether a package manager reads the same in both: `args` names the two for git. */
const readsSame = async (at: At, dir: string, args: readonly string[]): Promise<boolean> => {
  const moved = await at.git(dir, [...args, '--', ...READ]);
  return moved.ok && moved.value.trim() === '';
};

/** Whether nothing the main checkout's install read was written since it finished. */
const sinceRead = async (at: At): Promise<boolean> => {
  const read = await at.git(at.repo, ['ls-files', '-z', '--', ...READ]), mark = markOf(at.repo, SPREAD);
  if (!read.ok || mark === null) return false;
  const files = read.value.split('\0').map((file) => file.trim()).filter((file) => file !== '');
  const written = await Promise.all(files.map((file) => tryCatch(() => lstat(join(at.repo, file)))));
  return written.every((file) => file.ok && file.value.mtimeMs <= mark);
};

/** Whether the main checkout's packages are the ones this tree installs. */
const current = async (at: At, lock: Lock): Promise<boolean> => {
  const head = await idOf(at, 'HEAD');
  return head !== null && (await madeFor(at.repo, SPREAD, lock)) && (await sinceRead(at)) && readsSame(at, at.repo, ['diff', '--name-only', '--no-ext-diff', '--no-renames', head]);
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

/** An install made in one more checkout of `base`, kept at `entry`; one that fails is not tried for that tree at once, `tried`. */
const madeAt = async (at: At, base: string, o: { readonly entry: string; readonly tried: string }): Promise<boolean> => {
  const cut = await at.fresh?.cut(base);
  if (cut?.ok !== true) return false;
  try {
    if (await installed(at, cut.value.dir, `${keptInstalls(at.repo)}.caches`)) return await keptAt(at, o.entry, cut.value.dir);
    failedNow(o.tried);
    return false;
  } finally { await cut.value.drop(); }
};

/** Whether `landed` holds the entry, made first where the commit work lands on installs the same. */
const landedAt = (at: At, o: { readonly entry: string; readonly tried: string }): Promise<boolean> => oneAtATime(`install:${o.entry}`, async () => {
  if (await there(o.entry)) return true;
  const on = await landing(at);
  if (on === null) return false;
  if (await promoted(`${o.tried}-${on.tree}`, o.entry)) return true;
  if (failedLately(o.entry)) return false;
  const made = await madeAt(at, on.base, { entry: o.entry, tried: `${o.tried}-${on.tree}` });
  if (!made) failedNow(o.entry);
  return made;
});

/** A clean install in the checkout itself, or a copy of the one made for this same tree. */
const triedFor = async (at: At, tried: string): Promise<boolean> => {
  const tree = at.fresh === undefined ? null : await idOf(at, 'HEAD^{tree}');
  if (tree === null) return installed(at, at.dir);
  const entry = `${tried}-${tree}`;
  return oneAtATime(`install:${entry}`, async () => {
    if ((await there(entry)) && (await cloned(entry, join(at.dir, SPREAD), { full: true }))) return true;
    if (failedLately(entry)) return false;
    if (!(await installed(at, at.dir))) {
      failedNow(entry);
      return false;
    }
    await keptAt(at, entry, at.dir);
    return true;
  });
};

/** The version of what runs an install's scripts, and what they build for: asked where the user's own shell stands. */
const runtime = async (at: At, lock: Lock): Promise<string> => {
  const tools = basename(lock.file) === 'bun.lock' ? ['node', 'bun'] : ['node'];
  const said = await Promise.all(tools.map((tool) => tryCatch(() => execOff(tool, ['--version'], { cwd: at.repo }))));
  return said.map((one) => (one.ok ? one.value.stdout.trim() : '')).join(' ');
};

/** What an install of the checkout is known by. Unread, it is this checkout's alone. */
const keyFor = async (at: At, lock: Lock): Promise<string> => {
  const read = await at.git(at.dir, ['ls-files', '--stage', '--', ...READ]);
  return keyOf({ file: lock.file, text: `${lock.text}\n${read.ok ? read.value : at.dir}\n${await runtime(at, lock)}` });
};

/** The packages `lock` names, into the checkout; what is said where they could not be had. */
const named = async (at: At, lock: Lock): Promise<Given> => {
  if ((await current(at, lock)) && (await mains(at, SPREAD))) return rightOfMain(at, SPREAD);
  const spread = join(at.dir, SPREAD), stores = keptInstalls(at.repo), key = await keyFor(at, lock);
  // Half a folder a link left would be copied into, not over.
  await rm(spread, { recursive: true, force: true });
  const tried = join(`${stores}.tried`, key), entry = join(`${stores}.landed`, key);
  if ((await landedAt(at, { entry, tried })) && (await cloned(entry, spread, { full: true }))) return right(`landed ${key}`);
  // One made for a tree is named by that tree too: another tree's install may have read other files.
  if (await triedFor(at, tried)) return right(`tried ${key} ${await idOf(at, 'HEAD^{tree}') ?? at.dir}`);
  await rm(spread, { recursive: true, force: true });
  const why = `a clean install from ${basename(lock.file)} failed`;
  if (await mains(at, SPREAD)) return { said: `${why}: the checks ran on the main checkout's packages, which may not be the ones it names`, got: true };
  return (await works(at, SPREAD)) ? OWN : { said: `${why}: the checks ran without the packages it names`, got: false };
};

/** Whether the commit work lands on names what goes in `name` by a lockfile this tree has no longer, or not as a file. */
const lost = async (at: At, name: string): Promise<boolean> => {
  const base = at.fresh?.base, locks = INSTALLED_FROM.get(name) ?? [];
  if (base === undefined || lockOf(at.dir, locks) !== null) return false;
  const ids = await Promise.all(locks.map((file) => Promise.all([idOf(at, `${base}:${file}`), idOf(at, `HEAD:${file}`)])));
  return ids.some(([was, now]) => was !== null && was !== now);
};

/** An installed folder no clean install is known for: the main checkout's, else the work's own, or none. */
const borrowed = async (at: At, name: string): Promise<Given> => {
  if (await mains(at, name)) {
    const lock = lockOf(at.dir, INSTALLED_FROM.get(name));
    if (lock !== null && (await madeFor(at.repo, name, lock))) return rightOfMain(at, name);
    return { said: `the checks ran on the main checkout's ${name}, which may not be the one this work names`, got: true };
  }
  if (await works(at, name)) return OWN;
  // A project with none of it anywhere runs its checks as they are: nothing says they need any.
  const { any } = await installsFor(at.git, at.repo, { name, dir: at.dir });
  if (any === null && !(await lost(at, name))) return { said: '', got: null, stamp: 'none' };
  return { said: `the checks ran without ${name}: the main checkout has none finished, and nor does this work`, got: false };
};

/** What the checkout has not got of its installed folders, given. */
export const packagesFor = async (at: At): Promise<Packages> => {
  const lock = await lockIn(at.dir), each: Given[] = [];
  for (const name of INSTALLED) {
    if (await there(join(at.dir, name))) each.push(right('the tree’s own'));
    else each.push(name === SPREAD && lock !== null ? await named(at, lock) : await borrowed(at, name));
  }
  const said = [...new Set(each.map((one) => one.said))].filter((one) => one !== '').join('; ');
  if (said !== '') log(`a check's checkout of ${at.repo}: ${said}`);
  const without = each.some((one) => one.got === false) && !each.some((one) => one.got === true);
  return said === '' ? { said, without, stamp: JSON.stringify(each.map((one) => one.stamp)), laid: await installStamp(at.dir) } : { said, without };
};

/** The same for a checkout that has some: what git does not track there is let go, a link never followed, and what an
 *  install of the work's own left is the work's to take again (`own`). */
export const regiven = async (at: Omit<At, 'own' | 'fresh'>): Promise<Packages> => {
  await mkdir(paths.checks, { recursive: true });
  const own = await mkdtemp(join(paths.checks, 'briefy-checkout-own-'));
  try {
    for (const name of INSTALLED) {
      const held = join(at.dir, name), tracked = await at.git(at.dir, ['ls-files', '--', name]);
      if (!tracked.ok || tracked.value.trim() !== '') continue;
      if (await ownFolder(held)) await tryCatch(() => rename(held, join(own, name)));
      await rm(held, { recursive: true, force: true });
    }
    return await packagesFor({ ...at, own });
  } finally { await removeTree(own); }
};
