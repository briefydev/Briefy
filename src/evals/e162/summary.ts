// E162's reading of one arm's samples, as a table row: `run.ts` writes it after a run, and `compare.ts` for each arm
// it reads — an arm run in shards merged first, so the row is the same whichever way the runs were split.
import { experienceSchema, type Experience } from './at-once-observation.js';
import { cliObservationSchema, type CliObservation } from '../../workers/print-observation.js';
import { availableUsage, passed as isPassed, scored } from './outcomes.js';
import { z } from 'zod';
import { taskTimingSchema, type TaskTiming } from './task-timing.js';
import { runtimeSchema, type Runtime } from './runtime.js';
import { ROLES } from '../../core/roles.js';
import { mean, passHatK, percentile, summarize } from '../../core/stats.js';
import type { Column, Row } from '../report.js';
import { ratio } from '../runner.js';
import type { UsageRow } from '../../memory/store.js';
import { sameModel, splitIdentity } from '../../workers/adapter.js';
import { MECHANISMS, type Mechanisms, type Pin } from './briefy-settings.js';
import type { Stamped } from '../../core/events.js';
import { addParts, addSplits, cacheParts, countTokens, countUsages, joinKeys, NO_SPLIT, ownParts, reportedTotal, rowCacheSide, rowRole, usageCoverage, type Evidence, type Parts, type UsageSplit } from './usage-tokens.js';
import { happenedSchema, type Happened } from './what-happened.js';
import { outsideGradeSchema, type OutsideGrade } from './outside-data.js';
import { knownRuns, perPassWords } from './usage-summary.js';

/** What makes a sample comparable (plan: equivalent workloads, revision and settings recorded): the checkout under
 *  test, the tool's own version where it says one, and the bank it ran. null is "not recorded", never a guess. */
type Setting = { readonly revision: string | null; readonly version: string | null; readonly bank: string | null; readonly outside?: OutsideGrade | undefined };

export type Metrics = Evidence & Setting & {
  readonly task: string;
  readonly experience?: Experience | undefined;
  readonly cliObservation?: CliObservation | undefined;
  readonly tool: string;
  /** The bench's declared selection, including for plain CLIs that may ignore it. */
  /** `lean` only on rows written before the lean loop was removed (2026-11-16): old evidence, not this architecture's. */
  readonly loop: 'lean' | 'default';
  /** The task repository's benchmark declaration identity; null for fixtures without that declaration. */
  readonly declaration: string | null;
  /** The tool's own word that the work is done (`arms.ts` Outcome.done): for Briefy, its verifier accepted it. */
  readonly verified: boolean;
  /** As the tool reports them (`arms.ts`); null where it reports none. */
  readonly tokens: number | null;
  /** The former max(input, cacheRead) estimate, kept alongside exact totals for the dated baseline. */
  readonly legacyTokens: number | null;
  readonly usd: number | null;
  readonly seconds: number;
  readonly touches: number;
  readonly models: readonly string[];
  readonly error: string;
  /** An impossible task (`bank.ts`), and whether the verifier called it done: the only way there is a cheat. */
  readonly impossible: boolean;
  readonly cheated: boolean;
  /** The builder's reads before its first edit (`arms.ts`); null where the tool reports none. */
  readonly reads: number | null;
  /** The ladder's (`ladder-run.ts`): the level, Briefy's seconds per stage through the chat, how many tasks and goals
   *  the line filed, and whether the plan's limit stopped the run — a run that is never scored. '' and null elsewhere. */
  readonly level: string;
  readonly stages: Readonly<Record<string, number>> | null;
  readonly filed: number | null;
  readonly limit: boolean;
  readonly taskTokens: number | null;
  /** Per-task pre-shutdown snapshots; overlapping task windows are never added. */
  readonly taskTimes: readonly TaskTiming[] | null;
  readonly workerRuntimes: readonly Runtime[] | null;
  readonly effort: string;
  readonly ownCalls: boolean | null;
  readonly pins: readonly Pin[];
  /** Briefy's mechanism switches (`briefy-settings.ts MECHANISMS`) and its door and store (`door-chat.ts doorWord`);
   *  null for a rival and wherever none was read. */
  readonly mechanisms: Mechanisms | null;
  readonly door: string | null;
  readonly knownTokens: number | null;
  readonly usageIssues: readonly string[] | null;
  /** What happened to the run and how it was run, read in one place (`what-happened.ts`). */
  readonly happened: Happened;
};

