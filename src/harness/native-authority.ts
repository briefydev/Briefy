// A native executor confines processes; new work on it starts only for a task that still stands.
import { err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { NATIVE_REFUSED } from '../core/words.js';
import { actionRequest } from '../memory/task-completion.js';
import type { NativeRequestAuthority } from '../workers/adapter.js';
import { taskStopReason } from './task-stop.js';

const refused = (reason: string): Result<never, string> => err(`${NATIVE_REFUSED.authority} ${reason}`);

const nativeTask = (store: Pick<Store, 'task'>, id: string | null): Result<TaskRow | null, string> => {
  if (id === null) return ok(null);
  const task = store.task(id);
  return task.ok && task.value !== null ? ok(task.value) : refused('Briefy cannot read the native Codex task’s current authority. New native work is held; restore the saved task before resuming.');
};

/** Whether new native work may start for this task: its row reads, and it was not stopped. */
export const nativeSessionAuthority = (store: Pick<Store, 'task' | 'close'>, taskId: string | null): Result<void, string> => {
  const task = nativeTask(store, taskId);
  if (!task.ok) return task;
  const stopped = taskId === null ? '' : taskStopReason(store, taskId);
  return stopped === '' ? ok(undefined) : refused(`New native work is held: ${stopped}.`);
};

/** The pool binds this generation to one spawned worker callback; absence of a task cannot grant it. */
export const nativeSessionRevision = (store: Pick<Store, 'task' | 'close'>, taskId: string | null): Result<number, string> => {
  if (taskId === null) return refused('Native worker holds no task.');
  const allowed = nativeSessionAuthority(store, taskId);
  if (!allowed.ok) return allowed;
  const task = store.task(taskId);
  return task.ok && task.value !== null ? ok(task.value.stopRevision ?? 0) : refused('Native task authority is unavailable.');
};

/** The order the captured request was handed under stays fixed while this assignment can dispatch actions; a tell is not a new order (`actionRequest`). One handed under another order binds to a value no order has; an empty one, a send with no trusted basis, binds nothing. */
export const nativeRequestAuthority = (store: Store, taskId: string, captured: string): NativeRequestAuthority => {
  const handed = actionRequest(store, taskId, captured), current = (): Result<string, string> => { const read = store.transaction(() => actionRequest(store, taskId)); return read.ok ? read : err(read.error.message); };
  return { expected: captured === '' ? '' : handed.ok ? handed.value : `unhanded: ${handed.error.message}`, current };
};
