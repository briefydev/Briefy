// What briefy is holding for one project under its own home, and how to hand it back (E7).
//
// The owner's ask was one sentence: "an option to remove projects from Briefy, not from the system." So the one
// thing this file may ever touch is `~/.briefy`. **Nothing under the repo folder is opened, moved or removed** —
// not a file, not `.git`, not a branch. The work every task ever did is on `briefy/*` branches in the developer's
// own object store and stays there; what goes is the checkouts briefy made for itself, which git can make again.
//
// It lives apart from `repo-rows.ts` because that file is about rows read off the store and the config, and this
// one is the only place in the harness that measures and removes a directory.
import { existsSync, type Dirent } from 'node:fs';
import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { repoTextEdited } from '../workers/rules-files.js';
import { gitDirsOf, ownPaths, worktreeRoot } from '../workers/worktree.js';
import { daemonGit } from '../workers/daemon-git.js';
import { isInstalledName } from '../workers/deps.js';
import { asideLast, toLog } from '../workers/ignored-aside.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { taskRows, type Store } from '../memory/store.js';
import { titleOf, type Titles } from '../ui/work-title.js';

/** The one directory briefy keeps for a repo, what is checked out in it, and what that costs on disk. */
export type Holdings = { readonly dir: string; readonly worktrees: number; readonly bytes: number };

/** A checkout a task or goal row still points at, under the title the board gives that row. */
export type Held = { readonly label: string; readonly path: string; readonly branch: string };

/** **A checkout a row still points at is kept by every sweep nobody confirmed.** A row lets go of its checkout only
 *  when `reclaim` gave it back with nothing uncommitted in it (R20 pass 7, B3); until then a stopped task's worktree
 *  stays, and a failed one keeps what it wrote. So one a row still names may hold the only copy of work nobody
 *  committed — and a checkout whose repo cannot be read (renamed, moved, in the Trash, refused a look) cannot say
 *  it does not. Getting that space back is the owner's to decide, on the card `/repo remove` raises. */
export const heldCheckouts = (store: Pick<Store, 'tasks' | 'goals'>): readonly Held[] => {
  const goals = store.goals();
  const tasks = taskRows(store);
  // Kept rows load long fields on access: resolve only the titles needed, without copying every brief and report.
  const titles: Titles = {
    tasks: Object.fromEntries(tasks.map((t) => [t.id, {
      get brief() { return t.brief; },
      get name() { return t.name; },
      get reviewOf() { return t.reviewOf; },
      get goal() { return t.goalId ?? ''; },
    }])),
    goals: Object.fromEntries((goals.ok ? goals.value : []).map((g) => [g.id, g.line])),
  };
  const rows = [...tasks, ...(goals.ok ? goals.value : [])];
  return rows.flatMap((r) => (r.worktree === null || r.worktree === '' ? [] : [{ label: titleOf(r.id, titles) || 'planned work', path: r.worktree, branch: r.branch ?? '' }]));
};

/** The rows holding `dir` itself or a checkout under it — never a sibling whose name starts with its own. */
export const heldUnder = (held: readonly Held[], dir: string): readonly Held[] => held.filter((h) => h.path === dir || h.path.startsWith(`${dir}${sep}`));

/** What marks a checkout's root: a linked worktree's `.git` is a file, a clone's a folder — either way, here. */
const GIT = '.git';

/** A directory's entries, typed; a directory that cannot be read has none. */
const entriesOf = async (dir: string): Promise<readonly Dirent[]> => {
  const entries = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  return entries.ok ? entries.value : [];
};

/** Every file under a directory, added up. Depth-first and unbounded on purpose: this runs once, when a card is
 *  about to promise a number, and a number that stopped counting at a budget would be a lie on that card.
 *  Symlinks are counted as the links they are (`lstat` by way of `withFileTypes`), never followed — a worktree
 *  holding a link to the developer's `node_modules` must not price their whole home. */
export const bytesUnder = async (dir: string): Promise<number> => {
  const entries = await entriesOf(dir);
  // A checkout's installed folders are Briefy's copy of the repo's own (`workers/deps.ts`): a link costs nothing, and
  // a clone shares its blocks with the developer's until written to — counted whole, a card promising space back
  // would promise the same space twice (task row 7).
  const checkout = entries.some((e) => e.name === GIT);
  const each = await Promise.all(
    entries.map(async (e) => {
      const path = join(dir, e.name);
      if (checkout && isInstalledName(e.name)) return 0;
      if (e.isDirectory()) return bytesUnder(path);
      if (!e.isFile()) return 0;
      const size = await tryCatch(() => stat(path));
      return size.ok ? size.value.size : 0;
    }),
  );
  return each.reduce((n, c) => n + c, 0);
};

/** What briefy holds for this repo right now. A repo it has never run a task in holds nothing, and answers zero
 *  rather than failing — "nothing to give back" is an answer, not an error. */
