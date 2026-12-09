// Nearest-rank percentiles: the only statistic the latency gates (R1) are defined in.
export type Summary = {
  readonly n: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
};

const P50 = 0.5;
const P95 = 0.95;

export const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil(p * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? Number.NaN;
};

const PERCENT = 100;
/** `part` of `whole` as a rounded percent: `67%`. */
export const percentOf = (part: number, whole: number): string => `${String(Math.round((part / whole) * PERCENT))}%`;

/** The arithmetic mean, NaN of nothing — an arm's one reading beside its spread (E19, T28). */
export const mean = (values: readonly number[]): number => (values.length === 0 ? Number.NaN : values.reduce((a, b) => a + b, 0) / values.length);

export const summarize = (values: readonly number[]): Summary => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: sorted[0] ?? Number.NaN,
    p50: percentile(sorted, P50),
    p95: percentile(sorted, P95),
    max: sorted[sorted.length - 1] ?? Number.NaN,
  };
};

const THIRDS = 3;

/** How far a series' floor rose: the lowest reading of its last third less the lowest of its first. A collector's
 *  sawtooth swings the peaks and leaves the troughs where they were; what is kept lifts the troughs (E91, E171). */
export const floorRise = (samples: readonly number[]): number => {
  const third = Math.max(1, Math.floor(samples.length / THIRDS));
  return Math.min(...samples.slice(-third)) - Math.min(...samples.slice(0, third));
};

/** `C(n, k)` as a float: small n only (a bench's runs per task), so no overflow guard is needed. */
const choose = (n: number, k: number): number => {
  let c = 1;
  for (let i = 0; i < k; i += 1) c = (c * (n - i)) / (i + 1);
  return c;
};

/** **pass^k** (τ-bench): the chance that k fresh runs of one task *all* pass, estimated without bias from c passes
 *  in n runs as C(c,k)/C(n,k). pass@1 says how often it works; this says whether you can lean on it. NaN when
 *  fewer than k runs were made: an estimate the runs cannot support is not a zero. */
export const passHatK = (n: number, c: number, k: number): number => (n < k ? Number.NaN : choose(c, k) / choose(n, k));

/** Student's t at 97.5 % for 1–30 degrees of freedom, then the normal's 1.96: a bench has a handful of tasks, and
 *  the normal's interval over five pairs would claim twice the certainty the data holds. */
const T975: Readonly<Record<number, number>> = {
  1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
  11: 2.201, 12: 2.179, 13: 2.16, 14: 2.145, 15: 2.131, 16: 2.12, 17: 2.11, 18: 2.101, 19: 2.093, 20: 2.086,
  21: 2.08, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.06, 26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
};
const Z975 = 1.96;
const ONE = 1;

export type Paired = { readonly n: number; readonly mean: number; readonly se: number; readonly lo: number; readonly hi: number; };

/** A paired comparison (Miller, "Adding error bars to evals"): each pair is one task read under arm a and arm b,
 *  and the question is the mean of b − a with a 95 % interval over the pairs. Pairing takes the tasks' own
 *  difficulty out of the noise; an interval that holds 0 means the bench cannot tell the arms apart yet. */
export const pairedDiff = (pairs: readonly (readonly [number, number])[]): Paired => {
  const d = pairs.map(([a, b]) => b - a);
  const m = mean(d);
  const df = d.length - ONE;
  const se = df < ONE ? Number.NaN : Math.sqrt(d.reduce((s, x) => s + (x - m) * (x - m), 0) / df / d.length);
  const t = T975[df] ?? Z975;
  return { n: d.length, mean: m, se, lo: m - t * se, hi: m + t * se };
};
