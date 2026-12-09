// A goal that stops at its parked tasks (part E item 4), and the one thing that counts as a parked task.
//
// **A park that stopped a task, and nothing else** (R20 pass 6, B5). This used to count every decision that ended
// `parked` — and a floor over one tool call is one of those: the worker is told no and carries on with the rest
// of its work. Two refused `curl`s on two tasks paused a goal whose every task was still running, and the pause
// stopped nothing, because it was recorded in the ceiling's "asked once" set, which tells the next step to carry
// on. The leash is what takes a running task off its work, so the leash's park is what is counted (`leash.ts`
// names it, `park.ts` spells it). The day's ceiling is not counted either: it holds every spawn on the daemon at
// once, and says so first in the digest on its own.
//
// **The pause is a condition, not a latch, and only what caused it lifts it** (R20 pass 7, B4). A goal is paused
// while two of its tasks are parked. A parked task leaving the parked set — the owner resuming it, or it finishing
// before its pause landed — is the only thing that can carry the goal on, and only once fewer than two stay
// parked. Any other task of the goal starting is not a reason: the pause frees the parked tasks' slots, so a task
// that was queued for one starts next, and that start used to carry the goal on and launch its dependents with
// both parked tasks still parked. The goal runner's own "a task started" path is left to the ceiling's park.
//
// **Why a goal waits has one answer, and a restart keeps it** (R20 pass 7). A pause and a ceiling are two reasons,
// and the goal row's summary is where each is written (`park.ts` `pausedByParks` reads it back); nothing in memory
// holds a second copy. Which tasks are parked is rebuilt after a restart from each task's own events, read through
// the same rule the live bus is, so a goal the leash paused comes back paused by its parks — not "parked at its
// ceiling", which is what a reoffer told it until then, and which let any `/resume` carry it on.
//
// **The owner's own pause is a latch, and only the owner lifts it** (S197). `/pause gN` used to be refused — a goal
// is no task — and pausing its running tasks one by one only freed their slots for its own queued tasks, which
// started within minutes. The goal's row says `paused by you` (`park.ts ownerPaused`), apart from a pause by its
// parks, so a park clearing never carries it on; its queued tasks are held where they stand in the slot queue
// (`core/semaphore.ts hold`), so the slots its pause frees go to other work; and `/resume gN` is the one way back.
import { LEASH } from '../core/budgets.js';
import type { EventBus, Stamped } from '../core/events.js';
import { heldLine } from '../core/limits.js';
import { err, ok, type Result } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import { isStartingRow, WITH_GOAL } from '../core/words.js';
import { taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import { says } from './goal-waits.js';
import { TERMINAL } from './landing.js';
import { pausedOutcome } from './legs.js';
import { workNamed } from './review-name.js';
import { answerLine } from './worker-answer.js';
import { goalHeld, goalPaused, isLeashPark, leashPaused, NO_DEADLINE, ownerPaused, pausedByOwner, pausedByParks } from './park.js';
import { rowSaved } from './row-news.js';

/** What a goal waiting on its parks became after a restart: still `paused`, `carried on` because fewer than two of
 *  its tasks are still parked, or `not paused` — it waits for another reason, which is the caller's to say. */
type Restored = 'paused' | 'carried on' | 'not paused';

export type GoalPauses = {
  /** The leash parked this task of this goal. */
  readonly parked: (goalId: string, taskId: string) => void;
  /** This task of this goal is not parked any more — `resumed` by the owner, or `done`, `failed` or `killed` — which
   *  carries a paused goal on once fewer than two of its tasks stay parked. A task that was never parked changes nothing. */
  readonly unparked: (goalId: string, taskId: string, how: Unparked) => void;
  /** Whether this goal is awaiting because of its parked tasks — so nothing but `unparked` may carry it on. */
  readonly holds: (goalId: string) => boolean;
  /** A goal that runs with two of its tasks parked is paused by them: what a goal carried on from its ceiling has
   *  to be asked, since the parks it collected while it waited there did not pause it (R20 pass 7 review). */
  readonly recount: (goalId: string) => void;
  /** After a restart: which of `tasks` the leash still holds — a row its pause landed on, or else read back off the
   *  task's own events — for a goal in any state, so a park from before the restart still counts toward the next one.
   *  The row first: a park further back than the replay window read as no park at all (R20 pass 7, filed). A pause
   *  the daemon stopped under before it landed is on the row too, landed by the restart (`park.ts` `pausedAtRestart`,
   *  p15-park residual d), so the events are read only for a park said without a row behind it. */
  readonly restore: (goalId: string, tasks: readonly Pick<TaskRow, 'id' | 'state' | 'summary'>[]) => Restored;
};

export type GoalPauseOptions = {
  readonly store: Pick<Store, 'updateGoal' | 'events'>;
  readonly bus: EventBus;
  readonly rowOf: (goalId: string) => Pick<GoalRow, 'state' | 'summary'> | null;
  /** The goal runner's "asked once" set: a paused goal is in it, as a goal parked at its ceiling is. */
  readonly asked: Set<string>;
};

/** A pause landing: the runner ends the leg on its own event, and the task waits — it has not ended (row 8). */
export const pauseLanded = (e: Stamped): e is Extract<Stamped, { type: 'task.paused' }> => e.type === 'task.paused';

/** What one event says about whether its task is parked: the leash parks it; a worker starting on it, or it
 *  ending, takes it off; anything else says nothing. The live bus and a restart's read-back both go through this. */
const parkingOf = (e: Stamped): boolean | null => {
  if (e.type === 'supervisor.decided') return isLeashPark(e) ? true : null;
  if (e.type === 'task.started' || e.type === 'task.done') return false;
  return e.type === 'task.failed' ? false : null;
};

/** Whether a task is parked now, from its own events: the newest one that says anything decides. */
const stillParked = (trace: readonly Stamped[]): boolean => [...trace].reverse().map(parkingOf).find((said) => said !== null) ?? false;

/** What the owner has to do to carry a goal on with `parked` of its tasks parked: resume all but one of the two. */
const toCarryOn = (parked: number): string => {
  const more = parked - LEASH.parksBeforePause + 1;
  return `/resume ${more === 1 ? 'one' : String(more)} of them to carry on`;
};

const pausedLine = (parked: number): string => `${goalPaused(parked)} — ${toCarryOn(parked)}`;

/** How a parked task stopped being one. */
export type Unparked = 'resumed' | 'done' | 'failed' | 'killed';

/** What the goal's row says it carried on for — the task's own ending, never "finished" over a task you stopped
 *  (R20 pass 7, filed). */
const carriedOnBy = (how: Unparked, taskId: string): string => {
  if (how === 'resumed') return `resumed by you at task #${taskId}`;
  return how === 'killed' ? `carried on: you stopped parked task #${taskId}` : `carried on: parked task #${taskId} ${how === 'done' ? 'finished' : 'failed'}`;
};

export const createGoalPauses = (o: GoalPauseOptions): GoalPauses => {
  const parkedIn = new Map<string, Set<string>>();
  const tasksOf = (goalId: string): Set<string> => {
    const seen = parkedIn.get(goalId) ?? new Set<string>();
    parkedIn.set(goalId, seen);
    return seen;
  };
  const holds = (goalId: string): boolean => {
    const row = o.rowOf(goalId);
    return row?.state === 'awaiting' && pausedByParks(row.summary);
  };
  const pause = (goalId: string, parked: number): void => {
    const why = goalPaused(parked);
    if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: pausedLine(parked) }))) return;
    o.asked.add(goalId);
    o.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: why, outcome: 'parked', rule: '', lift: 'resume one of its parked tasks', until: NO_DEADLINE, routine: false });
    o.bus.emit({ type: 'goal.dropped', goalId, state: 'awaiting', reason: why });
  };
  const carryOn = (goalId: string, lead: string, parked: number): void => {
    if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed'], summary: `${lead}; ${String(parked)} of its tasks is still parked` }))) return;
    o.asked.delete(goalId);
  };
  const recount = (goalId: string): void => {
    const seen = tasksOf(goalId);
    // A park on a goal already paused raises what it takes to carry it on, so the row says the new number.
    if (holds(goalId)) o.store.updateGoal(goalId, { summary: pausedLine(seen.size) });
    else if (seen.size >= LEASH.parksBeforePause && o.rowOf(goalId)?.state === 'running') pause(goalId, seen.size);
  };
  return {
    parked: (goalId, taskId) => {
      tasksOf(goalId).add(taskId);
      recount(goalId);
    },
    recount,
    unparked: (goalId, taskId, how) => {
      const seen = tasksOf(goalId);
      if (!seen.delete(taskId) || seen.size >= LEASH.parksBeforePause || !holds(goalId)) return;
      carryOn(goalId, carriedOnBy(how, taskId), seen.size);
    },
    holds,
    restore: (goalId, tasks) => {
      const seen = new Set(tasks.filter((row) => {
        if (leashPaused(row)) return true;
        const trace = o.store.events(row.id, LEASH.replayEvents);
        return trace.ok && stillParked(trace.value);
      }).map((row) => row.id));
      parkedIn.set(goalId, seen);
      if (!holds(goalId)) {
        recount(goalId);
        return 'not paused';
      }
      if (seen.size < LEASH.parksBeforePause) {
        carryOn(goalId, 'carried on after a restart', seen.size);
        return 'carried on';
      }
      o.asked.add(goalId);
      o.store.updateGoal(goalId, { summary: pausedLine(seen.size) });
      return 'paused';
    },
  };
};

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
  /** The goal carried on: its parks recounted, then its next step. */
  readonly carryOn: (goalId: string) => void;
};

