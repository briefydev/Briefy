// A goal while its planner works, or the chat would sit blank for ~50 s and the board say nothing runs. Each planning
// goal is kept off `goal.planning` — since when, the step it is on — until any other news of it: its plan, its
// approval, its end, or the planner's failure (`goal.waiting`). The chat's live line (`live-fact.ts`) and the board's
// row (`board-goals.ts`) read this one fact.
import { goalOutcome, type Stamped } from '../../core/events.js';

export type PlanningGoal = {
  readonly goalId: string;
  readonly line: string;
  /** When this planning began: its first `goal.planning`. */
  readonly since: number;
  /** What the planner is on; '' before it says. */
  readonly step: string;
  /** When it last said anything. */
  readonly at: number;
  /** Its own branch is being checked (`goal.checking`), once its tasks have landed: work of Briefy's own still under way,
   *  drawn live as its planning was (the alive design, 2026-10-23), since then. */
  readonly checking?: true;
};
export type PlanningGoals = Readonly<Record<string, PlanningGoal>>;

type GoalNews = Extract<Stamped, { type: 'goal.planning' | 'goal.checking' | 'goal.planned' | 'goal.approved' | 'goal.dropped' | 'goal.done' | 'goal.merged' | 'goal.waiting' }>;
const GOAL_NEWS: ReadonlySet<string> = new Set(['goal.planning', 'goal.checking', 'goal.planned', 'goal.approved', 'goal.dropped', 'goal.done', 'goal.merged', 'goal.waiting']);
const isGoalNews = (e: Stamped): e is GoalNews => GOAL_NEWS.has(e.type);

/** The step a goal whose branch is checked is on, in the words its chat line says it. */
const CHECKING = 'checking its own branch';

/** A planning goal set, its first moment kept, and a goal whose branch is checked from that moment; any other news of it
 *  ends either. */
export const planningAfter = (goals: PlanningGoals, e: Stamped): PlanningGoals => {
  if (!isGoalNews(e)) return goals;
  if (e.type === 'goal.planning') return { ...goals, [e.goalId]: { goalId: e.goalId, line: e.line, since: goals[e.goalId]?.since ?? e.at, step: e.step, at: e.at } };
  if (e.type === 'goal.checking') return { ...goals, [e.goalId]: { goalId: e.goalId, line: e.line === '' ? goals[e.goalId]?.line ?? '' : e.line, since: e.at, step: CHECKING, at: e.at, checking: true } };
  return goals[e.goalId] === undefined ? goals : Object.fromEntries(Object.entries(goals).filter(([id]) => id !== e.goalId));
};

/** **A goal done and waiting on your merge** (the first-time walk, 2026-11-28: "Needs you 0" while the one thing left to
 *  do was `/merge g1`): from its `goal.done` with nothing failed until any other news of it — its merge, its drop, a
 *  recheck, a task landing on it again. The board's needs-you row reads it (`board-goals.ts`); nothing here runs, so no
 *  clock reads it and it is never counted as work (`live-fact.ts`, `board-inspector.ts` read the planning ones alone).
 *  `line` is its own words where `status` said them; '' off the event, which carries none. */
export type ReadyGoal = { readonly goalId: string; readonly line: string };
export type ReadyGoals = Readonly<Record<string, ReadyGoal>>;

/** The ready goals as `status` names them on attach (`status.ready`), however long ago each was done. */
export const readyOf = (goals: readonly ReadyGoal[]): ReadyGoals => Object.fromEntries(goals.map((g) => [g.goalId, { goalId: g.goalId, line: g.line }]));

/** A goal's news after it was done: anything but its done is the end of its wait on you. */
const ENDS_READY: ReadonlySet<string> = new Set([...GOAL_NEWS, 'goal.resumed', 'goal.landed', 'goal.parts-recorded']);
const doneClean = (e: Extract<Stamped, { type: 'goal.done' }>): boolean => goalOutcome(e) === 'done';

/** The ready goals after `e`, the same object where it changed none of them. */
export const readyAfter = (ready: ReadyGoals, e: Stamped): ReadyGoals => {
  // A merge undone puts the goal back on your merge, as `status.ready` lists a done goal on attach.
  if ((e.type === 'goal.done' && doneClean(e)) || e.type === 'goal.reverted') return { ...ready, [e.goalId]: { goalId: e.goalId, line: ready[e.goalId]?.line ?? '' } };
  const goalId = ENDS_READY.has(e.type) && 'goalId' in e ? e.goalId : undefined;
  if (goalId === undefined || ready[goalId] === undefined) return ready;
  return Object.fromEntries(Object.entries(ready).filter(([id]) => id !== goalId));
};
