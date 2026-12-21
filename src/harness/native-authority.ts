// A native executor confines processes. Each command, file change and context tool its thread starts is put to the
// never-rules first (`workers/native-asks.ts`, 2026-11-16); a rule that asks the owner each time has no card there.
import { err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { withDefaults } from '../memory/preferences.js';
import { NATIVE_REFUSED } from '../core/words.js';
import { compileStanding } from './judge.js';
import { taskRequest } from '../memory/task-completion.js';
import type { NativeRequestAuthority } from '../workers/adapter.js';
import { taskStopReason } from './task-stop.js';

const refused = (reason: string): Result<never, string> => err(`${NATIVE_REFUSED.authority} ${reason}`);

const nativeTask = (store: Pick<Store, 'task'>, id: string | null): Result<TaskRow | null, string> => {
  if (id === null) return ok(null);
  const task = store.task(id);
  return task.ok && task.value !== null ? ok(task.value) : refused('Briefy cannot read the native Codex task’s current authority. New native work is held; restore the saved task before resuming.');
};

/** Explicit action restrictions cannot be replaced by blanket session consent. Read the current
 * project and goal scope each time; do not consume a one-action override for an entire session.
 * Advice, checks and supervisor preferences do not restrict the worker's action authority.
 * **A rule that refuses an act is held at each act** (2026-11-16): the thread asks Briefy before every command, file
 * change and context tool, and `forbid` answers. A rule that asks the owner first is not: the route raises one card,
 * for its session (`codexApproval`), and none per act, so a task under such a rule is held back here. */
export const nativeSessionAuthority = (store: Pick<Store, 'task' | 'byKind' | 'close'>, repo: string, taskId: string | null): Result<void, string> => {
  const task = nativeTask(store, taskId);
  if (!task.ok) return task;
  const stopped = taskId === null ? '' : taskStopReason(store, taskId);
  if (stopped !== '') return refused(`New native work is held: ${stopped}.`);
  const rows = store.byKind('rule', repo, task.value?.goalId ?? null);
  if (!rows.ok) return err('Briefy cannot read the native Codex session’s standing action restrictions. New native work is held; restore access to the policy store before resuming.');
  // Preserve effective explicit preference precedence, but do not introduce synthetic defaults.
  const explicit = new Set(rows.value);
  const asking = compileStanding(withDefaults(rows.value, repo).filter((row) => explicit.has(row))).find((c) => c.kind === 'ask');
  if (asking === undefined) return ok(undefined);
  return refused(`Native Codex puts each command, file change and context tool to your never-rules, but cannot ask you before one: “${asking.rule}”. Whole-session permission cannot override it; the selected CLI, model and login are unchanged.`);
};


/** The pool binds this generation to one spawned worker callback; absence of a task cannot grant it. */
export const nativeSessionRevision = (store: Pick<Store, 'task' | 'byKind' | 'close'>, repo: string, taskId: string | null): Result<number, string> => {
  if (taskId === null) return refused('Native worker holds no task.');
  const allowed = nativeSessionAuthority(store, repo, taskId);
  if (!allowed.ok) return allowed;
  const task = store.task(taskId);
  return task.ok && task.value !== null ? ok(task.value.stopRevision ?? 0) : refused('Native task authority is unavailable.');
};

/** The renderer's captured request stays fixed while this assignment can dispatch actions. */
export const nativeRequestAuthority = (store: Store, taskId: string, expected: string): NativeRequestAuthority => ({
  expected,
  current: () => { const read = store.transaction(() => taskRequest(store, taskId)); return read.ok ? read : err(read.error.message); },
});
