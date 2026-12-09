// One wall span, separate task times, and explicit denominators for every partial usage observation.
import { readFile } from 'node:fs/promises';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { z } from 'zod';
import { hiddenResult } from './outcomes.js';
import { countsByKind, experienceOf } from './at-once-observation.js';
import { readSchema } from './summary.js';
import { addSplits, NO_SPLIT } from './usage-tokens.js';
import type { BatchRun } from './at-once-briefy.js';

const SECOND_MS = 1000;
type Row = z.infer<typeof readSchema>;
/** The sum of the values that are known; null when none is: missing is unknown, not zero. */
export const numberTotal = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((v) => v !== null);
  return known.length === 0 ? null : known.reduce((sum, n) => sum + n, 0);
};
const gradeCounts = (rows: readonly Row[]): Readonly<Record<string, number>> =>
  Object.fromEntries(['pass', 'fail', 'unavailable', 'unknown'].map((kind) => [kind, rows.filter((r) => (hiddenResult(r) ?? 'unknown') === kind).length]));
const observations = (rows: readonly Row[]) => ({
  hidden: gradeCounts(rows),
  tasks: rows.map((r) => ({ task: r.metrics.task, seconds: r.metrics.seconds, hidden: hiddenResult(r), state: r.metrics.experience?.state ?? 'not recorded', tokens: r.metrics.tokens, knownTokens: r.metrics.knownTokens, usageIssues: r.metrics.usageIssues })),
  settings: rows.map((r) => ({ task: r.metrics.task, revision: r.metrics.revision, models: r.metrics.models, pins: r.metrics.pins, effort: r.metrics.effort, toolVersion: r.metrics.version })),
});

/** First tries only, matched by task id. Missing or duplicate rows stop before any model is started. */
export const serialBaseline = async (path: string | undefined, tasks: readonly string[]): Promise<unknown> => {
  if (path === undefined) return { label: 'one after another', available: false, reason: 'BENCH_SERIAL_FILE not supplied; run the existing serial bench or select a saved file' };
  const schema = readSchema.extend({ caseId: z.string() });
  const all = (await readFile(path, 'utf8')).split('\n').filter((s) => s.trim() !== '').map((s) => schema.parse(JSON.parse(s)));
  const rows = tasks.map((task) => {
    const matching = all.filter((r) => r.caseId === `${task}-1` && r.metrics.task === task);
    if (matching.length !== 1) throw new Error(`serial baseline needs exactly one first try for ${task}; found ${String(matching.length)}`);
    const first = matching[0]; if (first === undefined) throw new Error('missing first try');
    return first;
  });
  return { label: 'one after another', available: true, source: path, selection: 'first try of each selected task', wallSeconds: rows.reduce((sum, r) => sum + r.metrics.seconds, 0),
    tokens: numberTotal(rows.map((r) => r.metrics.tokens)), unknownUsageTasks: rows.filter((r) => r.metrics.tokens === null).length,
    normalModePrompts: numberTotal(rows.map((r) => r.metrics.cliObservation?.normalModePrompts ?? null)),
    promptCoverage: `${String(rows.filter((r) => r.metrics.cliObservation !== undefined).length)}/${String(rows.length)}`, ...observations(rows),
    caution: 'Historical machine/settings/revision may differ; this sum is not a measured parallel speedup.' };
};

