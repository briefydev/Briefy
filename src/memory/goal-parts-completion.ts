// Mechanical coverage follows retained parts and their continuation children. A worker can never drop a part, nor can
// Briefy's own crew sweep: the one waiver is the owner dropping that part's task — `/kill` or the board's stop
// (`stopReason`, `task-stop.ts`), or `/remove` (`crew.ts removeRow`, its dismissal marked `by: 'owner'`). A blocked
// dependent keeps its own requirement. A resume, or the task back on the board, makes the part required again.
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import type { Store, GoalRow, TaskRow } from './store.js';
import type { AcceptedPartRef } from '../core/completion.js';
import { completionBasis, latestCompletion, taskAcceptedPart } from './task-completion.js';
import { partsOrRows, type AcceptedParts } from './goal-parts.js';

/** What the goal judge is told of retained parts (`goal-check.ts`): it reads them, the parts check enforces them. */
export const PARTS_RULE = 'Retained accepted parts cannot be removed or reworded. Every part needs current task completion evidence, including linked continuations. Briefy removing a crew row does not waive its requirement. A generic owner steering event is not a part-specific waiver authorization; a part whose task the owner stopped or removed is waived by that act. Stopping a prerequisite does not waive any dependent part. Report unmet parts instead of inventing a waiver. Never infer a waiver from worker plans, summaries or missing rows.';
export const partWaiver = z.object({ part: z.string(), ownerEvent: z.number().int().positive() });
type Waiver = z.infer<typeof partWaiver>;
type Source = Pick<Store, 'events' | 'findReceipt' | 'keepReceipt' | 'workRequest' | 'task' | 'recent' | 'goalTasks'>;
type Kept = { readonly key: string; readonly value: AcceptedParts };
type Coverage = { readonly store: Source; readonly row: GoalRow; readonly history: readonly Kept[]; readonly waivers: readonly Waiver[] };
const free = (task: TaskRow): boolean => (task.ownerToken ?? '') === '' && (task.stopReason ?? '') === '';
const taskOf = (store: Source, id: string): TaskRow | null => {
  const read = store.task(id);
  if (!read.ok) throw read.error;
  return read.value;
};
/** An unstamped task and goal are in the same repository: '' and null both mean none. */
const sameRepo = (a: string | null | undefined, b: string | null | undefined): boolean => (a ?? '') === (b ?? '');
type PartTask = { readonly task: AcceptedParts['parts'][number]['task'] };
const completed = (store: Source, row: GoalRow, part: PartTask, expected: AcceptedPartRef | undefined): boolean => {
  const task = taskOf(store, part.task.id);
  if (task?.at !== part.task.at || task.goalId !== row.id || !sameRepo(task.repo, row.repo) || !['done', 'merged'].includes(task.state)) return false;
  if (!free(task) || JSON.stringify(taskAcceptedPart(store, task)) !== JSON.stringify(expected)) return false;
  const ref = latestCompletion(store, task.id);
  return ref !== undefined && completionBasis(store, ref, task).ok;
};
const removedByOwner = (store: Source, task: TaskRow): boolean => {
  const read = store.events(task.id, 1, ['task.dismissed']);
  if (!read.ok) throw read.error;
  const last = read.value[0];
  return task.dismissedAt > 0 && last?.type === 'task.dismissed' && last.by === 'owner' && last.at >= task.at;
};
/** The part's own task, as it was accepted, dropped by its owner. */
const ownerWaived = (store: Source, part: PartTask): boolean => {
  const task = taskOf(store, part.task.id);
  return task?.at === part.task.at && ((task.stopReason ?? '') !== '' || removedByOwner(store, task));
};
const covered = (d: Coverage, entry: Kept, index: number, seen: ReadonlySet<string>): boolean => {
  const part = entry.value.parts[index];
  if (part === undefined) return false;
  if (ownerWaived(d.store, part)) return true;
  const id = `${entry.key}:${String(index + 1)}`;
  if (seen.has(id)) throw new Error('accepted part continuation cycle');
  // A recovered part's task was filed before parts were kept, so it carries no part binding: its own current proof decides.
  if (completed(d.store, d.row, part, entry.value.source === 'recovery' ? undefined : { receipt: entry.key, index: index + 1, text: part.text })) return true;
  const children = d.history.filter((item) => item.value.source === 'continuation' && item.value.basis === `continuation:${part.task.id}@${String(part.task.at)}`);
  return children.length > 0 && children.every((child) => child.value.parts.length > 0 && child.value.parts.every((_part, at) => covered(d, child, at, new Set([...seen, id]))));
};
/** **A goal whose accepted parts cannot be read** — one approved before parts were kept — **is judged from its tasks as
 *  they are**: each of its own work tasks done with current proof, or dropped by its owner. Never done on none. */
const rowsCovered = (store: Source, row: GoalRow, unread: string): void => {
  const crew = store.goalTasks(row.id);
  if (!crew.ok) throw crew.error;
  const work = crew.value.filter((task) => task.operation !== 'answer' && task.reviewOf === null);
  if (work.length === 0) throw new Error(`its accepted parts could not be read (${unread}), and no task of its proves it`);
  const open = work.find((task) => !ownerWaived(store, { task }) && !completed(store, row, { task }, undefined));
  if (open !== undefined) throw new Error(`task #${open.id} has no current completion evidence or explicit owner waiver`);
};
export const requireCompletedGoalParts = (store: Source, row: GoalRow, waivers: readonly Waiver[] = []): void => {
  const { parts: history, unread } = partsOrRows(store, row), d = { store, row, history, waivers };
  const known = new Set(history.flatMap((entry) => entry.value.parts.map((_part, index) => `${entry.key}:${String(index + 1)}`)));
  if (waivers.some((item) => !known.has(item.part))) throw new Error('the judgment waived an unknown accepted part');
  if (waivers.length > 0) throw new Error('part-specific owner waiver authorization is unavailable; generic steering cannot waive an accepted part');
  if (unread !== '') rowsCovered(store, row, unread);
  for (const entry of history) for (const [index] of entry.value.parts.entries()) {
    if (!covered(d, entry, index, new Set())) throw new Error(`accepted part ${entry.key}:${String(index + 1)} has no current completion evidence or explicit owner waiver`);
  }
};
/** A met verdict without every retained part's current evidence is not met (plan S5), whatever the judge said. */
export const metWithParts = <A extends { readonly verdict: string; readonly waivedParts?: readonly Waiver[] | undefined }>(store: Source, row: GoalRow, answer: Result<A, string>): Result<A, string> => {
  if (!answer.ok || answer.value.verdict !== 'met') return answer;
  const parts = attempt(() => { requireCompletedGoalParts(store, row, answer.value.waivedParts); });
  return parts.ok ? answer : err(parts.error.message);
};
