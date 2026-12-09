// Which repo may hold warm spares (P15). One daemon serves every repo and each has a pool, so spares counted
// per pool were spares per repo: five repos that had each run one task held a booted CLI per adapter apiece,
// 210–475 MB each, doing nothing. The warmth is the daemon's instead — **one repo is warm at a time**, the one
// with the most recent task, and it gives its spares back after `idleMs` without one. A task anywhere else
// takes the warmth and pays the boot the spare would have hidden; its row says `starting` while it does.
//
// Only spares move. A worker on a task is the pool's `active` set and nothing here can reach it.

/** One pool's place in the daemon's warmth. */
type Seat = {
  /** A task started in this repo: it is the warm one now, every other repo's spares go, the idle clock stops. */
  readonly touch: () => void;
  /** No task is running in this repo any more: the idle clock starts, and runs out into a release. */
  readonly rest: () => void;
  /** Whether this repo may hold spares right now — asked before every spare is kept. */
  readonly warm: () => boolean;
  readonly leave: () => void;
};

export type Warmth = {
  /** A pool over `repo` takes a seat; `release` is how the daemon takes that pool's spares back. */
  readonly join: (repo: string, release: () => void) => Seat;
};

export const createWarmth = (o: { readonly idleMs: number }): Warmth => {
  let hot: string | null = null;
  let clock: NodeJS.Timeout | null = null;
  const seats = new Map<string, Set<() => void>>();

  const stop = (): void => {
    if (clock !== null) clearTimeout(clock);
    clock = null;
  };
  const cool = (repo: string): void => {
    for (const release of seats.get(repo) ?? []) release();
  };

  return {
    join: (repo, release) => {
      const mine = seats.get(repo) ?? new Set<() => void>();
      mine.add(release);
      seats.set(repo, mine);
      // A seat that has left is gone for good: something touching it on the way out — a task that reached the
      // pool as it closed — made a departed repo the warm one, and every attached repo's spares went for it.
      let left = false;
      return {
        touch: () => {
          if (left) return;
          stop();
          if (hot !== null && hot !== repo) cool(hot);
          hot = repo;
        },
        rest: () => {
          if (left || hot !== repo) return;
          stop();
          clock = setTimeout(() => {
            clock = null;
            hot = null;
            cool(repo);
          }, o.idleMs);
          // A daemon with nothing left to do but this clock is a daemon allowed to exit.
          clock.unref();
        },
        warm: () => !left && hot === repo,
        leave: () => {
          left = true;
          mine.delete(release);
          if (mine.size > 0) return;
          seats.delete(repo);
          if (hot !== repo) return;
          hot = null;
          stop();
        },
      };
    },
  };
};
