// What a task watcher notices while a worker runs (pain 9/13): the served model changing under a task, a
// poisoned trajectory ("you're absolutely right"), a worker stuck on the same failure, a worker whose context
// has reached the ceiling, a task over its budgets. Pure bookkeeping in, a verdict out; the runner decides what
// to do with it.
import { KILL, rotationOff, WORKER } from '../core/budgets.js';

/** `why`: the longer form the transcript keeps and no row draws (`task.alert` carries it the same way) — for the
 *  budget kill, the raw sum beside the weighted one, so the ledger's number and the row's can be read together. */
export type Alert = { readonly kind: 'model-mismatch' | 'trajectory' | 'kill' | 'ceiling'; readonly detail: string; readonly why?: string };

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
  /** Worker prose; an alert once the tells pass the threshold. */
  readonly text: (text: string) => Alert | null;
  /** A checkpoint's newest failed attempt (or an error); an alert when the same one repeats. */
  readonly failure: (signature: string | null) => Alert | null;
  /** How full the worker's context is now, against the ceiling this leg is held to — or `null` tokens for one
   *  more tool call, where the adapter reports no context at all. At most one `rotate` a leg: the gauge is read
   *  from a log that repeats itself, and a second alert on a leg already handing over asks for the same
   *  checkpoint twice. */
  readonly context: (contextTokens: number | null, limit: number) => Alert | null;
  /** One more leg, which spent this much (`spend.ts` `spentOf`); an alert when a cap is crossed. Also ends the leg
   *  the reading above is counted in. */
  readonly leg: (spent: Spent) => Alert | null;
  /** One turn of the checkpoint ask that followed the leg just ended (`parking.ts checkpoint`), which spent this much:
   *  that leg's spend and the task's, counted once, and never one more leg toward the cap — an alert when a cap is
   *  crossed with it in. Without it a ceiling push's ask turn was billed on the ledger and never to the budget. */
  readonly ask: (spent: Spent) => Alert | null;
  /** The closing input once its legs, or its tokens at the rate it spends them, are `KILL.capWarnLegs` legs
   *  short of either cap, else ''. A checkpoint returned to this input ends the task and hands its rest on. */
  readonly nearCap: () => string;
  /** A fresh session took the task over. What belongs to a *session* starts again — the model it is served, the
   *  tells in its prose — and what bounds the *task* carries: legs, context tokens, the repeated failure (27.1
   *  row 1.29). Without the reset a rotation re-fired, on its successor's first event, the very alert that had
   *  caused it. */
  readonly rotated: () => void;
};

