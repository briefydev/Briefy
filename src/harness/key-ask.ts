// A task asks before it moves onto a key the user did not choose for it: one CLI can run on a plan or on a key, and what
// pays for it can change while its task waits, stands paused or works.
import { asMode } from '../core/intent.js';
import { tryCatch } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import { taskIn } from '../memory/store.js';
import type { AdapterId } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import type { AssignTask } from './assign.js';
import { pausedOutcome, waiting, type TaskRunnerOptions } from './legs.js';
import type { planMoves } from './plan-move.js';
import type { RoleRow } from './roles.js';

type Deps = Pick<TaskRunnerOptions, 'store' | 'bus' | 'loginEvents' | 'assign'> & {
  readonly mayMove: ReturnType<typeof planMoves>; readonly working: ReadonlyMap<string, Leased>;
  readonly pause: (taskId: string, why: string) => void;
  /** Takes the task up again once its run has ended, where it still stands paused on `outcome`. */
  readonly resume: (taskId: string, outcome: string) => Promise<void>;
};

/** `held`: '' where a leg of this task may start on this worker, else why the task is paused, its question up. It answers
 *  at once, in the same turn as the send. A yes, the plan signed in or the key chosen takes the task up again. */
export const createKeyAsk = (d: Deps): { readonly held: (task: AssignTask, adapter: AdapterId) => string; readonly stop: () => void } => {
  const asking = new Set<string>(), paused = new Map<string, { readonly task: AssignTask; readonly adapter: AdapterId; readonly outcome: string }>();
  const goOn = async (taskId: string): Promise<void> => {
    const outcome = paused.get(taskId)?.outcome ?? '';
    if (!paused.delete(taskId)) return;
    const resumed = await tryCatch(() => d.resume(taskId, outcome));
    if (!resumed.ok) waiting(d, taskId, `could not go on: ${resumed.error.message}`, { wait: waitFor.held('') });
  };
  const ask = async (row: RoleRow, taskId: string): Promise<void> => {
    if (asking.has(taskId)) return;
    asking.add(taskId);
    if (await d.mayMove(row).finally(() => asking.delete(taskId))) await goOn(taskId);
  };
  const held = (task: AssignTask, adapter: AdapterId): string => {
    const row = d.assign.onKey?.(task, adapter) ?? null, kept = row === null ? 'move' : d.mayMove.kept(row);
    if (row === null || kept === 'move') return '';
    const why = `${row.why}; \`/chatgpt sign in\` brings the plan back, \`/role ${row.role} ${adapter}\` chooses the key`;
    paused.set(task.taskId, { task, adapter, outcome: pausedOutcome(why) });
    if (kept === undefined) void ask(row, task.taskId);
    return why;
  };
  // A turn already open would go on under what pays now, so it is interrupted.
  const stop = (d.loginEvents ?? d.bus).subscribe((e) => {
    if (e.type !== 'settings.changed') return;
    for (const [taskId, lease] of d.working) {
      const row = taskIn(d.store, taskId), why = row?.state === 'running' ? held({ taskId, mode: asMode(row.mode) }, lease.adapter) : '';
      if (why !== '') d.pause(taskId, why);
    }
    for (const [taskId, p] of paused) if ((d.assign.onKey?.(p.task, p.adapter) ?? null) === null) void goOn(taskId);
  });
  return { held, stop };
};
