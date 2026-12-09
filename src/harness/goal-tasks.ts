// **A goal that merged took its tasks with it** (the 5-of-66 study, 2026-09-30). A goal's tasks land on its
// branch and the goal merges, but only the goal was marked: its tasks read `done` for good, and the owner's store
// said 5 of 66 finished tasks ever merged when 11 more had gone out inside g4 and g5. Git says which went: a task
// whose branch is in the goal branch went with it. One that never landed — a conflict nobody resolved — stays
// `done`. An enclosing landing commits its own rows and event with these tasks, after all git reads settle.
// Carried tasks have no task.merged event: only the whole goal landed, so no child gets an undo or a learned rule.
import { ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { latestCompletion } from '../memory/task-completion.js';
import { fixesIn } from './fix-line.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

type Reconciliation = { readonly prepare?: () => Result<void, Error>; readonly finish?: () => Result<void, Error> };
type Goal = { readonly id: string; readonly branch: string } & Reconciliation;
type TaskStore = Pick<Store, 'tasks' | 'task' | 'transaction' | 'updateTask'>;

const eligible = (row: TaskRow, goal: Goal): boolean =>
  row.goalId === goal.id && row.state === 'done' && row.mode !== 'review' && row.branch !== null && row.branch !== '';

const missingBranch = async (git: Git, repo: string, branch: string): Promise<boolean> => {
  const ref = `refs/heads/${branch}`;
  const refs = await git(repo, ['for-each-ref', '--format=%(refname)', ref]);
  return refs.ok && !refs.value.trim().split('\n').includes(ref);
};

const carriedIn = async (git: Git, repo: string, goal: Goal, row: TaskRow): Promise<boolean> => {
  const remaining = await git(repo, ['rev-list', '--max-count=1', `${goal.branch}..${row.branch ?? ''}`]);
  if (remaining.ok) return remaining.value.trim() === '';
  // Either ref can be deleted after GitHub merges. Missing refs cannot prove a child's ancestry,
  // but must not prevent recording the already landed parent or reconciling other work.
  if (await missingBranch(git, repo, goal.branch) || await missingBranch(git, repo, row.branch ?? '')) return false;
  throw new Error(`could not reconcile task #${row.id}: ${remaining.error}`);
};

const markCarried = (store: TaskStore, row: TaskRow, goal: Goal): Result<void, Error> => {
  const read = store.task(row.id);
  if (!read.ok) return read;
  const current = read.value;
  if (current === null) throw new Error(`task #${row.id} disappeared during merge reconciliation`);
  if (current.branch !== row.branch || current.goalId !== goal.id) throw new Error(`task #${row.id} changed during merge reconciliation`);
  if (current.state === 'merged') return ok(undefined);
  return store.updateTask(row.id, { state: 'merged', fromStates: ['done'] });
};

export const goalTasksMerged = async (store: TaskStore, git: Git, repo: string, goal: Goal): Promise<readonly string[]> => {
  const rows = store.tasks();
  if (!rows.ok) throw rows.error;
  const went: TaskRow[] = [];
  for (const row of rows.value) {
    if (!eligible(row, goal)) continue;
    if (await carriedIn(git, repo, goal, row)) went.push(row);
  }
  const saved = store.transaction(() => {
    const prepared = goal.prepare?.();
    if (prepared !== undefined && !prepared.ok) return prepared;
    for (const row of went) {
      const kept = markCarried(store, row, goal);
      if (!kept.ok) return kept;
    }
    return goal.finish?.() ?? ok(undefined);
  });
  if (!saved.ok) throw saved.error;
  return went.map((row) => row.id);
};

// **And a task whose PR merged took its fixes with it** (the owner's board, 2026-11-26). A fix has a row and a branch of
// its own. A re-checked fix is taken into the task it fixed and a PR's repair is pushed to that PR (`carry.ts`), so its
// commits go out when that PR merges — and nothing marked the fix: in one repo of the owner's store 97 finished fixes
// read `done` for good, the task of 51 of them merged days before, and the board listed each as waiting on a merge.
//
// **Two exact commits, never a branch's name** (the independent read of the first draft). The draft asked git whether the
// fix's branch was in the task's branch, both by name and after the merge: a fix carried into the branch after the head
// that merged, or one queued behind an older build, read as landed when it had not. So the proof is the commit the fix's
// own completion verified (`latestCompletion`), found in the head its task's PR was merged at (`pr.pushed`, which the
// landing has just proved unchanged) — and past the fix's base, since a fix that committed nothing has nothing to land.
// A fix that recorded no commit or no base is not marked. **Only a PR's merge is read.** A local merge is not: one that
// keeps the fix's commits (a merge commit, a fast-forward) is already marked by `landed.ts landedOutside`, but a local
// squash — a task's default way — leaves a carried fix `done` in the store, as do a goal PR's repairs and a repair
// copied onto a PR as a new commit. Those are misses, never wrong marks, and the board keeps such a row out of needs you.
//
// **After the task's own merge is saved, and never in its way.** A goal's carried task that changed under the
// reconciliation fails it, and the next sweep tries again. A fix is given no such hold: the task is recorded first,
// exactly as before, with no read added in front of it. A fix that was resumed, stopped, finished again or re-linked
// while git was being read is left as it stands, and a git or store failure here leaves the fixes unmarked — the board
// already keeps such a row out of needs you (`ui/screens/board-waits.ts`). Like a goal's carried tasks, a fix gets no
// `task.merged` event of its own. A chain whose newest fix has landed takes no further automatic round
// (`fix-line.ts fixChainRefusal`), as one whose fix was merged on its own never did.
type Landed = { readonly id: string; /** The commit that landed: the head the task's PR was merged at. */ readonly head: string };
type FixStore = Pick<Store, 'tasks' | 'task' | 'updateTask' | 'events'>;

/** The commit a fix's completion verified, '' where it recorded none or it cannot be read. */
const ownOf = (store: FixStore, id: string): string => {
  try {
    return latestCompletion(store, id)?.head ?? '';
  } catch {
    return '';
  }
};

/** A finished fix as it stood when it was listed. Copied out, never read back off the listed row: a listed row reads
 *  its fields from the store each time (`memory/task-state.ts`), so a fix that changed while git was being read would
 *  be compared with itself. */
type Seen = { readonly id: string; readonly reviewOf: string | null; readonly base: string; readonly own: string };
const seenFix = (store: FixStore, row: TaskRow): Seen | null => {
  if (row.state !== 'done') return null;
  const [base, own] = [row.base ?? '', ownOf(store, row.id)];
  return base === '' || own === '' ? null : { id: row.id, reviewOf: row.reviewOf, base, own };
};

/** The first commit of `to` that `from` does not hold: '' where it holds them all, null where git could not say. */
const beyond = async (git: Git, repo: string, from: string, to: string): Promise<string | null> => {
  const read = await git(repo, ['rev-list', '--max-count=1', `${from}..${to}`]);
  return read.ok ? read.value.trim() : null;
};

/** Whether the fix has commits of its own past its base, and every one of them is in the head that landed. Unread is no. */
const fixCarried = async (git: Git, repo: string, task: Landed, fix: Seen): Promise<boolean> => {
  const own = await beyond(git, repo, fix.base, fix.own);
  return own !== null && own !== '' && await beyond(git, repo, task.head, fix.own) === '';
};

/** The fix, if it still stands as git read it: finished, answering to the same row, verified at the same commit. */
const markFix = (store: FixStore, fix: Seen): boolean => {
  const read = store.task(fix.id);
  const now = read.ok ? read.value : null;
  if (now?.state !== 'done' || now.reviewOf !== fix.reviewOf || ownOf(store, fix.id) !== fix.own) return false;
  return store.updateTask(fix.id, { state: 'merged', fromStates: ['done'] }).ok;
};

/** The ids of the fixes marked merged with `task`, whose own merge the caller has already saved. Never throws. */
export const taskFixesMerged = async (store: FixStore, git: Git, repo: string, task: Landed): Promise<readonly string[]> => {
  try {
    const rows = task.head === '' ? null : store.tasks();
    if (rows?.ok !== true) return [];
    const fixes = fixesIn(rows.value, task.id).flatMap((row) => seenFix(store, row) ?? []);
    const went: string[] = [];
    for (const fix of fixes) {
      if (await fixCarried(git, repo, task, fix) && markFix(store, fix)) went.push(fix.id);
    }
    return went;
  } catch {
    return [];
  }
};
