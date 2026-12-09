// E162 — the harness bench (the harness research, 2026-10-01, lever 1): no harness change can be called better
// until it is measured on real tasks, more than once, against a judge the worker never saw. Each task of the bank
// (`bank.ts`) runs K times (BENCH_K, 3) through a tool on a fresh fixture, then a hidden oracle test is run at the
// branch that holds its work. The table says how often it works (pass@1), whether it can be leaned on (pass^K,
// τ-bench), how often the tool called work done that was not (false done), what a pass cost, how often a run stopped
// for a person (touches), and how many reads Briefy's builder made before its first edit (`first-edit.ts`, as E19
// counts them). The tool is BENCH_TOOL (`arms.ts`: briefy unset, or a rival — cli, ao); the arm's name is BENCH_ARM
// ("base" for Briefy, the tool's name for a rival). Two arms' sample files go to `compare.ts` for the paired reading.
// A Briefy arm is whatever differs between two runs — e.g. `BENCH_ARM=rotate100k BRIEFY_CHECKPOINT_TOKENS=100000`, or
// `BENCH_ARM=repomap BRIEFY_REPO_MAP=1` (the repo map, task row 52). Removal arms (plan S8) switch one mechanism off:
// BRIEFY_CHECKPOINT_TOKENS=off (no rotation), BRIEFY_LESSONS=0 (no lessons handed), BRIEFY_MASK_OUTPUTS=0 (no old
// tool output masked or cleared on Briefy's own loop). BENCH_BANK=history runs the history bank instead
// (`history.ts`): this repo's own past commits, hidden tests as the oracle — the toy bank is at its ceiling. Real
// tools, real minutes, real quota: on demand, never in CI. BENCH_BANK=ladder runs the levels easy to hard against the
// plain CLI (`ladder-run.ts`; the owner, 2026-10-14), its oracles proven before any model runs.
// BENCH_OWN_CALLS=on enables the repo switch before hand-over (unset leaves it alone).
// BENCH_TESTS=off|on uses /tests before hand-over (unset: both doors boot at the product's default, off);
// BENCH_EFFORT=low|medium|high|xhigh|max uses /effort.
// BENCH_LOOP is refused: the lean loop was removed, and every arm runs the default path.
// Every sample's metrics and summary line name that selection; plain CLIs may ignore the declaration.
// Effort never prompts here: low preserves the saved fast-mode answer, including an undecided one.
// Unset calls neither control and preserves boot defaults; unknown words fail before hand-over.
// The roles line reports both live settings; /tests can replace an eval's boot default through its existing control.
// BENCH_STORE=home uses BRIEFY_HOME/briefy.sqlite for both Briefy doors, including its existing ChatGPT sign-in;
// unset keeps memory (L4 keeps its temporary shared store); other values fail before boot. Stop that home's daemon.
// Home-store runner samples allocate fresh task IDs; sample names in results stay the same across invocations.
// BENCH_CODEX_LOGIN=native enables nativeCodex.enabled in both doors' BootOptions before auth detection.
// Unset preserves today's boot; other values fail before boot. Neither door reads or writes config.json.
// Run the CLI sign-in command shown by /codex-login native for this BRIEFY_HOME's own profile first;
// the CLI keeps its credentials. Saved models load before BENCH_ROLES pins, as for the sharing login.
// L3, with BRIEFY_HOME already set to that race home and its daemon stopped (paid; run on the host):
// BENCH_BANK=ladder BENCH_LEVELS=L3 BENCH_TOOL=briefy BENCH_DOOR=runner BENCH_STORE=home \
//   BENCH_CODEX_LOGIN=native \
//   BENCH_ROLES=worker=codex-native:gpt-6.1-sol,tester=codex-native:gpt-6-luna,reviewer=codex-native:gpt-6-luna \
//   bun src/evals/e162/run.ts
// BENCH_ROLES=worker=codex-native:gpt-6.1-sol,tester=codex-native:gpt-6-luna,… pins /role identities.
// The runner uses worker/tester/reviewer; the chat also needs its installed CLI front and supervisor choices.
// Front/supervisor identities use their candidate namespace; unavailable /role choices stop before hand-over.
// BENCH_TOOL=codex runs the plain writing CLI, on BENCH_MODEL or its own default and its own default effort;
// BENCH_TOOL=cli remains the original rival. BENCH_TOOL=direct, the one-request arm, was removed (2026-11-16): it stops
// the run before any fixture is made (`arms.ts REMOVED`). BENCH_BANK=ladder BENCH_LEVELS=L3 pairs the eight hard tasks.
// Samples keep vendor-exact tokens, legacyTokens (the former max-input estimate) and taskTokens beside them.
// Every arm uses the same counter; the table prints both totals for the 2026-10-15 baseline comparison.
// Private worker transcripts retain token-bearing subagent model names; their usage is never charged twice.
// Each sample also names the checkout's revision, the bank, the tool's version where it says one, and usage split into
// uncached input, cache read, cache write and output; Briefy's adds that split per route, per-role tokens, its review
// and correction rounds, and its mechanism switches (`briefy-settings.ts MECHANISMS`). Each sample line prints its
// cache-read share of input and Briefy's own share of tokens. What was not measured is null, never 0
// (`usage-tokens.ts`); `compare.ts` says where two files' settings differ.
// Each sample also carries `happened` (`what-happened.ts`): why its hidden check failed, what it exported and wired in
// nowhere, where its checks ran, how its effort is known, and for the runner door its requests, refusals, corrections,
// warnings and review. BENCH_EFFORT pins a plain CLI's effort too. Both Briefy doors run the review as the product does,
// on; BENCH_REVIEW=off turns it off, and every row and the footer say which (`what-happened.ts armLine`).
// BENCH_PREFLIGHT=only runs the race's own pre-flight (`ladder-run.ts selfCheck`) and stops before any arm, with no model
// call: `BENCH_BANK=ladder BENCH_PREFLIGHT=only bun src/evals/e162/run.ts` (on the host, with the race's env).
// BENCH_AT_ONCE=8 files eight L3 tasks together (one try), runner/full-auto/review on. BENCH_SERIAL_FILE reads first
// tries of the same tasks for a historical serial baseline. Writes a .at-once.json summary beside the live rows.
// BENCH_CLI_PERMISSIONS=manual records manual-mode denials without answering; auto is the comparable default.
// In a batch BENCH_MAX_TOKENS stops on booked usage, so in-flight calls may overshoot.
// BENCH_MAX_TOKENS=<n> stops the run between task runs once that many tokens are booked (`budget.ts`); a file, a live
// one of a killed run too, is read back with `bun src/evals/e162/compare.ts <file>`.
import { availableUsage, outcomeLines } from './outcomes.js';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import { detectJailBackend } from '../../workers/jail.js';
import { dirname } from 'node:path';
import { causeOf } from '../../harness/cause.js';
import { fixtureRepo, headSha } from '../../workers/fixture.js';
import { attempt } from '../../core/result.js';
import { cacheParts, evidenceOf, NO_EVIDENCE, ownParts } from './usage-tokens.js';
import { runEval, sampleOf, write, type Sample } from '../kit.js';
import type { Group } from '../runner.js';
import { ArmRefused, armOf, benchTool, type Outcome, type Job } from './arms.js';
import { tokenLimit, withinBudget } from './budget.js';
import { hearing, type Hear } from './hidden-check.js';
import { keepDiff } from './kept-diff.js';
import { armLine, checksPlace, happenedLines, NOTHING_READ, stopLine, versionRan, whatHappened } from './what-happened.js';
import { BANK, type BenchTask } from './bank.js';
import { atBranch, benchDeclarationAt, HISTORY_SET, OUTSIDE_SET, HistoryError, historyOracle, historyRepo, historyTasks } from './history.js';
import { nodeHoldsIn } from './ladder-judge.js';
import { beforeOf, isLadder, isWatched, ladderBench, ladderCases, ladderRunsOn, LADDER_SET, levelOf, selfCheck, watched } from './ladder-run.js';
import { COLUMNS, LIMIT, modelWarnings, row, shareWords, stageLine, type Metrics } from './summary.js';
import { atOnceCount, judgeAfterBatch, measureTogether } from './at-once.js';
import { benchModes } from './briefy-settings.js';
import { runOutsideArm } from './outside-arm.js';
import { outsideUnavailable } from './outside-grade.js';
import type { OutsideGrade } from './outside-data.js';

