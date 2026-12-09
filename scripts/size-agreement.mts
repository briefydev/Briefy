// Offline only: read the host's read-only SQLite export on stdin, never from the worker or daemon.
// Export and interpretation: scripts/size-agreement.md.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { KILL } from '../src/core/budgets.js';
import { MODES } from '../src/core/intent.js';
import { parsed } from '../src/core/json.js';
import { sizeOf, sizeReasonOf, taskSize } from '../src/harness/estimate.js';
import { parseSpec, splitSpec } from '../src/harness/spec.js';

const sizes = ['trivial', 'small', 'large'] as const;
const tokens = z.number().int().nonnegative();
const snapshotSchema = z.object({
  events: z.array(z.object({
    seq: z.number().int(),
    at: z.number().int(),
    body: z.object({ taskId: z.string(), size: z.enum(sizes).optional(), brief: z.string().optional() }),
  })),
  tasks: z.array(z.object({
    id: z.string(), mode: z.string(), repo: z.string().nullable(), brief: z.string(), summary: z.string(),
    updatedAt: z.number().int(), report: z.string().nullable(),
  })),
  usage: z.array(z.object({
    task_id: z.string().nullable(), worker_id: z.string(), input: tokens, output: tokens,
    cache_read: tokens, cache_write: tokens,
  })),
});
const changesSchema = z.object({ changes: z.array(z.object({ path: z.string().min(1) })) });

const capIn = (brief: string): number | undefined => {
  const legs = parseSpec(brief)?.legs;
  if (legs === undefined) return undefined;
  const value = /^~\d+ of (\d+) legs/u.exec(legs)?.[1];
  return value === undefined ? NaN : Number(value);
};

const median = (ns: readonly number[]): number | null => {
  if (ns.length === 0) return null;
  const sorted = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? null);
};

/** One comparison per compile; outcome measurements use each task's latest usable compile only. */
export const sizeAgreement = (input: unknown) => {
  const snapshot = snapshotSchema.parse(input);
  const tasks = new Map(snapshot.tasks.map((row) => [row.id, row]));
  const excluded = { missingTask: 0, missingRepo: 0, missingSize: 0, unsupportedMode: 0, unusable: 0 };
  const compared = snapshot.events.flatMap((event) => {
    const row = tasks.get(event.body.taskId);
    if (row === undefined) { excluded.missingTask++; return []; }
    if (row.repo === null) { excluded.missingRepo++; return []; }
    if (event.body.size === undefined) { excluded.missingSize++; return []; }
    const mode = MODES.find((m) => m === row.mode);
    if (mode === undefined) { excluded.unsupportedMode++; return []; }
    const brief = event.body.brief ?? row.brief;
    const line = splitSpec(brief).line;
    const savedCap = capIn(brief);
    const cap = savedCap ?? KILL.maxLegs;
    if (line.trim() === '' || !Number.isSafeInteger(cap) || cap <= 0) { excluded.unusable++; return []; }
    // A current stop is usable only before this compile; the task never supplies its own history.
    const estimated = sizeOf(line, { cap, mode, rows: snapshot.tasks.filter((r) => r.id !== row.id && r.repo === row.repo && r.updatedAt < event.at) });
    const rule = taskSize(line, mode);
    return [{
      seq: event.seq, taskId: row.id, mode, line,
      call: event.body.size, rule, reason: sizeReasonOf(line, mode), evidence: estimated.line,
      eventBrief: event.body.brief !== undefined, savedCap: savedCap !== undefined,
    }];
  });
  const table = sizes.map((rule) => ({
    rule,
    ...Object.fromEntries(sizes.map((call) => [call, compared.filter((row) => row.rule === rule && row.call === call).length])),
  }));
  const disagreements = sizes.flatMap((rule) => sizes.filter((call) => call !== rule).map((call) => {
    const rows = compared.filter((row) => row.rule === rule && row.call === call);
    return { rule, call, count: rows.length, examples: rows.slice(0, 5) };
  })).sort((a, b) => b.count - a.count);

  const usage = new Map<string, number>();
  for (const row of snapshot.usage) {
    if (row.task_id === null || row.worker_id === 'aside') continue;
    usage.set(row.task_id, (usage.get(row.task_id) ?? 0) + row.input + row.output + row.cache_read + row.cache_write);
  }
  const latest = new Map([...compared].sort((a, b) => a.seq - b.seq).map((row) => [row.taskId, row]));
  const outcomes = [...latest.values()].map((row) => {
    const report = changesSchema.safeParse(parsed(tasks.get(row.taskId)?.report ?? ''));
    return { ...row, tokens: usage.get(row.taskId) ?? null, files: report.success ? new Set(report.data.changes.map((c) => c.path)).size : null };
  });
  const measured = outcomes.flatMap((row) => row.tokens === null ? [] : [{ ...row, tokens: row.tokens }]);
  // Big means the top third of actual task tokens; boundary ties are all big.
  const ranked = measured.map((row) => row.tokens).sort((a, b) => b - a);
  const cutoff = ranked[Math.ceil(ranked.length / 3) - 1] ?? null;
  const bySide = (side: 'call' | 'rule') => ({
    medians: sizes.map((size) => {
      const rows = outcomes.filter((row) => row[side] === size);
      const spent = rows.flatMap((row) => row.tokens === null ? [] : [row.tokens]);
      const files = rows.flatMap((row) => row.files === null ? [] : [row.files]);
      return { size, tasks: rows.length, tokenSamples: spent.length, fileSamples: files.length, tokens: median(spent), files: median(files) };
    }),
    bigTasks: {
      caught: measured.filter((row) => row.tokens >= (cutoff ?? Infinity) && row[side] === 'large').length,
      wronglyLarge: measured.filter((row) => row.tokens < (cutoff ?? Infinity) && row[side] === 'large').length,
      missed: measured.filter((row) => row.tokens >= (cutoff ?? Infinity) && row[side] !== 'large').length,
    },
  });
  return {
    observedEvents: snapshot.events.length,
    calls: Object.fromEntries(sizes.map((size) => [size, snapshot.events.filter((e) => e.body.size === size).length])),
    compared: compared.length,
    excluded,
    unsupportedModes: [...new Set(snapshot.tasks.filter((row) => !MODES.some((m) => m === row.mode)).map((row) => row.mode))]
      .map((mode) => ({ mode, tasks: snapshot.tasks.filter((row) => row.mode === mode).length })),
    sources: {
      eventBrief: compared.filter((row) => row.eventBrief).length,
      currentBriefFallback: compared.filter((row) => !row.eventBrief).length,
      savedCap: compared.filter((row) => row.savedCap).length,
      defaultCapFallback: compared.filter((row) => !row.savedCap).length,
      history: 'other tasks last updated before each compile, not a replay of past cap-stop states',
      modeAndRepo: 'current exported task rows',
    },
    agreement: { count: compared.filter((row) => row.rule === row.call).length, population: compared.length },
    table,
    disagreements,
    actual: {
      tasks: outcomes.length, tokenSamples: measured.length,
      missingUsage: outcomes.filter((row) => row.tokens === null).length,
      missingOrUnusableReport: outcomes.filter((row) => row.files === null).length,
      totalTokens: measured.reduce((sum, row) => sum + row.tokens, 0),
      bigCutoffTokens: cutoff, bigTasks: measured.filter((row) => row.tokens >= (cutoff ?? Infinity)).length,
    },
    call: bySide('call'),
    rule: bySide('rule'),
  };
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(sizeAgreement(JSON.parse(readFileSync(0, 'utf8')) as unknown), null, 2));
}
