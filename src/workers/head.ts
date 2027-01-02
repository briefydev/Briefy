// Who writes a task's branch (1.40). **The worker does not.**
//
// A worker's HEAD is detached at its branch's tip, so its commits land in the worktree's own gitdir and the
// shared ref store is never written by anything inside the jail — which is what lets `gitWritableOf` go back to
// being the only grant it ever was. Measured: a detached commit leaves the file list of the common dir's `refs`
// and `logs/refs` byte-identical, and its reflog lands in `.git/worktrees/<id>/logs/HEAD`, inside the gitdir
// that grant already opens. Nothing new is opened for this.
//
// The branch is still cut at spawn, still named `feat/add-dark-mode`, and still what the UI, `/diff` and the
// merge read (§5). Only the writing moved out here, to the one side of the fence that is trusted.
import { type Stats, unwatchFile, watchFile } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../core/git-output.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { aimOf, leftByCheckout, SHORT, type Aim } from './branch-aim.js';
import { asWorkers, daemonGit, pinnedGitdir } from './daemon-git.js';
import { toLog, type Said } from './ignored-aside.js';
import { withRulesAside } from './rules-files.js';
import { ownStep } from './unfinished.js';
import { gitDirsOf, uncommittedWork, type Worktree } from './worktree.js';

/** Where this worktree's HEAD is, and the branch moved to meet it. One owner (R7): the poll, the end of a leg
 *  and the read before `/diff` are three moments that need this, and three spellings of it are how they come to
 *  disagree about which way a branch may move.
 *
 *  **Not fast-forward-only, on purpose.** A worker that rebases onto origin, amends its last commit or squashes
 *  its own history leaves a HEAD that is *not* a descendant of the branch's current tip — and those are ordinary
 *  things the rules file tells workers to do. A fast-forward-only update refuses there, silently freezing the
 *  branch at the pre-rebase tip while the work moves on, and `/diff` would then be wrong in the other direction
 *  and no louder about it. So the branch mirrors HEAD whatever shape the history took. That is safe here in a
 *  way "force-update a branch" normally is not: this branch is the task's own, it was cut by us at spawn, and
 *  nothing but this worktree has ever written to it. The one exception is a HEAD that left for other work, which a
 *  session with no sandbox may do: the branch then stays (`branch-aim.ts`).
 *
 *  A worktree with no branch of its own — the goal's integration checkout, a caller that passed a bare path —
 *  has nothing to advance and says so quietly. */
/** **Who may make a branch that is not there.** The task's own movers (`followHead`, `lastMove`) make it again at HEAD, so
 *  work whose branch the user deleted keeps a name; every other caller only reads: a name that is gone stays gone, and
 *  the commit answered is HEAD's. */
type Missing = 'make' | 'leave';
export const advanceBranch = async (w: Moving): Promise<Result<string, Error>> => {
  const aim = await advanced(w, 'leave');
  return aim.ok ? ok(aim.value.to) : aim;
};
type Moving = Pick<Worktree, 'path' | 'branch' | 'repo'>;
/** Why the branch did not take the checkout's HEAD, with where that commit is; '' where it did, or where the checkout has no
 *  HEAD to read (gone from disk): the branch is then all there is of the work. */
const unfollowed = async (w: Moving, moved: Result<unknown, Error>): Promise<string> => {
  if (moved.ok) return '';
  const head = await daemonGit(w.path, ['rev-parse', '--short', 'HEAD']);
  return head.ok ? `${w.branch} did not take the checkout's last commit (${head.value}, in ${w.path}): ${moved.error.message.trim()}` : '';
};
/** `then` once the branch took the checkout's HEAD, else why not. What is read or landed next reads the branch, so a branch
 *  that did not follow is said, never read as the work. */
