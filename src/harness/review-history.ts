import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Stamped } from '../core/events.js';
// The existing loop's durable verdicts; an owner amendment changes disposition, never the round count.
import { err, ok, type Result } from '../core/result.js';
import { fixedIn, fixesIn, REVIEW_FEEDBACK } from './fix-line.js';

export type Decision = Extract<Stamped, { readonly type: 'task.review-decision' }>;
export type Round = Extract<Stamped, { readonly type: 'task.reviewed' }>;
export type Snapshot = Omit<Decision, 'seq' | 'at' | 'repo'>;
/** `starts`: when each leg of the chain's own work began, by `seq` — the task's and its fixes', never a reviewer's. */
export type History = { readonly rounds: readonly Round[]; readonly starts: readonly number[]; readonly decision?: Decision };

export const reviewSubject = (store: Store, row: TaskRow, history: History): TaskRow =>
  taskIn(store, history.rounds.at(-1)?.taskId ?? row.id) ?? row;

export const reviewAttemptFailure = (e: Stamped): string | undefined => {
  if (e.type === 'task.failed') return e.message;
  if (e.type !== 'task.alert') return undefined;
  if (e.kind === 'no-start' && e.detail.startsWith(REVIEW_FEEDBACK)) return e.detail;
  return e.kind === 'declared' && e.detail.startsWith('review: task #') && e.detail.includes('did not read the change') ? e.detail : undefined;
};

/** Count the chain's verdicts, including direct fix reviews. Read errors authorize nothing. */
export const reviewHistory = (store: Store, id: string): Result<History, string> => {
  const row = taskIn(store, id);
  const root = row === undefined ? id : (fixedIn(store, row) ?? row).id;
  const all = store.tasks();
  if (!all.ok) return err(all.error.message);
  const ids = [root, ...fixesIn(all.value, root).map((r) => r.id)];
  const events: Stamped[] = [];
  for (const key of ids) {
    const read = store.events(key, Number.MAX_SAFE_INTEGER, ['task.reviewed', 'task.review-decision', 'task.started']);
    if (!read.ok) return err(read.error.message);
    events.push(...read.value);
  }
  events.sort((a, b) => a.seq - b.seq);
  const decision = events.findLast((e): e is Decision => e.type === 'task.review-decision');
  return ok({ rounds: events.filter((e): e is Round => e.type === 'task.reviewed' && e.amended !== true), starts: events.filter((e) => e.type === 'task.started').map((e) => e.seq), ...(decision === undefined ? {} : { decision }) });
};
