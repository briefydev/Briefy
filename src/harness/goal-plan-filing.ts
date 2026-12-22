// A plan's rows, accepted parts and notices commit before a listener can dispatch any of its work.
import { attempt, err, ok, type Result } from '../core/result.js';
import { hashOf } from '../core/prefix.js';
import { briefOf, plannedFiles, type Plan, type Planned } from '../core/goal.js';
import type { PendingEvent, Stamped } from '../core/events.js';
import { acceptedGoalParts, goalPartEvents, partsOrRows, saveGoalParts } from '../memory/goal-parts.js';
import { taskIn, type Store, type TaskRow, type GoalRow } from '../memory/store.js';
import { goalParent } from '../memory/goal-requirements.js';
import type { GoalsOptions } from './goals.js';
import { bindFiledParent, planRequest } from './accounting-parent.js';
import { shutFor } from './goal-waits.js';
import { pausedByOwner } from './park.js';
import { INVESTIGATION } from './spec.js';
import { carriesOn } from './goal-block.js';
import { moveTask } from './task-row.js';

type Approval = { readonly expected: string; readonly accepted: Plan };
export type PlanFiling = Pick<GoalsOptions, 'store' | 'bus' | 'pin'> & { readonly starting?: Pick<TaskRow, 'base'>; readonly approval?: Approval; readonly continuedFrom?: string; readonly expected?: string; readonly expectedSource?: string };
/** A task's ending, as its continuation was planned from it. Never what its own clean-up writes once it has ended — the
 *  checkout given back (`reclaim.ts givenBack`), the run's claim let go (`task-owner.ts`), and the time of either: read as
 *  a change, they threw away a plan a planner was paid for (2026-11-24). A new run takes a new claim (`ownerRevision`). */
export const taskContinuationBasis = (row: TaskRow): string => hashOf(JSON.stringify([
  row.id, row.at, row.state, row.ownerRevision, row.stopRevision, row.stopReason,
  row.summary, row.report, row.brief, row.taskHash, row.branch, row.dismissedAt,
]));
const ownerRevision = (store: Store, row: GoalRow): number => {
  // A resume is no change to what the card showed: the pause it lifts already moved the basis (`plan-card.ts retryInitialPlan`).
  const events = goalPartEvents(store, row, ['goal.owner', 'goal.waiting', 'goal.dropped']);
  return events.at(-1)?.seq ?? 0;
};
export const goalApprovalBasis = (store: Store, row: GoalRow): string => hashOf(JSON.stringify([
  row.id, row.at, row.repo, row.line, row.owner, row.plan, row.report, row.state, ownerRevision(store, row),
  goalParent(store, row), acceptedGoalParts(store, row).map((entry) => entry.key),
]));
const briefFor = (t: Planned, handed: string): string => {
  const brief = briefOf(t), scoped = t.mode === 'investigate' ? `${brief}\nConstraint: ${INVESTIGATION}` : brief;
  return handed === '' ? scoped : `${scoped}\n\n${handed}`;
};
const pin = (o: PlanFiling, id: string, task: Planned): void => {
  if (typeof task.adapter !== 'string' || task.adapter === '') return;
  const pinned = o.pin(id, task.adapter);
  if (!pinned.ok) o.bus.emit({ type: 'task.alert', taskId: id, kind: 'model-mismatch', detail: `the plan asked for ${task.adapter}: ${pinned.error} — the router picks instead` });
};
const initialApprovalKnown = (store: Store, row: GoalRow): void => {
  if (acceptedGoalParts(store, row).length > 0) return;
  const crew = store.goalTasks(row.id), events = goalPartEvents(store, row, ['goal.approved']);
  if (!crew.ok) throw crew.error;
  if (crew.value.some((task) => task.operation !== 'answer' && task.reviewOf === null) || events.some((event) => event.at >= row.at)) throw new Error('accepted plan history is unknown for this legacy goal; no later plan can reconstruct its original accepted parts');
};
const approvalCurrent = (o: PlanFiling, row: GoalRow): void => {
  const expected = o.approval?.expected ?? o.expected;
  if (expected !== undefined && goalApprovalBasis(o.store, row) !== expected) throw new Error('the goal changed while its plan approval was in flight');
  if (o.approval !== undefined) initialApprovalKnown(o.store, row);
};
/** The goal as it stands now, refused where it is gone, shut or paused by its owner. */
export const liveGoal = (store: Store, goalId: string, what: string, o: { readonly paused?: 'held' } = {}): GoalRow => {
  const read = store.goal(goalId);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error(`${what} is unavailable`);
  const shut = shutFor(store, goalId);
  if (shut !== null || (o.paused === undefined && pausedByOwner(read.value))) throw new Error(shut ?? `${what} is paused by its owner`);
  return read.value;
};
const currentGoal = (o: PlanFiling, goalId: string): GoalRow => {
  const row = liveGoal(o.store, goalId, 'the plan goal');
  approvalCurrent(o, row);
  return row;
};
const inserted = (o: PlanFiling, goalId: string | null, plan: Plan, handed: string): readonly string[] => {
  // A lone task's rest names the task it carries on (`goal-block.ts carriesOn`) and spends that task's request.
  const carried = carriesOn({ brief: handed }), parent = planRequest(o.store, goalId, carried);
  if (!parent.ok) throw new Error(parent.error.message);
  return plan.tasks.map((task) => {
    const made = o.store.addTaskFrom({ kind: 'goal', ref: goalId ?? carried ?? '' }, briefFor(task, handed), task.mode);
    if (!made.ok) throw made.error;
    const bound = bindFiledParent(o.store, { kind: 'task', id: made.value }, parent.value);
    if (!bound.ok) throw bound.error;
    return made.value;
  });
};
const origin = (o: PlanFiling) => o.approval === undefined
  ? { basis: `continuation:${o.continuedFrom ?? ''}`, source: 'continuation' as const }
  : { basis: o.approval.expected, source: 'approval' as const };
