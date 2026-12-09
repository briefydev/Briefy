// A review whose answer is saved and whose verdict is not: the daemon that was to publish it stopped in between.
import { asMode } from '../core/intent.js';
import type { EventBus } from '../core/events.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { quickReview, untaken, type RecoveryRequest } from './job-request.js';
import { ASKED_AGAIN } from '../memory/short-jobs.js';
import { git, homeOf } from './landed.js';
import { endLeftShortJobs, shortReview } from './review-session.js';
import { reviewFailed } from './severity.js';

export type OwedReview = { readonly target: TaskRow; readonly answer: TaskRow };
type Told = { readonly store: Pick<Store, 'task' | 'updateTask'>; readonly bus: Pick<EventBus, 'emit'>; readonly repo: string };
/** What says a task's review is over, or that newer work of it is to be read instead. */
const SETTLED = ['task.done', 'task.reviewed', 'task.unreviewed'] as const;
const HISTORY = 100;

/** A finished task whose review has not already been said to have read nothing (`review.ts sayNoReview`). */
const finishedWork = (r: TaskRow): boolean => r.state === 'done' && r.dismissedAt === 0 && r.review?.state !== 'failed';
/** A row whose answer is a task's whole verdict or a part of it: its session, or its quick review's findings job. */
const answers = (r: TaskRow): boolean => asMode(r.mode) === 'review' && r.reviewOf !== null && (quickReview(r) || !shortReview(r));
/** Its request was captured when it was filed (`clean-review.ts referenceReviewInput`), and nothing settled the task since.
 *  A review whose capture is not in the events any more is an old one, and is left as it is. */
const unsettled = (store: Pick<Store, 'events'>, target: TaskRow, answer: TaskRow): boolean => {
  const read = store.events(target.id, HISTORY, [...SETTLED, 'review.priced']);
  if (!read.ok) throw read.error;
  const asked = read.value.findLastIndex((e) => e.type === 'review.priced' && e.reviewTaskId === answer.id && e.inputReceipt !== undefined);
  return asked !== -1 && read.value.slice(asked).every((e) => e.type === 'review.priced');
};

/** **An answer nobody published** (#4778, 2026-11-18: a restart while its review's must-fix was being proved left it
 *  done, unread and free to merge). Its newest review is done, and the events say nothing settled the task since. */
const owedReviews = (store: Pick<Store, 'events'>, rows: readonly TaskRow[], targetId?: string): readonly OwedReview[] => {
  const targets = new Map(rows.filter((r) => (targetId === undefined || r.id === targetId) && finishedWork(r)).map((r) => [r.id, r]));
  const newest = new Map<string, TaskRow>();
  for (const r of rows) {
    const had = newest.get(r.reviewOf ?? '');
    if (targets.has(r.reviewOf ?? '') && answers(r) && (had === undefined || Number(had.id) < Number(r.id))) newest.set(r.reviewOf ?? '', r);
  }
  return [...newest].flatMap(([id, answer]) => {
    const target = targets.get(id);
    return target !== undefined && answer.state === 'done' && answer.dismissedAt === 0 && unsettled(store, target, answer) ? [{ target, answer }] : [];
  });
};
export const owedReview = (store: Pick<Store, 'events'>, rows: readonly TaskRow[], targetId: string): OwedReview | undefined => owedReviews(store, rows, targetId)[0];

/** Whether the branch a task lands on already holds its change, as it is or by another road: merging it would change nothing. */
const alreadyLanded = async (d: Pick<Told, 'repo'> & { readonly store: Pick<Store, 'byKind'> }, row: TaskRow): Promise<string> => {
  const onto = row.landsOn ?? (await homeOf(d.store, d.repo));
  if (onto === '' || (row.branch ?? '') === '') return '';
  const [merged, tip] = await Promise.all([git(d.repo, ['merge-tree', '--write-tree', `refs/heads/${onto}`, `refs/heads/${row.branch ?? ''}`]), git(d.repo, ['rev-parse', `refs/heads/${onto}^{tree}`])]);
  return merged.ok && tip.ok && merged.value.trim() === tip.value.trim() ? onto : '';
};
/** How long after a review was filed a restart still publishes its saved answer: a day. */
const OWED_MS = 86_400_000;
/** Why a saved answer is not published by itself, '' where it is: old work, and work landed by another road, starts no
 *  repair nobody asked for (#4778, six days old and on main by another task, would have). */
export const overtaken = async (d: Pick<Told, 'repo'> & { readonly store: Pick<Store, 'byKind'> }, { target, answer }: OwedReview): Promise<string> => {
  if (Date.now() - answer.at > OWED_MS) return `task #${answer.id} was asked to read this change over a day ago, and no verdict came of it`;
  const onto = await alreadyLanded(d, target);
  return onto === '' ? '' : `${onto} already holds this change, and no verdict came of task #${answer.id}`;
};

/** The review said lost on the row, once, with the command that asks for another; `/merge` asks first, as it does of any
 *  review that read nothing (`merge-wait.ts`). */
export const sayLost = (d: Pick<Told, 'store' | 'bus'>, taskId: string, why: string): void => {
  const detail = `review: lost at a restart — ${why} · /review ${taskId} again buys another`;
  // Said of the finished work alone: one resumed, landed or dropped while the branches were read has moved on.
  const row = taskIn(d.store, taskId);
  if (row?.state !== 'done' || row.lastAction === detail) return;
  d.store.updateTask(taskId, { review: reviewFailed(row.review), lastAction: detail });
  d.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail });
};

/** A prover of a first verdict: its answer is read by that verdict alone. */
export const firstProof = (r: TaskRow): boolean => r.operation === 'review' && r.targetId !== null && r.inputState?.answer === 'notes';
/** The provers filed for a task's verdict since its review was. */
export const filedProvers = (rows: readonly TaskRow[], targetId: string, since: number): readonly TaskRow[] =>
  rows.filter((r) => firstProof(r) && r.targetId === targetId && r.at >= since);
const NOBODY = 'ended: the verdict it was for is not coming';
/** Provers whose verdict is not coming: one waiting never starts, and one that was cut is not asked again. */
export const endProvers = (d: Pick<Told, 'store' | 'bus'>, provers: readonly TaskRow[]): void => {
  for (const r of provers) {
    if (!untaken(r)) { d.store.updateTask(r.id, { summary: ASKED_AGAIN }); continue; }
    const ended = d.store.updateTask(r.id, { state: 'failed', fromStates: ['queued', 'paused'], summary: NOBODY });
    if (ended.ok) d.bus.emit({ type: 'task.failed', taskId: r.id, message: NOBODY });
  }
};

/** The reviews the last daemon left: those whose short jobs it cut or kept, and those it had the answer of. */
export const leftReviews = (store: Pick<Store, 'tasks' | 'writeRowEvent' | 'close' | 'events'>, bus: Pick<EventBus, 'inject'>): readonly RecoveryRequest[] => {
  const left = endLeftShortJobs(store, bus);
  const read = store.tasks();
  if (!read.ok) throw read.error;
  return [...new Set([...left, ...owedReviews(store, read.value).map((o) => o.target.id)])];
};