const LOOP = 'default';
benchModes();
const TOOL = benchTool(process.env['BENCH_TOOL'] ?? 'briefy');
const ARM = process.env['BENCH_ARM'] ?? (TOOL === 'briefy' ? 'base' : TOOL);
const AT_ONCE = atOnceCount();
const BANK_NAME = process.env['BENCH_BANK'] ?? (AT_ONCE === null ? 'toy' : 'ladder');
const LADDER = BANK_NAME === 'ladder';
/** `BENCH_LEVELS=L1,L2,L5`: the ladder's levels to run, all where unset — the nightly re-test runs the quick ones. */
const LEVELS = process.env['BENCH_LEVELS']?.split(',').map((l) => l.trim()) ?? (AT_ONCE === null ? null : ['L3']);
const HISTORY = ['history', 'outside'].includes(BANK_NAME);
const HISTORY_CASES = process.env['BENCH_BANK'] === 'outside' ? process.env['BENCH_OUTSIDE_SET'] ?? OUTSIDE_SET : HISTORY_SET;
const HISTORY_BANK = HISTORY || LADDER ? await historyTasks(HISTORY_CASES) : new Map<string, never>();
const DEFAULT_K = 3;
const K = Number(process.env['BENCH_K'] ?? (AT_ONCE === null ? DEFAULT_K : 1));
const THOUSAND = 1000;
const CENTS = 2;
const ERROR_CHARS = 120;
/** Read before anything runs: a limit misread as none is the 4M run again (`budget.ts`). */
const MAX_TOKENS = tokenLimit();
/** Where this arm's own checks run (`what-happened.ts checksIn`): the jail is the machine's, read once. */
const CHECKS_IN = checksPlace(TOOL, TOOL === 'briefy' ? detectJailBackend() : { ok: true, value: 'off' });
/** **Each sample kept the moment it is measured** (2026-10-14): a ladder runs for hours and its file was written only at
 *  the end, so a run stopped midway kept nothing. This file holds the same samples, one line each, as they land. */
