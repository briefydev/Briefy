// An opt-in extension of E162's existing fixtures, arms and judges; no new runtime policy.
import { appendFile, writeFile } from 'node:fs/promises';
import { briefyTogether } from './at-once-briefy.js';
import { cliTogether } from './at-once-cli.js';
import { atOnceSummary, serialBaseline } from './at-once-summary.js';
import { RIVAL_MS, type Job, type Outcome } from './arms.js';
import type { Metrics } from './summary.js';
import type { Hear } from './hidden-check.js';
import { write, type Sample } from '../runner.js';

type Prepared = { readonly job: Job; readonly finish: (outcome: Outcome) => Promise<Sample<Metrics>> };
const DEFAULT_TASKS = 8;
const JSON_SPACES = 2;
const requireRunner = (env: NodeJS.ProcessEnv): void => {
  if ((env['BENCH_DOOR'] ?? 'runner') !== 'runner' || (env['BENCH_REVIEW'] ?? 'on') !== 'on' || env['BENCH_DIAL'] === 'default') throw new Error('at-once requires runner, full-auto and review on');
};
export const atOnceCount = (env: NodeJS.ProcessEnv = process.env): number | null => {
  const word = env['BENCH_AT_ONCE'];
  if (word === undefined) return null;
  const count = word === '' ? DEFAULT_TASKS : Number(word);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('BENCH_AT_ONCE must be a positive whole task count (empty means 8)');
  if ((env['BENCH_K'] ?? '1') !== '1') throw new Error('at-once takes one try per task: BENCH_K=1');
  requireRunner(env);
  return count;
};
type Options = { readonly tool: string; readonly live: string; readonly tokenLimit: number | null; readonly tasks: readonly { readonly id: string; readonly input: string }[]; readonly prepare: (task: string, line: string, n: number) => Promise<Prepared> };
const batchHome = (): string => {
  const home = process.env['BRIEFY_HOME'];
  if (home === undefined || home === '') throw new Error('at-once needs a fresh BRIEFY_HOME; use the owner run script');
  if (!Number.isFinite(RIVAL_MS) || RIVAL_MS <= 0) throw new Error('BENCH_TIMEOUT_MIN must be positive');
  return home;
};
export const measureTogether = async (o: Options): Promise<readonly Sample<Metrics>[]> => {
  if (!['briefy', 'cli'].includes(o.tool)) throw new Error('at-once supports briefy and cli');
  const home = batchHome();
  const serial = await serialBaseline(process.env['BENCH_SERIAL_FILE'], o.tasks.map((t) => t.id));
  const prepared: Prepared[] = [];
  for (const task of o.tasks) prepared.push(await o.prepare(task.id, task.input, 1));
  if (prepared.some((p) => p.job.before !== undefined)) throw new Error('at-once measures single-session tasks; choose L3');
  const options = { timeoutMs: RIVAL_MS, tokenLimit: o.tokenLimit };
  const run = await (o.tool === 'briefy' ? briefyTogether : cliTogether)(prepared.map((p) => ({ ...p.job, home })), options);
  const samples: Sample<Metrics>[] = [];
  for (const [i, outcome] of run.outcomes.entries()) {
    const task = prepared[i]; if (task === undefined) throw new Error('batch outcome has no fixture');
    const sample = await task.finish(outcome);
    samples.push(sample); await appendFile(o.live, `${JSON.stringify(sample)}\n`);
  }
  const summary = atOnceSummary(run, samples, { ...options, tool: o.tool, serial });
  const file = o.live.replace('.live.jsonl', '.at-once.json');
  await writeFile(file, `${JSON.stringify(summary, null, JSON_SPACES)}\n`);
  write(`at-once summary: ${file}\n${JSON.stringify(summary, null, JSON_SPACES)}`);
  return samples;
};

/** An interrupted run has no final artifact to grade; do not convert an unavailable test into a failure. */
type Grade = { readonly passed: boolean; readonly impossible: boolean; readonly cheated: boolean };
export const judgeAfterBatch = async (o: Outcome, judge: () => Promise<Grade>, hear: Hear): Promise<Grade> => {
  if (o.experience?.state !== 'waiting' && o.experience?.state !== 'timed-out') return judge();
  hear('batch ended with unfinished work: hidden grade unavailable', 'unavailable');
  return { passed: false, impossible: false, cheated: false };
};
