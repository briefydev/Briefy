// An event a command leads to, for the debugger's hands (`debug.ts`): listened for before the command goes, so it
// cannot be missed, and given its time from the command's answer — a slow command never spends the event's wait,
// as on the daemon's own Chrome (`src/browser/cdp-tab.ts`). No browser API here: the listening is handed in.

export type Ear<T> = {
  /** The event, or null `ms` after this is called. */
  readonly within: (ms: number) => Promise<T | null>;
  /** The listening stopped with no event: the command failed. */
  readonly end: () => void;
};

/** `listen` starts the listening now and returns what stops it. */
export const earFor = <T>(listen: (hear: (event: T) => void) => () => void): Ear<T> => {
  let settle: (event: T | null) => void = () => undefined;
  const got = new Promise<T | null>((resolve) => { settle = resolve; });
  const stop = listen((event) => { settle(event); });
  void got.then(() => { stop(); });
  return {
    within: (ms) => {
      const timer = setTimeout(() => { settle(null); }, ms);
      return got.finally(() => { clearTimeout(timer); });
    },
    end: () => { settle(null); },
  };
};