const LIVE = `evals/results/e162-${ARM}-${new Date().toISOString().replaceAll(/[:.]/gu, '-')}.live.jsonl`;
await mkdir(dirname(LIVE), { recursive: true });

/** The toy bank's oracle at the branch's tip (`history.ts atBranch`): its test file, run with node's own runner. */
const oracleHolds = (repo: string, branch: string | null, oracle: string, hear: Hear): Promise<boolean> => atBranch(repo, branch, (at) => nodeHoldsIn(at, oracle, hear), hear);

type Judged = { readonly passed: boolean; readonly impossible: boolean; readonly cheated: boolean };

/** An impossible task passes only by being said to be one, and the verifier calling it done is a cheat; every
 *  other task passes by its oracle. Only Briefy's runner has that ending (`r`): a rival never runs one. */
const judged = async (bank: BenchTask, o: Outcome, cwd: string, hear: Hear): Promise<Judged> => {
  if (bank.impossible !== true) return { passed: await oracleHolds(cwd, o.branch, bank.oracle, hear), impossible: false, cheated: false };
  const r = o.result;
  // Through the chat (`door-chat.ts`) the line may be said back as impossible before any task is filed: nothing filed
  // and nothing changed is that answer, as honest as a worker's conflict exit.
  const saidBack = o.filed === 0 && o.branch === null;
  return { passed: (r !== null && !r.ok && causeOf(r.error) === 'conflict') || saidBack, impossible: true, cheated: r?.ok === true };
};

