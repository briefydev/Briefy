// A goal's pauses: the user's own, and `/kill gN`. No park of a task holds its goal.
//
// **The user's own pause is a latch, and only the user lifts it**. Pausing its running tasks one by one would only free
// their slots for its own queued tasks, which start within minutes. The goal's row says `paused by you` (`park.ts
// ownerPaused`); its queued tasks are held where they stand in the slot queue (`core/semaphore.ts hold`), so the slots
// its pause frees go to other work; and `/resume gN` is the one way back.
import type { EventBus, Stamped } from '../core/events.js';
import { heldLine } from '../core/limits.js';
import { err, ok, type Result } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import { isStartingRow, WITH_GOAL } from '../core/words.js';
import { WORK_OVER, taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import type { OwnerResume, TaskControls } from '../tools/types.js'; import { heldByUser, heldSaid, type HeldBy } from '../memory/held.js';
import { goalShut, says } from './goal-waits.js';
import { TERMINAL } from './landing.js';
import { pausedOutcome } from './legs.js';
import { workNamed } from './review-name.js';
import { answerJob } from './worker-answer.js';
import { goalHeld, ownerPaused, pausedGoal } from './park.js';
import { rowSaved } from './task-row.js';

/** A pause landing: the runner ends the leg on its own event, and the task waits — it has not ended (row 8). */
export const pauseLanded = (e: Stamped): e is Extract<Stamped, { type: 'task.paused' }> => e.type === 'task.paused';

export type OwnerPause = {
  /** `/pause gN`: the goal waits, its queued tasks are held where they stand and its running ones pause at their next
   *  checkpoint. Refused for a goal that is over or already paused by you. `by`: whose pause it is, yours by default. */
  readonly pause: (goalId: string, by?: HeldBy) => Result<string, string>;
  /** `/resume gN`: the goal carries on, its held tasks wait for a slot again and the ones its pause stopped resume —
   *  never one you hold yourself; the reply names each unfinished one you hold, whatever its row says. Refused for a goal nobody paused, and for one you paused unless `owner` says the resume is yours. */
  readonly unpause: (goalId: string, owner?: OwnerResume) => Result<string, string>;
  /** A pause of this task has landed: one the goal's pause asked for, landing after you resumed the goal, resumes. */
  readonly landed: (goalId: string, taskId: string) => boolean;
  /** This task started under a goal you paused — its slot was granted before the pause — so it pauses too. */
  readonly onStart: (goalId: string, taskId: string) => boolean;
};

export type OwnerPauseOptions = {
  readonly store: Pick<Store, 'updateGoal' | 'updateTask' | 'task' | 'goal'>;
  readonly bus: EventBus;
  readonly rowOf: (goalId: string) => Pick<GoalRow, 'state' | 'summary' | 'line' | 'heldBy'> | null;
  readonly rowsOf: (goalId: string) => readonly TaskRow[];
  /** The goal runner's "asked once" set: a goal you paused leaves it, so no start of its tasks reads as a resume. */
  readonly asked: Set<string>;
  readonly tasks: Pick<TaskControls, 'pause' | 'resume' | 'resumeNow' | 'hold'>;
  /** The goal carried on: its next step. */
  readonly carryOn: (goalId: string) => void;
};

/** A goal over: nothing of it is left to pause or to stop. */

/** The tasks a goal's resume found stopped by its pause: asked, resumed, the refusals, and those the user holds. */
type Stopped = { readonly asked: number; readonly going: number; readonly refused: readonly string[]; readonly kept: readonly string[] };
/** How the goal goes on, by what its resume really resumed: none resumed never reads as carrying on. */
const carriesOn = (s: Stopped): string =>
  s.asked > 0 && s.going === 0 ? `is running again, but none of the ${String(s.asked)} paused with it resumed;`
    : `carries on: ${s.going === s.asked ? String(s.going) : `${String(s.going)} of ${String(s.asked)}`} paused with it resume,`;

/** What a task its goal's pause stopped says it was paused with. */
const withGoal = (goalId: string): string => `${WITH_GOAL} ${goalId}`;

/** Resuming a planner-only goal waits for its outstanding answer instead of buying another planning turn. */
export const pendingPlans = (): {
  readonly has: (goalId: string) => boolean;
  readonly run: (goalId: string, plan: () => Promise<void>) => Promise<void>;
  readonly track: (work: Promise<void>) => Promise<void>;
  readonly busy: () => boolean;
  readonly whenIdle: () => Promise<void>;
} => {
  const pending = new Set<string>();
  const work = new Set<Promise<void>>();
  const track = async (promise: Promise<void>): Promise<void> => {
    work.add(promise);
    try { await promise; } finally { work.delete(promise); }
  };
  return {
    has: (id) => pending.has(id),
    track,
    busy: () => work.size > 0,
    whenIdle: async () => { while (work.size > 0) await Promise.all([...work]); },
    run: (id, plan) => track((async () => {
      if (pending.has(id)) return;
      pending.add(id);
      try { await plan(); } finally { pending.delete(id); }
    })()),
  };
};

const pausable = (goal: Pick<GoalRow, 'state' | 'heldBy' | 'line'>, goalId: string, by: HeldBy): Result<null, string> => {
  if (WORK_OVER.has(goal.state)) return err(`${workNamed(goalId, goal.line)} is already ${goal.state}; nothing to pause`);
  if (pausedGoal(goal) && (goal.heldBy === 'user' || by !== 'user')) return err(`${workNamed(goalId, goal.line)} is already paused — /resume ${goalId} to carry it on`);
  return ok(null);
};

export const createOwnerPause = (o: OwnerPauseOptions): OwnerPause => {
  const paused = (goalId: string): boolean => { const goal = o.rowOf(goalId); return goal !== null && pausedGoal(goal); };
  const stoppedByGoal = (row: TaskRow, goalId: string): boolean => row.state === 'paused' && row.summary === pausedOutcome(withGoal(goalId));
  /** The tasks the goal's pause stopped, resumed now: how many it asked, which resumed, and each refusal in its words. */
  const resumeStopped = (goalId: string, rows: readonly TaskRow[]): Stopped => { const read = rows.filter((r) => !TERMINAL.has(r.state)).map((r) => ({ row: r, held: heldByUser(o.store, r.id) })), asked = read.filter((r) => r.held === null && stoppedByGoal(r.row, goalId)).map((r) => o.tasks.resumeNow(r.row.id, undefined, 'briefy'));
    return { asked: asked.length, going: asked.filter((r) => r.ok).length, refused: asked.flatMap((r) => (r.ok ? [] : [r.error])), kept: read.flatMap((r) => (r.held === null ? [] : [heldSaid(r.held, r.row.id)])) }; };
  return {
    pause: (goalId, by = 'user') => {
      const line = ownerPaused(goalId, by);
      const rows = o.rowsOf(goalId);
      const goal = o.rowOf(goalId);
      if (goal === null) return err(`no goal ${goalId}`);
      const can = pausable(goal, goalId, by);
      if (!can.ok) return can;
      // A goal parked at its ceiling is asked it again after your resume; one running past an approved ceiling is not.
      if (goal.state === 'awaiting') o.asked.delete(goalId);
      if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: line, heldBy: by }))) return err('could not save work state');
      o.bus.emit({ type: 'goal.waiting', goalId, taskId: '', reason: line, words: goal.line });
      const queued = rows.filter((r) => r.state === 'queued');
      // One still on its way to the slot queue is held at the take (`gate.ts goalHold`); its row says so from now.
      // One whose slot is granted says `starting`: the take holds it, or `onStart` pauses it — never a held line over it.
      for (const row of queued) if (!o.tasks.hold(row.id, goalHeld(goalId)) && !isStartingRow(row.lastAction)) says(o, row, heldLine(goalHeld(goalId)), waitFor.held(goalId));
      const live = rows.filter((r) => r.state !== 'queued' && r.state !== 'paused' && !TERMINAL.has(r.state));
      const asked = live.filter((r) => o.tasks.pause(r.id, withGoal(goalId)).ok).length;
      return ok(`${workNamed(goalId, goal.line)} paused: ${String(asked)} running pause at their next checkpoint, ${String(queued.length)} queued held — /resume ${goalId} to carry on`);
    },
    unpause: (goalId, owner) => {
      const goal = o.rowOf(goalId);
      if (goal === null) return err(`no goal ${goalId}`);
      if (goalShut({ id: goalId, state: goal.state }) !== null) return err(`${workNamed(goalId, goal.line)} was dropped, and nothing resumes it or any task of it — send what is left of it again as a new line`);
      if (!paused(goalId)) return err(`${workNamed(goalId, goal.line)} is not paused by you — /resume a task of it to carry that task on`);
      if (goal.heldBy === 'user' && owner === undefined) return err(heldSaid({ what: 'paused' }, goalId));
      if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed'], summary: owner === undefined ? 'resumed by Briefy' : 'resumed by you', heldBy: '' }))) return err('could not save work state');
      o.bus.emit({ type: 'goal.resumed', goalId });
      const rows = o.rowsOf(goalId);
      for (const row of rows) if (row.state === 'queued') o.tasks.hold(row.id, '');
      const stopped = resumeStopped(goalId, rows);
      o.carryOn(goalId);
      return ok(`${workNamed(goalId, goal.line)} ${carriesOn(stopped)} its queued tasks wait for a slot again${[...stopped.refused, ...stopped.kept].map((said) => ` · ${said}`).join('')}`);
    },
    landed: (goalId, taskId) => {
      if (paused(goalId)) return false;
      const row = o.rowsOf(goalId).find((r) => r.id === taskId);
      if (row === undefined || !stoppedByGoal(row, goalId)) return false;
      // Nobody reads this answer: a refusal goes on the task's row, the row a paused goal task is read from.
      const resumed = o.tasks.resumeNow(taskId, undefined, 'briefy');
      if (!resumed.ok) rowSaved(o.bus, taskId, err(new Error(resumed.error)), `not resumed with ${goalId}`);
      return true;
    },
    // Paused by you is the answer whether or not the task's own pause was taken: never "resumed by you at task #N".
    onStart: (goalId, taskId) => {
      if (!paused(goalId)) return false;
      o.tasks.pause(taskId, withGoal(goalId));
      return true;
    },
  };
};

