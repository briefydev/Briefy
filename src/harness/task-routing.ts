// S243: task-specific routing belongs to the task row. The repo pin remains in config.pins.
import { err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { asAdapterId, identityOf, listOf, retiredAdapterNotice, splitIdentity, type AdapterId, type AdapterList, type Identity } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import { DONE_STATES } from './landing.js';

type Rows = Pick<Store, 'task' | 'updateTask'>;

/** Read failures must reach the caller, rather than looking like an unassigned task. */
export const routingRow = (store: Pick<Store, 'task'>, taskId: string): TaskRow | undefined => {
  const read = store.task(taskId);
  if (!read.ok) throw new Error(`task #${taskId}'s assignment could not be read: ${read.error.message}`);
  return read.value ?? undefined;
};

const knownSavedAdapter = (text: string): boolean => asAdapterId(text) !== null || retiredAdapterNotice(text) !== null;

const pendingSwitch = (row: TaskRow | undefined): Identity | null => {
  const text = row?.switchAdapter ?? '';
  if (text === '') return null;
  if (!knownSavedAdapter(text)) throw new Error(`task #${row?.id ?? ''} has an unusable saved switch: ${text}`);
  const model = row?.switchModel ?? '';
  return { adapter: text, model };
};

/** A waiting switch outranks a pin; recorded work outranks settings changed since it started. */
export const savedRoute = (row: TaskRow | undefined): string => {
  if (row === undefined) return '';
  const pending = pendingSwitch(row);
  if (pending !== null) return identityOf(pending.adapter, pending.model);
  const pin = row.taskPin ?? '';
  if (pin !== '') {
    const named = splitIdentity(pin);
    return named.model === '' && named.adapter === row.adapter ? identityOf(named.adapter, row.model) : pin;
  }
  return !row.workerId ? '' : identityOf(row.adapter ?? '', row.model);
};

type TaskPins = {
  readonly row: (id: string) => TaskRow | undefined;
  readonly identity: (id: string) => string;
  readonly pin: (id: string, to: string) => Result<string, string>;
  readonly all: () => Readonly<Record<string, string>>;
};

/** Daemon pins live only on filed task rows. Standalone ranking tables retain their storeless API. */
export const createTaskPins = (o: { readonly store?: Rows & Pick<Store, 'tasks'>; readonly adapters: AdapterList }, modelOn: (id: AdapterId) => string | null): TaskPins => {
  const standalone = new Map<string, string>();
  const row = (id: string): TaskRow | undefined => o.store === undefined ? undefined : routingRow(o.store, id);
  const save = (id: string, pin: string): Result<string, string> => {
    if (o.store === undefined) {
      if (pin === '') standalone.delete(id);
      else standalone.set(id, pin);
    } else {
      if (row(id) === undefined) return err(`no task #${id}`);
      const saved = o.store.updateTask(id, { taskPin: pin });
      if (!saved.ok) return err(`task #${id}'s pin could not be saved: ${saved.error.message}`);
    }
    return ok(pin === '' ? `task #${id} is no longer pinned` : `task #${id} is pinned to ${pin}; it starts there next time — /resume ${id} after it stops`);
  };
  const model = (named: Identity, id: AdapterId, found: TaskRow | undefined): string | null => {
    if (named.model !== '') return named.model;
    return found?.adapter === id && found.model !== '' ? found.model : modelOn(id);
  };
  return {
    row,
    identity: (id) => row(id)?.taskPin ?? standalone.get(id) ?? '',
    pin: (id, to) => {
      if (id === '') return err('name a task to pin');
      if (to === '') return save(id, '');
      const named = splitIdentity(to), adapter = asAdapterId(named.adapter);
      const worker = listOf(o.adapters).find((a) => a.capability.id === adapter);
      if (adapter === null || worker === undefined) return err(`no such adapter: ${named.adapter}`);
      const found = row(id);
      if (found !== undefined && DONE_STATES.has(found.state)) return err(`task #${id} is already ${found.state}`);
      if (named.model !== '' && worker.capability.models.length > 0 && !worker.capability.models.includes(named.model)) return err(`no such model on ${named.adapter}: ${named.model}`);
      return save(id, identityOf(adapter, model(named, adapter, found)));
    },
    all: () => {
      const rows = o.store?.tasks();
      if (rows?.ok === false) throw new Error(`task pins could not be read: ${rows.error.message}`);
      const pins: Record<string, string> = Object.fromEntries(standalone);
      for (const r of rows?.value ?? []) {
        const pin = r.taskPin ?? '';
        if (pin !== '') pins[r.id] = pin;
      }
      return pins;
    },
  };
};

/** Consume only after a worker exists, atomically recording its assignment. A switch also moves an existing
 *  task pin, so the next restart cannot undo the switch by restoring the pin it superseded. */
const consumeSwitch = (store: Rows, taskId: string, next: Pick<Leased, 'adapter' | 'model'>): Result<void, string> => {
  const row = routingRow(store, taskId);
  if (pendingSwitch(row) === null) return ok(undefined);
  const saved = store.updateTask(taskId, {
    adapter: next.adapter, model: next.model ?? '', switchAdapter: '', switchModel: '',
    ...((row?.taskPin ?? '') === '' ? {} : { taskPin: identityOf(next.adapter, next.model) }),
  });
  return saved.ok ? ok(undefined) : err(`task #${taskId}'s switch could not be consumed: ${saved.error.message}`);
};

/** A failed assignment save gives its new lease back and reports the failure; the waiting switch stays saved. */
export const switchedLease = async (store: Rows, taskId: string, acquired: Promise<Result<Leased, string>>, park: (lease: Leased) => Promise<void>): Promise<Result<Leased, string>> => {
  const lease = await acquired;
  if (!lease.ok) return lease;
  const saved = consumeSwitch(store, taskId, lease.value);
  if (saved.ok) return lease;
  await park(lease.value);
  return saved;
};
