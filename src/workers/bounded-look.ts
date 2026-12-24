// A look at folders of yours that may lie on a disk that never answers, a stuck mount. It is waited for only so long, by a
// worker's start and the daemon's, and what was last found stands until it ends.
import { YOUR_FOLDERS_MS } from '../core/budgets.js';
import { log } from '../core/log.js';
import { within } from '../core/time.js';

export type BoundedLook<T> = {
  /** Looks, or joins the look still going on at `home`: a folder that never answers holds one call, not one a worker. */
  readonly look: (home: string, begin: () => Promise<T>) => Promise<void>;
  /** What was last found there: the disk is not asked. */
  readonly last: (home: string) => T | undefined;
  /** Whether the last look there has yet to answer. */
  readonly late: (home: string) => boolean;
};

/** `what` is looked at, and what workers start with meanwhile, as the log says a look that did not answer in time. */
export const boundedLook = <T>(what: string, meanwhile: (last: T | undefined) => string): BoundedLook<T> => {
  const last = new Map<string, T>(), going = new Map<string, Promise<void>>(), late = new Set<string>();
  const begun = (home: string, begin: () => Promise<T>): Promise<void> => {
    const looking = begin()
      .then((found) => { last.set(home, found); late.delete(home); })
      .finally(() => { going.delete(home); });
    going.set(home, looking);
    return looking;
  };
  return {
    look: async (home, begin) => {
      const looking = going.get(home) ?? begun(home, begin);
      if ((await within(looking.then(() => true), YOUR_FOLDERS_MS)) !== null) return;
      late.add(home);
      log(`${what} did not answer in ${String(YOUR_FOLDERS_MS)} ms: workers start ${meanwhile(last.get(home))} until it does`);
    },
    last: (home) => last.get(home),
    late: (home) => late.has(home),
  };
};
