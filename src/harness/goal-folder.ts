// **A goal's folder gone from the disk is no verdict on its work** (the owner's store, 2026-11-24). Every git call in
// the missing folder failed, "is it landed" read each failure as "no" (`integrate.ts isLanded`), the landing said
// conflict and counted the work as tried (`landing.ts`), and the task behind it was blocked as behind work that "never
// reached the goal branch". The work was on its branch all along: the folder is only where Briefy merges.
//
// So the folder is cut again where the goal needs it, on the goal's own branch — the way a task whose checkout is gone
// gets a new one of its own branch (`workers/pool.ts cold`, `worktree.ts checkoutAt`): the branch is taken up where it
// stands, never made, moved or renamed, and the goal keeps the base it was filed with. A goal that goes nowhere by
// itself and has nothing to land gets none. Where the branch is gone too, or git will not hand it over — it is checked
// out in another folder — this throws, and the goal is held for the owner in `goals.ts advance`'s own words. Nothing is
// blocked, failed or removed for a folder.
import { access } from 'node:fs/promises';
import { tryCatch } from '../core/result.js';
import { gitSaid } from '../core/sentences.js';
import { createWorktree, folderOf, gitIn, type Worktree } from '../workers/worktree.js';
import type { GoalRow } from '../memory/store.js';
import type { GoalsOptions } from './goals.js';

type Options = Pick<GoalsOptions, 'store' | 'rules'> & {
  /** Asked where the folder is wanted only to land in: whether a finished branch is still to be landed, read at `at` —
   *  another checkout of the same repo, whose refs say the same. Null where the goal's work goes on and needs its folder. */
  readonly due: ((at: Worktree) => Promise<boolean>) | null;
};

/** Whether a folder is off the disk, asked off the daemon's loop (`daemon-loop.test.ts`): gone only where the disk says
 *  there is none. Any other refusal is an answer nobody has — never read as there, and never grounds to cut one — so it
 *  throws, and the goal is held as below. */
const goneFrom = async (path: string): Promise<boolean> => {
  const seen = await tryCatch(() => access(path));
  if (seen.ok) return false;
  if ('code' in seen.error && seen.error.code === 'ENOENT') return true;
  throw new Error(`the folder ${path} could not be looked at: ${seen.error.message}`);
};

/** Why the goal cannot go on, as its hold says it after `planned work could not continue: `. */
const stuck = (goal: Worktree, why: string): Error => new Error(`its folder ${goal.path} is gone, and ${why}`);

const cutAgain = async (o: Options, goalId: string, goal: Worktree): Promise<Worktree> => {
  // The cut clears the folder it cuts into (`worktree.ts clearedFor`): never one that is there and is not this goal's.
  const at = folderOf(goal.repo, goal.branch, undefined);
  if (!(await goneFrom(at))) throw stuck(goal, `${at}, where it would be cut again, is already there`);
  // Asked first, every time: a cut of a name git does not have makes that branch, at HEAD (`worktree.ts checkoutAt`).
  const tip = await gitIn(goal.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${goal.branch}^{commit}`]);
  if (!tip.ok) throw stuck(goal, `its branch ${goal.branch} was not found in ${goal.repo}`);
  const cut = await createWorktree(goal.repo, goal.branch, o.rules(goalId));
  if (!cut.ok) throw stuck(goal, `git would not cut it again on ${goal.branch}: ${gitSaid(cut.error.message)}`);
  if (cut.value.path === goal.path) return goal;
  // Only where the folder is now: the base a cut reads for a branch taken up is its fork from HEAD today, not the goal's.
  // Unsaved, the goal is held as well: its next step would look for the old folder, and find this one in its way.
  const saved = o.store.updateGoal(goalId, { worktree: cut.value.path });
  if (!saved.ok) throw stuck(goal, `it was cut again at ${cut.value.path}, which could not be saved: ${saved.error.message}`);
  return { ...goal, path: cut.value.path };
};

/** The goal's checkout with its folder on disk: as it is stored where that is there, cut again where it is gone — or
 *  null where it is gone, `due` was asked and nothing is due, so nothing is cut. A goal with no checkout, or of no repo,
 *  is answered as it is stored. Throws where the folder cannot be cut again, or the disk will not say whether it is there. */
export const goalFolder = async (o: Options, goalId: string, goal: Worktree | null): Promise<Worktree | null> => {
  if (goal === null || goal.repo === '' || !(await goneFrom(goal.path))) return goal;
  if (o.due !== null && !(await o.due({ ...goal, path: goal.repo }))) return null;
  return cutAgain(o, goalId, goal);
};

/** A goal's checkout in `repo`, as its row keeps it; null where it has none — a goal outside a git repo (tests, evals). */
export const goalCheckout = (row: GoalRow | null, repo: string): Worktree | null => {
  const path = row?.worktree ?? ''; const branch = row?.branch ?? '';
  return path === '' || branch === '' ? null : { path, branch, repo, base: row?.base ?? '' };
};
