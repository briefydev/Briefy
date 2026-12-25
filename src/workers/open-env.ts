// What an open worker's commands run with (`SpawnOptions.asYou`): started at the first that needs it, tried again at the
// next where that failed, and let go with the worker.
import type { SpawnOptions } from './adapter.js';

type Started = ReturnType<NonNullable<SpawnOptions['asYou']>['start']>;
type Env = Readonly<Record<string, string>>;

/** `over`: the environment it is laid over. */
export const startedOnce = (start: (over: Env) => Started): { readonly env: (over: Env) => Promise<Env>; /** Where git writes its question at a push, once started. */ readonly asksIn: () => Promise<string | undefined>; readonly done: () => Promise<void> } => {
  let started: Started | undefined;
  return {
    env: async (over) => (await (started ??= start(over).catch((e: unknown) => { started = undefined; throw e; }))).env,
    asksIn: async () => (await started)?.asksIn,
    done: async () => { await started?.then(({ done }) => { done(); }, () => undefined); },
  };
};
