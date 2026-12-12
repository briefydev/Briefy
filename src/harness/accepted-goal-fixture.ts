// Tests reach a non-legacy goal through the real approval door, which files its work and keeps its accepted parts.
import type { EventBus } from '../core/events.js';
import type { Plan } from '../core/goal.js';
import { ok } from '../core/result.js';
import { requireGoalParts } from '../memory/goal-parts.js';
import { requireCompletedGoalParts } from '../memory/goal-parts-completion.js';
import { expect, vi } from 'vitest';
import { goalIn, type GoalRow, type Store } from '../memory/store.js';
import { fakeDone, fakeGoalDone, recordLegacyParts } from './completion-fixture.js';
import { filePlanTasks, goalApprovalBasis } from './goal-plan-filing.js';
import type { GoalsOptions } from './goals.js';

export const goalOf = (store: Store, goalId: string): GoalRow => {
  const row = goalIn(store, goalId);
  if (row === undefined) throw new Error(`no goal ${goalId}`);
  return row;
};
type Approving = { readonly store: Store; readonly bus: EventBus; readonly pin?: GoalsOptions['pin'] };
/** A plan of independent implement tasks, one per line. */
const planOf = (lines: readonly string[]): Plan => ({ tasks: lines.map((line) => ({ line, mode: 'implement', depends_on: [] })) });

/** Approve `work` as the goal's accepted plan; returns the filed task ids, its accepted parts. */
export const approveGoal = (o: Approving, goalId: string, work: readonly string[] | Plan): readonly string[] => {
  const plan = 'tasks' in work ? work : planOf(work);
  const saved = o.store.updateGoal(goalId, { plan: JSON.stringify(plan) });
  if (!saved.ok) throw saved.error;
  const expected = goalApprovalBasis(o.store, goalOf(o.store, goalId));
  const filed = filePlanTasks({ store: o.store, bus: o.bus, pin: o.pin ?? (() => ok('pinned')), approval: { expected, accepted: plan, report: '' } }, goalId, plan);
  if (!filed.ok) throw new Error(filed.error);
  return filed.value;
};

/** Finish every accepted part of an approved goal with evidence; a legacy goal throws, as it has none. */
export const finishAcceptedParts = (store: Store, goalId: string): void => {
  for (const entry of requireGoalParts(store, goalOf(store, goalId))) for (const part of entry.value.parts) {
    const done = fakeDone(store, part.task.id);
    if (!done.ok) throw done.error;
  }
};

/** Every accepted part finished with evidence, then the goal settled done with `summary`. */
const partsDone = (store: Store, goalId: string, summary: string): void => {
  finishAcceptedParts(store, goalId);
  const settled = fakeGoalDone(store, goalId, summary);
  if (!settled.ok) throw settled.error;
};

/** An approved goal whose accepted parts all finished with evidence, settled done with `summary`. */
export const approvedGoalDone = (o: Approving, goalId: string, summary: string, work: readonly string[] = ['the accepted work']): readonly string[] => {
  const ids = approveGoal(o, goalId, work);
  partsDone(o.store, goalId, summary);
  return ids;
};

/** The goal's retained parts are not all done with current evidence, nor waived by its owner. */
export const partsUnfinished = (store: Store, goalId: string): void => { expect(() => { requireCompletedGoalParts(store, goalOf(store, goalId)); }).toThrow('has no current completion evidence'); };
/** Every retained part of the goal is done with current evidence, or waived by its owner. */
export const partsFinished = (store: Store, goalId: string): void => { expect(() => { requireCompletedGoalParts(store, goalOf(store, goalId)); }).not.toThrow(); };

/** Positive legacy fixtures explicitly record their existing crew as the goal's parts (`completion-fixture.ts recordLegacyParts`). */
export const recordExistingGoalParts = async (o: Approving, goalId: string): Promise<void> => {
  const row = goalOf(o.store, goalId), crew = o.store.goalTasks(goalId);
  if (!crew.ok) throw crew.error;
  const saved = o.store.writeRowEvent({ kind: 'goal', id: goalId, patch: {} }, { type: 'goal.approved', goalId,
    taskIds: crew.value.map((task) => task.id), repo: row.repo ?? '', at: Date.now() }, o.bus.inject);
  if (!saved.ok) throw saved.error;
  recordLegacyParts(o, goalId);
  await Promise.resolve();
  requireGoalParts(o.store, goalOf(o.store, goalId));
};

/** A goal that carries finished work from before it had parts, settled done with `summary`: its crew recorded as its
 *  parts, each part finished with evidence. */
export const existingGoalDone = async (o: Approving, goalId: string, summary: string): Promise<void> => {
  await recordExistingGoalParts(o, goalId);
  partsDone(o.store, goalId, summary);
};

/** Waits until a goal's runner has started exactly `ids`, in order (`fixture.ts goalRunnerOn`'s `started`). */
export const startedAre = (s: { readonly started: readonly { readonly taskId: string }[] }, ids: readonly string[]): Promise<void> =>
  vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(ids); }, { timeout: 15_000 });
