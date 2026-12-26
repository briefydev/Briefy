// **The checks that stand for work as a whole**: a landing's, a goal's, a pull request's, the run on the task's base, a race's.
// Each runs in a throwaway checkout, sandboxed. Where all the work a check is run for is the user's own and every worker on it
// ran with no sandbox (`sandbox-for.ts`), it runs as those workers' own checks do: with no sandbox, in the environment of the
// terminal the work was asked for in, in a throwaway kept apart from the user's checkout and every other task's.
import { access, mkdir, mkdtemp, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { pathId } from '../core/same-path.js';
import { paths } from '../core/paths.js';
import { log } from '../core/log.js';
import { boxedHere, workHere } from './check-door.js';
import type { Packages } from './check-packages.js';
import { gitWritableOf } from './checkout-common.js';
import { cutOwn, uncut } from './daemon-git.js';
import { installOfMain, markOf, SPREAD, type Git } from './deps.js';
import { detectedJail, detectJailBackend, jailFor, type Jail, type JailSpec } from './jail.js';
import { wholeWritten } from './jail-written.js';
import { alive } from './keeper-lock.js';
import { PACKAGE_LOCKS } from './kept-install.js';
import { copied, dropTree, ownState } from './outside-copy.js';
import type { SharedWith } from './sandbox-for.js';
import { checksFollow } from './sandbox-move.js';

type Decide = (works: readonly string[]) => Promise<SharedWith>;
const deciders = new Map<string, Decide>();
/** `repo`'s pool decides for its shared checks, until what this returns is called: a later one stays. */
export const sharedChecksBy = (repo: string, decide: Decide): (() => void) => {
  const at = pathId(repo);
  deciders.set(at, decide);
  return () => { if (deciders.get(at) === decide) deciders.delete(at); };
};

const decided = async (repo: string, works: readonly string[]): Promise<SharedWith> => {
  const read = await tryCatch(async () => (await deciders.get(pathId(repo))?.(works)) ?? null);
  if (read.ok) return read.value;
  log(`the checks of ${works.join(', ')} run in the sandbox, as what they may run with could not be read: ${read.error.message}`);
  return null;
};
/** What the checks started here run with, where that is no sandbox. Where only a reason keeps them in it, each says it. */
const openHere = async (): Promise<Extract<SharedWith, { readonly left: unknown }> | null> => {
  const at = workHere(), found = at === undefined ? null : await decided(at.repo, at.works);
  if (found === null) return null;
  if ('left' in found && at?.barred === undefined) return found;
  boxedHere('boxed' in found ? found.boxed : at?.barred ?? '');
  return null;
};

/** A throwaway checkout's jail for a check: the checkout alone writable, localhost and none of Briefy's doors (`jail.ts forChecks`). */
const specOf = (dir: string): Omit<JailSpec, 'backend'> => ({ worktree: dir, ...gitWritableOf(dir), net: 'local', doors: [], home: homedir(), denied: [], vendor: [] });
/** What the open throwaways' checks run in, by folder. */
const open = new Map<string, Jail>();
/** What one check of a throwaway runs in. With `cache`, as a goal's check has, a sandboxed one's tools use the homes the tasks' runs filled (`scratch.ts scratchEnv`). */
export const checkJail = (dir: string, more: { readonly cache?: string } = {}): Result<Jail, string> => { const held = open.get(dir); return held === undefined ? detectedJail({ ...specOf(dir), ...more }) : ok(held.forChecks()); };

/** Under Briefy's home, which no sandboxed process may write; each named by the process that made it. */
const rootOf = (): string => join(paths.home, 'checks');
const OWNER_ALL = 0o700;
/** Beside each checkout: the repo that holds its git entry. */
const REPO = 'repo';
/** The most of one path a file of ours names. */
const REPO_BYTES = 16_384;
export const noteRepo = (home: string, repo: string): Promise<void> => writeFile(join(home, REPO), repo, { flag: 'wx' });
export const notedRepo = (home: string): Promise<Result<string, Error>> => tryCatch(async () => (await wholeWritten(join(home, REPO), REPO_BYTES)).toString('utf8'));
/** The note taken away, and the folder with it where nothing else is in it. */
export const dropNoted = async (home: string): Promise<void> => { await rm(join(home, REPO)); await rmdir(home); };
/** What a daemon that stopped left there, its entry in the repo it was cut from included. */
const sweepLeft = async (git: Git<string>): Promise<void> => {
  const names = await tryCatch(() => readdir(rootOf()));
  const left = (names.ok ? names.value : []).filter((name) => { const pid = Number(name.split('.')[0]); return Number.isInteger(pid) && pid > 0 && !alive(pid); });
  for (const name of left) {
    const home = join(rootOf(), name), repo = await notedRepo(home);
    if (repo.ok) await uncut(git, repo.value, join(home, 'app'));
    await dropTree(home);
  }
};

/** What a repo installs and never commits. */
const INSTALLED = [SPREAD, '.venv'] as const;
const there = async (path: string): Promise<boolean> => (await tryCatch(() => access(path))).ok;
/** A copy of an install that held still while it was taken. */
const copiedStill = async (repo: string, dir: string, { name, from }: { readonly name: string; readonly from: string }): Promise<boolean> => {
  const before = markOf(repo, name), made = await copied(from, join(dir, name));
  if (made.ok && before !== null && markOf(repo, name) === before) return true;
  await dropTree(join(dir, name));
  return false;
};
/** The throwaway's installs: copies of the main checkout's where its lockfile is this one's, never links and never a task's,
 *  else a clean one by `fresh`, which runs in the sandbox. */
const provided = async (repo: string, dir: string, fresh: Fresh): Promise<Result<void, string>> => {
  for (const name of INSTALLED) {
    if (await there(join(dir, name))) continue;
    const main = await installOfMain(repo, dir, name);
    if (typeof main !== 'string' && (await copiedStill(repo, dir, { name, from: main.from }))) continue;
    const locked = name === SPREAD && (await Promise.all(PACKAGE_LOCKS.map((lock) => there(join(dir, lock))))).includes(true);
    if (locked ? await fresh(dir) : main === 'none') continue;
    return err(`${name} could not be ${locked ? 'installed from its lockfile' : 'copied from the main checkout'} for a run outside it`);
  }
  return ok(undefined);
};

/** A clean install of a checkout from its own lockfile, in the sandbox: whether it finished. */
type Fresh = (dir: string) => Promise<boolean>;
/** `has`: what its packages are (`check-packages.ts`). */
export type Throwaway = { readonly dir: string; readonly has: Packages; readonly drop: () => Promise<void> };
const cutFor = async (git: Git<string>, repo: string, ref: string, fresh: Fresh): Promise<Result<Throwaway, string>> => {
  await sweepLeft(git);
  const placed = await tryCatch(async () => {
    await mkdir(rootOf(), { recursive: true, mode: OWNER_ALL });
    const made = await realpath(await mkdtemp(join(rootOf(), `${String(process.pid)}.`)));
    await noteRepo(made, repo);
    return made;
  });
  if (!placed.ok) return err(placed.error.message);
  const home = placed.value, dir = join(home, 'app');
  const drop = async (): Promise<void> => { open.delete(dir); await uncut(git, repo, dir); await dropTree(home); };
  const cut = await cutOwn(git, repo, dir, ref);
  // A branch or a setting a check writes stays in the checkout.
  const own = cut.ok ? await tryCatch(() => ownState(cut.value.gitdir, cut.value)) : cut;
  const ready = !own.ok ? err(typeof own.error === 'string' ? own.error : own.error.message) : await provided(repo, dir, fresh);
  if (ready.ok) return ok({ dir, has: { said: '', without: false }, drop });
  await drop();
  return ready;
};

/** **A throwaway of `ref` for a check started here that runs with no sandbox**, and the jail to hand a gate of it
 *  (`Jail.forChecks`); null where it runs in one, as `throwaway.ts` cuts it. */
export const openCheckout = async (git: Git<string>, repo: string, ref: string, fresh: Fresh): Promise<(Throwaway & { readonly jail: Jail }) | null> => {
  const found = await openHere(), backend = found === null ? null : detectJailBackend();
  if (found === null || backend?.ok !== true) return null;
  const cut = await cutFor(git, repo, ref, fresh);
  if (!cut.ok) { boxedHere(cut.error); return null; }
  const { dir } = cut.value, { opened, left } = found;
  const jail = checksFollow(jailFor({ ...specOf(dir), backend: 'off' }), { kept: 'open', other: () => jailFor({ ...specOf(dir), backend: backend.value }), opened, isOpen: () => !left() });
  open.set(dir, jail);
  return { ...cut.value, jail };
};