export const holdingsOf = async (repo: string, root?: string): Promise<Holdings> => {
  const dir = worktreeRoot(repo, root);
  const entries = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  if (!entries.ok) return { dir, worktrees: 0, bytes: 0 };
  return { dir, worktrees: entries.value.filter((e) => e.isDirectory()).length, bytes: await bytesUnder(dir) };
};

/** Whether a checkout holds work its branch does not: a commit the branch was never moved onto (a worker commits
 *  on a detached HEAD, and a leg stopped between a commit and the watch left the branch behind it — 1.40), an edit
 *  nobody committed, or a repo that is gone and cannot be asked. **Read only**: the card that says so promises the
 *  repo folder untouched, `.git` included, so the branch is not advanced here — the card names the task instead. */
const unsaved = async (h: Held): Promise<boolean> => {
  const tips = await daemonGit(h.path, ['rev-parse', 'HEAD', ...(h.branch === '' ? [] : [`refs/heads/${h.branch}`])]);
  const [head, branch = head] = tips.ok ? tips.value.split('\n') : [];
  // Not `uncommittedWork`: it stages an edit to a rules file's repo text (row 52), and this one only asks.
  const [work, edited] = await Promise.all([daemonGit(h.path, ['status', '--porcelain', '--', '.', ...(await ownPaths(h.path)).map((p) => `:!${p}`)]), repoTextEdited(h.path)]);
  return head === undefined || head !== branch || !work.ok || work.value !== '' || edited.length > 0;
};

/** The rows holding a checkout under `dir` whose work no branch holds, by label: what goes with that checkout.
 *  Asked once, while the card that names them is being written. */
export const unsavedIn = async (dir: string, held: readonly Held[]): Promise<readonly string[]> => {
  const mine = heldUnder(held, dir).filter((h) => existsSync(h.path));
  const each = await Promise.all(mine.map(async (h) => ((await unsaved(h)) ? [h.label] : [])));
  return each.flat();
};

/** Give it back: the repo's own directory under `~/.briefy/worktrees`, and nothing else, ever.
 *
 *  `git worktree remove` is deliberately **not** run — it writes into `<repo>/.git/worktrees`, and the card just
 *  promised the repo folder is untouched. Git's record of those checkouts is stale from here and costs nothing:
 *  `git worktree prune` clears it, and git prunes it itself on its next gc. That is the whole price of the
 *  promise, and the sentence says it out loud rather than leaving it to be discovered. */
export const releaseHoldings = async (h: Holdings): Promise<Result<void, string>> => {
  const gone = await tryCatch(() => rm(h.dir, { recursive: true, force: true }));
  return gone.ok ? ok(undefined) : err(gone.error.message);
};

/** Whether this directory is a checkout git no longer knows: its `.git` names a gitdir that is not there. A
 *  directory with a `.git` of any other shape is a checkout that is somebody's, and is not looked into. */
const dangles = (path: string): boolean => {
  const [gitdir] = gitDirsOf(path);
  return gitdir !== undefined && !existsSync(gitdir);
};

/** Under one directory: every dangling checkout no row holds removed, the walk carried into directories that are
 *  not checkouts (a branch name nests them, `feat/goal-slug/task`), and each directory left empty taken away — the
 *  root included. `rmdir` refuses a directory with anything in it, which is the check wanted at every level. */
const sweepUnder = async (dir: string, held: readonly Held[]): Promise<number> => {
  let gone = 0;
  for (const e of (await entriesOf(dir)).filter((x) => x.isDirectory())) {
    const path = join(dir, e.name);
    if (!existsSync(join(path, '.git'))) gone += await sweepUnder(path, held);
    // What git ignores that a task made goes aside first, said to the log: no row holds the checkout (`asideLast`).
    else if (dangles(path) && heldUnder(held, path).length === 0 && (await asideLast(path, toLog)).ok && (await tryCatch(() => rm(path, { recursive: true, force: true }))).ok) gone += 1;
  }
  await tryCatch(() => rmdir(dir));
  return gone;
};

/** Briefy's checkouts of a repo that git no longer knows, and nothing else, taken away; how many went. A bare
 *  set-aside leaves a folder's checkouts where they are (`renew.ts`): the folder may come back from the Trash with
 *  the `.git` they belong to, and `back` would otherwise promise tasks whose working copies were gone. The moment
 *  a repo is at the path again, whatever still dangles is pure disk, on a path the first task would want, since a
 *  checkout is refused a directory that is already there — **unless a row still points at it** (`heldCheckouts`):
 *  the repo it belongs to may be alive one folder over (`mv app app-old`, a new clone at `app`), and a stopped
 *  task's edits are in no branch of it (tasks 2026-09-25 row 7). `root` is only ever passed by a test. */
export const sweepDangling = (repo: string, held: readonly Held[], root?: string): Promise<number> => sweepUnder(worktreeRoot(repo, root), held);
