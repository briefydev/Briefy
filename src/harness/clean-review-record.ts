// Stored clean findings describe history; a check receipt the code has moved past holds. None is a note on the row.
import type { Stamped } from '../core/events.js';
import { tryCatch } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { completionRequest, latestCompletion } from '../memory/task-completion.js';
import { goalWork } from '../memory/short-jobs.js';
import { findingsOf, reviewFinished } from './findings.js';
import { blockingIn, blockingOf } from './severity.js';
import { outOfCrew } from './crew.js';
import { fixesIn } from './fix-line.js';
import { identityOf } from '../workers/adapter.js';
import { reviewCheckFor, reviewCheckCurrent, reviewOwnerCurrent } from './clean-review.js';
import { inputBasis } from './task-completion.js';
import { currentReview, reviewedCodePath, reviewHead } from './review-state.js';

const eventReviewer = (store: Store, event: Stamped | undefined): string => {
  if (event?.type !== 'task.reviewed') return '';
  return event.reviewTaskId === '' ? event.adapter : identityOf(event.adapter, taskIn(store, event.reviewTaskId)?.model ?? null);
};
const HOLD = 'the clean code review has no current executed independent check; review the current work again';
const latestReview = (store: Store, taskId: string): Stamped | undefined => {
  const read = store.events(taskId, 1, ['task.reviewed']);
  if (!read.ok) throw read.error;
  return read.value[0];
};
const recorded = (store: Store, row: TaskRow): boolean => {
  if (blockingIn(findingsOf(store, row.id)).length !== 0) return false;
  if (row.review?.state === 'reviewed' || row.reviewFindings !== null) return true;
  const event = latestReview(store, row.id);
  if (event?.type === 'task.reviewed') return blockingOf(event) === 0;
  const rows = store.tasks();
  if (!rows.ok) throw rows.error;
  return reviewFinished(store, row.id);
};

const receiptCurrent = (store: Store, row: TaskRow, at: { readonly repo: string; readonly head: string }): boolean => {
  const event = latestReview(store, row.id);
  if (event?.type !== 'task.reviewed' || event.checkReceipt === undefined) return event?.type === 'task.reviewed';
  const by = eventReviewer(store, event);
  return reviewCheckFor(store, row, { receipt: event.checkReceipt, ...at, by });
};
type CacheSnapshot = { readonly request: string; readonly review: string };
const reviewState = (row: TaskRow): string => JSON.stringify([row.review, row.reviewFindings]);
const cacheCurrent = (store: Store, row: TaskRow, at: CacheSnapshot): boolean => {
  const live = taskIn(store, row.id);
  return live !== undefined && reviewOwnerCurrent(store, row) && reviewState(live) === at.review && inputBasis(store, row.id).request === at.request;
};
const cacheSnapshot = (store: Store, row: TaskRow): CacheSnapshot | null => {
  const request = inputBasis(store, row.id).request;
  const at = { request, review: reviewState(row) };
  return request === completionRequest(store, row) && cacheCurrent(store, row, at) ? at : null;
};
const liveReceiptHold = (store: Store, row: TaskRow, at: { readonly repo: string; readonly head: string; readonly path: string | undefined }): string | null => {
  const live = taskIn(store, row.id);
  if (live?.at !== row.at) return HOLD;
  return at.path === undefined || (live.review?.upTo === at.head && receiptCurrent(store, live, { repo: at.repo, head: at.head })) ? null : HOLD;
};
const currentReceiptHold = async (store: Store, repo: string, row: TaskRow): Promise<string | null> => {
  if (row.review?.state === 'failed') return HOLD;
  const head = await reviewHead(repo, row);
  if (!head.ok) return HOLD;
  const path = await reviewedCodePath(repo, row.base, head.value);
  if (!path.ok || !(await currentReview(repo, row, head.value)).ok) return HOLD;
  return liveReceiptHold(store, row, { repo, head: head.value, path: path.value });
};
/** No receipt is created here. Missing old proof holds; an actual prose-only diff retains its contract. */
export const cachedCleanReviewHold = async (store: Store, repo: string, source: TaskRow, options: { readonly claimed?: true; readonly delivery?: true } = {}): Promise<string | null> => {
  const result = await tryCatch(async () => {
    // Board listings expose live rows; capture their authority before the first asynchronous read.
    const row = { ...source };
    if (options.claimed !== true && !recorded(store, row)) return null;
    const snapshot = cacheSnapshot(store, row);
    if (snapshot === null) return HOLD;
    const completion = options.delivery === true ? latestCompletion(store, row.id) : undefined;
    if (completion !== undefined && completion.disposition !== 'passing') return null;
    if (!cacheCurrent(store, row, snapshot)) return HOLD;
    const held = await currentReceiptHold(store, repo, row);
    return cacheCurrent(store, row, snapshot) ? held : HOLD;
  });
  return result.ok ? result.value : HOLD;
};


/** Bind current review state and receipt validity into the existing synchronous publication-control fingerprint. */
export const reviewRecordBasis = (store: Store, row: TaskRow): string => {
  const event = latestReview(store, row.id);
  const by = eventReviewer(store, event);
  const valid = event?.type === 'task.reviewed' && event.checkReceipt !== undefined && reviewCheckCurrent(store, event.checkReceipt, row.review?.upTo, by);
  return JSON.stringify([row.review, row.reviewFindings, event ?? null, valid]);
};
type PublicationReview = { readonly workId: string; readonly head: string; readonly evidence: string | undefined };
const publicationReviewRows = (store: Store, at: PublicationReview): readonly TaskRow[] => {
  const rows = store.tasks();
  if (!rows.ok) throw rows.error;
  if (at.workId.startsWith('g')) return rows.value.filter((row) => goalWork(row, at.workId) && row.reviewOf === null && !outOfCrew(row));
  const own = rows.value.find((row) => row.id === at.workId);
  if (own === undefined) throw new Error('publication work is missing');
  const selected = fixesIn(rows.value, at.workId).filter((row) => {
    const proof = latestCompletion(store, row.id);
    return proof?.head === at.head && proof.receipt === at.evidence;
  });
  return [own, ...selected];
};
export const publicationReviewBasis = (store: Store, at: PublicationReview): string =>
  JSON.stringify(publicationReviewRows(store, at).map((row) => [row.id, row.at, reviewRecordBasis(store, row)]));
/** Publication does not turn a stored clean review into proof; only the completion's selected fix can add a hold. */
export const cachedPublicationReviewHold = async (store: Store, repo: string, at: PublicationReview): Promise<string | null> => {
  const read = await tryCatch(async () => {
    for (const row of publicationReviewRows(store, at)) {
      const held = await cachedCleanReviewHold(store, repo, row, { delivery: true });
      if (held !== null) return `task #${row.id}: ${held}`;
    }
    return null;
  });
  return read.ok ? read.value : HOLD;
};
