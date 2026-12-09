// Like the runner's leaving guard, a stopped goal cannot publish late work. Its cancellable I/O still drains.
import { createCancellation, withAbort, withoutCancellation, type CancellationScope } from '../core/abort.js';
import type { GoalsOptions } from './goals.js';

export const goalShutdown = (input: GoalsOptions): Pick<CancellationScope, 'stop' | 'drain'> & {
  readonly options: GoalsOptions; readonly run: (work: () => Promise<void>) => Promise<void>;
} => {
  const scope = createCancellation();
  const guarded = <T extends object>(target: T, independent = false): T => new Proxy(target, {
    get: (object, key, receiver: unknown): unknown => {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: readonly unknown[]): unknown => scope.enter(() => {
        const call = (): unknown => Reflect.apply(value, object, args);
        const result = independent ? withoutCancellation(call) : call();
        return !independent && result instanceof Promise ? withAbort(result, scope.signal) : result;
      });
    },
  });
  const options = guarded({
    ...input, store: guarded(input.store), bus: guarded(input.bus, true), asker: guarded(input.asker),
    // Dispatch is fenced after stop; admitted tasks and subscribers belong to their own shutdown drains.
    tasks: guarded(input.tasks, true), start: (...args: Parameters<GoalsOptions['start']>) => { withoutCancellation(() => { input.start(...args); }); },
    ...(input.rungs === undefined ? {} : { rungs: (...args: Parameters<NonNullable<GoalsOptions['rungs']>>) => input.rungs?.(...args).map((rung) => guarded(rung)) ?? [] }),
  });
  return {
    options, stop: scope.stop, drain: scope.drain,
    run: async (work: () => Promise<void>): Promise<void> => {
      try { await scope.run(work); } catch (error) { if (!scope.signal.aborted) throw error; }
    },
  };
};
