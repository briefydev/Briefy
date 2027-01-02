// Warm slots on no branch (task row 107). A slot is a checkout made ahead of any task, so a task starts in one that
// exists; each used to stand on a branch of its own, `briefy/slot-<pid>-<run>-<n>`, and every one stood in the
// developer's `git branch` for as long as a daemon ran. A slot is detached at its base now, its name its folder's
// alone, and its claim cuts the task's branch at its HEAD: the only branch Briefy makes is a task's.
//
// A slot no task claimed is removed at the next start once the daemon its folder names is gone and no row names it.
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { access, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { isOurDaemon, living } from '../pid.js';
import { log } from '../core/log.js';
import { daemonGit, movePin, removalTurn, slotPin, takenInBeforeRemoval, worktreesPruned } from './daemon-git.js';
import { layOut } from './checkout-common.js';
import { LOCKS, vacateInstalled } from './deps.js';
import { lastMove } from './head.js';
import { cutBy } from './reap.js';
import { BRANCH_NS, clearedFor, furnish, gitIn, pruneUp, removeWorktree, type Worktree } from './worktree.js';
import { added, ONE_CORE } from './cut.js';
import { hasUnfaithful } from './unfaithful.js';
import { keptThrough, toLog, type Said } from './ignored-aside.js';

/** Enough randomness that no two pools over one repo ever cut the same slot name, on a machine that recycles pids. */
const RUN_TOKEN_BYTES = 4;

// A slot's name is claimed when the name is made, not when the worker is spawned: `workers` only grows inside
// `spawn`, so two refills racing each other both read the same number, both cut `briefy/slot-<pid>-<n>`, and
// the second rename finds no branch — one task in a hundred dies with "no branch named …" (E6 caught it).
//
// The pid alone did not make the name this pool's own, and a slot directory outlives the pool that cut it: a
// task keeps the directory its slot was renamed onto, so a daemon killed mid-task leaves a checkout at
// `slot-<pid>-1`, and the OS hands that pid out again (bugs ledger 10). The next daemon's first spare then cut
// its worktree straight over that directory — `worktree remove --force` — and the interrupted task's
// uncommitted work was gone without a word, its row still pointing at the path. Measured 2026-09-05, same pid
// twice over one repo: the half-finished file was not there afterwards and the checkout had become a spare
// (R27, R29). A token per pool is what the name was always claiming to be.
//
// A slot's folder keeps Briefy's own namespace while it is unclaimed: it holds no work of anyone's, and the claim cuts
// the task's branch at its HEAD before a worker ever touches it (§5) — the slot itself has no branch (task row 107).
/** One pool's slot names, each new. */
export const slotNames = (): (() => string) => {
  const run = randomBytes(RUN_TOKEN_BYTES).toString('hex');
  let slots = 0;
  return () => {
    slots += 1;
    return `${BRANCH_NS}/slot-${String(process.pid)}-${run}-${String(slots)}`;
  };
};

/** Why a finished task's checkout was not made a slot: what it installed is not what the base's lockfile says. */
const LOCK_MOVED = 'its lockfile is not the base’s';
/** Or it holds files git could not write as the commit has them, set aside when it was cut (`unfaithful.ts`): the
 *  slot's index is written again from the tree without those marks, and the slot would read dirty to its next task. */
const UNFAITHFUL_HELD = 'it holds files git cannot write on this disk as the commit has them';

/** **A finished task's checkout, made the next warm slot** (2026-10-20: after weeks of work the checkouts filled the
 *  disk). The usual way deletes a worktree when its task ends; this one is recycled instead, so the next task also
 *  starts without a `git worktree add` or a new install. Only where its lockfile is the base's — an install for
 *  another lockfile is not the next task's. Its branch is advanced onto the worker's last commit first and stays: it
 *  is the work. The checkout moves to `path`, is detached at the base, and keeps nothing its worker wrote: its git
 *  dir as new, every untracked file gone, its installed folders cloned again from the repo's (`resetTo`) — what git
 *  ignores that its task made set aside first, and said to `said` (`ignored-aside.ts`). The caller has read it clean
 *  (`results.ts reclaim`), and removes it where this refuses, which says what could not be set aside. A failure after
 *  the move removes it. */
export const slotFrom = async (w: Worktree, path: string, rules: Compiled, said: Said = toLog): Promise<Result<Worktree, Error>> => {
  if (await hasUnfaithful(w.path)) return err(new Error(UNFAITHFUL_HELD));
  const head = await gitIn(w.repo, ['rev-parse', 'HEAD']);
  if (!head.ok) return head;
  const from = head.value.trim();
  if (!(await daemonGit(w.path, ['diff', '--quiet', from, '--', ...LOCKS])).ok) return err(new Error(LOCK_MOVED));
  // Reset to the base, the checkout keeps none of its commits: only one whose branch took them is a slot.
  const last = await lastMove(w, said);
  if (!last.ok) return err(new Error(last.error));
  const moved = await keptThrough([w.path], said, async () => {
    await clearedFor(w.repo, path);
    return gitIn(w.repo, ['worktree', 'move', w.path, path]);
  });
  if (!moved.ok) return moved;
  movePin(w.path, path);
  await pruneUp(dirname(w.path));
  const reset = await resetTo(w.repo, path, from, rules);
  if (reset.ok) return ok({ path, branch: '', repo: w.repo, base: from });
  await removeWorktree({ path, branch: '', repo: w.repo, base: '' });
  return reset;
};

/** What `git worktree add` writes into a checkout's own git dir and a slot keeps: the rest is git's to write again. */
const FRESH_GITDIR: ReadonlySet<string> = new Set(['commondir', 'gitdir', 'HEAD']);

/** The moved checkout's own git dir, as `git worktree add` makes it. Its worker could write there — a sparse-checkout
 *  list, index bits, a rebase or merge in progress, its reflog, its object store — and a slot cut new inherits none of
 *  it (review of #933). The index goes too: `reset` writes it again from the tree, reading the files, writing none.
 *  The folder is then laid out again as a detached worker's (`checkout-common.ts`), its objects long taken in: one cut
 *  on a branch kept your store, and a slot has its own. */
const freshGitDir = async (path: string, from: string): Promise<Result<unknown, Error>> => {
  const dir = await daemonGit(path, ['rev-parse', '--absolute-git-dir']);
  if (!dir.ok) return dir;
  const at = dir.value.trim();
  if (basename(dirname(at)) !== 'worktrees') return err(new Error(`its git dir is not a worktree’s: ${at}`));
  const names = await tryCatch(() => readdir(at));
  if (!names.ok) return names;
  const emptied = await tryCatch(() => Promise.all(names.value.filter((n) => !FRESH_GITDIR.has(n)).map((n) => rm(join(at, n), { recursive: true, force: true }))));
  if (!emptied.ok) return emptied;
  const pin = slotPin(path);
  const laid = pin === undefined ? ok(undefined) : await layOut(pin);
  return laid.ok ? daemonGit(path, ['reset', '-q', from]) : laid;
};

/** The moved checkout as a fresh slot's: at `from`, its own git dir as new, every untracked file gone, the installed
 *  folders the repo's own again (`deps.ts vacateInstalled`, then what a new spare gets), rules written. */
const resetTo = async (repo: string, path: string, from: string, rules: Compiled): Promise<Result<unknown, Error>> => {
  const fresh = await freshGitDir(path, from);
  if (!fresh.ok) return fresh;
  const detached = await daemonGit(path, ['checkout', '--detach', '--force', from]);
  if (!detached.ok) return detached;
  await vacateInstalled(path);
  const cleaned = await daemonGit(path, ['clean', '-ffdx']);
  return cleaned.ok ? furnish(repo, path, rules, { clone: true }) : cleaned;
};

/** A slot's checkout: detached at `from`, on no branch — a checkout a dead process left at its folder dropped first. */
export const slotAt = async (repo: string, path: string, from: string): Promise<Result<{ readonly branch: string; readonly forked: boolean }, Error>> => {
  await clearedFor(repo, path);
  const made = await added(repo, path, from, { how: ['--detach'], cores: ONE_CORE });
  return made.ok ? ok({ branch: '', forked: true }) : made;
};

/** How a slot's checkout takes a task's name: a branch cut at its HEAD where it has none, else its own branch — a
 *  slot cut before this row — renamed, `-m` and never `-M` (`worktree.ts renameBranch`). */
export const namer = async (w: Worktree): Promise<(branch: string) => Promise<Result<string, Error>>> => {
  if (w.branch !== '') return (branch) => gitIn(w.repo, ['branch', '-m', w.branch, branch]);
  const head = await daemonGit(w.path, ['rev-parse', 'HEAD']);
  return (branch) => (head.ok ? gitIn(w.repo, ['branch', branch, head.value.trim()]) : Promise.resolve(head));
};

/** What a prune asks before it removes a detached slot. `named`: every checkout a task or goal row names — null where
 *  the rows cannot be read, and then no detached slot goes. `alive`: whether the daemon a slot's folder names still
 *  runs; the product's is this process or a living daemon of ours (`pid.ts`), a test's is its own. */
export type Prune = { readonly named: () => readonly string[] | null; readonly alive?: (pid: number) => boolean };

const daemonAlive = (pid: number): boolean => pid === process.pid || (living(pid) && isOurDaemon(pid));

const real = (path: string): string => {
  const at = attempt(() => realpathSync(path));
  return at.ok ? at.value : path;
};

/** A detached slot a dead daemon left unclaimed (task row 107 left the branch pass below nothing to find): its folder
 *  names a daemon no longer alive (`reap.ts cutBy`), and no row names it. Removed without `--force`, and never over
 *  uncommitted work (`removeWorktree` `keep`). */
const pruneDetached = async (repo: string, paths: readonly string[], o: Prune): Promise<void> => {
  const named = o.named();
  if (named === null) return;
  const rows = new Set(named.filter((p) => p !== '').map(real));
  const alive = o.alive ?? daemonAlive;
  for (const path of paths) {
    const pid = cutBy(path);
    if (pid <= 0 || alive(pid) || rows.has(real(path))) continue;
    const gone = await removeWorktree({ path, branch: '', repo, base: '' }, { uncommitted: 'keep' });
    if (!gone.ok) log(`${path} stays: ${gone.error.message}`);
  }
};

/** Each checkout `git worktree list --porcelain` names: its path, and its branch — '' where it is detached, null where
 *  git names neither (a bare repo). */
export const checkoutsIn = (porcelain: string): readonly { readonly path: string; readonly branch: string | null }[] =>
  porcelain.split('\n\n').flatMap((block) => {
    const path = /^worktree (.+)$/mu.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/mu.exec(block)?.[1] ?? (/^detached$/mu.test(block) ? '' : null);
    return path === undefined ? [] : [{ path, branch }];
  });

/** A slot's checkout removed, its own objects taken into your store first. */
const dropSlot = async (repo: string, path: string): Promise<void> => {
  await takenInBeforeRemoval(path, repo);
  await removalTurn(repo, () => gitIn(repo, ['worktree', 'remove', '--force', path]));
};

/** Slots from earlier processes are noise: remove their checkouts — a detached one only once its daemon is gone — then
 *  every `briefy/slot-*` branch nothing uses, the ones slots stood on before task row 107. */
export const pruneSlots = async (repo: string, o: Prune): Promise<void> => {
  const prefix = `${BRANCH_NS}/slot-`;
  await worktreesPruned(gitIn, repo);
  const used = await gitIn(repo, ['worktree', 'list', '--porcelain']);
  const checkouts = used.ok ? checkoutsIn(used.value) : [];
  for (const { path } of checkouts.filter((w) => w.branch?.startsWith(prefix) === true)) await dropSlot(repo, path);
  await pruneDetached(repo, checkouts.filter((w) => w.branch === '').map((w) => w.path), o);
  const listed = await gitIn(repo, ['branch', '--list', `${prefix}*`, '--format=%(refname:short)']);
  if (!listed.ok) return;
  for (const branch of listed.value.split('\n').filter((b) => b !== '')) await gitIn(repo, ['branch', '-D', branch]);
};

/** The branch of a checkout that is gone, removed by git's own check that nothing on it is lost. Throws where either is not so. */
export const dropMergedBranch = async (w: Worktree): Promise<void> => {
  if (await access(w.path).then(() => true, () => false)) throw new Error(`branch ${w.branch} remains: its checkout still holds work`);
  const removed = await gitIn(w.repo, ['branch', '-d', w.branch]);
  if (!removed.ok) throw new Error(`branch ${w.branch} remains: ${removed.error.message}`);
};
