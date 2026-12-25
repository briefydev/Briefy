// Starts of the user's own work over one repository, made at once as a pool makes them.
import { onTestFinished } from 'vitest';
import { createBus } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import type { WorkerAdapter } from './adapter.js';
import { opensOn, startedIn } from './sandbox-for.js';

const KEPT = 'This task runs in Briefy’s sandbox: ';
/** How each start of a task ran, and why its row says it is in the sandbox. */
type Task = { readonly ran: ('open' | 'sandboxed')[]; readonly kept: string[] };
/** `work`: what a start with no sandbox comes to. No task starts again before every open start made with it is over. */
export const ownStarts = (repo: string, adapter: WorkerAdapter, work: (taskId: string) => Promise<Result<unknown, string>>): { readonly atOnce: (tasks: readonly string[]) => Promise<readonly Task[]> } => {
  const bus = createBus(), all = new Map<string, Task>(), boxed = new Set<string>();
  holdSettings({ [repo]: { ownWork: 'open' } });
  onTestFinished(() => { holdSettings({}); });
  bus.subscribe((e) => { if (e.type === 'task.alert' && e.detail.startsWith(KEPT)) all.get(e.taskId)?.kept.push(e.detail.slice(KEPT.length)); });
  const starts = opensOn({
    jail: 'seatbelt', repo, bus, traced: () => true, started: (taskId, as) => { if (as === 'sandboxed') boxed.add(taskId); }, ranSandboxed: (taskId) => boxed.has(taskId),
    open: { way: () => Promise.resolve(ok('config')), others: () => Promise.resolve([]), launch: (_cwd, onPermission) => ({ onPermission }) },
  });
  const run = async (taskId: string, task: Task, over: () => Promise<void>): Promise<void> => {
    await startedIn(async (sandboxedFor) => {
      const start = { adapter, taskId, mode: 'implement', sandboxedFor } as const;
      await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each: [] }) ?? ok('config') } }));
      // A claim asks before it takes a spare, and again as it spawns.
      starts.opens(start);
      const open = starts.runsOf(start).run.open === true;
      task.ran.push(open ? 'open' : 'sandboxed');
      const outcome = open ? await work(taskId) : ok(null);
      if (task.ran.length === 1) await over();
      return { outcome, touched: false };
    });
  };
  return {
    atOnce: async (tasks) => {
      const { promise: ended, resolve } = Promise.withResolvers<undefined>(), made = tasks.map((taskId): readonly [string, Task] => [taskId, { ran: [], kept: [] }]);
      let left = tasks.length;
      const over = async (): Promise<void> => { left -= 1; if (left === 0) resolve(undefined); await ended; };
      for (const [taskId, task] of made) all.set(taskId, task);
      await Promise.all(made.map(([taskId, task]) => run(taskId, task, over)));
      return made.map(([, task]) => task);
    },
  };
};
