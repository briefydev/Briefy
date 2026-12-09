// Read-only evidence for task sizing. Run on the host's store or an allowed store copy:
// bun scripts/task-budget.mts <store.sqlite> <exact-repo-key> [end-ISO]
// No default store path: a worker must never probe the host's private state.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { percentile } from '../src/core/stats.js';
import { spentOf } from '../src/harness/spend.js';
import { openStore, type Store, type TaskRow } from '../src/memory/store.js';
import { cachedInputRatio } from '../src/providers/models.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FAILURE_IDS = ['3162', '3204', '3294', '3387', '3414'];
const EVENT_LIMIT = 1000;
type Window = { readonly repo: string; readonly until: number };
type Readable = Pick<Store, 'tasksIn' | 'events' | 'usage' | 'task'>;

const value = <T,>(result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error }): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const weightedUsage = (store: Readable, task: TaskRow) => {
  const rows = value(store.usage({ taskId: task.id, path: 'worker' })).filter((row) => row.role !== 'tester');
  const weightedTokens = rows.length === 0 ? null : rows.reduce((sum, row) => {
    if (![row.input, row.output, row.cacheRead, row.cacheWrite].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new Error(`invalid usage for task ${task.id}`);
    }
    return sum + spentOf(row, cachedInputRatio(row.model === '' ? null : row.model)).weighted;
  }, 0);
  return {
    weightedTokens,
    usageRows: rows.length,
    unnamedModelRows: rows.filter((row) => row.model === '').length,
    recordedWeightedTokens: task.tokensSpent ?? null,
  };
};

const finishedTasks = (store: Readable, window: Window) => {
  const rows = value(store.tasksIn(window.repo)).rows.filter((row) =>
    row.mode === 'implement' && row.room === '' && (row.state === 'done' || row.state === 'merged'));
  const missingCompletion: string[] = [];
  const tasks = rows.flatMap((task) => {
    const done = value(store.events(task.id, 1, ['task.done']))[0];
    if (done === undefined) { missingCompletion.push(task.id); return []; }
    if (done.at < window.until - WEEK_MS || done.at >= window.until) return [];
    return [{ id: task.id, finishedAt: new Date(done.at).toISOString(), ...weightedUsage(store, task) }];
  });
  return { tasks, missingCompletion };
};

const failures = (store: Readable) => FAILURE_IDS.map((id) => {
  const task = value(store.task(id));
  if (task === null) return { id, unavailable: 'task row missing' };
  const events = value(store.events(id, EVENT_LIMIT, ['task.failed', 'task.alert', 'worker.ended']));
  return {
    id, repo: task.repo, goalId: task.goalId, state: task.state, adapter: task.adapter,
    model: task.model, legs: task.legs ?? null, brief: task.brief, report: task.report,
    checkpoint: task.checkpoint, lastAction: task.lastAction, ...weightedUsage(store, task),
    events, eventsMayBeTruncated: events.length === EVENT_LIMIT,
  };
});

/** The figures the task budget itself compares (`tasks.tokens_spent`, the watch's lifetime count): the ledger's re-weighting
 *  above prices a cache read by the table's served model, and on 2026-11-03 read 1.6 to 1.7 times the watch's count for
 *  the same tasks. A row the watch never counted (0) is disclosed, not measured. */
const budgetCount = (tasks: readonly { readonly id: string; readonly recordedWeightedTokens: number | null }[]) => {
  const counted = tasks.flatMap((task) => (task.recordedWeightedTokens ?? 0) > 0 ? [task.recordedWeightedTokens ?? 0] : []).sort((a, b) => a - b);
  return {
    measured: counted.length,
    median: counted.length === 0 ? null : percentile(counted, 0.5),
    p90: counted.length === 0 ? null : percentile(counted, 0.9),
    above2M: counted.filter((n) => n > 2_000_000).length,
    uncounted: tasks.filter((task) => (task.recordedWeightedTokens ?? 0) <= 0).map((task) => task.id),
  };
};

/** Only store readers; missing usage/completion is disclosed rather than counted as zero. */
export const taskBudgetEvidence = (store: Readable, window: Window) => {
  if (!Number.isFinite(window.until)) throw new Error('end must be an ISO timestamp');
  const { tasks, missingCompletion } = finishedTasks(store, window);
  const measured = tasks.flatMap((task) => task.weightedTokens === null ? [] : [task.weightedTokens]).sort((a, b) => a - b);
  return {
    repo: window.repo,
    fromInclusive: new Date(window.until - WEEK_MS).toISOString(),
    untilExclusive: new Date(window.until).toISOString(),
    population: 'Non-room implement tasks currently done or merged in this exact repo; latest task.done in [from, until).',
    weighting: 'Whole-task worker ledger excluding tester, spentOf with cachedInputRatio for each served model; unnamed models use the existing default.',
    percentiles: 'Nearest rank: ceil(p * n), including the median.',
    eligible: tasks.length,
    measured: measured.length,
    median: measured.length === 0 ? null : percentile(measured, 0.5),
    p90: measured.length === 0 ? null : percentile(measured, 0.9),
    above2M: measured.filter((n) => n > 2_000_000).length,
    missingUsage: tasks.filter((task) => task.weightedTokens === null).map((task) => task.id),
    missingCompletion,
    budgetCount: budgetCount(tasks),
    tasks,
    failures: failures(store),
  };
};

/** Open once in reading mode: no migrations, task updates or credential-table reads. */
export const taskBudgetFile = (file: string, window: Window) => {
  const store = value(openStore(file, undefined, { reading: true }));
  try {
    return { source: resolve(file), ...taskBudgetEvidence(store, window) };
  } finally {
    store.close();
  }
};

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [file, repo, until] = process.argv.slice(2);
  if (file === undefined || repo === undefined) {
    process.stderr.write('usage: bun scripts/task-budget.mts <store.sqlite> <exact-repo-key> [end-ISO]\n');
    process.exitCode = 2;
  } else {
    try {
      const report = taskBudgetFile(file, { repo, until: until === undefined ? Date.now() : Date.parse(until) });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } catch (cause) {
      process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
      process.exitCode = 1;
    }
  }
}
