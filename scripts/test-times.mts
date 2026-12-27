// Writes `scripts/test-times.txt` anew: what each test file takes on CI, which `test-shards.ts` cuts the suite by. Give it
// the logs of a few green Linux runs, one file a run; a file's time is the median of them. Only the jobs that run a part of
// the suite are read.
//
//   gh run view <run> --log > <run>.log
//   bun scripts/test-times.mts <run>.log …
//
// The commit hook refuses a vendor's name here, in a file's path too: take those lines out, and the files count as the median.
import { readFileSync, writeFileSync } from 'node:fs';
import { summarize } from '../src/core/stats.js';
import { ciDurations } from './ci-times.js';
import { TIMES_FILE } from './test-shards.js';

const LEAST_S = 5;

const logs = process.argv.slice(2);
const taken = new Map<string, number[]>();
for (const log of logs) for (const [file, ms] of ciDurations(readFileSync(log, 'utf8'))) taken.set(file, [...(taken.get(file) ?? []), ms]);
if (taken.size === 0) {
  process.stderr.write('test-times: no test file’s time in what was given; name the logs of whole CI runs\n');
  process.exit(1);
}
const lines = [...taken].map(([file, ms]) => ({ file, seconds: Math.round(summarize(ms).p50 / 1000) })).filter((t) => t.seconds >= LEAST_S).sort((a, b) => (a.file < b.file ? -1 : 1));
writeFileSync(TIMES_FILE, `# Seconds each test file takes on CI, from ${String(LEAST_S)} up. Refresh: bun scripts/test-times.mts <log of a CI run>…\n${lines.map((t) => `${String(t.seconds)} ${t.file}\n`).join('')}`);
