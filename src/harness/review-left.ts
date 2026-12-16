// A finished task whose review a restart cut off: its last word is its own finish, and no verdict, waiver or note came
// after it. The next daemon asks that review again from the work as it stands (`review.ts recover`); nothing of the old
// ask is replayed, and until it is answered the task never reads as reviewed.
import { asMode } from '../core/intent.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { findingsOf, runningReview } from './findings.js';
import { pausedByOwner } from './park.js';
import { shortReview } from './review-session.js';
import { sentTo } from './round-check.js';

/** How long after a finish a restart still asks its review by itself: a day. Older work waits for `/review`. */
const LEFT_MS = 86_400_000;
const READ = 2000;

/** When each task last finished, where nothing settled it since. */
const unsettled = (store: Pick<Store, 'recent'>): ReadonlyMap<string, number> => {
  const read = store.recent(['task.done', 'task.reviewed', 'task.unreviewed', 'task.review-accepted'], READ, undefined, { at: Date.now() - LEFT_MS });
  const last = new Map<string, { readonly seq: number; readonly at: number; readonly done: boolean }>();
  for (const e of read.ok ? read.value : []) {
    if ('taskId' in e && typeof e.taskId === 'string' && e.seq > (last.get(e.taskId)?.seq ?? -1)) last.set(e.taskId, { seq: e.seq, at: e.at, done: e.type === 'task.done' });
  }
  return new Map([...last].flatMap(([id, e]) => (e.done ? [[id, e.at] as const] : [])));
};

/** A reviewer's own session is still on the task: it goes on by its row, and files its verdict at its end. */
export const sessionOut = (rows: readonly TaskRow[], id: string): boolean => runningReview(rows.filter((r) => !shortReview(r)), id) !== undefined;
/** A fix task is owed its round's end only while the task it fixes still has a must-fix it took (`round-check.ts`). */
const owesRound = (store: Store, row: TaskRow): boolean => row.reviewOf === null || sentTo(findingsOf(store, row.reviewOf), row.id).length > 0;
/** A goal the owner paused is asked nothing, no token spent on it, until a daemon finds it running again. */
const heldByOwner = (store: Store, row: TaskRow): boolean => {
  const goal = row.goalId === null ? null : store.goal(row.goalId);
  return goal !== null && goal.ok && goal.value !== null && pausedByOwner(goal.value);
};

/** Work finished on a branch of its own, and still the owner's to take. */
const builtWork = (r: TaskRow): boolean => r.state === 'done' && r.dismissedAt === 0 && (r.branch ?? '') !== '' && asMode(r.mode) === 'implement';

/** The finished work the last daemon left with its review unsaid, one whose review already said it read nothing left out. */
export const leftReviews = (store: Store): readonly string[] => {
  const ended = unsettled(store), rows = taskRows(store);
  return rows.filter((r) => ended.has(r.id) && builtWork(r) && r.review?.state !== 'failed' && !sessionOut(rows, r.id) && owesRound(store, r) && !heldByOwner(store, r)).map((r) => r.id);
};

/** The finished review session of this task's last finish: its answer is saved, and only its verdict is missing. */
export const answerLeft = (store: Store, row: TaskRow): TaskRow | undefined => {
  const at = unsettled(store).get(row.id);
  return at === undefined ? undefined : taskRows(store).findLast((r) => r.reviewOf === row.id && asMode(r.mode) === 'review' && !shortReview(r) && r.state === 'done' && r.dismissedAt === 0 && r.at >= at);
};
