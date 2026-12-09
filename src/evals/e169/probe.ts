// E169's arithmetic, off the network so it is tested (`probe.test.ts`): the two layouts one aside is put in, the
// requests each is put as — cold, then warm — and what a reading says against the aims (`ASIDE_INPUT`).
//
// **The same inputs, two layouts.** `after` is the aside as the product sends it now (`aside-input.ts`): rules, stable
// parts, changing parts, and a part the session holds pointed to. `before` is the layout task #445 measured: the same
// parts with the changing ones first and nothing pointed to, so the only difference between the arms is the order and
// the pointer — never the model, the settings or the decision inputs.
import { ASIDE_INPUT } from '../../core/budgets.js';
import { ok, type Result } from '../../core/result.js';
import { inSeries } from '../../core/series.js';
import { assembled, type AsideInput } from '../../harness/aside-input.js';
import { cacheMetrics, type CacheMetrics, type CacheSide, type Usage } from '../../providers/types.js';

const ARMS = ['before', 'after'] as const;
export type Arm = (typeof ARMS)[number];
export const HEATS = ['cold', 'warm'] as const;
export type Heat = (typeof HEATS)[number];

/** One request on a session of its own: the usage it came back with, and where its path counts the cache. */
export type Put = (prompt: string) => Promise<Result<{ readonly usage: Usage; readonly side: CacheSide }, string>>;

/** One request's reading: its metrics, or the error that stood in for them — never a 0 that reads as a miss. */
export type Reading = { readonly arm: Arm; readonly heat: Heat } & ({ readonly ok: true; readonly metrics: CacheMetrics } | { readonly ok: false; readonly error: string });

const PERCENT = 100;
const AIM_PCT = Math.round(ASIDE_INPUT.hitRate * PERCENT);
/** The before layout had no budget of its own; it is measured as it was sent, whole. */
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

/** The layout before this change: the changing parts first, then the stable ones, and nothing pointed to. */
export const beforeOf = (input: AsideInput): AsideInput => ({
  rules: input.rules,
  parts: [...input.parts.filter((p) => !p.stable), ...input.parts.filter((p) => p.stable)].map((p) => ({ ...p, stable: false })),
});

/** Both prompts for one aside, or the error that refused the after one: an input over its budget is said, never cut. */
export const layouts = (input: AsideInput, o: { readonly budget: number; readonly held?: string }):Result<Readonly<Record<Arm, string>>, string> => {
  const after = assembled(input, o);
  if (!after.ok) return after;
  const before = assembled(beforeOf(input), { budget: UNBOUNDED });
  if (!before.ok) return before;
  return ok({ before: before.value.prompt, after: after.value.prompt });
};

/** Each arm's prompt put twice, one after the other — cold, then warm — on the same `put`. An arm with no prompt (the
 *  chat has no before: its layout is compiled in) is not put. */
export const probed = async (prompts: Partial<Readonly<Record<Arm, string>>>, put: Put): Promise<readonly Reading[]> => {
  const runs = ARMS.flatMap((arm) => {
    const prompt = prompts[arm];
    return prompt === undefined ? [] : HEATS.map((heat) => ({ arm, heat, prompt }));
  });
  return inSeries(runs, async (r): Promise<Reading> => {
    const got = await put(r.prompt);
    return got.ok ? { arm: r.arm, heat: r.heat, ok: true, metrics: cacheMetrics(got.value.usage, got.value.side) } : { arm: r.arm, heat: r.heat, ok: false, error: got.error };
  });
};

export const readingOf = (readings: readonly Reading[], arm: Arm, heat: Heat): Reading | undefined => readings.find((r) => r.arm === arm && r.heat === heat);

/** Whether a reading meets both aims: 80% cached and at most 5k fresh. */
export const met = (r: Reading | undefined): boolean => r?.ok === true && r.metrics.known && r.metrics.hitPct >= AIM_PCT && r.metrics.fresh <= ASIDE_INPUT.freshTokens;

/** One reading in words: cached and fresh tokens, the hit %, and how far each is from its aim. */
export const said = (r: Reading | undefined): string => {
  if (r === undefined) return 'not put';
  if (!r.ok) return `failed: ${r.error}`;
  if (!r.metrics.known) return 'cache metrics unavailable: the provider sent no cache count';
  const { cached, fresh, hitPct } = r.metrics;
  const over = fresh - ASIDE_INPUT.freshTokens;
  const freshly = over <= 0 ? `within the ${String(ASIDE_INPUT.freshTokens)} aim` : `${String(over)} over the ${String(ASIDE_INPUT.freshTokens)} aim`;
  return `${String(cached)} cached · ${String(fresh)} fresh (${freshly}) · ${String(hitPct)}% hit of the ${String(AIM_PCT)}% aim`;
};

/** **Progress, warm against warm**: the after arm's fresh tokens no more and its hit % no less than the before arm's.
 *  A side with no count is no progress anyone can claim; with no before arm (the chat), the after one meeting the
 *  aims is. */
export const progressed = (readings: readonly Reading[]): boolean => {
  const after = readingOf(readings, 'after', 'warm');
  const before = readingOf(readings, 'before', 'warm');
  if (after?.ok !== true || !after.metrics.known) return false;
  if (before === undefined) return met(after);
  if (!before.ok || !before.metrics.known) return false;
  return after.metrics.fresh <= before.metrics.fresh && after.metrics.hitPct >= before.metrics.hitPct;
};
