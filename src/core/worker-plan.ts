// A worker's plan, as its pane's plan row and `Next:` line say it (the design, 2026-10-22; the reference CLI's task
// list, `✔ ◼ ◻`, and its `Next: <next pending task>` under the live line). The worker keeps it with the CLI's own to-do
// tools — the whole list at once (`TodoWrite`) or a task at a time (`TaskCreate`, `TaskUpdate`, read in 2.1.308) — and
// none of those calls is a row of the timeline, as none is in the reference CLI's transcript. A worker that keeps no
// list hands one on at its leg's end: the checkpoint's done and remaining steps (S265) stand in until it does.
import { forWord, isObject } from './schema.js';
import type { RowPlan } from './board-row.js';
import type { Stamped } from './events.js';

export type PlanItem = { readonly text: string; readonly state: 'done' | 'doing' | 'todo'; /** The words while it is done, `Running tests`. */ readonly doing?: string };

/** A task's plan: whose it is — the worker that keeps it, or a checkpoint's hand-over — and its steps in order. */
export type Plan = { readonly by: string; readonly items: readonly PlanItem[] };
export type Plans = Readonly<Record<string, Plan>>;

/** The whole list at once (`TodoWrite`, Codex's `update_plan`), or a task at a time. */
const WHOLE_LISTS: ReadonlySet<string> = new Set(['TodoWrite', 'update_plan']);
const PLAN_TOOLS: ReadonlySet<string> = new Set([...WHOLE_LISTS, 'TaskCreate', 'TaskUpdate']);

/** A call that keeps the plan, never a row of the timeline. */
const isPlanTool = (name: string): boolean => PLAN_TOOLS.has(name);

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const STATES: Readonly<Record<string, PlanItem['state']>> = { completed: 'done', in_progress: 'doing', pending: 'todo' };
const stateOf = (v: unknown): PlanItem['state'] => forWord(STATES, text(v), 'todo');

const itemOf = (o: Readonly<Record<string, unknown>>, words: string): PlanItem | null => {
  const said = text(o[words]);
  const doing = text(o['activeForm']);
  return said === '' ? null : { text: said, state: stateOf(o['status']), ...(doing === '' ? {} : { doing }) };
};

/** The whole list, as `TodoWrite` writes it. */
const listOf = (input: Readonly<Record<string, unknown>>): readonly PlanItem[] =>
  (Array.isArray(input['todos']) ? input['todos'] : []).flatMap((t) => { const item = isObject(t) ? itemOf(t, 'content') : null; return item === null ? [] : [item]; });

/** A task at a time: `TaskCreate` adds one, numbered from 1 as the CLI numbers them; `TaskUpdate` changes one by it. */
const oneAtATime = (had: readonly PlanItem[], name: string, input: Readonly<Record<string, unknown>>): readonly PlanItem[] => {
  if (name === 'TaskCreate') { const item = itemOf(input, 'subject'); return item === null ? had : [...had, item]; }
  const at = Number(text(input['taskId'])) - 1;
  const was = had[at];
  if (was === undefined) return had;
  const subject = text(input['subject']);
  const next = { ...was, ...(input['status'] === undefined ? {} : { state: stateOf(input['status']) }), ...(subject === '' ? {} : { text: subject }) };
  return had.map((item, i) => (i === at ? next : item));
};

/** The plans after a worker's call: a plan call writes its task's list — a new worker's starts its own — and any other
 *  call leaves them as they were. A malformed plan call keeps them unchanged; null is only for another tool. */
export const planned = (plans: Plans, e: Extract<Stamped, { type: 'worker.tool' }>): Plans | null => {
  if (!isPlanTool(e.name)) return null;
  if (!isObject(e.input) || (WHOLE_LISTS.has(e.name) && !Array.isArray(e.input['todos']))) return plans;
  const had = plans[e.taskId]?.by === e.workerId ? (plans[e.taskId]?.items ?? []) : [];
  const items = WHOLE_LISTS.has(e.name) ? listOf(e.input) : oneAtATime(had, e.name, e.input);
  return { ...plans, [e.taskId]: { by: e.workerId, items } };
};

/** A leg's hand-over as the plan the next leg starts from: what it did, done; the first step it hands on, being done;
 *  the rest to do. */
export const handedPlan = (done: readonly string[], remaining: readonly string[]): readonly PlanItem[] => [
  ...done.map((t): PlanItem => ({ text: t, state: 'done' })),
  ...remaining.map((t, i): PlanItem => ({ text: t, state: i === 0 ? 'doing' : 'todo' })),
];

/** A plan as its row counts it: the steps done of all it holds. */
export const planCounts = (items: readonly PlanItem[]): RowPlan => ({ done: items.filter((item) => item.state === 'done').length, total: items.length });

/** The step the plan goes on to: the first not yet begun. */
export const nextOf = (plan: Plan | undefined): string | null => plan?.items.find((item) => item.state === 'todo')?.text ?? null;
