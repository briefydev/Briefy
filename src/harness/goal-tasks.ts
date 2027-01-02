// **A goal that merged took its tasks with it**. A goal's tasks land on its branch and the goal merges: were only the
// goal marked, its tasks would read `done` for good, and a count of merged tasks would miss every one that went out
// inside a goal. Git says which went: a task whose branch is in the goal branch went with it. One that never landed — a
// conflict nobody resolved — stays `done`. An enclosing landing commits its own rows and event with these tasks, after
// all git reads settle. Carried tasks have no task.merged event: only the whole goal landed, so no child gets an undo
// or a learned rule.
import { attempt, ok, orThrow, type Git, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { EventBus, Stamped } from '../core/events.js';
import { latestCompletion } from '../memory/task-completion.js';
import { fixesIn } from './fix-line.js';
import { board, moveTask } from './task-row.js';
import { reversalMoves } from '../memory/reversal.js';

type Reconciliation = { readonly finish?: (carried: readonly string[]) => Result<void, Error> };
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
  return board({ store }, row.id, { state: 'merged', fromStates: ['done'] });
};

export const goalTasksMerged = async (store: TaskStore, git: Git, repo: string, goal: Goal): Promise<readonly string[]> => {
  const rows = orThrow(store.tasks());
  const went: TaskRow[] = [];
  for (const row of rows) {
    if (eligible(row, goal) && await carriedIn(git, repo, goal, row)) went.push(row);
  }
  const saved = store.transaction(() => {
    for (const row of went) {
      const kept = markCarried(store, row, goal);
      if (!kept.ok) return kept;
    }
    return goal.finish?.(went.map((row) => row.id)) ?? ok(undefined);
  });
  if (!saved.ok) throw saved.error;
  return went.map((row) => row.id);
};

// **And a task whose PR merged took its fixes with it.** A fix has a row and a branch of its own, but its commits go out
// with the task it fixed (`carry.ts`), so that task's merge marks it.
//
// **Two exact commits, never a branch's name**: a fix carried into the branch after the head that merged would read as
// landed by name. The proof is the commit the fix's own completion verified (`latestCompletion`), found in the head its
// task's PR was merged at, and past the fix's base, since a fix that committed nothing has nothing to land. **Only a PR's
// merge is read**: a local squash, a goal PR's repairs and a repair copied onto a PR as a new commit leave the fix `done`.
// Those are misses, never wrong marks, and the board keeps such a row out of needs you (`ui/screens/board-waits.ts`).
//
// **After the task's own merge is saved, and never in its way**: a fix that changed while git was being read is left as it
// stands, and a git or store failure here leaves the fixes unmarked. Like a goal's carried tasks, a fix gets no
// `task.merged` event of its own.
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
const markFix = ({ store, bus }: Parameters<typeof taskFixesMerged>[0], fix: Seen, task: Landed): boolean => {
  const read = store.task(fix.id);
  const now = read.ok ? read.value : null;
  if (now?.state !== 'done' || now.reviewOf !== fix.reviewOf || ownOf(store, fix.id) !== fix.own) return false;
  return board({ store, bus, said: `#${fix.id} landed with #${task.id}, but its row could not be saved, so the board still reads it done` }, fix.id, { state: 'merged', fromStates: ['done'] }).ok;
};

/** The ids of the fixes marked merged with `task`, whose own merge the caller has already saved. Never throws. */
export const taskFixesMerged = async (o: { readonly store: FixStore; readonly bus: Pick<EventBus, 'emit'> }, git: Git, repo: string, task: Landed): Promise<readonly string[]> => {
  try {
    const rows = task.head === '' ? null : o.store.tasks();
    if (rows?.ok !== true) return [];
    const fixes = fixesIn(rows.value, task.id).flatMap((row) => seenFix(o.store, row) ?? []);
    const went: string[] = [];
    for (const fix of fixes) {
      if (await fixCarried(git, repo, task, fix) && markFix(o, fix, task)) went.push(fix.id);
    }
    return went;
  } catch {
    return [];
  }
};

/** A merge undone, saved: each task back to `done` on its own receipt, then the goal, or none of it. The ids of the tasks
 *  that went back with a goal. */
export const restoreReversal = (store: Store, publish: (e: Stamped) => void, row: { readonly kind: 'task' | 'goal'; readonly id: string }, repo: string): Result<readonly string[], Error> => store.transaction(() => attempt(() => {
  const { parts, goal } = reversalMoves(store, row, repo);
  for (const p of parts) orThrow(moveTask({ store, bus: { inject: publish } }, { id: p.row.id, expectedState: 'merged', publish }, { state: 'done', fromStates: ['merged'], landed: '', ...p.patch }, p.event));
  if (goal !== null) orThrow(store.writeRowEvent({ kind: 'goal', id: row.id, expectedState: 'merged', patch: { state: 'done', fromStates: ['merged'], landed: '', gated: '' } }, goal, publish));
  return goal?.tasks ?? [];
}));
