// **Nothing finished sits still unsaid** (the owner, 2026-09-25: "made briefy a dependable above all"). Full-auto's
// promise is that finished work ends where a person can see it: merged, a PR open, or a closing word saying why not.
// Every hole the proof run found — a fixed page nobody re-read, a repo left in shadow, a PR lost to an outage — was a
// road that simply ended, and each was found by a person noticing, minutes later. This is the supervisor for the roads
// nobody has found yet: a task that finished under full-auto and has, ten minutes on, been neither taken nor spoken
// of — with nothing still at work on it — gets the closing word itself, once, and the chat hears it.
import type { EventBus, Stamped } from '../core/events.js';
import { asMode } from '../core/intent.js';
import { WORK_OVER, taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { Profile } from './modes.js';
import { fixesWhat } from './fix-line.js';

const STUCK_MS = 600_000;
const EVERY_MS = 60_000;
const MS_PER_MINUTE = 60_000;

/** What ends a finished task's road where a person can see it — or starts it again. A `declared` word ends it only
 *  where the row carries it too: a review that read nothing leaves its `/review N again` there (`review.ts
 *  sayNoReview`), while a word said only to the room — the review's size as it starts — leaves the road open. */
const closes = (store: Store, e: Stamped): string | null => {
  if (e.type === 'task.merged' || e.type === 'task.started' || e.type === 'task.failed') return e.taskId;
  if (e.type !== 'task.alert') return null;
  if (e.kind === 'no-take' || e.kind === 'pr') return e.taskId;
  return onRow(e, taskIn(store, e.taskId)?.lastAction) ? e.taskId : null;
};

/** Whether a `declared` word is the row's own, and so an ending: the chat's held done line reads it the same way
 *  (`front-wake.ts reviewing`) — the review's size, said as it starts, let #15's done line and its `/merge` out before
 *  its review (the sixth walk, 2026-11-29). */
export const onRow = (e: { readonly kind: string; readonly detail: string }, lastAction: string | undefined): boolean => e.kind === 'declared' && lastAction === e.detail;

/** A merge-queue hold keeps the finish time until the queue sends the task back or its road closes. */
const queueHolds = (e: Extract<Stamped, { type: 'task.alert' }>, task: { readonly queued: boolean }): boolean => {
  if (e.kind === 'queue-out') return false;
  return task.queued || (e.kind === 'queued' && e.wait?.on.startsWith('queue/') === true);
};

/** A review or a fix of this task still running: the road has not ended, it is being walked. */
const walked = (all: readonly TaskRow[], id: string): boolean => all.some((r) => !WORK_OVER.has(r.state) && (r.reviewOf === id || fixesWhat(all, r)?.id === id));

/** The id of work asked for that just finished under full-auto, or null. */
const finishedWork = (store: Store, e: Stamped, profile: () => Profile): string | null => {
  if (e.type !== 'task.done' || e.reviewOf !== null || profile() !== 'full-auto') return null;
  const row = taskIn(store, e.taskId);
  // A goal's task is the goal's to land and to say (`dispose-goal.ts`), the repairs of its merges (`landing.ts`) too: none
  // is ever a PR or a /merge of its own.
  return row?.goalId === null && asMode(row.mode) === 'implement' ? e.taskId : null;
};

export const stuckLine = (id: string, minutes: number, { origin }: { readonly origin: boolean }): string => `stuck — finished ${String(minutes)} min ago, and nothing has taken it or said why${origin ? ` · /pr ${id} opens its PR` : ''} · /merge ${id} lands it here`;

export type StuckWatch = { readonly tick: () => Promise<void>; readonly stop: () => void };

export const watchStuck = (o: { readonly store: Store; readonly bus: EventBus; readonly profile: () => Profile; /** Whether the repo has an origin a pull request could go to. */ readonly origin: () => Promise<boolean>; readonly now?: () => number; readonly everyMs?: number }): StuckWatch => {
  const now = o.now ?? Date.now;
  /** Work asked for that finished under full-auto, by id, and when. */
  const finished = new Map<string, { readonly at: number; readonly queued: boolean }>();
  const off = o.bus.subscribe((e) => {
    const closed = finished.size === 0 ? null : closes(o.store, e);
    if (closed !== null) finished.delete(closed);
    if (e.type === 'task.alert') {
      const task = finished.get(e.taskId);
      if (task !== undefined) finished.set(e.taskId, { ...task, queued: queueHolds(e, task) });
    }
    const done = finishedWork(o.store, e, o.profile);
    if (done !== null) finished.set(done, { at: now(), queued: false });
  });
  const tick = async (): Promise<void> => {
    // Nothing finished waits: the board is not read at all (scale step 1).
    if (finished.size === 0) return;
    const all = taskRows(o.store);
    for (const [id, { at, queued }] of finished) {
      const since = now() - at;
      if (since < STUCK_MS || queued || walked(all, id)) continue;
      finished.delete(id);
      const said = stuckLine(id, Math.round(since / MS_PER_MINUTE), { origin: await o.origin() });
      if (taskIn(o.store, id)?.state !== 'done') continue;
      o.store.updateTask(id, { lastAction: said });
      o.bus.emit({ type: 'task.alert', taskId: id, kind: 'no-take', detail: said });
    }
  };
  const timer = setInterval(() => void tick(), o.everyMs ?? EVERY_MS);
  timer.unref();
  return {
    tick,
    stop: () => {
      clearInterval(timer);
      off();
    },
  };
};