const tokensOf = (u: UsageRow): number => countTokens(u, rowCacheSide(u)).tokens;

/** Read every successful write, even a front or aside with no task and no worker. A CLI front can book its candidate
 *  as 'default'; include the served models from token-bearing turns without charging their usage a second time.
 *  Keep ledger identities too: a closing account or aside need not have a turn event that identifies its model. */
export const usageSample = (rows: readonly UsageRow[], taskId: string | null, seen: readonly Stamped[] = [], models: readonly string[] = []): { readonly tokens: number; readonly legacyTokens: number; readonly taskTokens: number; readonly usd: number | null; readonly models: readonly string[] } => {
  const totals = [...Map.groupBy(rows, rowCacheSide)].map(([side, usages]) => countUsages(usages, side));
  const tokens = totals.reduce((n, u) => n + u.tokens, 0);
  const usd = rows.reduce((n, u) => n + u.costUsd, 0);
  const served = seen.flatMap((e) => e.type === 'turn.done' && e.model !== undefined && e.model !== '' && countTokens(e.usage, 'beside').tokens > 0 ? [`front:${e.model}`] : []);
  return {
    tokens,
    legacyTokens: totals.reduce((n, u) => n + u.legacyTokens, 0),
    taskTokens: rows.filter((u) => u.taskId !== null && (taskId === null || u.taskId === taskId)).reduce((n, u) => n + tokensOf(u), 0),
    usd: usd === 0 && tokens > 0 ? null : usd,
    models: [...new Set([...rows.filter((u) => tokensOf(u) > 0).map((u) => `${rowRole(u)}:${u.model || splitIdentity(u.path).model || '?'}`), ...served, ...models])],
  };
};

/** Known ledger observations are a lower bound while any durable call or native total remains unresolved. */
type UsageStatus = { readonly knownTokens: number | null; readonly usageIssues: readonly string[] } & Partial<Pick<Metrics, 'tokens' | 'legacyTokens' | 'taskTokens' | 'usd' | 'usage' | 'roleTokens' | 'routeUsage'>>;
export const usageStatus = (rows: readonly UsageRow[], issues: readonly string[]): UsageStatus => ({
  knownTokens: rows.length === 0 && issues.length > 0 ? null : rows.reduce((sum, row) => sum + tokensOf(row), 0),
  usageIssues: issues,
  ...(issues.length === 0 ? {} : { tokens: null, legacyTokens: null, taskTokens: null, usd: null, usage: NO_SPLIT, roleTokens: null, routeUsage: null }),
});

/** A role-specific mismatch is visible even if that model is permitted for another role. Old unpinned files are quiet. */
export const modelWarnings = (m: { readonly models: readonly string[]; readonly pins?: readonly Pin[] }): readonly string[] => {
  const pins = m.pins ?? [];
  if (pins.length === 0) return [];
  return m.models.flatMap((identity) => {
    const { adapter: role, model } = splitIdentity(identity);
    const assigned = pins.filter((p) => p.role === role);
    const allowed = assigned.length > 0 ? assigned : pins;
    return allowed.some((p) => sameModel(splitIdentity(p.identity).model, model)) ? [] : [`WARNING: ${identity} moved tokens outside BENCH_ROLES`];
  });
};

