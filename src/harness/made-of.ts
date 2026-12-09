// **What a task made, as the daemon reads it** (`core/made.ts madeBy`): off the store, the task's own events — a fix
// carried onto its branch is written there as it is carried (`kept-saved.ts carriedDraft`).
import { madeBy, MADE_TYPES, type Made } from '../core/made.js';
import type { Store } from '../memory/store.js';

/** How many of a task's events a record reads: the newest, a task's whole life. */
const MADE_READ = 200;

export const madeOf = (store: Pick<Store, 'events'>, taskId: string): Made => {
  const read = store.events(taskId, MADE_READ, MADE_TYPES);
  return madeBy(read.ok ? read.value : [], taskId);
};
