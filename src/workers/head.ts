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
import { daemonGit, pinnedGitdir } from './daemon-git.js';
import { withRulesAside } from './rules-files.js';
import { gitDirsOf, type Worktree } from './worktree.js';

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
 *  nothing but this worktree has ever written to it.
 *
 *  A worktree with no branch of its own — the goal's integration checkout, a caller that passed a bare path —
 *  has nothing to advance and says so quietly. */
export const advanceBranch = async (w: Pick<Worktree, 'path' | 'branch' | 'repo'>): Promise<Result<string, Error>> => {
  if (w.branch === '') return ok('');
  // `daemonGit`, not `gitIn` (§1.51): `update-ref` runs the `reference-transaction` hook, and a repo that keeps its
  // hooks in the tree (`core.hooksPath=.githooks`, husky's `.husky/_`) had the daemon run the checkout's own copy —
  // on `followHead`'s poll, mid-task, with the daemon's permissions (R20 pass 8, blocker 1). This is the one place
  // the fix's own function sat next to and did not cover, because `UNHOOKED` reached only the two reads.
  const head = await daemonGit(w.path, ['rev-parse', 'HEAD']);
  if (!head.ok) return head;
  const moved = await daemonGit(w.path, ['update-ref', `refs/heads/${w.branch}`, head.value]);
  return moved.ok ? ok(head.value) : moved;
};

/** The reverts an undo made: the last one, or '' and why it is not known, and how many. */
export type Reverted = { readonly revert: string; readonly unknown: string; readonly reverts: number };
/** The commits reverted, newest first, all of them or none. Which commits the reverts are is git's own record — your next
 *  commit may already stand on them, or between them. */
export const reverted = async (repo: string, commits: readonly string[], parent: readonly string[]): Promise<Result<Reverted, string>> => {
  const made = await git(repo, ['revert', '--no-edit', ...parent, ...commits]);
  if (!made.ok) {
    await git(repo, ['revert', '--abort']);
    return err(`the revert did not apply and was aborted: ${made.error}`);
  }
  const reverts = commits.length, kept = await daemonGit(repo, ['log', '-g', `-${String(reverts)}`, '--grep-reflog=^revert: ', '--format=%H', 'HEAD']);
  const [revert = ''] = kept.ok ? kept.value.trim().split('\n') : [];
  if (!kept.ok || revert === '') return ok({ revert: '', unknown: 'git keeps no reflog here, so which commit is the revert is not known', reverts });
  const run = await daemonGit(repo, ['rev-list', `${revert}~${String(reverts)}..${revert}`]);
  return ok(run.ok && run.value.trim() === kept.value.trim() ? { revert, unknown: '', reverts } : { revert: '', unknown: 'another commit is between the revert commits', reverts });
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
  if (!(await tryCatch(() => access(w.path))).ok) return daemonGit(w.repo, ['branch', '-f', w.branch, sha]);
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
export const workBack = async (w: Pick<Worktree, 'path' | 'branch' | 'repo'>, was: Reverted & { readonly landed: string; readonly onto: string }): Promise<Result<string, Error>> => {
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

/** How often `followHead` stats `<gitdir>/HEAD`: well inside the few seconds an owner takes to type `git log`. */
const FOLLOW_MS = 250;

/** The branch, kept on this worktree's HEAD for as long as the task runs — and once more when it stops.
 *
 *  **What the poll is for, since correctness no longer rests on it:** `/diff` advances the branch itself before
 *  it reads, and a checkout is never reclaimed before its branch has been advanced, so a dropped event here can
 *  only ever mean *staleness* — never a wrong diff and never lost work. What it buys is that
 *  `git log feat/add-dark-mode`, typed by the owner in their own terminal while the task is still running,
 *  answers with the work that exists. That is the whole point of branches that read like theirs, and it is worth
 *  a poll. Do not delete this as redundant: it is the only reason the branch is *live* rather than merely
 *  correct by the time the product looks at it.
 *
 *  The gitdir, not the checkout: on a detached HEAD the sha is written into `<gitdir>/HEAD`, and the checkout's
 *  own `.git` is a file pointing there. **Polled by stat, not watched (S177):** Bun's `fs.watch` on that directory
 *  (FSEvents) heard a commit's HEAD move 0.04–4.7s late, past 3s in 8 of 26 tries and never in 3, however long
 *  after the watch started the commit came; the stat poll beside it heard all 26 within 0.4s (Bun 1.4.2, in a
 *  jail, 2026-10-17). How late the watch is depends on the machine, not on this code, which g22 left as it was. It
 *  reads by path, so the rename git writes a ref with is a new inode at the same name and is seen. The poll was
 *  here once before, for another reason (6eb09f69, #442), and taken out as outside that task (9702b48f, #455).
 *
 *  **HEAD's log beside it**: a person who switched the checkout onto a branch and commits there moves the branch and never
 *  `HEAD`, and that commit is in the checkout's own store alone until the daemon's next read takes it in. git writes
 *  the log for every commit, on a branch or on none, unless you turned reflogs off.
 *
 *  **One advance at a time.** Each read of HEAD and its `update-ref` run in order. Without that, an advance still
 *  in flight when `stop` gives its last word could land after it and put the branch back on the older HEAD.
 *
 *  `stop` advances one last time, so the end of a task is one call and not two things a caller must remember to
 *  do in the right order. A poll that cannot start keeps that last word and loses only liveness. */
export const followHead = (w: Worktree): { readonly stop: () => Promise<void> } => {
  let queue: Promise<unknown> = Promise.resolve();
  // A commit moves both files: an advance not started yet reads HEAD after the later one, so it answers for both.
  let waiting = false;
  const advance = (): Promise<unknown> => {
    if (waiting) return queue;
    waiting = true;
    return (queue = queue.then(() => {
      waiting = false;
      return advanceBranch(w);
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
  if (!started.ok) return { stop: last };
  return {
    stop: async () => {
      for (const file of files) unwatchFile(file, moved);
      await last();
    },
  };
};
