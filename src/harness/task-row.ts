// **A task moves through one door** (the lint rule `movesTask` keeps every other file of this folder off the store's own):
// `moveTask` saves the row and the event that says it as one write, so no client hears of a move that was not kept or
// misses one that was, and `board` writes a row alone, its news told apart. The store holds each move to the lifecycle table.
import type { Event, EventBus, PendingEvent, Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js'; import { HeldRefused } from '../memory/held.js';
import type { TaskPatch } from '../memory/store-tasks.js';
import { isStopBy, type StopBy } from '../core/undo.js';

/** The stop a task's end records, where one was asked for: who asked, off the row that holds the stop, never its words. */
export const stopOn = (store: Pick<Store, 'task'>, id: string): { readonly stop?: { readonly by: StopBy } } => {
  const row = store.task(id), by = row.ok ? row.value?.stopBy : undefined;
  return isStopBy(by) && (row.ok ? row.value?.stopReason ?? '' : '') !== '' ? { stop: { by } } : {};
};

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
