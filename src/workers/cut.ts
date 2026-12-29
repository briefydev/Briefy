// The two git commands that touch every file of a checkout: its cut and its removal (`worktree.ts`, `slots.ts`).
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cancellationSignal, withAbort } from '../core/abort.js';
import { BUFFER_BYTES } from '../core/git-output.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { shellTyped } from '../core/shell-word.js';
import { execOff } from './spawn-off.js';
import { settle, unfaithfulForgetter } from './unfaithful.js';
import { keptThrough, notKept, toLog, type Said } from './ignored-aside.js';
import { daemonGit, removalTurn } from './daemon-git.js';
import { gitIn } from './worktree.js';
import { repoKey } from '../core/same-path.js';

/** Git in a checkout cut a moment ago, which no worker has run in: outside the repo's line, stopped with the daemon.
 *  Stdout as git wrote it; `input` goes to its stdin. */
const inNew = (path: string, args: readonly string[], input?: string): Promise<Result<string, Error>> =>
  withAbort(tryCatch(() => execOff('git', ['-C', path, ...args], { maxBuffer: BUFFER_BYTES, ...(input === undefined ? {} : { input }) })), cancellationSignal())
    .then((r) => (r.ok ? ok(r.value.stdout) : r));

/** How a cut is refused when its files do not match its commit before anyone has worked in it. */
export const DIRTY_AT_CUT = 'this checkout already differs from its commit before any work';
const NAMED = 3;

/** **A checkout that is not clean the moment it is written can never be handed back clean**: the verifier refuses
 *  "done" over uncommitted work, so a task there ran to its end and failed for a reason no worker could repair. A
 *  tracked path the disk cannot hold as the commit has it — the Linux kernel's 13 pairs of names that differ only by
 *  letter case, on a Mac (measured 2026-11-12) — is set aside instead and the task starts (`unfaithful.ts settle`).
 *  What is left after that is refused here, before a worker is paid for. */
const dirtyAtCut = (paths: readonly string[]): Error | null => {
  if (paths.length === 0) return null;
  return new Error(`${DIRTY_AT_CUT}: ${String(paths.length)} path(s), first ${paths.slice(0, NAMED).join(', ')}. No task could finish clean here. A hook that writes files at checkout does this; so does a file name stored in another Unicode form than this disk hands back, and a sparse checkout, under which git will not leave a file alone.`);
};

/** How many cores write a cut's files (git's `checkout.workers`; 0 is every core). A task waiting on its checkout
 *  takes them all. A spare is cut for nobody yet, often beside a worker that has just started: on 1,000,000 files a
 *  whole-tree search took 19 to 22 s alone, 46 s beside a cut on every core and 27 s beside a cut on one, which
 *  itself took 78 s instead of 49 (2026-11-12, this machine, one run each). */
export type Cores = 0 | 1;
const EVERY_CORE: Cores = 0;
export const ONE_CORE: Cores = 1;

const takenBackFor = new WeakSet<Error>();
/** The cut was recorded and then taken back (`added`): its files could not be written, or were not clean. Not git
 *  refusing to record it — a branch that already exists — which is the one refusal a caller answers by adopting. */
export const takenBack = (error: Error): boolean => takenBackFor.has(error);

/** **A checkout cut in two steps**, so the repo's line at git is held only for the first. `git worktree add
 *  --no-checkout` records the checkout and its branch — the part that writes the shared store, and is quick at any
 *  size. Writing the files is the long part and touches only the new checkout's own index and folder, so it runs
 *  outside the line, on every core (git's own parallel checkout; git stays on one core under 100 files). On
 *  1,000,000 files the files take 75 s on one core and 46 s on ten (2026-11-12, this machine, one run each), and
 *  every other git command for the repo used to wait behind them. No worker has run here yet, so the checkout's
 *  `.git` is still Briefy's own. A checkout whose files could not be written, or that is not clean once they are
 *  and what it cannot hold is set aside (`dirtyAtCut`), is taken back, with the branch cut for it. */
export const added = async (repo: string, path: string, at: string, { how, cores = EVERY_CORE }: { readonly how: readonly string[]; readonly cores?: Cores }): Promise<Result<string, Error>> => {
  const listed = await gitIn(repo, ['worktree', 'add', '--no-checkout', ...how, path, at]);
  if (!listed.ok) return listed;
  const filled = await inNew(path, ['-c', `checkout.workers=${String(cores)}`, 'checkout', '-f', '-q', 'HEAD']);
  const left = filled.ok ? await settle(path, (args, input) => inNew(path, args, input)) : filled;
  const refused = left.ok ? dirtyAtCut(left.value) : left.error;
  if (refused === null) return listed;
  await removalTurn(repo, () => gitIn(repo, ['worktree', 'remove', '--force', path]));
  if (how[0] === '-b' && how[1] !== undefined) await gitIn(repo, ['branch', '-D', how[1]]);
  takenBackFor.add(refused);
  return err(refused);
};

