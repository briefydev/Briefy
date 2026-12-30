// Jobs run one at a time, in the order they were taken, but a job Briefy starts by itself lets every waiting line go first,
// and while an act that changes what they run on waits, the acts waiting run first, in their order, then the lines and turns.

/** Whose a job is: a line somebody sent, a turn Briefy starts by itself, an act between turns, which keeps its place among
 *  the lines, or one before which every act waiting runs, in its order, ahead of the lines and turns waiting. */
type Whose = 'line' | 'briefy' | 'between' | 'ahead';

export type OneAtATime = {
  /** A job, started once it is its turn. A failure is its caller's to hear; the next job runs all the same. */
  readonly take: <T>(whose: Whose, job: () => Promise<T>) => Promise<T>;
  /** Whether a job is running, so one taken now waits. */
  readonly busy: () => boolean;
  /** Every job taken so far has ended, well or not. */
  readonly ended: () => Promise<unknown>;
};

export const oneAtATime = (): OneAtATime => {
  const queue: { readonly whose: Whose; readonly go: () => void }[] = [];
  /** Every job not yet ended: the one running and those in the queue. */
  const open = new Set<Promise<unknown>>();
  let busy = false;
  const next = (): void => {
    const act = queue.some((j) => j.whose === 'ahead') ? queue.findIndex((j) => j.whose === 'between' || j.whose === 'ahead') : -1;
    const [job] = queue.splice(act >= 0 ? act : queue.some((j) => j.whose === 'line') ? queue.findIndex((j) => j.whose !== 'briefy') : 0, 1);
    busy = job !== undefined;
    job?.go();
  };
  return {
    take: (whose, job) => {
      const ended = new Promise<void>((go) => { queue.push({ whose, go }); }).then(job);
      open.add(ended);
      // The next one starts after this one's caller has gone on, whose own steps may decide what the next one says.
      const after = (): void => { open.delete(ended); next(); };
      void ended.then(after, after);
      if (!busy) next();
      return ended;
    },
    busy: () => busy,
    ended: () => Promise.allSettled(open),
  };
};
