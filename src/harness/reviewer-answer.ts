// A restarted reviewer caller joins the saved request, including its linked replacements.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { LEFT_BEHIND, pendingJob, type ShortJobRequest } from '../memory/short-jobs.js';
import type { Store, TaskRow } from '../memory/store.js';
import { followRequest, kept } from './job-request.js';
import { pausedBy } from './legs.js';

export const REVIEW_REFUSAL = 'review refused: ';
/** Spend refusals need a new allowance or repaired evidence, not a worker slot. End the review without buying
 * a fallback session; keep the paused worker row and its request's usual carry-on path. */
export const reviewerRefusal = (id: string, why: string): string | null =>
  why.startsWith('spend allowance unavailable:') || why.startsWith('— held') ? `${REVIEW_REFUSAL}reviewer #${id} could not run — ${why}` : null;

export const reviewerLeaf = (store: Store, original: TaskRow): Result<TaskRow, string> => followRequest(store, original, 'reviewer');

export const sameInput = (a: ShortJobRequest, b: ShortJobRequest): boolean =>
  a.originalRequest === b.originalRequest && a.operation === b.operation &&
  a.targetId === b.targetId && a.fixId === b.fixId && a.goalId === b.goalId &&
  a.inputState.head === b.inputState.head && a.inputState.from === b.inputState.from &&
  a.inputState.reviewInput === b.inputState.reviewInput && a.inputState.targetHead === b.inputState.targetHead && a.inputState.against === b.inputState.against;

export const originalReviewer = (store: Store, request: ShortJobRequest, replay?: TaskRow): Result<TaskRow | undefined, string> => {
  if (replay !== undefined) return reviewerLeaf(store, replay);
  const read = store.tasks();
  if (!read.ok) return err(read.error.message);
  const root = read.value.find((r) => (r.summary === LEFT_BEHIND || kept(store, r)) && r.shortRequest !== undefined && sameInput(r.shortRequest, request));
  return root === undefined ? ok(undefined) : reviewerLeaf(store, root);
};

/** Listen before inspecting the chain; linking and completion can both wake this caller. */
export const awaitReviewer = (store: Store, bus: EventBus, original: TaskRow, stopped?: AbortSignal): Promise<Result<TaskRow, string>> => new Promise((resolve, reject) => {
  const release = (): void => { off(); stopped?.removeEventListener('abort', stop); };
  const finish = (result: Result<TaskRow, string>): void => { release(); resolve(result); };
  const stop = (): void => { release(); reject(new Error('the review loop is stopped')); };
  const check = (): void => {
    const read = store.task(original.id);
    if (!read.ok) { finish(err(read.error.message)); return; }
    if (read.value === null) { finish(err(`missing reviewer request #${original.id}`)); return; }
    const leaf = reviewerLeaf(store, read.value);
    if (!leaf.ok) { finish(leaf); return; }
    const refusal = leaf.value.state === 'paused' ? reviewerRefusal(leaf.value.id, pausedBy(leaf.value.summary) ?? leaf.value.summary) : null;
    if (refusal !== null) { finish(err(refusal)); return; }
    if (pendingJob(leaf.value)) return;
    if (leaf.value.state === 'failed') { finish(err(leaf.value.summary)); return; }
    if (leaf.value.state !== 'done') return;
    finish(leaf);
  };
  const off = bus.subscribe(check);
  stopped?.addEventListener('abort', stop, { once: true });
  if (stopped?.aborted === true) stop();
  else check();
});