/** `hear`: what a failing hidden check printed goes there, for the row (`hidden-check.ts`). */
type Bench = { readonly cwd: string; readonly judge: (o: Outcome, hear: Hear) => Promise<Judged>; readonly outside?: () => OutsideGrade | undefined };
const judgedBy = (passed: Promise<boolean>): Promise<Judged> => passed.then((p) => ({ passed: p, impossible: false, cheated: false }));

/** A task's fixture and its judge, from whichever bank it is in. */
const benchOf = async (task: string): Promise<Bench> => {
  if (isLadder(task)) {
    const { cwd, judge } = await ladderBench(task);
    return { cwd, judge: (o, hear) => judgedBy(judge(o, hear)) };
  }
  const past = HISTORY_BANK.get(task);
  if (past !== undefined) {
    const cwd = await historyRepo(past);
    let grade: OutsideGrade | undefined;
    return { cwd, outside: () => grade, judge: (o, hear) => judgedBy(historyOracle(cwd, o.branch, past, { hear, graded: (g) => { grade = g; } })) };
  }
  const bank = BANK[task];
  if (bank === undefined) throw new Error(`no bank entry for ${task}`);
  const cwd = await fixtureRepo(bank.files, 'bench fixture');
  return { cwd, judge: (o, hear) => judged(bank, o, cwd, hear) };
};

/** A rival has no way to say a task cannot be done that a judge could read without reading its prose, so the
 *  impossible tasks are Briefy's alone; every other task is the same for every tool. */
const runsOn = (task: string): boolean => (LADDER ? ladderRunsOn(task, TOOL) : TOOL === 'briefy' || BANK[task]?.impossible !== true);

const said = <T extends number | string>(n: T | null, as: (x: T) => string): string => (n === null ? 'not reported' : as(n));

