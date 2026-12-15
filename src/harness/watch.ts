// What a task watcher notices while a worker runs (pain 9/13): the served model changing under a task, and the tokens it
// spends, counted for its row and never a reason to stop it (2026-12-15: a count of tokens is not money, and on a plan
// nothing is billed; the dollars are the day's and the goal's, `gate.ts`, `ceiling.ts`). A full
// context is the worker CLI's own: it compacts its session itself, and nothing here hands a task over for it. What the
// worker says, how often one failure repeats and how many legs it runs are never grounds to stop it (owner, 2026-12-13).

/** `why`: the longer form the transcript keeps and no row draws (`task.alert` carries it the same way). */
export type Alert = { readonly kind: 'model-mismatch'; readonly detail: string; readonly why?: string };

/** What a leg spent, in the two readings one usage event yields (`spend.ts` `spentOf`). `weighted`: every token at the
 *  weight it is billed, a cache read at `cacheRatio` of an uncached one. `raw`: every token read, the ledger's number. */
export type Spent = { readonly weighted: number; readonly raw: number; readonly cacheRatio: number };

export type TaskWatch = {
  /** A usage event named the served model; an alert, once a change, when it differs from the one before. */
  readonly model: (model: string | null) => Alert | null;
  /** A live move changes the expected model; one in-flight call may still finish on `from`. */
  readonly retarget: (model: string, from?: string | null) => void;
  /** One more leg, which spent this much (`spend.ts` `spentOf`). */
  readonly leg: (spent: Spent) => void;
  /** One turn of the checkpoint ask that followed the leg just ended (`parking.ts checkpoint`), which spent this much:
   *  that leg's spend and the task's, counted once, and never one more leg. */
  readonly ask: (spent: Spent) => void;
  /** A fresh session took the task over. What belongs to a *session* starts again — the model it is served — and
   *  what the *task* spent carries (27.1 row 1.29). Without the reset a rotation re-fired, on its
   *  successor's first event, the very alert that had caused it. */
  readonly rotated: () => void;
};

/** **What the task's earlier runs spent** (Dependable, part 15, 2026-10-28): the legs on its row and its ledger's
 *  tokens (`spend.ts spentBefore`), which a run's watch starts from. `kept` is told the task's legs and weighted
 *  tokens after each leg and each ask, so the run after this one starts from them too and the board row reads the
 *  watch's own number. */
export type Before = Pick<Spent, 'weighted'> & { readonly legs: number; readonly kept: (now: { readonly legs: number; readonly weighted: number }) => void };

/** A watch travels with the task (§27.1 row 1.29). `before`: what the task spent before this run, where it has run
 *  before. */
export const createWatch = (before?: Before): TaskWatch => {
  let first: string | null = null;
  const finishing = new Set<string>();
  let legs = before?.legs ?? 0;
  let tokens = before?.weighted ?? 0;
  const spend = (spent: Spent): void => {
    tokens += spent.weighted;
    before?.kept({ legs, weighted: tokens });
  };
  return {
    retarget: (model, from) => {
      if (first === model) return;
      const previous = first ?? from ?? null;
      if (previous !== null) finishing.add(previous);
      first = model;
    },
    model: (model) => {
      if (model === null) return null;
      first ??= model;
      if (model === first) { finishing.clear(); return null; }
      if (finishing.delete(model)) return null;
      const was = first;
      first = model;
      return { kind: 'model-mismatch', detail: `served ${model}, task started on ${was}` };
    },
    leg: (spent) => {
      legs += 1;
      spend(spent);
    },
    ask: spend,
    rotated: () => {
      first = null;
      finishing.clear();
    },
  };
};