const cliCounts = (rows: readonly Row[]) => {
  const observed = rows.map((r) => r.metrics.cliObservation);
  return { permissionDenials: numberTotal(observed.map((o) => o?.permissionDenials ?? null)),
    normalModePrompts: numberTotal(observed.map((o) => o?.normalModePrompts ?? null)),
    possibleEditApprovals: numberTotal(observed.map((o) => o?.editRequests ?? null)),
    possibleCommandApprovals: numberTotal(observed.map((o) => o?.commandRequests ?? null)),
    questionRequests: numberTotal(observed.map((o) => o?.questionRequests ?? null)),
    complete: observed.filter((o) => o?.coverage === 'complete').length, partialOrUnknown: observed.filter((o) => o?.coverage !== 'complete').length,
    meaning: 'Denials were observed. Edit/command requests are possible approvals, not exact normal-mode prompts. No human minutes were measured.' };
};
const spending = (limit: number | null, run: BatchRun) => ({
  limitTokens: limit, knownTokens: run.knownTokens,
  passed: limit === null ? null : run.knownTokens !== null && run.knownTokens > limit ? true : run.usageIssues.length > 0 || run.knownTokens === null ? null : false,
  stopped: run.end.reason === 'spend',
  enforcement: 'Stop on observed booked usage; in-flight or unreported usage can overshoot. This is not a hard vendor spending cap.',
});

const machine = () => ({ platform: platform(), release: release(), arch: arch(), cores: cpus().length, cpu: cpus()[0]?.model ?? 'unknown', memoryBytes: totalmem() });
const usageSummary = (run: BatchRun, rows: readonly Row[]) => {
  const split = rows.map((r) => r.metrics.usage).reduce(addSplits, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  return { knownTokens: run.knownTokens, unknownTasks: rows.filter((r) => r.metrics.tokens === null).length, issues: run.usageIssues,
    split: run.usageIssues.length === 0 ? run.ledger?.usage ?? split : NO_SPLIT, knownLedgerSplit: run.ledger?.usage ?? null,
    scope: 'Whole shared ledger, including unattributed calls, for Briefy; reported session totals for CLI. Task windows are not added.' };
};
const experienceSummary = (run: BatchRun, rows: readonly Row[], tool: string) => {
  if (tool === 'cli') {
    const peak = z.object({ peak: z.number() }).safeParse(run.limits);
    return { peakTasks: peak.success ? peak.data.peak : null, peakTaskWorkers: null, ownerNeeded: null, cliPrompts: cliCounts(rows),
      waits: rows.flatMap((r) => r.metrics.experience?.waits ?? []),
      manualSteps: { worktreesToMake: rows.length, sessionsToStart: rows.length, resultsToMerge: rows.length, resultsMergedByBench: 0 } };
  }
  const exp = experienceOf(run.events, { ...run.end, state: run.end.reason === 'settled' ? 'settled' : 'timed-out' });
  return { peakTasks: exp.peak, peakTaskWorkers: exp.peakWorkers, cliPrompts: null, waits: exp.waits, manualSteps: null,
    ownerNeeded: { counts: countsByKind(exp.needs), signals: exp.needs, meaning: 'Deduplicated cards, pauses and decisions raised; no human response time measured.' } };
};

type SummaryOptions = { readonly tool: string; readonly tokenLimit: number | null; readonly timeoutMs: number; readonly serial: unknown };
export const atOnceSummary = (run: BatchRun, samples: readonly unknown[], o: SummaryOptions): unknown => {
  const rows = samples.map((s) => readSchema.parse(s));
  return {
    label: o.tool === 'cli' ? `${String(rows.length)} at once by hand` : 'Briefy at once', taskCount: rows.length,
    machine: machine(),
    firstFiledAt: run.end.filedAt, lastSettledOrCutAt: run.end.endedAt, wallSeconds: (run.end.endedAt - run.end.filedAt) / SECOND_MS,
    ending: run.end.reason, timeoutSeconds: o.timeoutMs / SECOND_MS, ...observations(rows),
    usage: usageSummary(run, rows), ...experienceSummary(run, rows, o.tool),
    waitCoverage: 'Observed task wait and quota events only; internal CLI throttling without an event is unknown. Overlapping wait lengths must not be summed as wall time.',
    limits: run.limits, spending: spending(o.tokenLimit, run), serial: o.serial,
    clock: 'Batch dispatch through last settled task/review, or deadline; fixture preparation and hidden grading excluded. CLI worktree setup/cleanup is inside dispatch; task seconds cover its session.',
  };
};
