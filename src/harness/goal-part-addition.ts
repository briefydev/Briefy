import type { RequestIdentity } from '../memory/invocation-usage.js';
import { bindFiledParent, planRequest } from './accounting-parent.js';
// Joining an existing goal adds a retained obligation; it does not claim another plan card was approved.
import { attempt, err, ok, orThrow, type Result } from '../core/result.js';
import type { Mode } from '../core/intent.js';
import type { EventBus } from '../core/events.js';
import { taskIn, type Store, type GoalRow, type Origin } from '../memory/store.js';
import { filedAs } from '../memory/work-origin.js';
import { partsOrRows, saveGoalParts } from '../memory/goal-parts.js';
import { liveGoal } from './goal-plan-filing.js';
import { goalParent } from '../memory/goal-requirements.js';
import { moveTask } from './task-row.js';

// Joined under an owner's pause, the part waits for the resume like the rest of the goal's work.
const additionGoal = (o: { readonly store: Store }, goalId: string): GoalRow => liveGoal(o.store, goalId, 'the goal for this added part', { paused: 'held' });
const additionTask = (o: { readonly store: Store }, origin: Origin, { brief, mode, parent, mustPass }: { readonly brief: string; readonly mode: Mode; readonly parent: RequestIdentity | undefined; readonly mustPass: readonly string[] | undefined }): string => {
  const made = orThrow(o.store.addTaskFrom(origin, brief, mode, { mustPass }));
  orThrow(bindFiledParent(o.store, { kind: 'task', id: made }, parent));
  return made;
};
/** The part kept for what joins the goal; none where the goal is judged from its rows (`partsOrRows`): the task is its record. */
const retainAddition = (store: Store, row: GoalRow, taskId: string, brief: string): string | null => {
  const read = partsOrRows(store, row), task = taskIn(store, taskId), parent = goalParent(store, row);
  if (read.unread !== '') return null;
  if (task === undefined) throw new Error('the added goal part disappeared');
  if (parent === null) throw new Error('the added part has no original request parent');
  return saveGoalParts(store, { kind: 'goal-parts', goal: { id: row.id, at: row.at, repo: row.repo ?? '' }, parent, owner: row.owner,
    basis: `addition:${task.id}@${String(task.at)}`, source: 'addition', previous: read.parts.map((entry) => entry.key), parts: [{ text: brief, task: { id: task.id, at: task.at }, spec: { line: brief, mode: task.mode, dependsOn: task.dependsOn } }],
  });
};
export const fileGoalAddition = (o: { readonly store: Store; readonly bus: EventBus }, goalId: string, brief: string, meta: { readonly mode: Mode; readonly dependsOn: readonly string[]; readonly parentRequest?: RequestIdentity; readonly origin?: Origin; readonly mustPass?: readonly string[]; readonly commits?: 'separate' | undefined }): Result<string, string> => {
  const filed = o.store.transaction(() => attempt(() => {
    const row = additionGoal(o, goalId), inherited = meta.parentRequest === undefined ? planRequest(o.store, goalId) : ok(meta.parentRequest);
    if (!inherited.ok) throw inherited.error;
    const taskId = additionTask(o, meta.origin ?? { kind: 'goal', ref: goalId }, { brief, mode: meta.mode, parent: inherited.value, mustPass: meta.mustPass });
    orThrow(o.store.updateTask(taskId, { goalId, repo: row.repo, dependsOn: JSON.stringify(meta.dependsOn) }));
    const planReceipt = retainAddition(o.store, row, taskId, brief);
    orThrow(moveTask(o, taskId, { goalId, repo: row.repo, dependsOn: JSON.stringify(meta.dependsOn) }, { type: 'task.created', ...(planReceipt === null ? {} : { acceptedPart: { receipt: planReceipt, index: 1, text: brief } }), brief, compiled: null, commits: meta.commits, ...filedAs(taskIn(o.store, taskId)) }));
    orThrow(planReceipt === null ? ok(undefined) : o.store.writeRowEvent({ kind: 'goal', id: goalId, patch: {} }, { type: 'goal.parts-recorded', goalId, planReceipt, source: 'addition', repo: row.repo ?? '', at: Date.now() }, o.bus.inject));
    return taskId;
  }));
  return filed.ok ? ok(filed.value) : err(filed.error.message);
};
