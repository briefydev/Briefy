// **What a stop would cut, named** (the first-time walk, 2026-11-28). `briefy stop` refused with "1 task is running on
// this daemon" for an agent tab closed days before — its resume had failed, no program ran — and named no task: it
// summed the board's `running` and `needs you` lanes (`stop.ts`), rows rather than workers. This is the daemon's own
// answer instead (`daemon.held`): each task that holds a worker or a program right now, from the runner's leases and the
// rooms' programs — and a worker parked on your card mid-step, its session kept for your answer, which a stop also cuts.
import { basename } from 'node:path';
import { tryCatch } from '../core/result.js';
import { REVIEWING, type HeldTask } from '../core/rpc.js';
import { cleanupHold } from '../workers/cleanup.js';
import type { RoomState } from '../workers/room-signals.js';

/** One task held here, before the daemon names its repo. */
export type HeldHere = Omit<HeldTask, 'repo'>;

/** What a worker parked on a card is doing, in the words `briefy stop` names it by. */
export const ON_YOUR_ANSWER = 'waiting on your answer';

/** A map that also knows when each key was first set, and forgets it with the key: the runner's leases, so a held task
 *  says how long it has run without a clock of its own beside them. */
export type Timed<V> = Map<string, V> & { readonly since: (key: string) => number | undefined };
export const timedMap = <V>(): Timed<V> => {
  const m = new Map<string, V>(), at = new Map<string, number>();
  const set = m.set.bind(m), drop = m.delete.bind(m), clear = m.clear.bind(m);
  return Object.assign(m, {
    set: (key: string, value: V) => {
      if (!m.has(key)) at.set(key, Date.now());
      set(key, value);
      return m;
    },
    delete: (key: string) => {
      at.delete(key);
      return drop(key);
    },
    clear: () => {
      at.clear();
      clear();
    },
    since: (key: string) => at.get(key),
  });
};

/** **A run that threw gives its worker back** (the third walk, 2026-11-28). A thrown error passes the runner's own end
 *  (`tasks.ts finish`), so its lease stayed: five reviews that failed before their first leg were "running 22m" to
 *  `briefy stop`, which refused, with five worker programs left open. The worker is closed and its checkout kept
 *  (`pool.park`); null once that is done or where nothing was leased, else the hold a worker that will not stop
 *  leaves (`cleanup.ts`), the lease still the task's so a stop goes on naming it. */
export const gaveBack = async <L>(pool: { readonly park: (lease: L) => Promise<void> }, lease: L | undefined): Promise<string | null> => {
  if (lease === undefined) return null;
  const parked = await tryCatch(() => pool.park(lease));
  return parked.ok ? null : cleanupHold(parked.error);
};

/** **A start that throws before its task holds the lease parks the worker itself**, then throws on (an independent
 *  read, 2026-11-29): between the lease and the task's first hold of it — the checkout's base, the handed checkpoint,
 *  the route's proof — a throw left the worker open with nothing to name it. `held`: the task has it by now, and its
 *  own end gives it back. */
export const startedOrBack = async <L, T>(pool: { readonly park: (lease: L) => Promise<void> }, lease: L, held: () => boolean, start: () => Promise<T>): Promise<T> => {
  try {
    return await start();
  } catch (cause: unknown) {
    if (!held()) await gaveBack(pool, lease);
    throw cause;
  }
};

/** The runner's tasks that hold a worker: every lease it has, said as running, checking, reviewing, or parked on your
 *  answer. `reviewing` (a live walk of 2026-11-30): "running" said nothing of a review that only reads, and the walk
 *  reached for `--force`. */
export const workersHeld = (active: Timed<unknown>, o: { readonly waits: (taskId: string) => boolean; readonly checking: (taskId: string) => boolean; readonly reviewing?: (taskId: string) => boolean }): readonly HeldHere[] =>
  [...active.keys()].map((id) => {
    const since = active.since(id);
    const doing = o.waits(id) ? ON_YOUR_ANSWER : o.checking(id) ? 'running its checks' : o.reviewing?.(id) === true ? REVIEWING : 'running';
    return { id, doing, ...(since === undefined ? {} : { since }) };
  });

/** The rooms whose program runs, or is opening: one closed, or that failed to resume, holds nothing a stop could cut. */
export const roomsHeld = (held: ReadonlyMap<string, { readonly phase: string; readonly state: RoomState }>): readonly HeldHere[] =>
  [...held].filter(([, h]) => h.phase !== 'ended').map(([id, h]) => ({ id, doing: `agent tab, ${h.state === 'idle' ? 'your turn' : h.state}` }));

/** Every attachment's held tasks, each with the name of the repo it is in. */
export const heldIn = (attached: readonly { readonly repo: string; readonly folder: string; readonly tasks: { readonly holding?: () => readonly HeldHere[] } }[]): readonly HeldTask[] =>
  attached.flatMap((b) => (b.tasks.holding?.() ?? []).map((t) => ({ ...t, repo: basename(b.repo === '' ? b.folder : b.repo) })));
