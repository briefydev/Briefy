// Nearest-rank percentiles: the only statistic the latency gates (R1) are defined in.
type Summary = {
  readonly n: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
};

export const P50 = 0.5;
const P95 = 0.95;

export const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil(p * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? Number.NaN;
};

const PERCENT = 100;
/** `part` of `whole` as a rounded percent: `67%`. */
export const percentOf = (part: number, whole: number): string => `${String(Math.round((part / whole) * PERCENT))}%`;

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
