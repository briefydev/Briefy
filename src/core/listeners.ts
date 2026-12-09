// Who hears a value move: the config's saves, the slots' copy, the semaphore's watch — one set, one way to hear it.

export type Listeners = {
  /** Hears each move; answers how to stop hearing it. */
  readonly changed: (listener: () => void) => () => void;
  /** Tells every listener, over a copy so one that stops hearing as it hears does not skip another. */
  readonly moved: () => void;
};

export const listeners = (): Listeners => {
  const all = new Set<() => void>();
  return {
    changed: (listener) => {
      all.add(listener);
      return () => { all.delete(listener); };
    },
    moved: () => {
      for (const l of [...all]) l();
    },
  };
};
