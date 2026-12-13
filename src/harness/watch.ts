// What a task watcher notices while a worker runs (pain 9/13): the served model changing under a task, and a task over
// its token budget — the money limit. Pure bookkeeping in, a verdict out; the runner decides what to do with it. A full
// context is the worker CLI's own: it compacts its session itself, and nothing here hands a task over for it. What the
// worker says, how often one failure repeats and how many legs it runs are never grounds to stop it (owner, 2026-12-13).
import { KILL } from '../core/budgets.js';

/** `why`: the longer form the transcript keeps and no row draws (`task.alert` carries it the same way) — for the
 *  budget kill, the raw sum beside the weighted one, so the ledger's number and the row's can be read together. */
export type Alert = { readonly kind: 'model-mismatch' | 'kill'; readonly detail: string; readonly why?: string };

/** What a leg spent, in the two readings one usage event yields (`spend.ts` `spentOf`). `weighted` is what the
 *  budget compares — every token at the weight it is billed, a cache read at `cacheRatio` of an uncached one.
 *  `raw` is every token read, the cache at full weight: the ledger's number, kept so the kill can say both.
 *  `cacheRatio` is the weight the reads carried, so the kill can say that too. */
export type Spent = { readonly weighted: number; readonly raw: number; readonly cacheRatio: number };

export type TaskWatch = {
  /** A usage event named the served model; an alert when it differs from the task's expected model. */
  readonly model: (model: string | null) => Alert | null;
  /** A live move changes the expected model; one in-flight call may still finish on `from`. */
  readonly retarget: (model: string, from?: string | null) => void;
  /** One more leg, which spent this much (`spend.ts` `spentOf`); an alert when the budget is crossed. The legs are
   *  counted only for the rate the task spends at (`nearCap`), and kept on its row. */
  readonly leg: (spent: Spent) => Alert | null;
  /** One turn of the checkpoint ask that followed the leg just ended (`parking.ts checkpoint`), which spent this much:
   *  that leg's spend and the task's, counted once, and never one more leg — an alert when the budget is crossed with
   *  it in. Without it an ask turn was billed on the ledger and never to the budget. */
  readonly ask: (spent: Spent) => Alert | null;
  /** The closing input once its tokens, at the rate its legs spend them, are `KILL.capWarnLegs` legs short of the
   *  budget, else ''. A checkpoint returned to this input ends the task and hands its rest on. */
  readonly nearCap: () => string;
  /** A fresh session took the task over. What belongs to a *session* starts again — the model it is served — and
   *  what bounds the *task* carries: its tokens (27.1 row 1.29). Without the reset a rotation re-fired, on its
   *  successor's first event, the very alert that had caused it. */
  readonly rotated: () => void;
};

const PERCENT = 100;

/** The budget kill, said honestly (row 19, 2026-09-16): the number the budget compared is the weighted one, and
 *  the line says what the weight was, because the owner read "3488179 tokens spent" against a 3M budget on a task
 *  that had paid for a tenth of that and could not see why it died. The raw sum travels as `why`. */
const OVER_BUDGET = 'weighted tokens spent: over the task budget';
/** The graceful cap ending, read by the same goal hand-off and cause readers as a hard cap stop. */
export const CAP_HANDOFF = 'handed on near its task cap';
const overTaskBudget = (weighted: number, raw: number, cacheRatio: number): Alert => ({
  kind: 'kill',
  detail: `${String(Math.round(weighted))} ${OVER_BUDGET} — cache reads at ${String(Math.round(cacheRatio * PERCENT))}%`,
  why: `${String(raw)} tokens read in all, every cache read counted in full`,
});

/** Whether a stopped task's summary is a kill by its own token budget, or its graceful hand-off near it — and not a
 *  day's ceiling or a vendor's turn limit, which `cause.ts` reads as 'budget' too. */
export const overItsCap = (text: string): boolean => text.includes(OVER_BUDGET) || text.includes(CAP_HANDOFF);

/** **Whether a task has reached its budget over its whole life** (Dependable, part 15), said as what it spent of it,
 *  else '': what a resume asks before it starts a run. Reached, not past, as `capped` below reads it: a run of a task
 *  at its budget could only read its whole history again for one more leg, to be stopped by that leg. */
export const reached = (weighted: number): string =>
  weighted < KILL.maxTaskTokens ? '' : `${String(Math.round(weighted))} of its ${String(KILL.maxTaskTokens)} weighted tokens spent`;

/** The task's budget `KILL.capWarnLegs` legs off, at the rate its legs have spent it, said as what is spent of it,
 *  else ''. */
const near = (legs: number, tokens: number): string => {
  const perLeg = legs === 0 ? 0 : tokens / legs;
  return perLeg > 0 && KILL.maxTaskTokens - tokens <= perLeg * KILL.capWarnLegs ? `${String(Math.round(tokens))} of this task's ${String(KILL.maxTaskTokens)} weighted tokens` : '';
};

/** **What the task's earlier runs spent** (Dependable, part 15, 2026-10-28): the legs on its row and its ledger's
 *  tokens (`spend.ts spentBefore`), which a run's watch starts from. `kept` is told the task's legs and weighted
 *  tokens after each leg and each ask, so the run after this one starts from them too and the board row reads the
 *  watch's own number. Without it every resume, restart and re-placement began at 0:
 *  #2300 ran 43 legs and 88M tokens over 26 resumes under a 12-leg, 3M cap, and was never stopped. */
export type Before = Pick<Spent, 'weighted' | 'raw'> & { readonly legs: number; readonly kept: (now: { readonly legs: number; readonly weighted: number }) => void };

/** A watch travels with the task (§27.1 row 1.29). `before`: what the task spent before this run, where it has run
 *  before — the budget is the task's, not a run's. */
export const createWatch = (before?: Before): TaskWatch => {
  let first: string | null = null;
  const finishing = new Set<string>();
  let legs = before?.legs ?? 0;
  let tokens = before?.weighted ?? 0;
  let raw = before?.raw ?? 0;
  const spend = (spent: Spent): void => {
    tokens += spent.weighted;
    raw += spent.raw;
    before?.kept({ legs, weighted: tokens });
  };
  /** The task's budget as it stands: its spend past it, else nothing. */
  const capped = (cacheRatio: number, pending?: Spent): Alert | null => {
    // The newest leg's weight is the task's: a served model that changes under a task is a `model-mismatch`
    // above, and rotates, so one task's reads are one vendor's — and a switch you asked for is the newest.
    const weighted = tokens + (pending?.weighted ?? 0);
    return weighted > KILL.maxTaskTokens ? overTaskBudget(weighted, raw + (pending?.raw ?? 0), cacheRatio) : null;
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
      return finishing.delete(model) ? null : { kind: 'model-mismatch', detail: `served ${model}, task started on ${first}` };
    },
    leg: (spent) => {
      legs += 1;
      spend(spent);
      return capped(spent.cacheRatio);
    },
    ask: (spent) => {
      spend(spent);
      return capped(spent.cacheRatio);
    },
    nearCap: () => {
      const spent = near(legs, tokens);
      return spent === '' ? '' : `\n## task budget\n${spent} are spent: save what you have to disk now and return a checkpoint with the completed work, remaining work and evidence. End this task now; do no further implementation. What is left is handed to fresh tasks from your committed branch.`;
    },
    rotated: () => {
      first = null;
      finishing.clear();
    },
  };
};
