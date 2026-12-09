// What a worker does before its first edit (pain 3): its exploratory calls — reads, searches, listings — counted off the
// bus up to the first call that writes a file. E19 reads it for each part of the brief left out (T28); E162 reads it for
// each bench arm (task row 52: the repo map is there to cut exactly these). One count, two readers (R7).
import type { Stamped } from '../core/events.js';

const EXPLORATORY_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'Task']);
const EXPLORATORY_SHELL = /^\s*(?:ls|cat|find|tree|head|pwd|git status|git log|rg|grep)\b/u;
const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

const isExploratory = (name: string, input: unknown): boolean => {
  if (EXPLORATORY_TOOLS.has(name)) return true;
  const command = typeof input === 'object' && input !== null && 'command' in input ? String(input.command) : '';
  return name === 'Bash' && EXPLORATORY_SHELL.test(command);
};

/** One session's calls: the exploratory ones before its first edit, all of them, where the first edit fell, and the
 *  session's first and last word (`from`/`to`), the seconds a run reports. */
export type Count = { exploratory: number; tools: number; firstEditAt: number | null; from: number; to: number };

const fresh = (at: number): Count => ({ exploratory: 0, tools: 0, firstEditAt: null, from: at, to: at });

const counted = (c: Count, name: string, input: unknown): void => {
  c.tools += 1;
  if (EDIT_TOOLS.has(name)) c.firstEditAt ??= c.tools;
  else if (c.firstEditAt === null && isExploratory(name, input)) c.exploratory += 1;
};

/** Every session's count by worker, and each task's workers in the order it had them. */
export type Calls = { readonly counts: Map<string, Count>; readonly workers: Map<string, string[]> };

export const noCalls = (): Calls => ({ counts: new Map(), workers: new Map() });

/** One event in: a task's start or a rotation opens a session's count, and any other event of that worker is its
 *  last word so far — a tool call counted. */
export const tally = (c: Calls, e: Stamped): void => {
  if (e.type === 'task.started') {
    c.workers.set(e.taskId, [e.workerId]);
    c.counts.set(e.workerId, fresh(e.at));
  } else if (e.type === 'worker.rotated') {
    c.workers.get(e.taskId)?.push(e.to);
    c.counts.set(e.to, fresh(e.at));
  } else if ('workerId' in e) {
    const n = c.counts.get(e.workerId);
    if (n === undefined) return;
    n.to = e.at;
    if (e.type === 'worker.tool') counted(n, e.name, e.input);
  }
};

/** **The brief under test is the builder's**: the tester's leg (P10) runs first on the same task id with a brief of
 *  its own, then hands back — so the builder is the worker after the second rotation, or the one the task started on
 *  when no tester ran. */
export const builderOf = (c: Calls, taskId: string): string => {
  const w = c.workers.get(taskId) ?? [];
  return w[2] ?? w[0] ?? '';
};

/** A worker's count; nothing counted for one the bus never named. */
export const countOf = (c: Calls, workerId: string): Count => c.counts.get(workerId) ?? fresh(0);

/** The builder's exploratory calls before its first edit, over a run's events (`kit.ts observed`); null for a task
 *  that never started. */
export const readsBefore = (events: readonly Stamped[], taskId: string): number | null => {
  const c = noCalls();
  for (const e of events) tally(c, e);
  return c.workers.has(taskId) ? countOf(c, builderOf(c, taskId)).exploratory : null;
};
