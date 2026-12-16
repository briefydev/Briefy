// A finished task whose review a restart cut off: no verdict, waiver or note came after its finish. The next daemon asks
// that review again from the work as it stands (`review.ts recover`), and until then the task never reads as reviewed.
import type { EventBus } from '../core/events.js';
import { asMode } from '../core/intent.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { findingsOf, runningReview } from './findings.js';
import { fixedIn } from './fix-line.js';
import { pausedByOwner } from './park.js';
import { reviewMissing } from './reviewed.js';
import { shortReview } from './review-session.js';
import { sentTo } from './round-check.js';
import { reviewFailed } from './severity.js';

/** How long after a finish a restart still asks its review by itself: a day. Older work waits for `/review`. */
const LEFT_MS = 86_400_000, READ = 2000;

/** When each task last finished, where nothing settled it since. */
const unsettled = (store: Pick<Store, 'recent'>): ReadonlyMap<string, number> => {
  const read = store.recent(['task.done', 'task.reviewed', 'task.unreviewed', 'task.review-accepted'], READ);
  const last = new Map<string, { readonly seq: number; readonly at: number; readonly done: boolean }>();
  for (const e of read.ok ? read.value : []) {
    if ('taskId' in e && typeof e.taskId === 'string' && e.seq > (last.get(e.taskId)?.seq ?? -1)) last.set(e.taskId, { seq: e.seq, at: e.at, done: e.type === 'task.done' });
  }
  return new Map([...last].flatMap(([id, e]) => (e.done ? [[id, e.at] as const] : [])));
};

/** A reviewer's own session is still on the task: it goes on by its row, and files its verdict at its end. */
export const sessionOut = (rows: readonly TaskRow[], id: string): boolean => runningReview(rows.filter((r) => !shortReview(r)), id) !== undefined;
/** A fix task is owed its round's end only while the task it fixes still has a must-fix it took (`round-check.ts`); a
 *  fix filed after a reviewer's session points at that session's row, and its findings are the task's. */
const owesRound = (store: Store, row: TaskRow): boolean => {
  const of = fixedIn(store, row);
  return of === null || sentTo(findingsOf(store, of.id), row.id).length > 0;
};
/** Its finish ends a fix round, which no model reads: a fix task's own, or the writer's session the verdict sent it back to. */
const roundOut = (store: Store, row: TaskRow): boolean => {
  if (fixedIn(store, row) !== null) return true;
  const last = store.events(row.id, 1, ['task.reviewed']), e = last.ok ? last.value.at(-1) : undefined;
  return e?.type === 'task.reviewed' && e.inSession === true && sentTo(findingsOf(store, row.id), undefined).length > 0;
};
/** A goal the owner paused is asked nothing, no token spent on it, until a daemon finds it running again. */
const heldByOwner = (store: Store, row: TaskRow): boolean => {
  const goal = row.goalId === null ? null : store.goal(row.goalId);
  return goal !== null && goal.ok && goal.value !== null && pausedByOwner(goal.value);
};

/** Work finished on a branch of its own, and still the owner's to take. */
const builtWork = (r: TaskRow): boolean => r.state === 'done' && r.dismissedAt === 0 && (r.branch ?? '') !== '' && asMode(r.mode) === 'implement';

/** The finished work the last daemon left with its review unsaid, but one whose review already said it read nothing. Past
 *  `LEFT_MS` nothing new is bought: a saved answer is still read, a round still ended, and a review of this finish with neither is said unread, once. */
export const leftReviews = (store: Store, bus: Pick<EventBus, 'emit'>): readonly string[] => {
  const ended = unsettled(store), rows = taskRows(store), late = (r: TaskRow): boolean => Date.now() - (ended.get(r.id) ?? 0) > LEFT_MS;
  const left = rows.filter((r) => ended.has(r.id) && builtWork(r) && r.review?.state !== 'failed' && !sessionOut(rows, r.id) && owesRound(store, r) && !heldByOwner(store, r));
  const asked = (r: TaskRow): TaskRow | undefined => rows.findLast((x) => x.reviewOf === r.id && asMode(x.mode) === 'review' && x.at >= (ended.get(r.id) ?? 0) && x.dismissedAt === 0);
  const past = left.filter((r) => late(r) && asked(r)?.state !== 'done' && !roundOut(store, r));
  for (const r of past) {
    const job = asked(r); if (job === undefined) continue;
    const detail = reviewMissing({ taskId: r.id, reviewTaskId: job.id, why: 'Briefy stopped before it ended, over a day ago' });
    store.updateTask(r.id, { review: reviewFailed(r.review), lastAction: detail });
    bus.emit({ type: 'task.alert', taskId: r.id, kind: 'declared', detail });
  }
  return left.filter((r) => !past.includes(r)).map((r) => r.id);
};

/** The finished review session of this task's last finish: its answer is saved, and only its verdict is missing. */
export const answerLeft = (store: Store, row: TaskRow): TaskRow | undefined => {
  const at = unsettled(store).get(row.id);
  return at === undefined ? undefined : taskRows(store).findLast((r) => r.reviewOf === row.id && asMode(r.mode) === 'review' && !shortReview(r) && r.state === 'done' && r.dismissedAt === 0 && r.at >= at);
};
