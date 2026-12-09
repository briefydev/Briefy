// **What a task's diff is read from** (2026-10-15): the point its branch left the branch it lands on, never the commit
// its checkout was leased at. A resume leases the checkout again at the task's own HEAD, so a diff from the lease read
// nothing — #202 was refused twice as "nothing was committed" with one commit of two files on its branch — and a task
// that merged main in was charged with main's files (#203's "report omits front-state.ts, spend.ts"). The verifier,
// the salvaged report and the timed-out leg's check all read their diff from here, through one function.
import { err, mapErr, ok, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';

/** Whether git said no rather than failed: exit 1 is `merge-base` with no history in common, `--is-ancestor` with a
 *  commit that is not one, `rev-parse --verify --quiet` with no such commit. Anything else — git's 128, a checkout
 *  whose signpost moved (`daemon-git.ts`) — is a failure, and a failure is not a base. */
const saidNo = (e: Error): boolean => 'code' in e && e.code === 1;

/** git's answer, null where it said no, or its own words where it failed. */
const asked = async (cwd: string, args: readonly string[]): Promise<Result<string | null, string>> => {
  const r = await daemonGit(cwd, args);
  if (r.ok) return ok(r.value);
  return saidNo(r.error) ? ok(null) : err(r.error.message);
};

/** The tip of the branch a task lands on, null where none is named or this repo has no such branch, or git's words
 *  where it failed: the one lookup where a task's checks are read (`checks.ts checksAt`) and its diff starts. Read
 *  through the pinned git (§1.51). */
export const landingTip = async (cwd: string, landsOn: string | null | undefined): Promise<Result<string | null, string>> => {
  if (landsOn === null || landsOn === undefined || landsOn === '') return ok(null);
  const tip = await asked(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${landsOn}^{commit}`]);
  return tip.ok && tip.value === '' ? ok(null) : tip;
};

/** A commit git could take for an option is refused rather than handed to it. */
const usable = (ref: string): boolean => ref !== '' && !ref.startsWith('-');

/** Whether `head` descends from the row's base, which must be a commit this checkout has: false where it is not, or
 *  the row names none. */
const rowHolds = async (cwd: string, head: string, row: string): Promise<Result<boolean, string>> => {
  if (!usable(row)) return ok(false);
  const here = await asked(cwd, ['rev-parse', '--verify', '--quiet', `${row}^{commit}`]);
  if (!here.ok || here.value === null) return here.ok ? ok(false) : here;
  const below = await asked(cwd, ['merge-base', '--is-ancestor', row, head]);
  return below.ok ? ok(below.value !== null) : below;
};

/** A row that never cut a branch and that no identity has stamped (`identity.ts identify`): the only row whose base
 *  `goal-waits.ts keepStart` writes where its run was asked to start, as `fileTask` stamps the two together. */
export const unstamped = (row: { readonly branch?: string | null; readonly taskHash?: string }): boolean => (row.branch ?? '') === '' && row.taskHash === '';

/** The base a starting task's row keeps (`tasks.ts begin`): the one it recorded when its branch was made, where the
 *  checkout's HEAD descends from it, else the lease's. A row id another repo's task held first named that repo's base
 *  (S85), a commit this checkout does not have. Where git fails the row's stays, which `diffBase` refuses in its words.
 *  A run asked to start `from` somewhere, on a row that has cut no branch yet, recorded only that (`keepStart`) — stamped
 *  or not, as `identify` stamps it before its branch is cut: the lease, cut from there now, is where it forked — a goal
 *  branch that moved while it queued is not this task's work. */
export const keptBase = async (lease: { readonly worktree: { readonly path: string; readonly base: string } }, row: { readonly base?: string | null; readonly branch?: string | null } | undefined, from?: string): Promise<string> => {
  const recorded = row?.base ?? '';
  if (recorded === '' || (from !== undefined && (row?.branch ?? '') === '')) return lease.worktree.base;
  const holds = await rowHolds(lease.worktree.path, 'HEAD', recorded);
  return !holds.ok || holds.value ? recorded : lease.worktree.base;
};

/** **Where the work a person reads starts** (the diff pane, a review, `/diff`; 2026-10-23): the row's base — or, where
 *  the branch has since taken in newer work of the branch it lands on, the point it last took it in, so that branch's
 *  own commits are never read as the task's (as #203's check was charged with main's files). #1218 started on 10-21 and
 *  merged main on 10-23: read from its row, its pane held 1,434 files and 5 MB — two days of main beside its own move —
 *  and each read of it took the daemon 0.6–1.3 s. A fork that is the branch's own tip (its work landed whole) or no
 *  newer than the row's base (a goal's task, cut from its goal's branch) leaves the row's. */
export const laterFork = async (cwd: string, o: { readonly branch: string; readonly landing: string; readonly rowBase: string }): Promise<string> => {
  if (!usable(o.branch) || !usable(o.landing) || !usable(o.rowBase)) return o.rowBase;
  const fork = await forkFrom(cwd, o);
  if (fork === null) return o.rowBase;
  const [tip, after] = await Promise.all([asked(cwd, ['rev-parse', '--verify', '--quiet', `${o.branch}^{commit}`]), asked(cwd, ['merge-base', '--is-ancestor', o.rowBase, fork])]);
  const landedWhole = !tip.ok || tip.value === fork;
  return !landedWhole && after.ok && after.value !== null ? fork : o.rowBase;
};
/** Where `branch` last took in its landing branch, null where git says none or it is the row's own base. */
const forkFrom = async (cwd: string, o: { readonly branch: string; readonly landing: string; readonly rowBase: string }): Promise<string | null> => {
  const fork = await asked(cwd, ['merge-base', o.branch, `refs/heads/${o.landing}`]);
  return fork.ok && fork.value !== null && fork.value !== '' && fork.value !== o.rowBase ? fork.value : null;
};

type Where = { readonly cwd: string; readonly head: string; readonly landsOn: string; readonly rowBase?: string; readonly leaseBase: string };

/** Where `head` left the branch it lands on, null where there is no such branch or no history in common. */
const forkPoint = async (o: Where): Promise<Result<string | null, string>> => {
  const tip = await landingTip(o.cwd, o.landsOn);
  if (!tip.ok || tip.value === null) return tip;
  const fork = await asked(o.cwd, ['merge-base', o.head, tip.value]);
  return fork.ok && fork.value === '' ? ok(null) : fork;
};

const baseOf = async (o: Where): Promise<Result<string, string>> => {
  if (!usable(o.head)) return err(`"${o.head}" is not a head git can read`);
  const fork = await forkPoint(o);
  if (!fork.ok) return fork;
  if (fork.value !== null) return ok(fork.value);
  const row = await rowHolds(o.cwd, o.head, o.rowBase ?? '');
  if (!row.ok) return row;
  if (row.value && o.rowBase !== undefined) return ok(o.rowBase);
  return usable(o.leaseBase) ? ok(o.leaseBase) : err('no landing branch, row base or lease base to read it from');
};

/** Where a task's diff starts: `git merge-base <head> refs/heads/<landsOn>`, else the base its row recorded when its
 *  branch was made, else the lease's. A landing branch that is not there, or that shares no history with the head,
 *  falls through to the row: the fork point is still a better answer than the commit a resume stood on. A row base
 *  the head does not descend from falls through too — a row whose id another repo's task held first kept that repo's
 *  base, as one recorded before `keptBase` still may, and the verifier read it as nothing committed. Only
 *  git saying no falls through: git failing is refused in its own words, never read as a weaker base. */
export const diffBase = async (o: Where): Promise<Result<string, string>> => mapErr(await baseOf(o), (why) => `no diff base: ${why}`);
