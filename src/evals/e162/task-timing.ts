// Task snapshots remain separate: a parent's review interval overlaps its review task's own interval.
import { z } from 'zod';
import type { Stamped } from '../../core/events.js';
import type { Store } from '../../memory/store.js';
import { timeOf, type TimeRead } from '../../harness/task-time.js';

const milliseconds = z.number().nonnegative().nullable();
export const taskTimingSchema = z.object({
  taskId: z.string(),
  session: z.enum(['before', 'current']),
  timing: z.union([
    z.object({ queued: milliseconds, startup: milliseconds, worker: milliseconds, review: milliseconds, checks: milliseconds, owner: milliseconds, other: milliseconds, total: milliseconds }),
    z.object({ failed: z.string() }),
  ]),
});
export type TaskTiming = { readonly taskId: string; readonly session: 'before' | 'current'; readonly timing: TimeRead };

/** Read touched tasks before shutdown closes the store. Missing evidence stays null; read failures stay explicit. */
export const taskTimings = (store: Pick<Store, 'events' | 'recent'>, seen: readonly Stamped[], session: TaskTiming['session'], explicit: readonly string[] = []): readonly TaskTiming[] => {
  const mentioned = seen.flatMap((event) => [
    'taskId' in event ? event.taskId : undefined,
    'reviewTaskId' in event ? event.reviewTaskId : undefined,
  ]).filter((id): id is string => typeof id === 'string' && id !== '');
  const ids = [...new Set([...explicit, ...mentioned])];
  return ids.map((taskId) => ({ taskId, session, timing: timeOf(store, taskId) }));
};