export const followedOr = async <T>(w: Moving, then: T): Promise<Result<T, string>> => {
  const why = await unfollowed(w, await advanceBranch(w));
  return why === '' ? ok(then) : err(why);
};
/** The branch's commit once it took the checkout's HEAD; null where it did not, or is not there. */
export const followedTip = async (w: Moving): Promise<string | null> => {
  if ((await unfollowed(w, await advanceBranch(w))) !== '') return null;
  const tip = await daemonGit(w.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${w.branch}`]);
  return tip.ok ? tip.value.trim() : null;
};

/** The names a checkout's branch was renamed from in this process, each to the name it took (null where the rename
 *  failed). Set before the rename writes, so a mover that finds the old name gone always finds it here. */
const renames = new Map<string, Promise<string | null>>();
const renameKey = (w: Pick<Moving, 'path' | 'branch'>): string => `${w.path}\u0000${w.branch}`;
/** A checkout's branch renamed by `rename`, which answers the name taken, or null where it kept its name. */
export const renamedBranch = async (w: Pick<Moving, 'path' | 'branch'>, rename: () => Promise<string | null>): Promise<string | null> => {
  const key = renameKey(w), to = rename();
  renames.set(key, to);
  const taken = await to;
  // The name taken is the branch itself from now on, never an older rename of it.
  renames.delete(taken === null ? key : renameKey({ path: w.path, branch: taken }));
  return taken;
};

const moveOnce = async (w: Moving, missing: Missing): Promise<Result<Aim, Error>> => {
  // `daemonGit`, not `gitIn`: `update-ref` runs the `reference-transaction` hook, and a repo that keeps its hooks in the tree
  // would have the daemon run the checkout's own copy, mid-task, with the daemon's permissions.
  const head = await daemonGit(w.path, ['rev-parse', 'HEAD']);
  if (!head.ok) return head;
  const aim = await aimOf(w, head.value);
  if (aim.tip === null) {
    // Gone because it was renamed: the name it took is moved, and the old one is never made again.
    const to = await (renames.get(renameKey(w)) ?? Promise.resolve(null));
    if (to !== null) return moveOnce({ ...w, branch: to }, missing);
    // A reader makes no branch: HEAD, which it answers, is the work.
    if (missing === 'leave') return ok(aim);
  }
  // Written only over the tip that was read: Briefy itself may have moved the branch since (`carry.ts`).
  const moved = await daemonGit(w.path, ['update-ref', `refs/heads/${w.branch}`, aim.to, ...(aim.tip === null ? [] : [aim.tip])]);
  return moved.ok ? ok(aim) : moved;
};
/** Another look may move the branch between the read and the write, so one that fails is made once more on what is there now. */
const advanced = async (w: Moving, missing: Missing): Promise<Result<Aim, Error>> => {
  if (w.branch === '') return ok({ to: '', tip: null, away: null });
  const moved = await moveOnce(w, missing);
  return moved.ok ? moved : moveOnce(w, missing);
};

/** Where the checkout's HEAD is while the task's branch stays, as a row says it; null where the branch goes with it. */
export const awayOf = async (w: Pick<Worktree, 'path' | 'branch'>): Promise<string | null> => {
  if (w.branch === '') return null;
  const head = await daemonGit(w.path, ['rev-parse', 'HEAD']);
  return head.ok ? (await aimOf(w, head.value)).away : null;
};

/** The branch's last move before HEAD leaves where it is, and a name for each commit there that no branch or tag has: where
 *  HEAD is, and where it was before each checkout. Answers where the branch goes, null where the checkout has no HEAD to
 *  read, or why the branch did not take the HEAD it has. */
export const lastMove = async (w: Moving, said: Said = toLog): Promise<Result<Aim | null, string>> => {
  const aim = await advanced(w, 'make');
  if (w.branch !== '') await strayKept(w, said);
  const why = await unfollowed(w, aim);
  return why !== '' ? err(why) : ok(aim.ok ? aim.value : null);
};
const HELD: readonly string[] = ['--branches', '--remotes', '--tags', '--glob=refs/briefy/left'];
const strayKept = async (w: Pick<Worktree, 'path' | 'branch'>, said: Said): Promise<void> => {
  const head = await daemonGit(w.path, ['rev-parse', 'HEAD']), stood = new Set([...(head.ok ? [head.value] : []), ...(await leftByCheckout(w.path))]);
  if (stood.size === 0) return;
  const read = await daemonGit(w.path, ['rev-list', '--parents', '--ignore-missing', ...stood, '--not', ...HELD]);
  if (!read.ok) { said(`whether its checkout holds commits of no branch could not be read: ${read.error.message}`); return; }
  // Each commit with its parents: one that is no other's parent names those under it too.
  const lines = read.value.split('\n').filter((line) => line !== '').map((line) => line.split(' ')), under = new Set(lines.flatMap(([, ...parents]) => parents));
  for (const [sha = ''] of lines) {
    if (under.has(sha)) continue;
    const name = `refs/briefy/left/${w.branch}/${sha.slice(0, SHORT)}`, kept = await daemonGit(w.path, ['update-ref', name, sha]);
    said(kept.ok ? `commits its checkout held on no branch are kept at ${name}` : `commits its checkout held on no branch were not kept: ${sha} (${kept.error.message})`);
  }
};

/** **A kept checkout as a worker takes it over**: ready for the sandbox, and on the task's last commit again where it was left
 *  on other work with nothing uncommitted. The branch it was on is not touched. One with uncommitted changes stays. */
export const takenOver = async (w: Worktree, said: Said): Promise<void> => {
  const last = await lastMove(w, said), aim = last.ok ? last.value : null;
  await asWorkers(w.path);
  if (aim?.away === undefined || aim.away === null) return;
  const left = await uncommittedWork(w.path);
  if (!left.ok || left.value !== '') { said(`its checkout has ${left.ok ? 'uncommitted changes' : 'changes that cannot be read'}, so it is left ${(await awayOf(w)) ?? aim.away}`); return; }
  const back = await withRulesAside(w.path, () => daemonGit(w.path, ['checkout', '--quiet', '--no-overwrite-ignore', '--detach', w.branch]));
  said(back.ok ? `its checkout was on ${aim.at} with nothing uncommitted, and is on this task’s last commit again` : `its checkout did not go back to this task’s last commit (${back.error.message}): it is ${aim.away}`);
};

/** The reverts an undo made: the last one, or '' and why it is not known, and how many. */
export type Reverted = { readonly revert: string; readonly unknown: string; readonly reverts: number };
/** The commits reverted, newest first, all of them or none. Which commits the reverts are is git's own record — your next
 *  commit may already stand on them, or between them. */
export const reverted = async (repo: string, commits: readonly string[], parent: readonly string[]): Promise<Result<Reverted, string>> => {
  // Its abort ends only a revert this one began: one left standing before it is said, never ended.
  const made = await ownStep(repo, { step: () => git(repo, ['revert', '--no-edit', ...parent, ...commits]), undo: () => git(repo, ['revert', '--abort']), ends: ['revert', 'sequence'] });
  if (!made.ok) return err(`the revert did not apply: ${made.error}`);
  const reverts = commits.length, kept = await daemonGit(repo, ['log', '-g', `-${String(reverts)}`, '--grep-reflog=^revert: ', '--format=%H', 'HEAD']);
  const [revert = ''] = kept.ok ? kept.value.trim().split('\n') : [];
  if (!kept.ok || revert === '') return ok({ revert: '', unknown: 'git keeps no reflog here, so which commit is the revert is not known', reverts });
  return ok(await inARow(repo, revert, kept.value.trim().split('\n')));
};

/** The reverts as an undo keeps them, `revert` the newest: known only where they are the last commits up to it, one after
 *  another, as `restored` reads the work back from `revert~N`. */
export const inARow = async (repo: string, revert: string, all: readonly string[]): Promise<Reverted> => {
  const run = await daemonGit(repo, ['rev-list', `${revert}~${String(all.length)}..${revert}`]);
  const together = run.ok && [...run.value.trim().split('\n')].sort().join() === [...all].sort().join();
  return together ? { revert, unknown: '', reverts: all.length } : { revert: '', unknown: 'another commit is between the revert commits', reverts: all.length };
};

/** `made` merged into a branch that has commits newer than its landing, as a commit nothing points at yet. */
const joined = async (repo: string, branch: string, made: string): Promise<Result<string, Error>> => {
  const tree = await daemonGit(repo, ['merge-tree', '--write-tree', branch, made]);
  if (!tree.ok) return err(new Error('it has commits newer than that merge, and they do not merge with the work put back'));
  return daemonGit(repo, ['commit-tree', tree.value.trim(), '-p', branch, '-p', made, '-m', `Put the undone work back into ${branch}`]);
};

/** The branch moved up to `sha`, and the work's own checkout with it: git moves no branch a checkout stands on. What is
 *  uncommitted or ignored there is kept, or nothing moves. */
const movedUp = async (w: Pick<Worktree, 'path' | 'branch' | 'repo'>, sha: string): Promise<Result<string, Error>> => {
  if (!(await tryCatch(() => access(w.path))).ok || (await awayOf(w)) !== null) return daemonGit(w.repo, ['branch', '-f', w.branch, sha]);
  const moved = await withRulesAside(w.path, () => daemonGit(w.path, ['merge', '--ff-only', '--no-overwrite-ignore', sha]));
  return moved.ok ? advanceBranch(w) : moved;
};

/** What the reverts took out, put back on top of the last, as a commit nothing points at yet. */
const restored = async (repo: string, was: Reverted & { readonly landed: string }): Promise<Result<string, Error>> => {
  if (was.revert === '') return err(new Error(was.unknown));
  const words = await daemonGit(repo, ['log', '-1', '--format=%B', was.landed]);
  return words.ok ? daemonGit(repo, ['commit-tree', `${was.revert}~${String(was.reverts)}^{tree}`, '-p', was.revert, '-m', words.value.trim()]) : words;
};

/** **Undone work merges again**: a merge commit or a rebase leaves the work's commits in the history its revert is on,
 *  where git finds nothing left to merge. The branch moves forward onto the `revert`, the last of its `reverts`, with one
 *  commit that puts back what they took out, in the words the work `landed` with — merged in where the branch has newer
 *  commits. All of it is read from the revert, never from HEAD, which may have moved on. A squash brings no commit of the
 *  branch's: all the two share was in what it landed `onto`, and the branch stays as it is. */
/** Already past the revert: a second run, as a start finishing a cut undo makes one, moves nothing. */
const pastRevert = async (w: Pick<Worktree, 'branch' | 'repo'>, revert: string): Promise<boolean> =>
  revert !== '' && (await daemonGit(w.repo, ['merge-base', '--is-ancestor', revert, w.branch])).ok;
export const workBack = async (w: Pick<Worktree, 'path' | 'branch' | 'repo'>, was: Reverted & { readonly landed: string; readonly onto: string }): Promise<Result<string, Error>> => {
  if (await pastRevert(w, was.revert)) return ok('');
  const bases = await daemonGit(w.repo, ['merge-base', '--all', w.branch, was.revert === '' ? 'HEAD' : was.revert]);
  if (!bases.ok) return bases;
  const shared = bases.value.trim().split('\n');
  const brought = await daemonGit(w.repo, ['rev-list', '-1', ...shared, `^${was.onto}`]);
  if (!brought.ok || brought.value.trim() === '') return brought;
  const made = await restored(w.repo, was);
  if (!made.ok) return made;
  const tip = await daemonGit(w.repo, ['rev-parse', `refs/heads/${w.branch}`]);
  if (!tip.ok) return tip;
  const next = shared.includes(tip.value.trim()) ? made : await joined(w.repo, w.branch, made.value.trim());
  return next.ok ? movedUp(w, next.value.trim()) : next;
};

/** How often `followHead` stats `<gitdir>/HEAD`: well inside the few seconds a user takes to type `git log`. */
const FOLLOW_MS = 250;

/** The branch, kept on this worktree's HEAD for as long as the task runs — and once more when it stops.
 *
 *  **What the poll is for, since correctness no longer rests on it:** `/diff` advances the branch itself before
 *  it reads, and a checkout is never reclaimed before its branch has been advanced, so a dropped event here can
 *  only ever mean *staleness* — never a wrong diff and never lost work. What it buys is that
 *  `git log feat/add-dark-mode`, typed by the user in their own terminal while the task is still running,
 *  answers with the work that exists. That is the whole point of branches that read like theirs, and it is worth
 *  a poll. Do not delete this as redundant: it is the only reason the branch is *live* rather than merely
 *  correct by the time the product looks at it.
 *
 *  The gitdir, not the checkout: on a detached HEAD the sha is written into `<gitdir>/HEAD`, and the checkout's
 *  own `.git` is a file pointing there. **Polled by stat, not watched:** Bun's `fs.watch` on that directory
 *  (FSEvents) heard a commit's HEAD move 0.04–4.7s late, past 3s in 8 of 26 tries and never in 3, however long
 *  after the watch started the commit came; the stat poll beside it heard all 26 within 0.4s (Bun 1.4.2, in a jail).
 *  How late the watch is depends on the machine, not on this code. It reads by path, so the rename git writes a ref
 *  with is a new inode at the same name and is seen.
 *
 *  **HEAD's log beside it**: a person who switched the checkout onto a branch and commits there moves the branch and never
 *  `HEAD`, and that commit is in the checkout's own store alone until the daemon's next read takes it in. git writes
 *  the log for every commit, on a branch or on none, unless you turned reflogs off.
 *
 *  **One advance at a time.** Each read of HEAD and its `update-ref` run in order. Without that, an advance still
 *  in flight when `stop` gives its last word could land after it and put the branch back on the older HEAD.
 *
 *  `stop` advances one last time, so the end of a task is one call and not two things a caller must remember to
 *  do in the right order. A poll that cannot start keeps that last word and loses only liveness.
 *
 *  `hears`: told where HEAD is each time it starts or ends to be elsewhere than the branch, from the first look on. */
export const followHead = (w: Worktree, hears?: (away: string | null) => void): { readonly stop: () => Promise<void> } => {
  let queue: Promise<unknown> = Promise.resolve();
  // A commit moves both files: an advance not started yet reads HEAD after the later one, so it answers for both.
  let waiting = false;
  let away: string | null = null;
  const move = async (): Promise<void> => {
    const aim = await advanced(w, 'make');
    if (!aim.ok || aim.value.away === away) return;
    away = aim.value.away;
    hears?.(away);
  };
  const advance = (): Promise<unknown> => {
    if (waiting) return queue;
    waiting = true;
    return (queue = queue.then(() => {
      waiting = false;
      return move();
    }));
  };
  const last = async (): Promise<void> => {
    await advance();
  };
  // The gitdir Briefy recorded, never the one the worker's `.git` names now (§1.51): a rewritten pointer would
  // aim this poll at a decoy. A checkout with no recorded pin (one from a previous process) falls back to the
  // pointer for liveness only — a wrong gitdir misses updates, it does not move a ref.
  const gitdir = pinnedGitdir(w.path) ?? gitDirsOf(w.path)[0];
  if (gitdir === undefined) return { stop: last };
  const files = [join(gitdir, 'HEAD'), join(gitdir, 'logs', 'HEAD')];
  const moved = (now: Stats, was: Stats): void => {
    if (now.mtimeMs !== was.mtimeMs || now.ino !== was.ino) void advance();
  };
  const started = attempt(() => { for (const file of files) watchFile(file, { interval: FOLLOW_MS, persistent: false }, moved); });
  if (hears !== undefined) void advance();
  if (!started.ok) return { stop: last };
  return {
    stop: async () => {
      for (const file of files) unwatchFile(file, moved);
      await last();
    },
  };
};
