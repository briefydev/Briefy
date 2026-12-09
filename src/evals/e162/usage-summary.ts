// Cost denominators use the same known-usage runs as their numerator, with exclusions shown beside the result.
import type { z } from 'zod';
import type { readSchema } from './summary.js';
import { passed as isPassed } from './outcomes.js';
import { plus, usageCoverage } from './usage-tokens.js';

type Read = Pick<z.infer<typeof readSchema>, 'ok' | 'metrics'>;
export const knownRuns = (samples: readonly Read[]): readonly Read[] => samples.filter((s) => s.metrics.tokens !== null);

/** Tokens from known-usage runs, including failed and stopped runs, over passes in that same set. Unknown cache
 *  parts remain null; a stopped run is never a pass. The display names any runs excluded for missing usage. */
type PerPass = { readonly passed: number; readonly runs: number; readonly stopped: number; readonly tokens: number | null; readonly cacheRead: number | null; readonly uncached: number | null };
export const perCorrect = (samples: readonly Read[]): PerPass | 'not computable' => {
  const all = knownRuns(samples);
  const passed = all.filter(isPassed).length;
  if (passed === 0) return 'not computable';
  const over = (of: (m: Read['metrics']) => number | null): number | null => {
    const sum = all.reduce<number | null>((n, s) => plus(n, of(s.metrics)), 0);
    return sum === null ? null : sum / passed;
  };
  return {
    passed, runs: all.length, stopped: all.filter((s) => s.metrics.limit).length, tokens: over((m) => m.tokens),
    cacheRead: over((m) => m.usage.cacheRead), uncached: over((m) => plus(plus(m.usage.input, m.usage.cacheWrite), m.usage.output)),
  };
};

const count = (n: number | null): string => (n === null ? 'not reported' : Math.round(n).toLocaleString('en-US'));
export const perPassWords = (all: readonly Read[]): string => {
  const per = perCorrect(all), coverage = usageCoverage(knownRuns(all).length, all.length);
  if (per === 'not computable') return `not computable (no ${coverage === '' ? '' : 'known-usage '}run passed)${coverage}`;
  return `${count(per.tokens)}${coverage} — cache read ${count(per.cacheRead)} · uncached ${count(per.uncached)} — ${String(per.passed)} passed of ${String(per.runs)} runs, ${String(per.stopped)} stopped`;
};
