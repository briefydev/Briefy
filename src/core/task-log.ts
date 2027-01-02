// Each task's turning points in the daemon log, so "what ran last night" has an answer without opening the store. Ids,
// states and workers only: a task's words may hold what a log should not.
import type { EventBus, Stamped } from './events.js';
import { stoppedBy } from './words.js';

/** A stop is logged as one, never as a failure. */
const failedSaid = (message: string): string => {
  const by = stoppedBy(message);
  return by === null ? 'failed' : `stopped ${by}`;
};
const saidOf = (e: Stamped): string | null => {
  if (e.type === 'task.created') return 'filed';
  if (e.type === 'task.started') return `started on ${e.adapter} as ${e.workerId} in ${e.cwd}`;
  if (e.type === 'task.paused') return 'paused';
  if (e.type === 'task.resumed') return 'resumed';
  if (e.type === 'task.done') return 'done';
  if (e.type === 'task.failed') return failedSaid(e.message);
  return e.type === 'task.merged' ? `merged ${e.branch}` : null;
};

export const logTasks = (bus: Pick<EventBus, 'subscribe'>, log: (line: string) => void): (() => void) =>
  bus.subscribe((e) => {
    const said = saidOf(e);
    if (said !== null && 'taskId' in e) log(`task #${String(e.taskId)} ${said}${e.repo === undefined || e.repo === '' ? '' : ` · ${e.repo}`}`);
  });
