// A goal's pauses: the owner's own, and `/kill gN`. The pause a goal's parked tasks took went with the leash
// (2026-12-13): no park of a task holds its goal now.
//
// **The owner's own pause is a latch, and only the owner lifts it** (S197). `/pause gN` used to be refused — a goal
// is no task — and pausing its running tasks one by one only freed their slots for its own queued tasks, which
// started within minutes. The goal's row says `paused by you` (`park.ts ownerPaused`); its queued tasks are held
// where they stand in the slot queue (`core/semaphore.ts hold`), so the slots its pause frees go to other work; and
// `/resume gN` is the one way back.
import type { EventBus, Stamped } from '../core/events.js';
import { heldLine } from '../core/limits.js';
import { err, ok, type Result } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import { isStartingRow, WITH_GOAL } from '../core/words.js';
import { WORK_OVER, taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import { says } from './goal-waits.js';
import { TERMINAL } from './landing.js';
import { pausedOutcome } from './legs.js';
import { workNamed } from './review-name.js';
import { answerLine } from './worker-answer.js';
import { goalHeld, ownerPaused, pausedByOwner } from './park.js';
import { rowSaved } from './row-news.js';

/** A pause landing: the runner ends the leg on its own event, and the task waits — it has not ended (row 8). */
export const pauseLanded = (e: Stamped): e is Extract<Stamped, { type: 'task.paused' }> => e.type === 'task.paused';

export type OwnerPause = {
  /** `/pause gN`: the goal waits, its queued tasks are held where they stand and its running ones pause at their next
   *  checkpoint. Refused for a goal that is over or already paused by you. `line`: what its row
   *  says, where the pause is taken for you (`park.ts tokenPaused`); yours by default. */
  readonly pause: (goalId: string, line?: string) => Result<string, string>;
  /** `/resume gN`: the goal carries on, its held tasks wait for a slot again and the ones its pause stopped resume —
   *  never one you paused yourself. Refused for a goal you did not pause. */
  readonly unpause: (goalId: string) => Result<string, string>;
  /** A pause of this task has landed: one the goal's pause asked for, landing after you resumed the goal, resumes. */
  readonly landed: (goalId: string, taskId: string) => boolean;
  /** This task started under a goal you paused — its slot was granted before the pause — so it pauses too. */
  readonly onStart: (goalId: string, taskId: string) => boolean;
};

export type OwnerPauseOptions = {
  readonly store: Pick<Store, 'updateGoal' | 'updateTask'>;
  readonly bus: EventBus;
  readonly rowOf: (goalId: string) => Pick<GoalRow, 'state' | 'summary' | 'line'> | null;
  readonly rowsOf: (goalId: string) => readonly TaskRow[];
  /** The goal runner's "asked once" set: a goal you paused leaves it, so no start of its tasks reads as a resume. */
  readonly asked: Set<string>;
  readonly tasks: Pick<TaskControls, 'pause' | 'resume' | 'hold'>;
  /** The goal carried on: its next step. */
  readonly carryOn: (goalId: string) => void;
};

/** A goal over: nothing of it is left to pause or to stop. */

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

const pausable = (goal: Pick<GoalRow, 'state' | 'summary' | 'line'>, goalId: string): Result<null, string> => {
  if (WORK_OVER.has(goal.state)) return err(`${workNamed(goalId, goal.line)} is already ${goal.state}; nothing to pause`);
  if (pausedByOwner(goal)) return err(`${workNamed(goalId, goal.line)} is already paused — /resume ${goalId} to carry it on`);
  return ok(null);
};

export const createOwnerPause = (o: OwnerPauseOptions): OwnerPause => {
  const paused = (goalId: string): boolean => {
    const goal = o.rowOf(goalId);
    return goal !== null && pausedByOwner(goal);
  };
  const stoppedByGoal = (row: TaskRow, goalId: string): boolean => row.state === 'paused' && row.summary === pausedOutcome(withGoal(goalId));
  return {
    pause: (goalId, line = ownerPaused(goalId)) => {
      const rows = o.rowsOf(goalId);
      const goal = o.rowOf(goalId);
      if (goal === null) return err(`no goal ${goalId}`);
      const can = pausable(goal, goalId);
      if (!can.ok) return can;
      // A goal parked at its ceiling is asked it again after your resume; one running past an approved ceiling is not.
      if (goal.state === 'awaiting') o.asked.delete(goalId);
      if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: line }))) return err('could not save work state');
      o.bus.emit({ type: 'goal.waiting', goalId, taskId: '', reason: line, words: goal.line });
      const queued = rows.filter((r) => r.state === 'queued');
      // One still on its way to the slot queue is held at the take (`gate.ts goalHold`); its row says so from now.
      // One whose slot is granted says `starting`: the take holds it, or `onStart` pauses it — never a held line over it.
      for (const row of queued) if (!o.tasks.hold(row.id, goalHeld(goalId)) && !isStartingRow(row.lastAction)) says(o, row, heldLine(goalHeld(goalId)), waitFor.held(goalId));
      const live = rows.filter((r) => r.state !== 'queued' && r.state !== 'paused' && !TERMINAL.has(r.state));
      const asked = live.filter((r) => o.tasks.pause(r.id, withGoal(goalId)).ok).length;
      return ok(`${workNamed(goalId, goal.line)} paused: ${String(asked)} running pause at their next checkpoint, ${String(queued.length)} queued held — /resume ${goalId} to carry on`);
    },
    unpause: (goalId) => {
      const goal = o.rowOf(goalId);
      if (goal === null) return err(`no goal ${goalId}`);
      if (!paused(goalId)) return err(`${workNamed(goalId, goal.line)} is not paused by you — /resume a task of it to carry that task on`);
      if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed'], summary: 'resumed by you' }))) return err('could not save work state');
      o.bus.emit({ type: 'goal.resumed', goalId });
      const rows = o.rowsOf(goalId);
      for (const row of rows) if (row.state === 'queued') o.tasks.hold(row.id, '');
      const stopped = rows.filter((r) => stoppedByGoal(r, goalId));
      for (const row of stopped) void o.tasks.resume(row.id, undefined, 'briefy');
      o.carryOn(goalId);
      return ok(`${workNamed(goalId, goal.line)} carries on: ${String(stopped.length)} paused with it resume, its queued tasks wait for a slot again`);
    },
    landed: (goalId, taskId) => {
      if (paused(goalId)) return false;
      const row = o.rowsOf(goalId).find((r) => r.id === taskId);
      if (row === undefined || !stoppedByGoal(row, goalId)) return false;
      void o.tasks.resume(taskId, undefined, 'briefy');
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
 *  it, named for it (`worker-answer.ts answerLine`), which is not one of its tasks (5a's list, 2026-10-27: it was left
 *  running). Out of `goals.ts`, which sat at its line cap. */
export const killGoal = (o: Pick<OwnerPauseOptions, 'bus' | 'rowOf' | 'rowsOf'> & { readonly store: Pick<Store, 'updateGoal' | 'tasks'>; readonly tasks: { readonly kill: (taskId: string) => Result<string, string> }; readonly stateOf: (row: TaskRow) => string }, goalId: string): Result<string, string> => {
  const g = o.rowOf(goalId);
  if (g === null) return err(`no goal ${goalId}`);
  if (WORK_OVER.has(g.state)) return err(`${workNamed(goalId, g.line)} is already ${g.state}; nothing to stop`);
  const asks = new Set([answerLine('investigate', goalId), answerLine('review', goalId)]);
  const live = [...o.rowsOf(goalId), ...taskRows(o.store).filter((r) => asks.has(r.brief))].filter((r) => !TERMINAL.has(o.stateOf(r)));
  const stopped = live.map((r) => o.tasks.kill(r.id)).filter((r) => r.ok).length;
  if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'dropped', fromStates: ['planning', 'awaiting', 'running', 'dropped'], summary: `stopped by you: ${String(stopped)} of ${String(live.length)} live tasks asked to stop` }))) return err('could not save stopped state');
  o.bus.emit({ type: 'goal.dropped', goalId, reason: 'stopped by you' });
  return ok(`${workNamed(goalId, g.line)} stopped; ${String(stopped)} task${stopped === 1 ? '' : 's'} asked to stop, their worktrees stay`);
};