const acceptedText = (task: Planned): string => [task.line, ...(task.carries ?? []), ...(task.rules ?? [])].join('\n\n');
/** The parts kept for a plan; none for the rest of a goal judged from its rows (`partsOrRows`): its tasks are its record. */
const retained = (o: PlanFiling, row: GoalRow, plan: Plan, ids: readonly string[]): string | null => {
  const read = o.approval === undefined ? partsOrRows(o.store, row) : { parts: acceptedGoalParts(o.store, row), unread: '' };
  if (read.unread !== '') return null;
  const prior = read.parts;
  const parent = goalParent(o.store, row);
  if (parent === null) throw new Error('the accepted plan has no original request parent');
  const text = o.approval?.accepted ?? plan;
  if (text.tasks.length !== ids.length) throw new Error('the accepted plan and filed parts differ');
  return saveGoalParts(o.store, { kind: 'goal-parts', goal: { id: row.id, at: row.at, repo: row.repo ?? '' }, parent, owner: row.owner,
    ...origin(o), previous: prior.map((entry) => entry.key),
    parts: text.tasks.map((task, index) => { const filed = taskIn(o.store, ids[index] ?? ''); if (filed === undefined) throw new Error('accepted plan task disappeared'); return { text: acceptedText(task), task: { id: filed.id, at: filed.at }, spec: task }; }),
  });
};
type Links = { readonly goalId: string | null; readonly repo: string | null | undefined; readonly plan: Plan; readonly ids: readonly string[]; readonly handed: string; readonly partReceipt: string | null; readonly accepted: Plan; readonly publish: (event: Stamped) => void };
const partMetadata = (at: Links, index: number, task: Planned) => at.partReceipt === null ? {} : {
  acceptedPart: { receipt: at.partReceipt, index: index + 1, text: acceptedText(at.accepted.tasks[index] ?? task) },
};
const link = (o: PlanFiling, at: Links): void => {
  const mapped = (indexes: readonly number[]): string => JSON.stringify(indexes.flatMap((index) => at.ids[index] === undefined ? [] : [at.ids[index]]));
  at.plan.tasks.forEach((task, index) => {
    const id = at.ids[index] ?? '';
    const saved = moveTask({ store: o.store, bus: { inject: at.publish } }, id, { goalId: at.goalId, ...(at.repo === undefined ? {} : { repo: at.repo }), dependsOn: mapped(task.depends_on), ...(task.shares_on === undefined ? {} : { sharesOn: mapped(task.shares_on) }), ...o.starting },
      { type: 'task.created', ...partMetadata(at, index, task), brief: briefFor(task, at.handed), compiled: null, ...plannedFiles(task), ...(at.plan.review === undefined ? {} : { review: at.plan.review }) });
    if (!saved.ok) throw saved.error;
  });
};
const continuationCurrent = (o: PlanFiling, row: GoalRow): void => {
  const { parts: prior, unread } = partsOrRows(o.store, row), source = o.continuedFrom;
  if (unread !== '') return;
  if (source === undefined || !prior.some((entry) => entry.value.parts.some((part) => `${part.task.id}@${String(part.task.at)}` === source))) throw new Error('the continuation has no accepted source part');
  const sourcePart = prior.flatMap((entry) => entry.value.parts).find((part) => `${part.task.id}@${String(part.task.at)}` === source);
  const live = sourcePart === undefined ? undefined : taskIn(o.store, sourcePart.task.id);
  if (live === undefined || o.expectedSource === undefined || taskContinuationBasis(live) !== o.expectedSource) throw new Error('the continuation source changed while its remaining work was planned');
  if (prior.some((entry) => entry.value.source === 'continuation' && entry.value.basis === `continuation:${source}`)) throw new Error('this accepted part already has a recorded continuation');
};
const planGoal = (o: PlanFiling, goalId: string | null, plan: Plan): GoalRow | null => {
  const row = goalId === null ? null : currentGoal(o, goalId);
  if (row === null) return null;
  if (o.approval === undefined) {
    continuationCurrent(o, row);
    if (plan.tasks.length === 0) throw new Error('an empty continuation cannot fulfill an accepted part');
  } else if (acceptedGoalParts(o.store, row).length === 0 && plan.tasks.length === 0) throw new Error('the initial accepted plan has no required parts');
  return row;
};
const recordPlan = (o: PlanFiling, at: { readonly row: GoalRow; readonly ids: readonly string[]; readonly receipt: string }, publish: (event: Stamped) => void): void => {
  const { row, ids, receipt: planReceipt } = at;
  const event: PendingEvent = o.approval === undefined
    ? { type: 'goal.parts-recorded', goalId: row.id, planReceipt, source: 'continuation', repo: row.repo ?? '', at: Date.now() }
    : { type: 'goal.approved', goalId: row.id, taskIds: [...ids], planReceipt, repo: row.repo ?? '', at: Date.now() };
  const patch = o.approval === undefined ? {} : { state: 'running', fromStates: ['planning', 'awaiting', 'running'], summary: '' };
  const approved = o.store.writeRowEvent({ kind: 'goal', id: row.id, patch }, event, publish);
  if (!approved.ok) throw approved.error;
};
export const filePlanTasks = (o: PlanFiling, goalId: string | null, plan: Plan, handed = ''): Result<readonly string[], string> => {
  const notices: Stamped[] = [];
  const saved = o.store.transaction(() => attempt(() => {
    const row = planGoal(o, goalId, plan);
    const ids = inserted(o, goalId, plan, handed);
    const planReceipt = row === null ? null : retained(o, row, plan, ids);
    link(o, { goalId, repo: row?.repo, plan, ids, handed, partReceipt: planReceipt, accepted: o.approval?.accepted ?? plan, publish: (event) => { notices.push(event); } });
    if (row !== null && planReceipt !== null) recordPlan(o, { row, ids, receipt: planReceipt }, (event) => { notices.push(event); });
    return ids;
  }), (ids) => {
    plan.tasks.forEach((task, index) => { pin(o, ids[index] ?? '', task); });
    for (const event of notices) o.bus.inject(event);
  });
  return saved.ok ? ok(saved.value) : err(saved.error.message);
};