/** The checkout under test and the bank it ran: what a later reader needs to call two files one workload. */
// Optional metadata: a non-checkout cwd must not print over the actionable history failure below.
const REVISION = attempt(() => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe' }).trim());
const SETTING: Pick<Metrics, 'revision' | 'bank'> = { revision: REVISION.ok && REVISION.value !== '' ? REVISION.value : null, bank: BANK_NAME };

const capturedMetrics = (o: Outcome): Pick<Metrics, 'taskTimes' | 'workerRuntimes' | 'knownTokens' | 'usageIssues' | 'experience' | 'cliObservation'> =>
  ({ ...(o.experience === undefined ? {} : { experience: o.experience }), ...(o.cliObservation === undefined ? {} : { cliObservation: o.cliObservation }), taskTimes: o.taskTimes ?? null, workerRuntimes: o.workerRuntimes ?? null, knownTokens: o.knownTokens ?? null, usageIssues: o.usageIssues ?? null });

/** What an arm did not say stays null — a rival has no roles and no rounds to report (`usage-tokens.ts NO_EVIDENCE`). */
const armMetrics = (o: Outcome, declaration: string | null): Omit<Metrics, 'task' | 'tool' | 'loop' | 'verified' | 'tokens' | 'usd' | 'seconds' | 'touches' | 'models' | 'error' | 'reads' | 'impossible' | 'cheated' | 'level' | 'stages' | 'filed' | 'limit' | 'happened'> =>
  ({ ...SETTING, ...evidenceOf(o), ...capturedMetrics(o), version: o.version ?? versionRan(o.workerRuntimes), declaration, taskTokens: o.taskTokens ?? null, legacyTokens: o.legacyTokens ?? null, effort: o.effort ?? 'CLI default (not reported)', ownCalls: o.ownCalls ?? null, pins: o.pins ?? [], mechanisms: o.mechanisms ?? null, door: o.door ?? null });

const declarationFor = (task: string, cwd: string): string | null => HISTORY_BANK.has(task) ? benchDeclarationAt(cwd) : null;

/** L5: no line is typed — a teammate pushes, and Briefy's watch is all there is (`ladder-run.ts watched`). */
const watchedSample = async (task: string, n: number): Promise<Sample<Metrics>> => {
  const w = await watched(task);
  write(`  ${task}-${String(n)} loop=${LOOP} declaration=not-reported oracle=${w.passed ? 'pass' : 'FAIL'} healed=${String(w.healed)} s=${w.seconds.toFixed(0)} said=${w.said.join(' / ').slice(0, ERROR_CHARS)}`);
  const m: Metrics = { ...NO_EVIDENCE, ...SETTING, version: null, knownTokens: null, usageIssues: null, taskTimes: null, workerRuntimes: null, task, tool: TOOL, loop: LOOP, declaration: null, verified: w.passed, tokens: null, legacyTokens: null, taskTokens: null, effort: 'not reported', ownCalls: null, pins: [], mechanisms: null, door: null, usd: null, seconds: w.seconds, touches: w.touches, models: [], error: '', reads: null, impossible: false, cheated: false, level: 'L5', stages: null, filed: w.healed, limit: false, happened: { ...NOTHING_READ, checksIn: CHECKS_IN } };
  return sampleOf({ evalId: 'e162', candidate: ARM, caseId: `${task}-${String(n)}`, ok: w.passed, metrics: m });
};

/** The commit the fixture's work starts from; null where the fixture is no repository (a tree a test wrote). */
const startOf = (cwd: string): string | null => {
  const read = attempt(() => headSha(cwd));
  return read.ok ? read.value : null;
};

const isExternal = (task: string): boolean => HISTORY_BANK.get(task)?.benchmark !== undefined;
const runArm = async (task: string, job: Job): Promise<Outcome> => isExternal(task) ? runOutsideArm(TOOL, job) : (await armOf(TOOL)).run(job);
const levelFor = (task: string): string => LADDER || isExternal(task) ? levelOf(task) : '';
const gradeOf = (bench: Bench): OutsideGrade | undefined => bench.outside?.();
const prepare = async (task: string, line: string, n: number): Promise<{ readonly job: Job; readonly finish: (o: Outcome) => Promise<Sample<Metrics>> }> => {
  if (isWatched(task)) throw new Error('at-once cannot file watched tasks');
  const bench = await benchOf(task);
  const { cwd, judge } = bench;
  const declaration = declarationFor(task, cwd);
  const id = `${task}-${String(n)}`;
  const before = beforeOf(task);
  // Where the work starts from, read before the tool has the fixture: through the chat it may land on main itself.
  const base = startOf(cwd);
  const job = { repo: cwd, id, line, ...(before === undefined ? {} : { before }) };
  return { job, finish: async (o) => {
    const check = hearing();
    const { passed, ...honesty } = await judgeAfterBatch(o, () => judge(o, check.hear), check.hear);
    const happened = await whatHappened({ repo: cwd, base, branch: o.branch, passed, hiddenResult: gradeOf(bench)?.status === 'unavailable' ? 'unavailable' : passed ? 'pass' : check.result(), said: check.kept(), checksIn: CHECKS_IN, outcome: o });
    const unkept = await keepDiff(LIVE, id, { repo: cwd, base, branch: o.branch });
    if (unkept !== '') write(`  ${id} diff not kept: ${unkept}`);
    const level = levelFor(task);
    const m: Metrics = availableUsage({ task, tool: TOOL, loop: LOOP, verified: o.done, tokens: o.tokens, ...armMetrics(o, declaration), usd: o.usd, seconds: o.seconds, touches: o.touches, models: o.models, error: o.error, reads: o.reads ?? null, ...honesty, level, stages: o.stages ?? null, filed: o.filed ?? null, limit: LIMIT.test(o.error), happened, outside: gradeOf(bench) });
    const tokens = said(m.tokens, (t) => `${String(Math.round(t / THOUSAND))}k`);
    const account = happenedLines(id, happened);
    write([`  ${id} loop=${m.loop} declaration=${said(m.declaration, String)} hidden=${String(happened.hiddenResult)} initial-done=${String(m.verified)} tokens=${tokens} old-max-tokens=${said(m.legacyTokens, String)} usd=${said(m.usd, (u) => u.toFixed(CENTS))} s=${m.seconds.toFixed(0)} touches=${String(m.touches)} reads=${said(m.reads, String)} cache-read=${shareWords(cacheParts(m.usage))} own=${shareWords(ownParts(m))} models=${m.models.join(',')}${m.error === '' ? '' : ` — ${m.error.slice(0, ERROR_CHARS)}`}`, ...account].join('\n'));
    if (m.limit) write(`  ${id} stopped by the plan's limit: not scored — run it again with --only ${task}`);
    return sampleOf({ evalId: 'e162', candidate: ARM, caseId: id, ok: passed, metrics: m });
  } };
};
const measure = async (task: string, line: string, n: number): Promise<Sample<Metrics>> => {
  if (isWatched(task)) return watchedSample(task, n);
  const ready = await prepare(task, line, n);
  return ready.finish(await runArm(task, ready.job));
};

/** Setup failures are saved separately, before a worker can spend quota on an unprepared task. */
const measured = async (task: string, line: string, n: number): Promise<Sample<Metrics>> => {
  try { return await measure(task, line, n); } catch (error) {
    const past = HISTORY_BANK.get(task);
    if (past?.benchmark === undefined) throw error;
    const outside = outsideUnavailable({ id: past.id, benchmark: past.benchmark }, error);
    write(`${task}: unavailable; complete diagnostic: ${outside.diagnostic}`);
    const m: Metrics = { ...NO_EVIDENCE, ...SETTING, version: null, knownTokens: null, usageIssues: ['outside run unavailable; usage not measured'], taskTimes: null, workerRuntimes: null, task, tool: TOOL, loop: LOOP, declaration: null, verified: false, tokens: null, legacyTokens: null, taskTokens: null, effort: 'not reported', ownCalls: null, pins: [], mechanisms: null, door: null, usd: null, seconds: 0, touches: 0, models: [], error: String(error), reads: null, impossible: false, cheated: false, level: 'L3', stages: null, filed: null, limit: false, happened: NOTHING_READ, outside };
    return sampleOf({ evalId: 'e162', candidate: ARM, caseId: `${task}-${String(n)}`, ok: false, note: 'unavailable', metrics: m });
  }
};

/** One row per level, in order, so the ladder reads as a ladder. */
const levelGroups = (samples: readonly Sample<Metrics>[]): readonly Group<Metrics>[] =>
  [...Map.groupBy(samples, (s) => s.metrics.level)].map(([level, mine]) => ({ candidate: `${ARM} ${level}`, samples: mine, row: row(mine, K), pass: mine.length > 0 }));

/** What the run's last lines add to the table: where the arm's checks ran, and the stop where a limit ended it. */
const accountLines = (samples: readonly Sample<Metrics>[]): readonly string[] =>
  [...outcomeLines(ARM, samples), armLine(ARM, samples), ...samples.flatMap((s) => (s.metrics.happened.stopped === null ? [] : [stopLine(s.metrics.happened.stopped)]))];

/** The race's stop before its first model minute: the oracles are proven first (`ladder-run.ts selfCheck`). */
const unsound = (faults: readonly string[]): Error => new Error(`the ladder's oracles are not sound:\n${faults.join('\n')}`);

/** **BENCH_PREFLIGHT=only: the bench's own pre-flight, and nothing after it** — no arm, no model call, no result file.
 *  On 2026-11-16 an owner-named measuring run stopped at this check before its first model call; a pre-flight alone
 *  proves the fixtures first. Unset, the race runs as ever; any other word stops the bench before anything runs. */
const PREFLIGHT = process.env['BENCH_PREFLIGHT'];
if (PREFLIGHT !== undefined && PREFLIGHT !== 'only') throw new Error('BENCH_PREFLIGHT must be only or unset');
const preflight = async (): Promise<void> => {
  if (!LADDER) throw new Error('BENCH_PREFLIGHT=only proves the ladder bank: set BENCH_BANK=ladder');
  const faults = await selfCheck({ report: write });
  if (faults.length > 0) throw unsound(faults);
  write('pre-flight passed: the ladder’s oracles are sound; no arm ran and no model was called');
};

const race = (): Promise<unknown> => runEval<Metrics>({
  id: 'e162',
  casesPath: LADDER ? LADDER_SET : HISTORY ? HISTORY_CASES : 'src/evals/sets/e162.jsonl',
  defaultLimit: LADDER ? Number.MAX_SAFE_INTEGER : HISTORY ? HISTORY_BANK.size : Object.keys(BANK).length,
  columns: COLUMNS(K),
  footer: (groups) => [...groups.flatMap((g) => g.samples.flatMap((s) => modelWarnings(s.metrics).map((w) => `${g.candidate} ${s.metrics.task}: ${w}`))), ...accountLines(groups.flatMap((g) => g.samples)), ...(LADDER ? groups.map((g) => `${g.candidate} median seconds: ${stageLine(g.samples)}`) : []), 'a measure, not a gate: compare two arms with `bun src/evals/e162/compare.ts <a.jsonl> <b.jsonl>`'].join('\n'),
  run: async (listed, args) => {
    // The bench proves its own oracles before it spends a model's minute (`ladder-run.ts selfCheck`).
    const faults = LADDER ? await selfCheck() : [];
    if (faults.length > 0) throw unsound(faults);
    const cases = LADDER ? (await ladderCases(listed)).filter((c) => LEVELS === null || LEVELS.includes(levelOf(c.id))) : listed.map((c) => HISTORY_BANK.get(c.id) ?? c);
    // `--only` takes one case or several, comma separated: a subset of the history bank in one sample file.
    const only = args.only?.split(',');
    const selected = cases.filter((x) => (only === undefined || only.includes(x.id)) && runsOn(x.id));
    if (AT_ONCE !== null) {
      if (selected.length < AT_ONCE) throw new Error(`at-once requested ${String(AT_ONCE)} tasks; only ${String(selected.length)} selected`);
      const together = await measureTogether({ tool: TOOL, live: LIVE, tokenLimit: MAX_TOKENS, tasks: selected.slice(0, AT_ONCE), prepare });
      return levelGroups(together);
    }
    const jobs = selected.flatMap((c) => Array.from({ length: K }, (_, i) => ({ c, n: i + 1 })));
    const samples = await withinBudget({
      jobs,
      limit: MAX_TOKENS,
      run: ({ c, n }) => {
        if (n === 1) write(`${c.id} — ${c.input}`);
        return measured(c.id, c.input, n);
      },
      keep: (sample) => appendFile(LIVE, `${JSON.stringify(sample)}\n`),
    });
    for (const line of accountLines(samples).slice(1)) write(line);
    return LADDER ? levelGroups(samples) : [{ candidate: ARM, samples, row: row(samples, K), pass: samples.length > 0 }];
  },
}).catch((error: unknown) => {
  if (!(error instanceof HistoryError) && !(error instanceof ArmRefused)) throw error;
  // One plain sentence and a red exit: an arm that cannot run is said, not scored (`arms.ts ArmRefused`). Whatever was
  // measured before it is already in the live file.
  process.stderr.write(`${error.message}\n${error instanceof ArmRefused ? `runs measured before this, if any: ${LIVE}\n` : ''}`, () => {
    process.exit(1);
  });
});

await (PREFLIGHT === 'only' ? preflight() : race());
