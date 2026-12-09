// E162's token limit (BENCH_MAX_TOKENS; unset, no limit). On 2026-11-16 a run burned 4M tokens before it was stopped
// by hand (three agent takeovers at 0.58M, 1.39M and 1.98M), and a run killed that way leaves no summary. With a limit
// the run stops itself: once the tokens booked so far pass it, no further task run starts, the summary is written for
// what finished, and the last row says where it stopped (`what-happened.ts stopped`).
// **The stop comes between task runs, never inside one**: a leg's tokens are booked only when the leg ends, so nothing
// here can see a run crossing the limit while it is still going. The limit is the point after which nothing new
// starts, not a cap on what the run in flight may spend.
import type { Sample } from '../runner.js';
import type { Metrics } from './summary.js';
import type { Happened } from './what-happened.js';

/** The limit in tokens, or null where none is set. A word that is not a whole number above 0 stops the bench before
 *  any model runs: a limit read as "none" by mistake is the 4M run again. */
export const tokenLimit = (env: NodeJS.ProcessEnv = process.env): number | null => {
  const word = env['BENCH_MAX_TOKENS'];
  if (word === undefined || word === '') return null;
  const limit = Number(word);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error(`BENCH_MAX_TOKENS must be a whole number of tokens above 0, or unset: got ${word}`);
  return limit;
};

type Run = Sample<Metrics>;
/** What a run booked: its total, or what is known of it where the ledger left a call unresolved. */
const booked = (runs: readonly Run[]): number => runs.reduce((n, s) => n + (s.metrics.tokens ?? s.metrics.knownTokens ?? 0), 0);

const stopAfter = (limit: number | null, spent: number, left: number): Happened['stopped'] =>
  limit === null || spent <= limit || left === 0 ? null : { limit, booked: spent, notStarted: left };

type Jobs<J> = {
  readonly jobs: readonly J[];
  readonly limit: number | null;
  readonly run: (job: J) => Promise<Run>;
  /** Each run as it lands, the stopped one already marked (the live file, `run.ts`). */
  readonly keep: (run: Run) => Promise<void>;
};

/** Every job in turn, until the tokens booked pass the limit with jobs still to start: the run that passed it is the
 *  last, and carries the stop. A limit passed by the very last job stopped nothing, and marks nothing. */
export const withinBudget = async <J>(o: Jobs<J>): Promise<readonly Run[]> => {
  const runs: Run[] = [];
  for (const [i, job] of o.jobs.entries()) {
    const measured = await o.run(job);
    const stop = stopAfter(o.limit, booked([...runs, measured]), o.jobs.length - i - 1);
    const run = stop === null ? measured : { ...measured, metrics: { ...measured.metrics, happened: { ...measured.metrics.happened, stopped: stop } } };
    runs.push(run);
    await o.keep(run);
    if (stop !== null) break;
  }
  return runs;
};
