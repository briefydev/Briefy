// **A task moves through one door** (the lint rule `movesTask` keeps every other file of this folder off the store's own):
// `moveTask` saves the row and the event that says it as one write, so no client hears of a move that was not kept or
// misses one that was, and `board` writes a row alone, its news told apart. The store holds each move to the lifecycle table.
import type { Event, EventBus, PendingEvent, Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { attempt, ok, orThrow, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js'; import { HeldRefused } from '../memory/held.js';
import type { TaskPatch } from '../memory/store-tasks.js';
import { reversalMoves } from '../memory/reversal.js';

/** An event of the task being moved; `repo` is what it falls back to where its row names none. */
type Said<E> = E extends { readonly taskId: string } ? Omit<E, 'taskId'> & { readonly repo?: string } : never;
/** What a move is told on: the store's atomic write, and the bus that hears it once it is kept. */
export type TaskMoves = { readonly store: Pick<Store, 'task' | 'writeRowEvent'>; readonly bus: Pick<EventBus, 'inject'> };
/** A row the move stands on only while it says this, and who publishes the move where that is not the bus alone. */
type Held = { readonly id: string; readonly expectedState?: string; readonly expectedStopRevision?: number; readonly publish?: (event: Stamped) => void };

export const moveTask = (o: TaskMoves, at: string | Held, patch: TaskPatch, event: Said<Event>): Result<void, Error> => {
  const { id, publish = o.bus.inject, ...held } = typeof at === 'string' ? { id: at } : at;
  const row = o.store.task(id);
  if (!row.ok) return row;
  const said: PendingEvent = { ...event, taskId: id, repo: patch.repo ?? row.value?.repo ?? event.repo ?? '', at: Date.now() };
  const saved = o.store.writeRowEvent({ kind: 'task', id, patch, ...held }, said, publish);
  return saved.ok ? ok(undefined) : saved;
};

/** A refused row write is news, never a successful lifecycle event. Callers stop before publishing or continuing. */
export const rowSaved = <T>(bus: Pick<EventBus, 'emit'> | undefined, id: string, saved: Result<T, Error>, said = 'could not save work state'): saved is { readonly ok: true; readonly value: T } => {
  if (saved.ok) return true;
  const quiet = saved.error instanceof HeldRefused, detail = quiet ? saved.error.message : `${said}: ${saved.error.message}`;
  log(`${id}: ${detail}`); // a move the user's hold refused lost nothing: logged, never alerted
  if (!quiet) bus?.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail }, { onPersistError: 'deliver' });
  return false;
};

export const board = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus?: Pick<EventBus, 'emit'> | undefined; readonly said?: string }, taskId: string, patch: TaskPatch): Result<void, Error> => {
  const saved = o.store.updateTask(taskId, patch);
  rowSaved(o.bus, taskId, saved, o.said);
  return saved;
};

/** A merge undone, saved: each task back to `done` on its own receipt, then the goal, or none of it. The ids of the tasks
 *  that went back with a goal. */
export const restoreReversal = (store: Store, publish: (e: Stamped) => void, row: { readonly kind: 'task' | 'goal'; readonly id: string }, repo: string): Result<readonly string[], Error> => store.transaction(() => attempt(() => {
  const { parts, goal } = reversalMoves(store, row, repo);
  for (const p of parts) orThrow(moveTask({ store, bus: { inject: publish } }, { id: p.row.id, expectedState: 'merged', publish }, { state: 'done', fromStates: ['merged'], landed: '', ...p.patch }, p.event));
  if (goal !== null) orThrow(store.writeRowEvent({ kind: 'goal', id: row.id, expectedState: 'merged', patch: { state: 'done', fromStates: ['merged'], landed: '', gated: '' } }, goal, publish));
  return goal?.tasks ?? [];
}));
