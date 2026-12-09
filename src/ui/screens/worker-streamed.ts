// What streams on a worker's pane between its calls (the owner, 2026-10-23: "everything should look alive"): the call its
// model is writing (`worker.calling`), until the call lands; and a running call's latest output (`worker.progress`), until
// its result. Live only, as the words being written are (`live-worker.ts writing`): neither is kept or replayed.
import { taskOfEvent, type Stamped } from '../../core/events.js';
import type { Watched } from './live-worker.js';

/** A call being written: its tool and input as far as they are whole, the lines of a change so far; `since` its first
 *  byte, `at` the latest word of it. */
export type WorkerCalling = { readonly callId: string; readonly name: string; readonly input: Readonly<Record<string, string>>; readonly lines: number; readonly since: number; readonly at: number };
/** A running call's latest output lines, and when they came. */
export type WorkerOutput = { readonly id: string; readonly lines: readonly string[]; readonly at: number };

/** A record without one of its keys. */
export const without = <T>(r: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> => Object.fromEntries(Object.entries(r).filter(([k]) => k !== key));

/** The call being written, its first byte kept while the same call goes on. */
const writing = (w: Watched, e: Extract<Stamped, { type: 'worker.calling' }>): Watched => {
  const had = w.calling?.[e.taskId];
  const since = had?.callId === e.callId ? had.since : e.at;
  return { ...w, calling: { ...w.calling, [e.taskId]: { callId: e.callId, name: e.name, input: e.input, lines: e.lines, since, at: e.at } } };
};

/** Where `e` stands in its task's life: `over` where its task ended or a new worker started on it. */
type Moment = { readonly over: boolean };

/** Whether `e` ends the call being written on its task: the call landing, a thought opening, or the task over. */
const written = (e: Stamped, m: Moment): boolean => m.over || e.type === 'worker.tool' || (e.type === 'worker.thinking' && !e.ended);

/** Whether `e` ends the output drawn under call `id`: its result, or the task over. */
const ran = (e: Stamped, id: string, m: Moment): boolean => m.over || (e.type === 'worker.result' && e.id === id);

/** What `e` ends of what streams on its task. */
const ended = (w: Watched, e: Stamped, m: Moment): Watched => {
  const taskId = taskOfEvent(e);
  const calling = w.calling ?? {};
  const progress = w.progress ?? {};
  const out = progress[taskId];
  const writes = calling[taskId] !== undefined && written(e, m);
  const runs = out !== undefined && ran(e, out.id, m);
  if (!writes && !runs) return w;
  return { ...w, calling: writes ? without(calling, taskId) : calling, progress: runs ? without(progress, taskId) : progress };
};

/** **What `e` does to what streams on a worker's pane**: a call being written or a running call's output set, or ended
 *  by what it was about landing. */
export const streamed = (w: Watched, e: Stamped, m: Moment): Watched => {
  if (e.type === 'worker.calling') return writing(w, e);
  if (e.type === 'worker.progress') return { ...w, progress: { ...w.progress, [e.taskId]: { id: e.id, lines: e.lines, at: e.at } } };
  return ended(w, e, m);
};
