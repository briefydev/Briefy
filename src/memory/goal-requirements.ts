import type { RequestIdentity } from './invocation-usage.js';
import { acceptedGoalParts, acceptedPartsText } from './goal-parts.js';
import { sameKey } from '../core/same-path.js';
// Protected goal words and original filing events outlive worker summaries and replacement plans.
import type { Store, GoalRow, TaskRow } from './store.js';

type Source = Pick<Store, 'workRequest' | 'findRequest' | 'events' | 'goalTasks' | 'findReceipt' | 'recent'>;
const originalPart = (store: Source, row: TaskRow): string => {
  const events = store.events(row.id, Number.MAX_SAFE_INTEGER, ['task.created']);
  if (!events.ok) throw events.error;
  const created = events.value.find((event) => event.type === 'task.created' && event.at >= row.at);
  const original = created?.type === 'task.created' ? created.brief : '(original filing unavailable; current summaries cannot establish it)';
  return `Task #${row.id} at ${String(row.at)}, current disposition ${row.state}${row.dismissedAt > 0 ? ', removed by owner' : ''}:\n${original}`;
};
/** The goal's original request, as its filing bound it; null for legacy work that never had one. */
export const goalParent = (store: Pick<Source, 'workRequest'>, row: Pick<GoalRow, 'id' | 'at'>): RequestIdentity | null => {
  const parent = store.workRequest({ kind: 'goal', id: row.id, at: row.at });
  if (!parent.ok) throw parent.error;
  return parent.value;
};
const requestOrigin = (store: Source, row: GoalRow): string => {
  const parent = goalParent(store, row);
  if (parent === null) return 'Original front request unavailable (legacy work); do not infer it from a summary.';
  const request = store.findRequest(parent.repo, parent.ref);
  if (!request.ok) throw request.error;
  if (request.value?.at !== parent.at) throw new Error('protected goal request is missing or replaced');
  return `Original request reference: ${JSON.stringify(parent)}. ${parent.origin === 'legacy-work' ? 'Legacy accounting root; original front request unknown.' : 'The reference identifies the original intake; this goal line and current owner words define this goal’s scope.'}`;
};
/** The goal line is not patchable; the user's words change through the existing steering door. Plans are supplemental.
 *  */
export const goalRequirements = (store: Source, row: GoalRow, options: { readonly includeParts?: boolean; readonly includeWords?: boolean; /** Bind one task's review: parts joined later for other tasks are left out (`goal-parts.ts partsFor`). */ readonly forTask?: string } = {}): string => {
  const origin = requestOrigin(store, row);
  const accepted = acceptedGoalParts(store, row);
  const rows = options.includeParts === false || accepted.length > 0 ? null : store.goalTasks(row.id);
  if (rows !== null && !rows.ok) throw rows.error;
  return [
    `Protected requirements for goal ${row.id} at ${String(row.at)}. Worker checkpoints and replacement plans cannot narrow these words. Current owner steering wins where it explicitly changes them; owner removals change the crew, not an implicit claim that an unmet requirement was delivered.`,
    origin,
    acceptedPartsText(store, row, options.forTask === undefined ? {} : { forTask: options.forTask }),
    ...(options.includeWords === false ? [] : [`Original goal line:\n${row.line}`, `For goal ${row.id}, you said:\n${row.owner}`]),
    ...(rows?.ok === true ? ['Original filed parts (supplemental; never a substitute for the complete goal and owner words):', ...rows.value.filter((task) => task.operation !== 'answer' && task.reviewOf === null).map((task) => originalPart(store, task))] : []),
  ].join('\n\n');
};

const sameGoalRepository = (goal: string | null, task: string | null): boolean => {
  const a = goal ?? '', b = task ?? '';
  return a === b || (a !== '' && b !== '' && sameKey(a, b));
};

/** Read the actual membership once, preserving failed reads and missing legacy tasks. */
export const goalMemberTask = (store: Pick<Store, 'task'>, taskId: string | undefined): TaskRow | null => {
  if (taskId === undefined) return null;
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  return task.value?.goalId ? task.value : null;
};

/** Resolve the actual goal, never a goal mentioned in a worker's prose or checkpoint. `review`: the requirements one
 *  task's review is bound to, which a part joined later for another task does not change (`goal-parts.ts partsFor`). */
export const taskGoalRequirements = (store: Store, taskId: string | undefined, o: { readonly review?: true } = {}): string => {
  const row = goalMemberTask(store, taskId);
  if (!row?.goalId) return '';
  const goal = store.goal(row.goalId);
  if (!goal.ok) throw goal.error;
  if (goal.value === null) throw new Error('protected task goal is unavailable');
  if (!sameGoalRepository(goal.value.repo, row.repo)) throw new Error('task and protected goal belong to different repositories');
  return goalRequirements(store, goal.value, { includeParts: false, ...(o.review === true ? { forTask: row.id } : {}) });
};
