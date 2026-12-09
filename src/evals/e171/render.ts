// F-e15 ledger — E15/R11/S4, f0d48d7c0 (2026-09-13), "render-100".
// The exact 100-task/500-event fixture and median of five <=1 ms/event gate
// move here as E171's separately recorded "render-100" phase. The 120-column,
// 300-row and 100-owner predicates survive here and in board-model.test.ts's
// "E15 render-100 keeps every fixture id, bounded rows and task hit ownership".
// E15 still executes this same phase until a full E171 host run proves it.
import type { Stamped } from '../../core/events.js';
import { summarize } from '../../core/stats.js';
import { textOf } from '../../ui/paint/model.js';
import { foldGroups, liveTasks } from '../../ui/screens/live.js';
import { tasksScreen } from '../../ui/screens/tasks.js';
import { emptyTree, reduceTree } from '../../ui/tree.js';

const TASKS = 100;
const WIDTH = 120;
const WINDOW = 200_000;
const ROWS_PER_TASK = 3;
const MS_PER_EVENT_MAX = 1;
const NS_PER_MS = 1_000_000;
const TOKENS_PER_TASK = 1000;
const RUNS = 5;

export type Render100 = {
  readonly tasks: number;
  readonly msPerEvent: number;
  readonly rowsDrawn: number;
  readonly rowsAllowed: number;
  readonly runs: readonly number[];
  readonly pid: number;
  readonly ok: boolean;
};

const eventsFor = (i: number): Stamped[] => {
  const taskId = String(i + 1), workerId = `scripted-${taskId}`, at = i;
  return [
    { type: 'task.created', taskId, brief: `task ${taskId}: add a test for module ${taskId}`, compiled: null, seq: 0, at, repo: '' },
    { type: 'task.started', taskId, workerId, adapter: 'scripted', cwd: '/w', rulesHash: 'abcdef0', cardHash: '1234567', reason: '', light: false, seq: 0, at, repo: '' },
    { type: 'worker.tool', id: '', taskId, workerId, name: 'Read', input: {}, parent: null, seq: 0, at, repo: '' },
    { type: 'worker.text', taskId, workerId, text: `reading module ${taskId}`, seq: 0, at, repo: '' },
    { type: 'worker.usage', taskId, workerId, usage: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0 }, contextTokens: TOKENS_PER_TASK * (i + 1), costUsd: 0.01, model: null, seq: 0, at, repo: '' },
  ];
};

/** Only reduction is timed, exactly as in E15; rendering retains its separate correctness predicates. */
export const render100 = (): Render100 => {
  const events = Array.from({ length: TASKS }, (_, i) => eventsFor(i)).flat();
  const runs = Array.from({ length: RUNS }, () => {
    const t0 = process.hrtime.bigint();
    const tree = events.reduce(reduceTree, emptyTree());
    return { tree, msPerEvent: Number(process.hrtime.bigint() - t0) / NS_PER_MS / events.length };
  });
  const msPerEvent = summarize(runs.map((r) => r.msPerEvent)).p50;
  const tree = runs[0]?.tree ?? emptyTree();
  const model = { ...liveTasks({ tree, waiting: new Set(), stopping: new Set(), now: TASKS, windowTokens: WINDOW, selected: null, repo: 'p-map', adapters: ['raw-openai', 'raw-ollama'] }), width: WIDTH };
  const rows = tasksScreen(foldGroups(model, Number.POSITIVE_INFINITY)).rows;
  const named = new Set(rows.flatMap((r) => r.hit?.kind === 'task' ? [r.hit.id] : []));
  const ok = msPerEvent <= MS_PER_EVENT_MAX && named.size === TASKS && rows.every((r) => textOf(r).length <= WIDTH) && rows.length <= TASKS * ROWS_PER_TASK;
  return { tasks: TASKS, msPerEvent, rowsDrawn: rows.length, rowsAllowed: TASKS * ROWS_PER_TASK, runs: runs.map((r) => r.msPerEvent), pid: process.pid, ok };
};
