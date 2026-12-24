// **Each checkout gets the install its own lockfile names** (the owner, 2026-11-28, after the first-run walk).
//
// A checkout took its packages from the main checkout whatever the two lockfiles said, and where the main one had none
// its worker installed them — a model's turns spent on `npm ci` — or, in a room, nobody did and the repo's checks said
// `tsc: command not found`. A task that landed a new dependency left every checkout after it on the old install, told
// "already installed: do not install". Only a gate's own checkout was given a clean install (`harness/throwaway.ts`).
//
// So, for a checkout that holds a lockfile a clean install is known for:
//  · the main checkout's install is kept (`deps.ts`, linked or cloned) only where it is the one this lockfile names —
//    the same lockfile text there, and an install that finished after that lockfile was last written;
//  · else the install Briefy keeps for this lockfile is cloned in, copy-on-write: the checkout's own, and no disk
//    until something is written into it;
//  · else Briefy installs it once, in the jail a worker's own install would run in, and keeps it for the next.
// A lockfile is known by its bytes, so two checkouts on the same lockfile hold the same install and a changed lockfile
// is a new one. Where the disk cannot clone, a clean install is the checkout's own and nothing is kept.
//
// Nothing is installed where no installer is set (a test, an eval): there a checkout is given what it was before.
import { lstat, mkdir, readdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { LOCK_FILES } from '../core/changes.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { cloned, installedIn, keyOf, MADE_FROM, madeFor, madeFrom, sharedRule, siblingOr, SPREAD, type Git, type Ignored, type Installed, type Lock } from './deps.js';
import { asideName, outOfTheWay } from './left-behind.js';
import { resealed, RULES_FILES, writeOwnFile } from './rules-files.js';
import { jailWritten, wholeWritten } from './jail-written.js';

/** The lockfiles a clean install is known for, in the order a checkout is asked for one (`FRESH` says how each is
 *  installed, and is typed to hold exactly these): the one list of them (`core/changes.ts`). */
export const PACKAGE_LOCKS = LOCK_FILES;
type PackageLock = (typeof PACKAGE_LOCKS)[number];
const FRESH: Readonly<Record<PackageLock, string>> = {
  'package-lock.json': 'npm ci --prefer-offline --no-audit --no-fund',
  'pnpm-lock.yaml': 'pnpm install --frozen-lockfile --prefer-offline',
  'yarn.lock': 'yarn install --frozen-lockfile --prefer-offline',
  'bun.lock': 'bun install --frozen-lockfile',
};
/** Where each package manager, and what its install scripts run, keeps what it downloads, all under `$0`. pnpm links the
 *  packages' files out of its store, never their folder into it. */
const OWN_CACHES = [
  'mkdir -p "$0/tmp"',
  'export TMPDIR="$0/tmp" TMP="$0/tmp" TEMP="$0/tmp" XDG_CACHE_HOME="$0/cache" npm_config_cache="$0/npm" YARN_CACHE_FOLDER="$0/yarn" YARN_GLOBAL_FOLDER="$0/berry" BUN_INSTALL_CACHE_DIR="$0/bun"',
  'export npm_config_store_dir="$0/pnpm" PNPM_CONFIG_STORE_DIR="$0/pnpm" PNPM_CONFIG_VIRTUAL_STORE_TYPE=project PNPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false npm_config_enable_global_virtual_store=false',
].join(' && ');
const NAMED: Partial<Readonly<Record<PackageLock, string>>> = { 'pnpm-lock.yaml': ' --store-dir "$0/pnpm"', 'yarn.lock': ' --cache-folder "$0/yarn"' };
/** The shell's arguments for a clean install from `lock`; `caches`, the one folder it downloads to, for the checks'. */
export const installArgs = (lock: PackageLock, caches?: string): readonly string[] =>
  caches === undefined ? ['-c', FRESH[lock]] : ['-c', `${OWN_CACHES} && ${FRESH[lock]}${NAMED[lock] ?? ''}`, caches];

/** A clean install of a checkout from its own lockfile, jailed as a worker's is: true where it finished. */
type Install = (dir: string) => Promise<boolean>;
let installer: Install | null = null;
/** The daemon's installer, set once as it boots (`harness/throwaway.ts freshIn`); null takes it away again. A new one
 *  is asked afresh: what the last one could not install says nothing of it. */
export const installsWith = (run: Install | null): void => { installer = run; failedAt.clear(); };

/** Every file call here is off the daemon's loop (`daemon-loop.test.ts`): a checkout is furnished while others run. */
export const there = async (path: string): Promise<boolean> => (await tryCatch(() => stat(path))).ok;
export const lockIn = async (dir: string): Promise<Lock | null> => {
  const read = await Promise.all(PACKAGE_LOCKS.map(async (name) => ({ file: join(dir, name), text: await tryCatch(async () => String(await wholeWritten(join(dir, name)))) })));
  const first = read.find((r) => r.text.ok);
  return first?.text.ok === true ? { file: first.file, text: first.text.value } : null;
};

/** The packages a checkout holds are the ones its lockfile names: Briefy's own placing for this key, or the main
 *  checkout's while that is the one this lockfile names (`deps.ts madeFor`). */
const right = async (o: { readonly repo: string; readonly worktree: string }, lock: Lock, key: string): Promise<boolean> => {
  if (!(await there(join(o.worktree, SPREAD)))) return false;
  const from = await madeFrom(o.worktree, SPREAD);
  return from === key || (from === '' && (await madeFor(o.repo, SPREAD, lock)));
};

/** How many installs a repo keeps: this lockfile's, and the ones before it a branch may still be on. */
const KEPT = 3;
/** The older installs of a repo, past the newest `KEPT`, let go. */
export const prune = async (root: string): Promise<void> => {
  const names = await tryCatch(() => readdir(root));
  if (!names.ok) return;
  const aged = await Promise.all(names.value.map(async (name) => ({ name, at: (await tryCatch(() => stat(join(root, name)))) })));
  const kept = aged.flatMap((a) => (a.at.ok ? [{ name: a.name, at: a.at.value.mtimeMs }] : [])).sort((a, b) => b.at - a.at);
  await Promise.all(kept.slice(KEPT).map((old) => outOfTheWay(join(root, old.name), `install-${old.name}`)));
};

/** Whether a path is a folder itself, not a link to one. */
export const ownFolder = async (path: string): Promise<boolean> => {
  const at = await tryCatch(() => lstat(path));
  return at.ok && at.value.isDirectory();
};

/** A checkout's finished install kept for the next one on the same lockfile: cloned beside its final name, then
 *  renamed onto it, so a reader never finds half of one. Where the disk cannot clone (`full`: it is copied then), or the checkout's packages are
 *  not a folder of its own, nothing is kept. */
export const keep = async (root: string, key: string, worktree: string, o: { readonly full?: true } = {}): Promise<void> => {
  const at = join(root, key), spread = join(worktree, SPREAD);
  if ((await there(at)) || !(await ownFolder(spread))) return;
  const made = await tryCatch(() => mkdir(root, { recursive: true }));
  const coming = `${at}.coming`;
  // One a daemon died on is cleared first: a copy onto a folder that is there goes inside it, and that was kept.
  if (!made.ok || !(await outOfTheWay(coming, `install-${key}`)) || !(await cloned(spread, coming, o))) return;
  if (!(await tryCatch(() => rename(coming, at))).ok) await outOfTheWay(coming, `install-${key}`);
  await prune(root);
};

/** A clean install in the checkout, marked with its lockfile's key and kept. False where none is set, or it failed —
 *  what a failed one left is removed, so the rules never call half an install installed. */
const fresh = async (root: string, key: string, worktree: string): Promise<boolean> => {
  const run = installer, made = run === null ? null : await tryCatch(() => run(worktree));
  if (made?.ok === false) log(`a clean install in ${worktree} failed: ${made.error.message}`);
  if (made?.ok !== true || !made.value) {
    await outOfTheWay(join(worktree, SPREAD), `${basename(worktree)}-${SPREAD}`);
    return false;
  }
  // The install ran the project's own scripts: its folder is written only where it is the checkout's own.
  if ((await jailWritten(join(worktree, SPREAD), worktree).write(MADE_FROM, key)).ok) await keep(root, key, worktree);
  return true;
};

type At = { readonly repo: string; readonly worktree: string; /** Where this repo's installs are kept, under Briefy's home. */ readonly kept: string; readonly ignored: Ignored };

/** **A clean install that failed is not asked of the next checkout at once**: no jail on this machine, no package
 *  manager, no network — each checkout on that lockfile waited its whole time limit in turn for the same failure. */
const failedAt = new Map<string, number>();
export const AGAIN_MS = 600_000;
export const failedLately = (id: string): boolean => (failedAt.get(id) ?? Number.NEGATIVE_INFINITY) > Date.now() - AGAIN_MS;

export const failedNow = (id: string): void => { failedAt.set(id, Date.now()); };

/** **What the checkout held, set aside** — beside the kept installs, same disk — while the right install is made: the
 *  main checkout's packages, of another lockfile, are still what it ran on before, and a failed install must not leave
 *  it with none. Null where it held nothing; false where it could not be moved, and is left as it is. */
const asideOf = async (at: At): Promise<string | null | false> => {
  const spread = join(at.worktree, SPREAD);
  if (!(await there(spread))) return null;
  const to = join(`${at.kept}.aside`, asideName(basename(at.worktree)));
  const moved = await tryCatch(async () => {
    await mkdir(dirname(to), { recursive: true });
    await rename(spread, to);
  });
  return moved.ok ? to : false;
};

/** What placing a checkout's install came to: its packages already the ones its lockfile names, the kept one cloned
 *  in, a clean one made, one that could not be made, one that could not and left it with no packages (`without`), what it held unmovable (`stuck`), a clean one failed so lately it
 *  was not asked again (`lately`), or none asked for — no kept one and no installer to make one. */
type Placing = 'right' | 'kept' | 'fresh' | 'failed' | 'without' | 'stuck' | 'lately' | 'none';

/** **The install this lockfile names, into the checkout**: the kept one cloned (`have`), else a clean one. What the
 *  checkout held is set aside first and put back where neither can be made; where that fails too, the log names where it is and the answer is `without`. */
const placedRight = async (at: At, key: string, o: { readonly have: boolean }): Promise<Placing> => {
  const spread = join(at.worktree, SPREAD);
  const was = await asideOf(at);
  if (was === false) return 'stuck';
  const placed = o.have && (await cloned(join(at.kept, key), spread)) ? 'kept' : (await fresh(at.kept, key, at.worktree)) ? 'fresh' : 'failed';
  if (placed !== 'failed') {
    if (was !== null) await outOfTheWay(was, `${basename(at.worktree)}-${SPREAD}`);
    return placed;
  }
  failedNow(`${at.kept}:${key}`);
  if (was === null) return 'failed';
  const back = await tryCatch(() => rename(was, spread));
  if (back.ok) return 'failed';
  log(`could not put back the packages ${at.worktree} had, which are kept at ${was}: ${back.error.message}`);
  return 'without';
};

/** The checkout's packages made the ones its lockfile names — one at a time for a lockfile: the second checkout waits
 *  for the first one's install, and clones it. */
const placing = (at: At, lock: Lock, key: string, before: () => void = () => undefined): Promise<Placing> =>
  oneAtATime(`install:${at.kept}:${key}`, async () => {
    if (await right(at, lock, key)) return 'right';
    const have = await there(join(at.kept, key));
    if (!have && installer === null) return 'none';
    if (!have && failedLately(`${at.kept}:${key}`)) return 'lately';
    before();
    return placedRight(at, key, { have });
  });

/** **What a checkout holds of the repo's installed folders, its packages the ones its lockfile names** (the file
 *  comment). `given` is what the main checkout gave (`deps.ts installInto`). A checkout with no such lockfile, a repo
 *  that tracks its packages, and a daemon with neither a kept install nor an installer are given what they were before:
 *  the main checkout's, else a sibling's from the same lockfile (`deps.ts siblingOr`). */
export const providedFor = async (git: Git, at: At, given: Installed): Promise<Installed> => {
  const lock = await lockIn(at.worktree);
  if (lock === null || !(await at.ignored(SPREAD))) return siblingOr(git, at.repo, at.worktree, given);
  const placed = await placing(at, lock, keyOf(lock));
  if (placed === 'right') return given;
  if (placed === 'kept' || placed === 'fresh') return installedIn(at.worktree);
  return siblingOr(git, at.repo, at.worktree, placed === 'without' ? unspread(given) : given);
};

/** What is installed but the packages. */
const unspread = (i: Installed): Installed => ({ linked: i.linked.filter((name) => name !== SPREAD), cloned: i.cloned.filter((name) => name !== SPREAD) });

/** The rules' sentence on a checkout its packages could not be put back in. */
const bareRule = (i: Installed): string => `${sharedRule(unspread(i))} ${SPREAD} is not installed here.`.trim();

/** **The rules' sentence on the packages said anew** where they were swapped under it: "linked … do not install" no
 *  longer true. Only a file that still holds what Briefy wrote (`rules-files.ts resealed`), and never through a link. */
const rewordRules = async (dir: string, held: Installed, to: string): Promise<void> => {
  // Said without its packages by an earlier check, or as it holds them: the longer sentence first, which holds the other.
  const froms = [bareRule(held), sharedRule(held)].filter((from) => from !== '' && from !== to);
  await Promise.all(RULES_FILES.map(async (name) => {
    const file = join(dir, name);
    const text = await tryCatch(() => wholeWritten(file));
    const said = text.ok ? froms.map((from) => resealed(String(text.value), from, to)).find((one) => one !== null) : undefined;
    if (said !== undefined) await writeOwnFile(file, said);
  }));
};

/** **A task's own checks run on the packages its lockfile names now** (2026-11-30): a checkout was given its packages
 *  once, as it was cut, and a worker that added a package changed the lockfile under them — the task's checks ran on
 *  the old install, and only the merge's checkout installed afresh (`harness/throwaway.ts freshIn`), so a package left
 *  out was found at merge, or a check passed that should not have. So before the checks, a checkout whose packages are
 *  not the ones its lockfile names is given them as a new checkout is: the kept install for that lockfile cloned in,
 *  else a clean one, in the worker's jail with the registry in reach — into the checkout's own folder, what it held
 *  (a folder of links into the main checkout's packages among them) set aside first, so the owner's install is never
 *  written. The one plain line the verdict says; '' where nothing was asked: the same lockfile, no such lockfile, or
 *  no installer (a test, an eval). */
export const freshenedFor = async (at: At, o: { readonly before: () => void }): Promise<string> => {
  const lock = await lockIn(at.worktree);
  if (lock === null || !(await at.ignored(SPREAD))) return '';
  const held = await installedIn(at.worktree), had = await there(join(at.worktree, SPREAD));
  const placed = await placing(at, lock, keyOf(lock), o.before);
  // The rules still said what the checkout held — "linked … do not install" — and now say what it holds.
  if (placed === 'kept' || placed === 'fresh') await rewordRules(at.worktree, held, sharedRule(await installedIn(at.worktree)));
  if (placed === 'without') await rewordRules(at.worktree, held, bareRule(held));
  return placed === 'right' || placed === 'none' ? '' : `${SPREAD} ${had ? 'did not match' : 'was missing beside'} ${basename(lock.file)}, ${SAID[placed]}${leftBy(placed, { had })}`;
};

/** What the verdict says of each placing that did something, or tried to, after "node_modules did not match <lockfile>", or "was missing beside" it. */
const SAID: Readonly<Record<Exclude<Placing, 'right' | 'none'>, string>> = {
  kept: 'so the install kept for it was cloned in before the checks',
  fresh: 'so it was installed afresh from it before the checks',
  failed: 'and a clean install from it failed',
  without: 'and a clean install from it failed: the checks ran without the packages it names',
  stuck: 'and what the checkout held could not be set aside, so nothing was installed: the checks ran on the packages it had',
  lately: 'and a clean install from it failed in the last ten minutes, so it was not tried again',
};
/** The placings that leave the checkout with what it had, or with nothing. */
const LEFT_BY: ReadonlySet<Placing> = new Set(['failed', 'lately']);
const leftBy = (placed: Placing, o: { readonly had: boolean }): string => (LEFT_BY.has(placed) ? `: the checks ran ${o.had ? 'on the packages the checkout had' : 'without them'}` : '');

