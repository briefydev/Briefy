// Floors and peaks of the recorder's periodic samples (retention.ts `sample`). Each reading is one instant, so a floor
// or peak is the lowest or highest reading taken, never the continuous extreme between two readings.
import { z } from 'zod';
import { summarize } from '../../core/stats.js';

const reading = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional();
/** A sample row's phase and memory readings. A reading the capture lacks, as null or by omission, reads unavailable. */
export const sampledSchema = z.object({
  phase: z.enum(['warm', 'stream', 'cleanup']), heapBytes: reading, rssBytes: reading, footprintBytes: reading,
});
type Sample = z.infer<typeof sampledSchema>;
type Metric = 'heapBytes' | 'rssBytes' | 'footprintBytes';
type Extremes = { readonly floor: number; readonly peak: number } | 'unavailable';
type SampledMemory = { readonly samples: number } & Readonly<Record<Metric, Extremes>>;
export type ArmMemory = { readonly checkpoints: readonly SampledMemory[]; readonly run: SampledMemory };
export type WithMemory = { readonly memory: SampledMemory };
export type PairedMemory = { readonly basis: string; readonly baseline: SampledMemory; readonly patched: SampledMemory };

/** A floor over only the samples present, or over none, would claim coverage its window lacks: it reads unavailable, never 0. */
const extremes = (samples: readonly Sample[], metric: Metric): Extremes => {
  const values = samples.flatMap((sample) => sample[metric] ?? []);
  if (values.length === 0 || values.length !== samples.length) return 'unavailable';
  const { min, max } = summarize(values);
  return { floor: min, peak: max };
};
const sampled = (samples: readonly Sample[]): SampledMemory => ({ samples: samples.length, heapBytes: extremes(samples, 'heapBytes'),
  rssBytes: extremes(samples, 'rssBytes'), footprintBytes: extremes(samples, 'footprintBytes') });

/** The recorder samples before each snapshot, so a snapshot closes the window of samples since the previous one.
 *  The run is every reading taken under load: the cleanup reading follows teardown and is the cleanup checkpoint's alone. */
export const armMemory = (rows: readonly ({ readonly type: 'snapshot' | 'complete' } | Sample & { readonly type: 'sample' })[]): ArmMemory => {
  const windows: Sample[][] = [[]];
  for (const row of rows) {
    if (row.type === 'sample') windows.at(-1)?.push(row);
    else if (row.type === 'snapshot') windows.push([]);
  }
  return { checkpoints: windows.slice(0, -1).map((samples) => sampled(samples)),
    run: sampled(windows.flat().filter(({ phase }) => phase !== 'cleanup')) };
};

/** A checkpoint's window; one the capture never closed reads unavailable. */
export const checkpointMemory = (arm: ArmMemory, i: number): SampledMemory => arm.checkpoints[i] ?? sampled([]);

type Measured = { readonly run: { readonly sampleMs: number }; readonly memory: ArmMemory };
/** Both arms sample on one cadence: the pair refuses a differing `sampleMs` before it is compared. */
export const pairedMemory = (baseline: Measured, patched: Measured): PairedMemory => ({
  basis: `floor/peak: lowest/highest reading sampled every ${String(baseline.run.sampleMs)} ms, not continuous extremes; `
    + 'a checkpoint covers the samples since the previous snapshot, the run every sample under load without the cleanup reading',
  baseline: baseline.memory.run, patched: patched.memory.run,
});
