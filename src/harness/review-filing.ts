// A review's batch on record whole, before any of its parts is asked.
import { err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { ShortJobFiling } from '../memory/short-jobs.js';
import { savedRequest, sessionAsk, type ReviewerJob } from './review-session.js';
import { fileChild } from './accounting-parent.js';

export type PreparedAsk = { readonly job: ReviewerJob; readonly prompt: string; readonly tokens: number };
/** The batch's parts, each bound to the request of the work it reviews in the same commit (`accounting-parent.ts`). */
const withParents = (store: Store, filings: readonly ShortJobFiling[], parents: readonly (TaskRow | undefined)[]): Result<readonly string[], Error> => store.transaction(() => {
  const ids = store.addTasks(filings);
  if (!ids.ok) return ids;
  for (const [i, id] of ids.value.entries()) {
    const parent = parents[i];
    const bound = parent === undefined ? ok(id) : fileChild(store, parent, () => ok(id));
    if (!bound.ok) return bound;
  }
  return ids;
});
/** **A batch is on record whole before any part starts** (`review-batches.ts`): its parts were filed one by one as each
 *  read its files, so a restart between two left a batch recovery could never rebuild, and the review was lost. Every
 *  part's request is saved in one transaction; the ids come back in order, or undefined where the parts are direct calls. */
export const prepareReviewers = (asks: readonly PreparedAsk[]): Result<readonly string[] | undefined, string> => {
  const filings: ShortJobFiling[] = [];
  let store: Store | undefined;
  for (const a of asks) {
    const asked = sessionAsk(a.job, a.prompt, a.tokens);
    if (!asked.ok) return asked;
    if (asked.value === null) return ok(undefined);
    const request = savedRequest(asked.value.job, asked.value.brief);
    if (!request.ok) return request;
    store = asked.value.d.store;
    filings.push({ brief: request.value.originalRequest, mode: 'review', request: request.value });
  }
  if (store === undefined) return err('the batch has no reviewer requests');
  const filed = withParents(store, filings, asks.map((a) => a.job.of));
  return filed.ok ? filed : err(filed.error.message);
};