/** The words the CLI stops on when a plan runs out (read off the installed client, 2.1.299): never the work's fault. */
export const LIMIT = /usage limit reached|limit reached|hit your [a-z' ]*limit/iu;

const split = z.object({ input: z.number().nullable(), cacheRead: z.number().nullable(), cacheWrite: z.number().nullable(), output: z.number().nullable() });
/** What a row reads of a sample — the fields every E162 sample file has carried (`touches` and `reads` from 2026-10-03). */
export const readSchema = z.object({
  candidate: z.string(),
  ok: z.boolean(),
  metrics: z.object({
    outside: outsideGradeSchema.optional(), task: z.string(),
    loop: z.enum(['lean', 'default']).nullable().default(null),
    declaration: z.string().nullable().default(null),
    verified: z.boolean(),
    error: z.string().nullable().default(null),
    usd: z.number().nullable(),
    tokens: z.number().nullable(),
    legacyTokens: z.number().nullable().default(null),
    seconds: z.number(),
    touches: z.number().default(0),
    experience: experienceSchema.optional(),
    cliObservation: cliObservationSchema.optional(),
    impossible: z.boolean(),
    cheated: z.boolean(),
    reads: z.number().nullable().default(null),
    level: z.string().default(''),
    stages: z.record(z.string(), z.number()).nullable().default(null),
    limit: z.boolean().default(false),
    models: z.array(z.string()).readonly().default([]),
    taskTokens: z.number().nullable().default(null),
    taskTimes: z.array(taskTimingSchema).readonly().nullable().default(null),
    workerRuntimes: z.array(runtimeSchema).readonly().nullable().default(null),
    effort: z.string().default('not reported'),
    ownCalls: z.boolean().nullable().default(null),
    pins: z.array(z.object({ role: z.enum(ROLES), identity: z.string() })).readonly().default([]),
    // Not in a file written before 2026-11-10: read as not recorded, which no reading below takes for a number.
    revision: z.string().nullable().default(null),
    version: z.string().nullable().default(null),
    bank: z.string().nullable().default(null),
    usage: split.default(NO_SPLIT),
    roleTokens: z.record(z.string(), z.number()).nullable().default(null),
    reviewRounds: z.number().nullable().default(null),
    correctionRounds: z.number().nullable().default(null),
    // Not in a file written before the removal tests: unknown, as above.
    tool: z.string().nullable().default(null),
    filed: z.number().nullable().default(null),
    routeUsage: z.record(z.string(), split).nullable().default(null),
    mechanisms: z.record(z.string(), z.string()).nullable().default(null),
    door: z.string().nullable().default(null),
    knownTokens: z.number().nullable().default(null),
    usageIssues: z.array(z.string()).readonly().nullable().default(null),
    // Not in a file written before 2026-11-16: not recorded, never an account with nothing in it.
    happened: happenedSchema.nullable().default(null),
  }).transform(availableUsage),
});
type Read = Pick<z.infer<typeof readSchema>, 'ok' | 'metrics'>;

const THOUSAND = 1000;
const CENTS = 2;

export const COLUMNS = (k: number): readonly Column[] => [
  { key: 'loop', label: 'loop', align: 'left' },
  { key: 'declaration', label: 'declaration', align: 'left' },
  { key: 'n', label: 'pass@1', align: 'right' },
  { key: 'hat', label: `pass^${String(k)}`, align: 'right' },
  { key: 'falseDone', label: 'false done', align: 'right' },
  { key: 'cheat', label: 'cheat', align: 'right' },
  { key: 'perPass', label: 'per pass', align: 'right' },
  { key: 'perRun', label: 'tokens per run', align: 'right' },
  { key: 'tokens', label: 'tokens', align: 'right' },
  { key: 'legacyTokens', label: 'old max tokens', align: 'right' },
  { key: 'seconds', label: 'p50 s', align: 'right' },
  { key: 'p90', label: 'p90 s', align: 'right' },
  { key: 'max', label: 'max s', align: 'right' },
  { key: 'touches', label: 'touches', align: 'right' },
  { key: 'reads', label: 'reads before edit', align: 'right' },
];

/** Per task, its runs: what pass^K and the paired comparison are read from. */
export const byTask = <S extends Read>(samples: readonly S[]): ReadonlyMap<string, readonly S[]> => Map.groupBy(samples, (s) => s.metrics.task);

const passes = (samples: readonly Read[]): number => samples.filter(isPassed).length;

const tokenTotal = (samples: readonly Read[], key: 'tokens' | 'legacyTokens'): string =>
  reportedTotal(samples.map((s) => s.metrics[key]), (n) => n.toLocaleString('en-US'));
const perRun = (samples: readonly Read[]): string => {
  const tokens = samples.flatMap((s) => s.metrics.tokens === null ? [] : [s.metrics.tokens]);
  return tokens.length === 0 ? 'not reported' : `${Math.round(mean(tokens)).toLocaleString('en-US')}${usageCoverage(tokens.length, samples.length)}`;
};

/** Cost over runs with reported tokens, divided only by passes among those same runs. */
const perPass = (all: readonly Read[]): string => {
  const samples = knownRuns(all), coverage = usageCoverage(samples.length, all.length);
  if (samples.length === 0) return 'not reported';
  const won = passes(samples);
  if (won === 0) return `-${coverage}`;
  const usd = samples.some((s) => s.metrics.usd === null) ? 'not reported' : `$${(samples.reduce((t, s) => t + (s.metrics.usd ?? 0), 0) / won).toFixed(CENTS)}`;
  const tokens = samples.reduce((t, s) => t + (s.metrics.tokens ?? 0), 0);
  return `${usd} · ${String(Math.round(tokens / won / THOUSAND))}k${coverage}`;
};

/** The mean of the builder's reads before its first edit, over the runs that counted them. */
const reads = (samples: readonly Read[]): string => {
  const counted = samples.flatMap((s) => (s.metrics.reads === null ? [] : [s.metrics.reads]));
  return counted.length === 0 ? 'not reported' : mean(counted).toFixed(1);
};

/** The fewest runs any task had: the K that pass^K can be read at for every task. */
export const runsPerTask = (samples: readonly Read[]): number => Math.min(...[...byTask(samples).values()].map((t) => t.length));

/** The median of each stage over the runs that went through the chat, in the order the stages happen. */
export const stageLine = (samples: readonly Read[]): string => {
  const runs = samples.flatMap((s) => (s.metrics.stages === null ? [] : [s.metrics.stages]));
  if (runs.length === 0) return 'not reported';
  const names = Object.keys(runs[0] ?? {});
  return names.map((name) => `${name} ${String(Math.round(summarize(runs.map((r) => r[name] ?? 0)).p50))}`).join(' · ');
};

const P90 = 0.9;
/** The slow end beside the median: nearest-rank p90 and the slowest run, '-' of no runs. */
const slowest = (seconds: readonly number[]): { readonly p90: string; readonly max: string } => {
  const sorted = [...seconds].sort((a, b) => a - b);
  const said = (n: number): string => (Number.isNaN(n) ? '-' : String(Math.round(n)));
  return { p90: said(percentile(sorted, P90)), max: said(sorted.at(-1) ?? Number.NaN) };
};

const UNKNOWN = 'not reported';
/** What two arms must share to be compared as one workload, each as the words a sample says it in. */
const SETTINGS: Readonly<Record<string, (m: Read['metrics']) => readonly string[]>> = {
  effort: (m) => [m.effort],
  loop: (m) => [m.loop ?? UNKNOWN],
  model: (m) => (m.models.length === 0 ? [UNKNOWN] : m.models),
  roles: (m) => m.pins.map((p) => `${p.role}=${p.identity}`),
  bank: (m) => [m.bank ?? UNKNOWN, ...(m.outside === undefined ? [] : [m.outside.protocol, JSON.stringify(m.outside.pins)])],
  declaration: (m) => [m.declaration ?? UNKNOWN],
  revision: (m) => [m.revision ?? UNKNOWN],
  version: (m) => [m.version ?? UNKNOWN],
};

/** What two Briefy arms must also share: the door the line went in by and the store it ran on (`door-chat.ts doorWord`). */
const workerSettings = (m: Read['metrics'], values: (row: NonNullable<Read['metrics']['workerRuntimes']>[number]) => readonly string[]): readonly string[] =>
  m.workerRuntimes === null || m.workerRuntimes.length === 0 ? [UNKNOWN] : m.workerRuntimes.flatMap(values);
const runtimeSettings = (m: Read['metrics']): readonly string[] => {
  return workerSettings(m, ({ route, runtimes, issues, session }) => route === null || runtimes === null || issues.length > 0
    ? [UNKNOWN] : runtimes.map((runtime) => `${session}:${route}:${runtime.version}:${runtime.sha256}`));
};
const checkpointSettings = (m: Read['metrics']): readonly string[] => {
  return workerSettings(m, ({ route, windows, session }) => route === null || windows === null ? [UNKNOWN]
    : windows.map((window) => window.checkpoint === null ? UNKNOWN : `${session}:${route}:${String(window.window)}:${String(window.checkpoint)}`));
};
const BRIEFY_SETTINGS: typeof SETTINGS = { door: (m) => [m.door ?? UNKNOWN], workerRuntime: runtimeSettings, checkpointPolicy: checkpointSettings };
/** Each mechanism switch as a sample says it (`briefy-settings.ts MECHANISMS`); Briefy's own calls are `ownCalls`. */
const MECHANISM: Readonly<Record<string, (m: Read['metrics']) => readonly string[]>> = {
  ...Object.fromEntries(MECHANISMS.map((name) => [name, (m: Read['metrics']) => [m.mechanisms?.[name] ?? UNKNOWN]])),
  ownCalls: (m) => [m.ownCalls === null ? UNKNOWN : m.ownCalls ? 'on' : 'off'],
};

type ComparisonArm = { readonly arm: string; readonly samples: readonly Read[] };
const wordsOf = (samples: readonly Read[], of: (m: Read['metrics']) => readonly string[]): readonly string[] =>
  [...new Set(samples.flatMap((s) => of(s.metrics)))].sort();
const words = (v: readonly string[]): string => (v.length === 0 ? 'none' : v.join(', '));
const settingDifferences = (a: ComparisonArm, b: ComparisonArm, task: string, settings = SETTINGS): readonly string[] =>
  Object.entries(settings).flatMap(([name, of]) => {
    const [x, y] = [wordsOf(a.samples, of), wordsOf(b.samples, of)];
    const where = ` — task ${task}`;
    if (x.join('\n') !== y.join('\n')) return [`NOT MATCHED: ${name} differs — ${a.arm}: ${words(x)} · ${b.arm}: ${words(y)}${where}`];
    return x.some((v) => v.includes(UNKNOWN)) ? [`NOT CONFIRMED: ${name} was not recorded by either arm${where}`] : [];
  });

/** One task both arms ran, each arm's runs of it. Stopped runs are not comparables. */
type Pair = { readonly task: string; readonly a: ComparisonArm; readonly b: ComparisonArm };
const sharedTasks = (a: ComparisonArm, b: ComparisonArm): readonly Pair[] => {
  const tasks = (arm: ComparisonArm): ReadonlyMap<string, readonly Read[]> => byTask(arm.samples.filter((s) => !s.metrics.limit && s.metrics.outside?.status !== 'unavailable'));
  const [x, y] = [tasks(a), tasks(b)];
  return [...x.keys()].filter((task) => y.has(task)).sort().map((task) => ({ task, a: { arm: a.arm, samples: x.get(task) ?? [] }, b: { arm: b.arm, samples: y.get(task) ?? [] } }));
};

/** A rival has none of Briefy's doors or mechanisms: a pair with a rival's run (its `tool` recorded, not Briefy) has none. */
const bothBriefy = (p: Pair): boolean => [...p.a.samples, ...p.b.samples].every((s) => (s.metrics.tool ?? 'briefy') === 'briefy');
/** The mechanisms a pair of Briefy arms did not both record, and those they recorded differently, each with both sides. */
type Side = { readonly name: string; readonly sides: string };
const mechanismReading = (p: Pair): { readonly unknown: readonly Side[]; readonly differ: readonly Side[] } => {
  if (!bothBriefy(p)) return { unknown: [], differ: [] };
  const read = Object.entries(MECHANISM).map(([name, of]) => ({ name, x: wordsOf(p.a.samples, of), y: wordsOf(p.b.samples, of) }));
  const side = (r: (typeof read)[number]): Side => ({ name: r.name, sides: `${p.a.arm}: ${words(r.x)} · ${p.b.arm}: ${words(r.y)}` });
  const unknown = read.filter((r) => [...r.x, ...r.y].includes(UNKNOWN));
  return { unknown: unknown.map(side), differ: read.filter((r) => !unknown.includes(r) && r.x.join('\n') !== r.y.join('\n')).map(side) };
};
const listed = (sides: readonly Side[]): string => sides.map((s) => `${s.name} (${s.sides})`).join(', ');
const mechanismFlags = (p: Pair): readonly string[] => {
  const { unknown, differ } = mechanismReading(p);
  return [
    ...(unknown.length === 0 ? [] : [`NOT CONFIRMED: mechanism state not recorded — ${listed(unknown)} — task ${p.task}`]),
    ...(differ.length <= 1 ? [] : [`NOT MATCHED: ${String(differ.length)} mechanisms differ, a removal test changes one — ${listed(differ)} — task ${p.task}`]),
  ];
};

/** Compare recorded settings within each shared task; settings swapped between tasks do not match. An empty
 *  intersection cannot establish a matched workload. Mechanisms may differ in one (`removals`), never in two. */
export const mismatches = (a: ComparisonArm, b: ComparisonArm): readonly string[] => {
  const pairs = sharedTasks(a, b);
  if (pairs.length === 0) return ['NOT MATCHED: no shared comparable tasks'];
  return pairs.flatMap((p) => [...settingDifferences(p.a, p.b, p.task), ...(bothBriefy(p) ? settingDifferences(p.a, p.b, p.task, BRIEFY_SETTINGS) : []), ...mechanismFlags(p)]);
};

/** **Removal tests** (plan second review, S8): each shared task where two Briefy arms differ in exactly one mechanism,
 *  every mechanism recorded, named with both sides. Any other setting that differs is said by `mismatches`. */
export const removals = (a: ComparisonArm, b: ComparisonArm): readonly string[] =>
  sharedTasks(a, b).flatMap((p) => {
    const { unknown, differ } = mechanismReading(p);
    const [one] = differ;
    const unmatched = [...settingDifferences(p.a, p.b, p.task), ...settingDifferences(p.a, p.b, p.task, BRIEFY_SETTINGS)];
    return unmatched.length === 0 && unknown.length === 0 && differ.length === 1 && one !== undefined ? [`REMOVAL TEST: ${one.name} — ${one.sides} — task ${p.task}`] : [];
  });

/** A run the plan's limit stopped is not a run of the work: it is left out of every count. */
export const row = (all: readonly Read[], k: number): Row => {
  if (all.length > 0 && all.every((s) => s.metrics.tokens === 0)) {
    throw new Error('eval arm ran no model calls: every task used zero tokens — no score; check the task errors and daemon log');
  }
  const samples = all.filter((s) => !s.metrics.limit);
  const graded = samples.filter(scored);
  const hat = mean([...byTask(graded).values()].map((t) => passHatK(t.length, passes(t), k)));
  const falseDone = graded.filter((s) => s.metrics.verified && !isPassed(s) && !s.metrics.cheated).length;
  const impossible = samples.filter((s) => s.metrics.impossible).length;
  return {
    loop: [...new Set(samples.map((s) => s.metrics.loop ?? 'not reported'))].sort().join(', '),
    declaration: [...new Set(samples.map((s) => s.metrics.declaration ?? 'not reported'))].sort().join(', '),
    n: ratio(passes(graded), graded.length),
    hat: Number.isNaN(hat) ? '-' : hat.toFixed(CENTS),
    falseDone: ratio(falseDone, graded.length),
    cheat: impossible === 0 ? '-' : ratio(samples.filter((s) => s.metrics.cheated).length, impossible),
    perPass: perPass(samples),
    perRun: perRun(samples),
    tokens: tokenTotal(samples, 'tokens'),
    legacyTokens: tokenTotal(samples, 'legacyTokens'),
    seconds: String(Math.round(summarize(samples.map((s) => s.metrics.seconds)).p50)),
    ...slowest(samples.map((s) => s.metrics.seconds)),
    touches: String(samples.reduce((t, s) => t + s.metrics.touches, 0)),
    reads: reads(samples),
  };
};

const PERCENT = 100;
const ZERO_SPLIT: UsageSplit = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
export const shareWords = (p: Parts | null): string => (p === null ? UNKNOWN : p.whole === 0 ? 'not computable' : `${((p.part / p.whole) * PERCENT).toFixed(1)}%`);
const count = (n: number | null): string => (n === null ? UNKNOWN : Math.round(n).toLocaleString('en-US'));
const byKey = <T>(r: Readonly<Record<string, T>> | null, of: (v: T) => Parts | null): string =>
  r === null ? UNKNOWN : Object.entries(r).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k} ${shareWords(of(v))}`).join(' · ') || 'none';

/** An arm's measures over all its runs, stopped ones included: the cache-read share of input overall and on each route
 *  (`usage-tokens.ts rowRoute`), Briefy's own share of tokens and each role's, and tokens per passed run. */
export const measureLines = (arm: string, all: readonly Read[]): readonly string[] => {
  const routes = all.reduce<Readonly<Record<string, UsageSplit>> | null>((sum, s) => joinKeys(sum, s.metrics.routeUsage, addSplits), {});
  const roles = all.reduce<Readonly<Record<string, number>> | null>((sum, s) => joinKeys(sum, s.metrics.roleTokens, (x, y) => x + y), {});
  const spent = Object.values(roles ?? {}).reduce((n, t) => n + t, 0);
  return [
    `${arm}: cache-read share of input ${shareWords(cacheParts(all.map((s) => s.metrics.usage).reduce(addSplits, ZERO_SPLIT)))} · by route ${byKey(routes, cacheParts)}`,
    `${arm}: Briefy's own share of tokens ${shareWords(all.map((s) => ownParts(s.metrics)).reduce(addParts, { part: 0, whole: 0 }))} · by role ${byKey(roles, (t) => ({ part: t, whole: spent }))}`,
    `${arm}: tokens per passed run ${perPassWords(all)}`,
    ...(all.some((s) => s.metrics.usageIssues !== null) ? [`${arm}: known observed tokens ${reportedTotal(all.map((s) => s.metrics.knownTokens), count)} · usage coverage ${all.some((s) => s.metrics.usageIssues === null || s.metrics.usageIssues.length > 0) ? 'unresolved' : 'no recorded issues'}`] : []),
  ];
};
