// **A waiting row's typed wait, read off the kept row** (front-door E4): the row is what a restart keeps whole, so the board
// row and the `task.row` that says it carry the wait from it — after a restart as before one — without a column. Each
// kind is read back by the file that writes its words (`limits.ts heldOf`/`blockedOf`, `words.ts afterOf`, `quota.ts
// quotaWaiting`, `park.ts dayHeld`), never by a reading of prose here; the live `task.alert` carries the same type from
// where it is set (`gate.ts`, `goal-waits.ts`, `merge-queue.ts`), and `row-wait.test.ts` holds the two to one answer.
// Two holds the row alone does not keep: a card is the asker's (`asker.pending()`), so a reader that has one passes its
// open cards in; and work in the merge queue is a `done` row still carrying the commit it waits with (`merge-queue.ts`
// clears `landed` when the queue sends it back, and a landing makes the row `merged`).
import { blockedOf, heldOf, QUEUED } from '../core/limits.js';
import { waitFor, type Wait } from '../core/wait.js';
import { afterOf } from '../core/words.js';
import type { TaskRow } from '../memory/store-tasks.js';
import { idsOf } from './landing.js';
import { queueRef } from './merge-queue.js';
import { dayHeld } from './park.js';
import { quotaWaiting } from './quota.js';
import { vendorWaiting } from './silence.js';

/** A queued row's wait, by the line its waiting wrote; undefined for a row on its way to a worker (`starting`, a spec). */
const queuedWait = (line: string): Wait | undefined => {
  const after = afterOf(line);
  if (after.length > 0) return waitFor.dependency(after);
  if (heldOf(line) !== null) return waitFor.held('');
  if (line.startsWith(QUEUED)) return waitFor.capacity(blockedOf(line));
  return quotaWaiting(line) ? waitFor.quota() : undefined;
};

/** The open cards by the task each holds, from `asker.pending()`: a card no task raised holds none. */
export type OpenCards = ReadonlyMap<string, string>;
export const cardsOf = (pending: readonly { readonly questionId: string; readonly taskId?: string | undefined }[]): OpenCards =>
  new Map(pending.flatMap((q) => (q.taskId === undefined || q.taskId === '' ? [] : [[q.taskId, q.questionId] as const])));

/** A row that is over: no card or queue holds it any more. */
const OVER: ReadonlySet<string> = new Set(['merged', 'failed', 'dismissed']);

type Waiting = Pick<TaskRow, 'id' | 'state' | 'lastAction' | 'summary' | 'dependsOn' | 'landed'>;

/** Done work the merge queue holds: its commit kept on the row until it lands or comes back. */
const inQueue = (row: Waiting): Wait | undefined => (row.landed === null || row.landed === '' ? undefined : waitFor.evidence(queueRef({ id: row.id, kind: 'task' })));

const runningWait = (line: string): Wait | undefined => {
  const vendor = vendorWaiting(line);
  return vendor === null ? undefined : waitFor.vendor(vendor);
};

/** What holds this row and what lifts it, or undefined for a row that is not waiting: a card open on it waits on you
 *  whatever else would hold it, a pause on a `/resume` (the day's ceiling is a quota of the owner's), a row a failed
 *  predecessor blocked on the tasks it depends on, and done work in the merge queue on the queue's full run. */
export const rowWait = (row: Waiting, cards: OpenCards = new Map()): Wait | undefined => {
  const card = OVER.has(row.state) ? undefined : cards.get(row.id);
  if (card !== undefined) return waitFor.card(card);
  if (row.state === 'done') return inQueue(row);
  if (row.state === 'paused') return dayHeld(row) ? waitFor.day() : waitFor.held('');
  if (row.state === 'blocked') return waitFor.dependency(idsOf(row.dependsOn));
  if (row.state === 'running') return runningWait(row.lastAction);
  return row.state === 'queued' ? queuedWait(row.lastAction) : undefined;
};
