// The estimate contract (§12 phase 3). A meter shows money leaving; an orchestrator says what a goal will cost
// before it starts and tells you when it was wrong. Every number here is computed from rows Briefy already
// writes — the median duration and spend of the finished tasks in this repo, per adapter and per mode — so an
// estimate is a measurement of this repo's own history and never a guess dressed as one.
//
// Two things fall out of the same table: a defensible default for the budget ceiling, and the outcome record
// that lets assignment learn which model is good at which work here. The estimates improve with use, which is
// the only thing in the product that compounds.
import type { Result } from '../core/result.js';
import type { Plan } from '../core/goal.js';
import { ESTIMATE } from '../core/budgets.js';
import { ownCallsOr, type Config } from '../core/config.js';
import type { TaskRow } from '../memory/store.js';
import { arbiterOn, type Arbiter, type Sized as TaskSize } from './arbiter.js';

const MS_PER_MINUTE = 60_000;
const { enoughSamples: ENOUGH, unknownTaskMs: UNKNOWN_MS } = ESTIMATE;
const HALF = 2;

export type Outcome = { readonly ms: number; readonly costUsd: number; readonly tokens: number };
export type Estimate = { readonly ms: number; readonly costUsd: number; readonly tokens: number; readonly from: number };

const median = (ns: readonly number[]): number => {
  if (ns.length === 0) return 0;
  const sorted = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / HALF);
  return sorted.length % HALF === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / HALF : (sorted[mid] ?? 0);
};

/** A task that actually finished: anything else says nothing about how long the work takes. */
const finished = (rows: readonly TaskRow[]): readonly TaskRow[] => rows.filter((r) => (r.state === 'done' || r.state === 'merged') && r.updatedAt > r.at);

const outcomeOf = (rows: readonly TaskRow[]): Outcome => ({
  ms: median(rows.map((r) => r.updatedAt - r.at)),
  costUsd: median(rows.map((r) => r.costUsd)),
  tokens: median(rows.map((r) => r.contextTokens)),
});

/** What one task of this shape has cost here before: its own kind if there is enough of it, else the repo's. */
export const outcomeFor = (rows: readonly TaskRow[], { mode, adapter }: { readonly mode: string; readonly adapter: string | null }): Outcome => {
  const done = finished(rows);
  const alike = done.filter((r) => r.mode === mode && (adapter === null || r.adapter === adapter));
  const sample = alike.length >= ENOUGH ? alike : done;
  return sample.length === 0 ? { ms: UNKNOWN_MS, costUsd: 0, tokens: 0 } : outcomeOf(sample);
};

/** The critical path: tasks with no dependencies run together, so a plan takes as long as its longest chain,
 *  not as long as the sum of its parts. Cost is the sum either way — parallelism buys time, not money. */
const longestChain = (plan: Plan, msOf: (index: number) => number): number => {
  const depth = plan.tasks.map(() => 0);
  plan.tasks.forEach((t, i) => {
    const waits = t.depends_on.filter((d) => d >= 0 && d < i).map((d) => depth[d] ?? 0);
    depth[i] = Math.max(0, ...waits) + msOf(i);
  });
  return Math.max(0, ...depth);
};

/** A plan's estimate from the tasks this store has finished — the repo's own history (the store holds every repo's: the
 *  card says "in this repo"), never a goal's own tasks. The one estimate a plan has: the plan's card and its dialog
 *  read it alike (the first-time walk, 2026-11-28: "~2 min · 2%" on one, "~1 min · ~10%" on the other, two row sets). */
export const estimateFromStore = (store: { readonly tasks: () => Result<readonly TaskRow[], Error> }, plan: Plan, repo?: string | null): Estimate => {
  const done = store.tasks();
  return estimatePlan(plan, done.ok ? done.value.filter((t) => t.goalId === null && (repo === undefined || t.repo === repo)) : []);
};

export const estimatePlan = (plan: Plan, rows: readonly TaskRow[]): Estimate => {
  const each = plan.tasks.map((t) => outcomeFor(rows, { mode: t.mode, adapter: t.adapter ?? null }));
  return {
    ms: longestChain(plan, (i) => each[i]?.ms ?? UNKNOWN_MS),
    costUsd: each.reduce((n, o) => n + o.costUsd, 0),
    tokens: each.reduce((n, o) => n + o.tokens, 0),
    from: finished(rows).length,
  };
};

/** What the plan card says: one reading for the card and the plan dialog (`core/goal.ts estimateParts`). */
export { estimateLine } from '../core/goal.js';

/** **Each task inside two thirds of its leg cap** (the owner, 2026-10-15): #250, #316 and #321 each ran 13 legs against
 *  the 12-leg cap and needed a person to resume them. A share of the cap the task runs under, never a cap of its own. */
const SIZE = { fitTake: 2, fitOf: 3 } as const;

/** The most legs one task may be planned to take: two thirds of the cap it runs under (`SIZE`), so a task still has
 *  room for the legs nobody planned before the cap's warning, two legs short of it, ever reads. */
export const fitMark = (cap: number): number => Math.floor((cap * SIZE.fitTake) / SIZE.fitOf);

export type SizingContext = {
  readonly config?: (() => Pick<Config, 'ownCalls'>) | undefined;
  readonly repo: string;
  readonly judge?: Arbiter;
};

/** The size a task is filed at. With own calls in workers it is `small`, said by nobody's guess: the worker reads the
 *  task, not a word count. With them off, the judge's model says it (`arbiter.ts`). */
export const sizeFor = (d: SizingContext, ask: Parameters<Arbiter['size']>[0]): TaskSize | Promise<TaskSize> =>
  ownCallsOr(d.config, d.repo) ? { size: 'small', nothing: '' } : (d.judge ?? arbiterOn()).size(ask);

const USD_DECIMALS = 2;

/** What a review will cost, from the reviews this store has already run — said on the row before a token is spent
 *  (M11.5). A second full worker pass at ~0.65× the task was on by default and silent about it. */
export const reviewPriced = (rows: readonly TaskRow[]): { readonly ms: number; readonly costUsd: number; readonly tokens: number; readonly line: string } => {
  const e = outcomeFor(rows, { mode: 'review', adapter: null });
  const line = e.ms === 0 ? 'cost: no review on record yet to estimate from' : `cost: ~${String(Math.round(e.ms / MS_PER_MINUTE))} min${e.costUsd > 0 ? ` · ~$${e.costUsd.toFixed(USD_DECIMALS)}` : ''} · ~${String(Math.round(e.tokens))} tokens, from earlier reviews`;
  return { ...e, line };
};
