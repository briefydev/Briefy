// Which test files a CI job runs: `vitest.config.ts` hands vitest this in place of its own cut, which gives every job the
// same number of files whatever they take. Read from the file list and `test-times.txt` alone, so the jobs of a run agree
// without asking each other.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { summarize } from '../src/core/stats.js';

export const TIMES_FILE = 'scripts/test-times.txt';

/** Whole seconds by file, off lines of `<seconds> <path>`; any other line gives none. */
export const timesIn = (text: string): ReadonlyMap<string, number> =>
  new Map(text.split('\n').flatMap((line) => {
    const [seconds = '', path = ''] = line.split(' ');
    return path !== '' && Number(seconds) > 0 ? [[path, Number(seconds)] as const] : [];
  }));

/** Each file's job, from 1: the longest first, each to the job with the least so far. A file with no time counts as the
 *  median of those that have one. */
export const jobsOf = (files: readonly string[], count: number, times: ReadonlyMap<string, number>): ReadonlyMap<string, number> => {
  const median = times.size === 0 ? 1 : summarize([...times.values()]).p50;
  const cost = (file: string): number => times.get(file) ?? median;
  const sums = Array.from({ length: count }, () => 0);
  // Ties by code unit: a locale's order differs between machines.
  const longestFirst = [...new Set(files)].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  return new Map(longestFirst.map((file) => {
    const least = sums.indexOf(Math.min(...sums));
    sums[least] = (sums[least] ?? 0) + cost(file);
    return [file, least + 1];
  }));
};

/** The test files of one job, in the order given. */
export const ofJob = <T extends { readonly moduleId: string }>(specs: readonly T[], root: string, shard: { readonly index: number; readonly count: number }, times: ReadonlyMap<string, number>): T[] => {
  const path = (spec: T): string => relative(root, spec.moduleId);
  const jobs = jobsOf(specs.map(path), shard.count, times);
  return specs.filter((spec) => jobs.get(path(spec)) === shard.index);
};

export default class ShardsByTime extends BaseSequencer {
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config, times = join(root, TIMES_FILE);
    return Promise.resolve(shard === undefined ? files : ofJob(files, root, shard, timesIn(existsSync(times) ? readFileSync(times, 'utf8') : '')));
  }
}
