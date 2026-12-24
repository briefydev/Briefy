// A native browser chat retains its request evidence after supervised execution ends.
import { onAbort } from '../core/abort.js';
import type { EventBus } from '../core/events.js';
import { err, ok, toError, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store, TaskRow } from '../memory/store.js';
import { bindFiledParent } from './accounting-parent.js';
import { requestTaskStop } from './task-stop.js';
import { ownedTaskRun } from './work-owner.js';
import { board } from './task-row.js';

export type ChatTurn = { readonly turnId: string; readonly callId?: string; readonly line?: string; readonly parentRequest?: RequestIdentity; readonly signal?: AbortSignal };
type Context = { readonly store: Store; readonly repo: string; readonly bus: EventBus };
const STOPPED = 'Browser chat turn was stopped.';

const requestLine = (id: string, turn: ChatTurn): Result<string, string> => {
  const line = turn.line?.trim() ?? '';
  if (line === '' || turn.turnId.trim() === '') return err('Browser chat needs its actual request and turn identity.');
  if (turn.parentRequest === undefined) return err('Browser chat needs its actual parent request.');
  if (!/^chat-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) return err('Browser chat needs a unique chat task identity.');
  return ok(line);
};

const reserve = (o: Context, id: string, turn: ChatTurn, line: string): Result<TaskRow, Error> => o.store.transaction(() => {
  const prior = o.store.task(id);
  if (!prior.ok) return prior;
  if (prior.value !== null) return err(new Error('Browser chat task already exists.'));
  const made = o.store.ensureTask(id, line, 'browse', { kind: 'browse', ref: turn.turnId });
  if (!made.ok) return made;
  const saved = board(o, id, { repo: o.repo, state: 'running', fromStates: ['queued'], lastAction: `Browser chat turn ${turn.turnId}` });
  if (!saved.ok) return saved;
  const bound = bindFiledParent(o.store, { kind: 'task', id }, turn.parentRequest);
  if (!bound.ok) return bound;
  const row = o.store.task(id);
  return !row.ok ? row : row.value === null ? err(new Error('Browser chat task disappeared.')) : ok(row.value);
});

const sameTask = (store: Store, row: TaskRow): Result<TaskRow, Error> => {
  const read = store.task(row.id);
  if (!read.ok) return read;
  return read.value?.at === row.at ? ok(read.value) : err(new Error('Browser chat task was removed or replaced.'));
};
const retainRetired = (store: Store, row: TaskRow): Result<void, Error> => store.transaction(() => {
  const read = sameTask(store, row);
  if (!read.ok) return read;
  if ((read.value.ownerToken ?? '') !== '') return err(new Error('Browser chat native execution retirement is unresolved.'));
  if ((read.value.stopReason ?? '') === '') return err(new Error('Browser chat stop authority was not saved.'));
  return board({ store }, row.id, { state: 'dropped', fromStates: ['running'], expectedOwnerToken: '', lastAction: 'Browser chat turn ended; native execution retired. Request evidence retained.' });
});
const stopped = (o: Context, row: TaskRow, reason: string): Result<void, Error> => {
  const read = sameTask(o.store, row);
  return read.ok ? requestTaskStop(o, read.value, reason) : read;
};

export const ownedChatBrowse = async <T>(o: Context, id: string, turn: ChatTurn, run: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const line = requestLine(id, turn);
  if (!line.ok) return line;
  const made = reserve(o, id, turn, line.value);
  if (!made.ok) return err(made.error.message);
  const stopState: { failure: string | null } = { failure: null };
  let stopSaved = false;
  const stop = (reason: string): void => {
    if (stopState.failure !== null) throw new Error(stopState.failure);
    if (stopSaved) return;
    const saved = stopped(o, made.value, reason);
    if (!saved.ok) throw saved.error;
    stopSaved = true;
  };
  const leave = onAbort(turn.signal, () => {
    try { stop(STOPPED); }
    catch (cause) { stopState.failure = toError(cause).message; }
  });
  let result: Result<T, string>;
  try {
    result = await ownedTaskRun(o.store, id, 'Browser chat already has a running owner.', async () => {
      let outcome: Result<T, string>;
      try { outcome = turn.signal?.aborted === true ? err(STOPPED) : await run(); }
      catch (cause) { outcome = err(toError(cause).message); }
      // A failed stop must escape the ownership scope so its claimed token cannot be released.
      stop(turn.signal?.aborted === true ? STOPPED : 'Browser chat turn ended.');
      return outcome;
    });
  } catch (cause) { result = err(toError(cause).message); }
  finally { leave(); }
  if (stopState.failure !== null) return err(stopState.failure);
  const retained = retainRetired(o.store, made.value);
  if (!retained.ok) return err(result.ok ? retained.error.message : `${result.error}; ${retained.error.message}`);
  return turn.signal?.aborted === true ? err(STOPPED) : result;
};
