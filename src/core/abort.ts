// Race a promise against an AbortSignal so a stalled session turn cannot hang a caller forever.
import { AsyncLocalStorage } from 'node:async_hooks';
import { WORKER } from './budgets.js';

type Cancellation = { readonly signal: AbortSignal; readonly pending: Set<Promise<unknown>> };
const current = new AsyncLocalStorage<Cancellation>();

export const cancellationSignal = (): AbortSignal | undefined => current.getStore()?.signal;

/** **Work that a stop of its own reaches** (a chat turn's filing, `harness/front.ts`): under it, `cancellationSignal()` is
 *  that stop, so a card raised inside — the ⚠ git card, the size card — comes down with it. The I/O stays tracked by the
 *  scope around it, which still drains it. No signal: the work runs as it is. */
export const withinStop = <T>(signal: AbortSignal | undefined, work: () => T): T => (signal === undefined ? work() : current.run({ signal, pending: current.getStore()?.pending ?? new Set() }, work));

/** Independently supervised work keeps its own lifetime, including the I/O needed to checkpoint on shutdown. */
export const withoutCancellation = <T>(work: () => T): T => current.exit(work);

/** Cancellable I/O stays tracked until its cleanup ends, even if its caller has already heard the abort. */
export const cancellationIO = <T>(work: (signal?: AbortSignal) => Promise<T>): Promise<T> => {
  const scope = current.getStore();
  scope?.signal.throwIfAborted();
  const pending = work(scope?.signal);
  if (scope === undefined) return pending;
  const tracked = pending.finally(() => { scope.pending.delete(tracked); });
  scope.pending.add(tracked);
  return tracked;
};

/** Stop admission, interrupt callers, then drain the actual I/O cleanup. Contexts never cross attachments. */
export type CancellationScope = {
  readonly signal: AbortSignal;
  readonly enter: <T>(work: () => T) => T;
  readonly run: <T>(work: () => Promise<T>) => Promise<T>;
  /** `why`: the stop's own words where it is not a shutdown — `tool call cancelled` for Esc on a `+` line (`front-grow.ts`). */
  readonly stop: (why?: Error) => void;
  readonly drain: () => Promise<void>;
};
export const createCancellation = (): CancellationScope => {
  const controller = new AbortController();
  const scope: Cancellation = { signal: controller.signal, pending: new Set() };
  const enter = <T>(work: () => T): T => {
    scope.signal.throwIfAborted();
    return current.run(scope, work);
  };
  return {
    signal: scope.signal,
    enter,
    run: async <T>(work: () => Promise<T>): Promise<T> => enter(() => withAbort(work(), scope.signal)),
    stop: (why) => { controller.abort(why ?? new Error('planned work stopped for shutdown')); },
    drain: async (): Promise<void> => { while (scope.pending.size > 0) await Promise.allSettled([...scope.pending]); },
  };
};

const reasonOf = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error('aborted', { cause: signal.reason });

/** Includes an abort that arrived during startup, and gives the stream one cleanup action. */
export const onAbort = (signal: AbortSignal | undefined, stop: () => void): (() => void) => {
  if (signal?.aborted === true) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  return () => { signal?.removeEventListener('abort', stop); };
};

/** **A chat card stands as long as its turn, where a person typed the turn at this machine**; on any other (the
 *  daemon's news, a script, a phone) it comes down when a worker's card would, so a card nobody sees holds no turn.
 *  `own`: whoever asked has stopped waiting, which takes the card down on any turn. */
export const cardStop = (by: { readonly kind: string; readonly door: string; readonly from: string | undefined }, stopping: { readonly signal?: AbortSignal }, own?: AbortSignal): { readonly signal?: AbortSignal } => {
  const typed = by.kind !== 'event' && by.door !== 'remote' && by.from === undefined;
  if (typed && own === undefined) return stopping;
  return { signal: AbortSignal.any([stopping.signal, own, typed ? undefined : AbortSignal.timeout(WORKER.askTimeoutMs)].filter((signal) => signal !== undefined)) };
};

export const withAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(reasonOf(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(reasonOf(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
};
