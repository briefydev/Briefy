// A goal's known gap, closed by the goal itself where one task of code can, once (`goal-check.ts goalCompletion`). The
// owner's decision on the goal judge (wave 7): "a note, at most one extra task for a gap — a goal can finish with a gap
// listed in its note, not fixed". No model names the gap: only what Briefy reads for itself does.
import type { EventBus } from '../core/events.js';
import type { Mode } from '../core/intent.js';
import type { Result } from '../core/result.js';
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { rowSaved } from './row-news.js';

/** What a goal with a gap reads and does: its tasks, one more on it, and the news it is said in. */
export type GoalGapOptions = {
  readonly rows: readonly Pick<TaskRow, 'brief'>[];
  readonly bus: Pick<EventBus, 'emit'>;
  readonly join?: (goalId: string, brief: string, mode: Mode) => Result<string, string>;
};

/** The brief of the one task a goal files for its gap: its first words, so a later finish counts it. */
export const GAP_TASK = 'Close the gap the goal’s own checks found, changing only what they name';

/** **One task for the gap, once** (the owner's decision): filed on the goal, which runs it and finishes again. A goal that
 *  already filed one, or has no way to file one, files none: it finishes with the gap said. Whether it filed one. */
export const gapTask = (o: GoalGapOptions, row: Pick<GoalRow, 'id'>, gap: string): boolean => {
  if (o.join === undefined || o.rows.some((r) => r.brief.startsWith(GAP_TASK))) return false;
  const filed = o.join(row.id, `${GAP_TASK}: ${gap}`, 'implement');
  if (filed.ok) o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `${gap} — ${filed.value}` });
  return filed.ok;
};

/** **A running goal that waits: its row and its one event, in one write** — neither where the goal moved on meanwhile. */
export const saveWait = (o: { readonly store: Pick<Store, 'writeRowEvent'>; readonly bus: Pick<EventBus, 'emit' | 'inject'> }, goal: Pick<GoalRow, 'id' | 'owner' | 'repo'>, wait: { readonly taskId: string; readonly reason: string }): void => {
  rowSaved(o.bus, goal.id, o.store.writeRowEvent(
    { kind: 'goal', id: goal.id, expectedState: 'running', patch: { state: 'awaiting', fromStates: ['running'], summary: wait.reason } },
    { type: 'goal.waiting', goalId: goal.id, taskId: wait.taskId, reason: wait.reason, words: goal.owner, repo: goal.repo ?? '', at: Date.now() },
    o.bus.inject,
  ));
};