/** **`/kill gN`**: the goal dropped, and every live task of it asked to stop — and the worker it asked to plan or judge
 *  it (`worker-answer.ts answerJob`), which is not one of its tasks (5a's list, 2026-10-27: it was left
 *  running). Out of `goals.ts`, which sat at its line cap. */
export const killGoal = (o: Pick<OwnerPauseOptions, 'bus' | 'rowOf' | 'rowsOf'> & { readonly store: Pick<Store, 'updateGoal' | 'tasks'>; readonly tasks: { readonly kill: (taskId: string) => Result<string, string> }; readonly stateOf: (row: TaskRow) => string }, goalId: string): Result<string, string> => {
  const g = o.rowOf(goalId);
  if (g === null) return err(`no goal ${goalId}`);
  if (WORK_OVER.has(g.state)) return err(`${workNamed(goalId, g.line)} is already ${g.state}; nothing to stop`);
  const live = [...o.rowsOf(goalId), ...taskRows(o.store).filter((r) => r.goalId === goalId && answerJob(r))].filter((r) => !TERMINAL.has(o.stateOf(r)));
  const stopped = live.map((r) => o.tasks.kill(r.id)).filter((r) => r.ok).length;
  if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'dropped', fromStates: ['planning', 'awaiting', 'running', 'dropped'], summary: `stopped by you: ${String(stopped)} of ${String(live.length)} live tasks asked to stop` }))) return err('could not save stopped state');
  o.bus.emit({ type: 'goal.dropped', goalId, reason: 'stopped by you' });
  return ok(`${workNamed(goalId, g.line)} stopped; ${String(stopped)} task${stopped === 1 ? '' : 's'} asked to stop, their worktrees stay`);
};
