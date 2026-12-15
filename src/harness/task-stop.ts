// User stop is authority to deny future starts, independent of whether an executor has ended yet.
import { stopWords } from '../core/words.js';
import type { EventBus, Stamped } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { TERMINAL } from './landing.js';

type Read = Pick<Store, 'task' | 'close'>;
type Writes = { readonly store: Read & Pick<Store, 'writeRowEvent'>; readonly bus: Pick<EventBus, 'inject'> };
// As with work-owner, views of one store retain its bound close function. A failed commit cannot survive
// process loss; keep this process closed to starts until a successful stop commit; then the saved generation can be resumed.
const failed = new WeakMap<Store['close'], Map<string, string>>();
const failedFor = (store: Read): Map<string, string> => {
  let held = failed.get(store.close);
  if (held === undefined) { held = new Map(); failed.set(store.close, held); }
  return held;
};

export const taskStopRevision = (row: Pick<TaskRow, 'stopRevision'> | null | undefined, expected?: number): number => expected ?? row?.stopRevision ?? 0;

export const taskRunStopped = (store: Read, id: string, revision: number | undefined, kills: ReadonlyMap<string, string>): boolean => kills.has(id) || taskStopReason(store, id, revision) !== '';

/** Blocked work still needs its stop outcome recorded. */
export const endedForStop = (state: string): boolean => state === 'dropped' || (TERMINAL.has(state) && state !== 'blocked');

export const failedTaskStop = (store: Read, id: string): boolean => failed.get(store.close)?.has(id) === true;

export const taskStopReason = (store: Read, id: string, expectedRevision?: number): string => {
  const pending = failed.get(store.close)?.get(id);
  if (pending !== undefined) return `stop could not be saved; new work is held: ${pending}`;
  const read = store.task(id);
  if (!read.ok || read.value === null) return `cannot read task #${id}'s stop authority`;
  const reason = read.value.stopReason ?? '';
  if (reason !== '') return stopWords(reason, `stopped by you: ${reason}`);
  return expectedRevision !== undefined && (read.value.stopRevision ?? 0) !== expectedRevision ? 'stop authority changed; this earlier attempt cannot start' : '';
};

/** Commit intent and its existing kill event before interrupting a worker or removing queued work. */
export const requestTaskStop = (o: Writes, row: TaskRow, reason: string): Result<void, Error> => {
  const revision = row.stopRevision ?? 0;
  const saved = o.store.writeRowEvent({ kind: 'task', id: row.id, expectedStopRevision: revision, patch: { stopRevision: revision + 1, stopReason: reason } }, { type: 'task.alert', taskId: row.id, kind: 'kill', detail: reason, repo: row.repo ?? '', at: Date.now() }, o.bus.inject);
  if (!saved.ok) { failedFor(o.store).set(row.id, reason); return saved; }
  failed.get(o.store.close)?.delete(row.id);
  return ok(undefined);
};

/** A failed stop write cannot be waived by resume: first establish durable intent after storage recovers. */
const resumableStop = (store: Read, id: string, permittedRevision?: number): Result<TaskRow, Error> => {
  const read = store.task(id);
  if (!read.ok) return read;
  if (read.value === null) return err(new Error(`no task #${id}`));
  if (failedTaskStop(store, id)) return err(new Error('stop could not be saved; restore storage and retry stop before explicitly resuming'));
  if (permittedRevision === undefined && taskStopReason(store, id) !== '') return err(new Error(`task #${id} is stopped; an explicit resume is required`));
  return ok(read.value);
};

/** Ordinary recovery cannot clear stop. The owner-facing resume supplies the exact generation it saw. */
export const resumeTaskRow = (o: Writes, id: string, permittedRevision?: number, expectedRevision?: number): Result<void, Error> => {
  const read = resumableStop(o.store, id, permittedRevision);
  if (!read.ok) return read;
  const row = read.value, revision = row.stopRevision ?? 0;
  const saved = o.store.writeRowEvent({ kind: 'task', id, expectedStopRevision: permittedRevision ?? expectedRevision ?? revision, patch: { state: 'queued', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked', 'done', 'failed', 'dropped', 'merged'], lastAction: '', ...(permittedRevision === undefined ? {} : { stopReason: '', stopRevision: revision + 1 }) } }, { type: 'task.resumed', taskId: id, repo: row.repo ?? '', at: Date.now() }, o.bus.inject);
  if (!saved.ok) return saved;
  if (permittedRevision !== undefined) failed.get(o.store.close)?.delete(id);
  return ok(undefined);
};

/** Only the existing owner-facing command/RPC door may supply a stop generation to clear. */
export const clearStoppedTask = (o: Writes, row: TaskRow, ownerResume?: true): Result<void, string> => {
  if (taskStopReason(o.store, row.id) === '') return ok(undefined);
  if (ownerResume !== true) return err(`task #${row.id} is stopped; an explicit resume is required`);
  const cleared = resumeTaskRow(o, row.id, row.stopRevision ?? 0);
  return cleared.ok ? ok(undefined) : err(cleared.error.message);
};

/** Persistence failure still requires immediate containment; one failing cleanup cannot skip another. */
export const finishTaskStop = (saved: Result<void, Error>, stop: () => Result<string, string>, contain: readonly (() => unknown)[]): Result<string, string> => {
  const stopped = attempt(stop);
  if (saved.ok && stopped.ok) return stopped.value;
  for (const action of contain) attempt(action);
  if (!saved.ok) return err(saved.error.message);
  return stopped.ok ? stopped.value : err(stopped.error.message);
};


/** Keep stop clearance inside the same synchronous owner-facing admission as resumability. */
const resumeAuthority = (o: Writes, allowed: Result<TaskRow, string>, ownerResume?: true): Result<TaskRow, string> => {
  if (!allowed.ok) return allowed;
  const cleared = clearStoppedTask(o, allowed.value, ownerResume);
  return cleared.ok ? allowed : cleared;
};

/** **Words the owner gave at a resume**, as `resumeWithWords` keeps them: Briefy's own carry says `by` (`tell-card.ts whose`). */
export const ownerResumeWords = (e: Stamped): e is Extract<Stamped, { readonly type: 'task.told' }> =>
  e.type === 'task.told' && e.atResume === true && e.by === undefined && e.text.trim() !== '';

/** Stop clearance and resume words either both commit or leave the previous stop intact. */
export const resumeWithWords = (o: Writes & { readonly store: Store }, allowed: Result<TaskRow, string>, words: { readonly text: string; readonly by?: 'briefy' | undefined; readonly ownerResume?: true | undefined }): Result<TaskRow, string> => {
  if (!allowed.ok) return allowed;
  const saved = o.store.transaction(() => {
    const cleared = resumeAuthority(o, allowed, words.ownerResume);
    if (!cleared.ok) return err(new Error(cleared.error));
    if (words.text.trim() === '') return ok(cleared.value);
    const written = o.store.writeRowEvent({ kind: 'task', id: allowed.value.id, patch: {} }, { type: 'task.told', taskId: allowed.value.id, text: words.text.trim(), atResume: true, ...(words.by === undefined ? {} : { by: words.by }), repo: allowed.value.repo ?? '', at: Date.now() }, o.bus.inject);
    return written.ok ? ok(cleared.value) : written;
  });
  return saved.ok ? saved : err(saved.error.message);
};
