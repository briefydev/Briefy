// The slots a repository's started tasks hold. One that only waits, on a vendor's window or on a person with its worker's
// process gone, gives its slot back so other work runs, and takes one again as it took that one before it goes on.
import type { Start } from './pressure.js';
import type { Lane, Rank, Semaphore } from './semaphore.js';

/** The placement a take met, the rank it was asked in, and whose places it took. */
type Holding<S> = { readonly start: () => S | undefined; readonly asked: Rank | undefined; readonly lane: Lane };

export type HeldSlots<S> = {
  readonly took: (id: string, how: Holding<S>) => void;
  /** Gives the task's slot back for a wait; false where it holds none. */
  readonly giveBack: (id: string) => boolean;
  /** How the slot this task gave back was taken; undefined where it gave none. */
  readonly gave: (id: string) => Holding<S> | undefined;
  /** Takes a slot again, in `rank` or the one it started in, and kept: a full queue never strands started work. Nothing
   *  where it gave none back. */
  readonly takeAgain: (id: string, rank?: Rank) => Promise<void>;
  /** The task is over: its slot freed, unless it is already given back. */
  readonly free: (id: string) => void;
};

export const heldSlots = <S extends Start>(o: { readonly slots: Pick<Semaphore, 'lane' | 'release'>; readonly group: string; readonly rank: (id: string, asked: Rank | undefined) => Rank }): HeldSlots<S> => {
  const holding = new Map<string, Holding<S>>();
  const given = new Map<string, Holding<S>>();
  return {
    took: (id, how) => { holding.set(id, how); },
    giveBack: (id) => {
      const had = holding.get(id);
      if (had === undefined) return false;
      holding.delete(id);
      given.set(id, had);
      o.slots.release(o.group, id);
      return true;
    },
    gave: (id) => given.get(id),
    takeAgain: async (id, rank) => {
      const had = given.get(id);
      if (had === undefined) return;
      await o.slots.lane(had.lane).rejoin(id, o.group, rank ?? o.rank(id, had.asked), had.start);
      given.delete(id);
      holding.set(id, had);
    },
    free: (id) => {
      holding.delete(id);
      if (!given.delete(id)) o.slots.release(o.group, id);
    },
  };
};
