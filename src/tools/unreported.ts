// **A task with no report still has something to say**: one that was stopped, failed or paused never wrote one, so its
// report is what its row, its checkout and its worker's own words hold.
import { err, ok, type Result } from '../core/result.js';
import { namesTask } from '../core/task-name.js';
import { redSaid, taskOutcome, taskWord } from '../core/words.js';
import { FAILED_STATES } from '../harness/landing.js';
import { reportOf } from '../harness/results.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { leftIn } from './board.js';

/** The worker's last lines a report shows, and how many of its messages are read for them. */
const LAST_LINES = 12;
const MESSAGES_READ = 20;

const lastWords = (store: Store, id: string): readonly string[] => {
  const heard = store.events(id, MESSAGES_READ, ['worker.text']);
  const last = (heard.ok ? heard.value : []).findLast((e) => e.type === 'worker.text' && e.text.trim() !== '');
  if (last?.type !== 'worker.text') return [];
  const lines = last.text.trim().split('\n'), cut = lines.length - LAST_LINES;
  return ['its worker’s last words:', ...(cut > 0 ? [`(${String(cut)} earlier lines not shown — the pane of #${id} has them)`] : []), ...lines.slice(-LAST_LINES)];
};

const unreported = async (store: Store, row: TaskRow): Promise<string> => [
  `#${row.id} is ${taskWord(row)} — it has written no report`,
  ...(row.summary === '' ? [] : [row.summary]),
  ...(row.lastAction === '' || row.lastAction === row.summary ? [] : [`last: ${row.lastAction}`]),
  // A task still at work has left nothing: its files are the ones it is writing.
  ...(row.state === 'paused' || FAILED_STATES.has(row.state) ? await leftIn(row) : []),
  ...(row.branch === null || row.branch === '' ? [] : [`branch: ${row.branch}`]),
  ...lastWords(store, row.id),
].join('\n');

/** A task's or a goal's report, or, for a task that wrote none, what there is of it. */
export const reportSaid = async (store: Store, id: string): Promise<Result<string, string>> => {
  const row = store.task(id.replace(/^#/u, ''));
  return row.ok && row.value !== null && (row.value.report ?? '') === '' ? ok(await unreported(store, row.value)) : reportOf(store, id);
};

/** The task a number names, `12` or `#12`, where it is this repo's or was kept with no repo. */
const taskHere = (store: Store, query: string, repo: string): TaskRow | null => {
  const row = taskIn(store, query.replace(/^#/u, ''));
  return row !== undefined && ['', repo].includes(row.repo ?? '') ? row : null;
};

/** Why a task stands where it does: its state with its reason, what it did last, and the checks its newest merge found
 *  red. A handle that is no task here is refused, never searched for as words. Null where `query` is no handle. */
export const taskWhy = (store: Store, query: string, repo: string): Result<string, string> | null => {
  if (!namesTask(query, [])) return null;
  const row = taskHere(store, query, repo);
  if (row === null) return err(`no task ${query} here`);
  const newest = store.events(row.id, 1, ['task.verified', 'merge.red', 'task.merged']);
  const red = newest.ok ? newest.value[0] : undefined;
  const last = row.lastAction === '' || row.lastAction === row.summary ? [] : [`last: ${row.lastAction}`];
  return ok([`#${row.id} ${row.summary === '' ? taskWord(row) : taskOutcome(row)}`, ...last, ...(red?.type === 'merge.red' ? [`checks: ${redSaid(red)}`] : [])].join('\n'));
};