const TELLS = /\b(you(?:'|’)?re|you are) (absolutely|completely|totally|entirely) (right|correct)\b/giu;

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

/** The leg cap's kill, in the one spelling it is written in and read back by (R7): `legsOver` is how the planner and
 *  the spec writer find this repo's tasks that ran out of legs (`estimate.ts sizeOf`), off the row's summary. */
const overCap = (legs: number, maxLegs: number): string => `${String(legs)} legs: over the ${String(maxLegs)}-leg cap`;
const OVER_CAP = /\b(\d+) legs: over the (\d+)-leg cap\b/u;

/** The legs a stopped task ran and the cap it ran against, where its summary is the leg cap's kill; else null. */
export const legsOver = (text: string): { readonly ran: number; readonly cap: number } | null => {
  const m = OVER_CAP.exec(text);
  return m?.[1] === undefined || m[2] === undefined ? null : { ran: Number(m[1]), cap: Number(m[2]) };
};

/** Whether a stopped task's summary is a kill by one of its own two caps — its legs or its tokens — and not a day's
 *  ceiling or a vendor's turn limit, which `cause.ts` reads as 'budget' too. */
export const overItsCap = (text: string): boolean => legsOver(text) !== null || text.includes(OVER_BUDGET) || text.includes(CAP_HANDOFF);

/** **Whether a task has reached either of its caps over its whole life** (Dependable, part 15), said as what it spent
 *  of both, else '': what a resume asks before it starts a run. Reached, not past, as `capped` below reads it: a run of a
 *  task at its cap could only read its whole history again for one more leg, to be stopped by that leg. */
export const reached = (spent: { readonly legs: number; readonly weighted: number }, maxLegs: number): string => {
  return spent.legs < maxLegs && spent.weighted < KILL.maxTaskTokens ? '' : `${String(Math.round(spent.weighted))} of its ${String(KILL.maxTaskTokens)} weighted tokens and ${String(spent.legs)} of its ${String(maxLegs)} legs spent`;
};

/** Which of the task's caps is `KILL.capWarnLegs` legs off, said as what is spent of it, else '': its legs, or its tokens
 *  at the rate its legs have spent them — a budget met in one leg more is as near as a cap met in one leg more. */
const near = (legs: number, tokens: number, maxLegs: number): string => {
  if (maxLegs - legs <= KILL.capWarnLegs) return `${String(legs)} of this task's ${String(maxLegs)} legs`;
  const perLeg = legs === 0 ? 0 : tokens / legs;
  return perLeg > 0 && KILL.maxTaskTokens - tokens <= perLeg * KILL.capWarnLegs ? `${String(Math.round(tokens))} of this task's ${String(KILL.maxTaskTokens)} weighted tokens` : '';
};

/** **What the task's earlier runs spent** (Dependable, part 15, 2026-10-28): the legs on its row and its ledger's
 *  tokens (`spend.ts spentBefore`), which a run's watch starts from. `kept` is told the task's legs and weighted
 *  tokens after each leg and each ask, so the run after this one starts from them too and the board row reads the
 *  watch's own number. Without it every resume, restart and re-placement began at 0:
 *  #2300 ran 43 legs and 88M tokens over 26 resumes under a 12-leg, 3M cap, and was never stopped. */
export type Before = Pick<Spent, 'weighted' | 'raw'> & { readonly legs: number; readonly kept: (now: { readonly legs: number; readonly weighted: number }) => void };

/** `maxLegs` is the owner's number, passed in rather than read from the budget: a task's leg cap is settable
 *  like the other five (P14). It is fixed for the life of one task on purpose — a watch travels with the task
 *  (§27.1 row 1.29), and a bound that moved under a running task would be a bound nothing could reason about.
 *  `before`: what the task spent before this run, where it has run before — the caps are the task's, not a run's. */
export const createWatch = (maxLegs: number = KILL.maxLegs, before?: Before): TaskWatch => {
  let first: string | null = null;
  const finishing = new Set<string>();
  let tells = 0;
  let lastFailure: string | null = null;
  let repeats = 0;
  let legs = before?.legs ?? 0;
  let tokens = before?.weighted ?? 0;
  let raw = before?.raw ?? 0;
  let asked = false;
  let gauged = false;
  let tools = 0;
  const spend = (spent: Spent): void => {
    tokens += spent.weighted;
    raw += spent.raw;
    before?.kept({ legs, weighted: tokens });
  };
  /** The task's caps as they stand: its legs past the cap, else its spend past the budget. */
  const capped = (cacheRatio: number, pending?: Spent): Alert | null => {
    if (legs > maxLegs) return { kind: 'kill', detail: overCap(legs, maxLegs) };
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
    text: (text) => {
      tells += [...text.matchAll(TELLS)].length;
      return tells >= KILL.tellsBeforeRotate ? { kind: 'trajectory', detail: `${String(tells)} sycophancy tells: the session is agreeing, not thinking` } : null;
    },
    failure: (signature) => {
      if (signature === null) return null;
      repeats = signature === lastFailure ? repeats + 1 : 1;
      lastFailure = signature;
      return repeats >= KILL.stuckRepeats ? { kind: 'kill', detail: `stuck ${String(repeats)}× on: ${signature}` } : null;
    },
    context: (contextTokens, limit) => {
      // A bench arm with rotation off (`budgets.ts rotationOff`) asks for no hand-over, by gauge or by tool count.
      if (rotationOff()) return null;
      // A tool call counts only while nothing has reported a real number this leg: the stand-in is for an
      // adapter that has no gauge at all, never a second ceiling under one that has.
      tools += contextTokens === null && !gauged ? 1 : 0;
      gauged = gauged || contextTokens !== null;
      const over = contextTokens === null ? tools > WORKER.checkpointTools : contextTokens > limit;
      if (asked || !over) return null;
      asked = true;
      return {
        kind: 'ceiling',
        detail:
          contextTokens === null
            ? `${String(tools)} tool calls and no context reported: hand over before the window fills`
            : `${String(contextTokens)} context tokens, past the ${String(limit)} ceiling: hand over rather than grow`,
      };
    },
    leg: (spent) => {
      legs += 1;
      spend(spent);
      asked = false;
      gauged = false;
      tools = 0;
      return capped(spent.cacheRatio);
    },
    ask: (spent) => {
      spend(spent);
      return capped(spent.cacheRatio);
    },
    nearCap: () => {
      const spent = near(legs, tokens, maxLegs);
      return spent === '' ? '' : `\n## leg cap\n${spent} are spent: save what you have to disk now and return a checkpoint with the completed work, remaining work and evidence. End this task now; do no further implementation. What is left is handed to fresh tasks from your committed branch.`;
    },
    rotated: () => {
      first = null;
      finishing.clear();
      tells = 0;
      // The gauge is the session's too (P10): a session handed over without a checkpoint — the tester's, to the
      // builder — must not leave its own ceiling push spent, or its tool count, to the one after it.
      asked = false;
      gauged = false;
      tools = 0;
    },
  };
};