/** The commit a start names, read once for the cut and its base: a branch moves on while the checkout is furnished.
 *  A name git cannot read stays as it is, and the cut is refused in git's words. */
export const commitAt = async (repo: string, from: string): Promise<string> => {
  const at = await gitIn(repo, ['rev-parse', '--verify', '--quiet', `${from}^{commit}`]);
  return at.ok ? at.value.trim() : from;
};

/** Checkouts being removed now, by folder: what a cut at the same folder waits for (`left`). */
const leaving = new Map<string, Promise<unknown>>();

/** Once no removal is deleting this folder. A cut that began in a folder still being emptied would have its new
 *  files deleted under it, so `worktree.ts clearedFor` asks first. */
export const left = async (path: string): Promise<void> => { await leaving.get(path); };

/** The checkouts said to stay for their submodules, once each while the daemon runs: every sweep asks again. */
const saidToStay = new Set<string>();
/** **A checkout with submodules of its own is never forced away**: git keeps their repos in the checkout's own entry, so
 *  a commit made in one may be nowhere else. Asked before anything is set aside, as git would refuse it after. */
const holdsSubmodules = async (path: string): Promise<boolean> => {
  const at = await daemonGit(path, ['rev-parse', '--git-path', 'modules']);
  const found = at.ok ? await tryCatch(() => stat(resolve(path, at.value.trim()))) : at;
  return found.ok && found.value.isDirectory();
};
const staysFor = (path: string, said: Said): Error => {
  const why = `${path} is kept: it holds submodules, and commits made in them may exist nowhere else — once you have what you need, \`git worktree remove --force ${shellTyped(path)}\` removes it`;
  if (!saidToStay.has(path)) said(why);
  saidToStay.add(path);
  return new Error(why);
};

/** **`git worktree remove`, outside the repo's line at git.** It deletes every file of one checkout, which can
 *  take minutes, and every other git command for the repo would wait behind it. It also deletes that checkout's record
 *  in the store, which another removal reads, so removals take turns among themselves (`removalTurn`). Git's own refusal of a
 *  checkout holding uncommitted work is unchanged where `how` holds no `--force`. Its record of the paths it
 *  could not hold goes with it (`unfaithful.ts`), and so does its record of what git ignored at its cut. **What git
 *  ignores that its task made is set aside first**, said to `said`, whether or not `how` holds `--force`: git deletes it
 *  either way without a word. Where it cannot be set aside, or git refuses, the checkout stays with it
 *  (`ignored-aside.ts keptThrough`). The turn holds that step too, so nothing is made between it and the removal
 *  while another checkout goes. */
export const removed = (repo: string, path: string, how: readonly string[], said: Said = toLog): Promise<Result<string, Error>> => {
  const run = unfaithfulForgetter(path).then(async (forget) => {
    if (!how.includes('--force') && (await holdsSubmodules(path))) return err(staysFor(path, said));
    const gone = await removalTurn(repo, () => keptThrough([path], said, async () => {
      const r = await withAbort(tryCatch(() => execOff('git', ['-C', repo, 'worktree', 'remove', ...how, path], { maxBuffer: BUFFER_BYTES })), cancellationSignal());
      return r.ok ? ok(r.value.stdout.trim()) : err(r.error);
    }));
    // Git's refusal is its caller's to say; what could not be kept is said here, where its task is known.
    if (!gone.ok && notKept(gone.error)) said(gone.error.message);
    if (gone.ok) await forget();
    return gone;
  });
  leaving.set(path, run.catch(() => undefined).finally(() => { leaving.delete(path); }));
  return run;
};

/** **Every checkout of `repo` but its own removed, where each is one of `own` and holds no change git sees** — or false,
 *  and none of them is: those are never removed. Each goes by `removed`, what git ignores that its task made set aside
 *  and said to `said` first; one that could not go is said, and the rest stay. */
export const ownCheckoutsRemoved = async (repo: string, own: readonly string[], said: Said): Promise<boolean> => {
  const listed = await gitIn(repo, ['worktree', 'list', '--porcelain']);
  if (!listed.ok) return false;
  const others = listed.value.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).slice(1);
  const mine = new Set(own.map(repoKey));
  if (others.some((at) => !mine.has(repoKey(at)))) return false;
  for (const at of others) {
    const changes = await daemonGit(at, ['status', '--porcelain']);
    if (!changes.ok || changes.value.trim() !== '') return false;
  }
  for (const at of others) {
    const gone = await removed(repo, at, ['--force'], said);
    if (!gone.ok) {
      said(`${at} could not be removed: ${gone.error.message}`);
      return false;
    }
  }
  return true;
};
