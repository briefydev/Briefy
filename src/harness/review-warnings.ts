// The preflight and completed review share one independence warning per task.
import type { EventBus } from '../core/events.js';
import type { TaskRow } from '../memory/store.js';
import { collide, identityOf, sameModel, splitIdentity } from '../workers/adapter.js';
import { independentReviewModel } from './review-session.js';

/** A model whose identity is unknown fails closed. A fallback may have reviewed its own work. */
const selfReview = (reviewed: TaskRow, review: TaskRow): boolean => review.adapter !== null && reviewed.adapter !== null && (collide(identityOf(reviewed.adapter, reviewed.model), identityOf(review.adapter, review.model)) || (reviewed.model !== null && review.model !== null && !independentReviewModel(reviewed, review)));
type Warnings = { readonly before: (row: TaskRow) => void; readonly after: (reviewed: TaskRow, review: TaskRow) => void };
export const reviewWarnings = (o: { readonly bus: EventBus; readonly reviewerFor: (against: string) => string }): Warnings => {
  const warned = new Set<string>();
  return {
    // Disclose the clash before spending, and again after fallback only if it was not already disclosed.
    before: (row) => {
      const wrote = row.adapter === null ? '' : identityOf(row.adapter, row.model);
      const reviewer = wrote === '' ? '' : o.reviewerFor(wrote);
      if (wrote === '' || reviewer === '' || !(collide(wrote, reviewer) || sameModel(splitIdentity(wrote).model, splitIdentity(reviewer).model))) return;
      warned.add(row.id);
      o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'model-mismatch', detail: `the chosen reviewer is ${reviewer}, which wrote this — this review is not independent; /role reviewer <adapter:model> names another, /review off skips it` });
    },
    after: (reviewed, review) => {
      if (!selfReview(reviewed, review) || warned.has(reviewed.id)) return;
      o.bus.emit({ type: 'task.alert', taskId: reviewed.id, kind: 'model-mismatch', detail: `reviewed by ${identityOf(review.adapter ?? '', review.model)}, the model that wrote it — this review is not independent; /role reviewer <adapter:model> names another` });
    },
  };
};
