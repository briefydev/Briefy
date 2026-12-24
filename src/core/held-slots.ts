// The slots a repository's started tasks hold. One that only waits, on a vendor's window or on a person with its worker's
// process gone, gives its slot back so other work runs, and takes one again as it took that one before it goes on.
import type { Start } from './pressure.js';
import type { Lane, Rank, Semaphore } from './semaphore.js';

/** The placement a take met, the rank it was asked in, and whose places it took. */
type Holding<S> = { readonly start: () => S | undefined; readonly asked: Rank | undefined; readonly lane: Lane };

export type HeldSlots<S> = {
  /** The task holds a slot, its first or one taken again. */
  readonly took: (id: string, how: Holding<S>) => void;
  /** Gives the task's slot back for a wait; false where it holds none. */
  readonly giveBack: (id: string) => boolean;
  /** How the slot this task gave back was taken; undefined where it gave none. */
  readonly gave: (id: string) => Holding<S> | undefined;
  /** Asks for a slot again as `had` was taken, in the rank it started in, and kept: a full queue never strands started
   *  work. `took` follows once it is granted. */
  readonly rejoin: (id: string, had: Holding<S>) => Promise<void>;
  /** The same once a person has answered (`Semaphore.back`): at once, whatever the counts say. */
  readonly back: (id: string, had: Holding<S>) => Promise<void>;
  /** The task is over: its slot freed, unless it is already given back. */
  readonly free: (id: string) => void;
};

export const heldSlots = <S extends Start>(o: { readonly slots: Pick<Semaphore, 'lane' | 'release'>; readonly group: string; readonly rank: (id: string, asked: Rank | undefined) => Rank }): HeldSlots<S> => {
  const holding = new Map<string, Holding<S>>();
  const given = new Map<string, Holding<S>>();
  return {
    took: (id, how) => {
      given.delete(id);
      holding.set(id, how);
    },
    giveBack: (id) => {
      const had = holding.get(id);
      if (had === undefined) return false;
      holding.delete(id);
      given.set(id, had);
      o.slots.release(o.group, id);
      return true;
    },
    gave: (id) => given.get(id),
    rejoin: (id, had) => o.slots.lane(had.lane).rejoin(id, o.group, o.rank(id, had.asked), had.start),
    back: (id, had) => o.slots.lane(had.lane).back(id, o.group, had.start),
    free: (id) => {
      holding.delete(id);
      if (!given.delete(id)) o.slots.release(o.group, id);
    },
  };
};