/** A goal over: nothing of it is left to pause or to stop. */
export const GOAL_OVER: ReadonlySet<string> = new Set(['done', 'failed', 'dropped', 'merged']);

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
  if (GOAL_OVER.has(goal.state)) return err(`${workNamed(goalId, goal.line)} is already ${goal.state}; nothing to pause`);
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
  if (GOAL_OVER.has(g.state)) return err(`${workNamed(goalId, g.line)} is already ${g.state}; nothing to stop`);
  const asks = new Set([answerLine('investigate', goalId), answerLine('review', goalId)]);
  const live = [...o.rowsOf(goalId), ...taskRows(o.store).filter((r) => asks.has(r.brief))].filter((r) => !TERMINAL.has(o.stateOf(r)));
  const stopped = live.map((r) => o.tasks.kill(r.id)).filter((r) => r.ok).length;
  if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'dropped', fromStates: ['planning', 'awaiting', 'running', 'dropped'], summary: `stopped by you: ${String(stopped)} of ${String(live.length)} live tasks asked to stop` }))) return err('could not save stopped state');
  o.bus.emit({ type: 'goal.dropped', goalId, reason: 'stopped by you' });
  return ok(`${workNamed(goalId, g.line)} stopped; ${String(stopped)} task${stopped === 1 ? '' : 's'} asked to stop, their worktrees stay`);
};
