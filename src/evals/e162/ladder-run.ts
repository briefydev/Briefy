// E162's ladder as a run (`BENCH_BANK=ladder`; the owner, 2026-10-14): the levels in order — L0 lines that ask for no
// change, L1 easy work, L2 the toy bank plus two goals, L3 eight of this repo's own commits, L4 a rule from the session
// before, L5 a watched main — each case's fixture, its judge, and the bench proving its own oracles before a model runs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { gitIn, fixtureRepo, headSha, privateHome } from '../../workers/fixture.js';
import { failingFiles, loadedRunOf } from '../../core/check-words.js';
import { err, ok, type Result } from '../../core/result.js';
import { quoted } from '../../core/shell.js';
import { declarationOf, scopedWith, type Form } from '../../harness/checks.js';
import { runnerIn } from '../../harness/merge-after.js';
import { command, type Check } from '../../harness/verify.js';
import { existsIn, planned } from '../../harness/verify-scope.js';
import { withoutAnsi } from '../../workers/filter.js';
import { detectJailBackend } from '../../workers/jail.js';
import { JAILED } from '../../workers/jail-backend.js';
import { parseJsonl, type EvalCase } from '../runner.js';
import type { Outcome } from './arms.js';
import { BANK } from './bank.js';
import type { Hear } from './hidden-check.js';
import { atBranch, git, historyOracle, historyRepo, historyTasks, historyTestCommand, HISTORY_SET, SOURCE, type HistoryTask } from './history.js';
import { preparationFaults } from './preparation.js';
import { LADDER, type LadderTask, type Level } from './ladder-bank.js';
import { holdsIn, oracleFault } from './ladder-judge.js';
import { PAGES } from './ladder-pages.js';
import { PUSHED, watchedRepo, watchOnce, WATCHED } from './ladder-watch.js';
import { z } from 'zod';

export const LADDER_SET = 'src/evals/sets/e162l.jsonl';
const TOY_SET = 'src/evals/sets/e162.jsonl';
/** L2's toy tasks, the impossible two last (`bank.ts`). */
const TOY = ['slugify', 'median', 'shout', 'price', 'duration', 'todo', 'median-x', 'slug-x'];
/** L3: eight of the 64 (`sets/e162h.jsonl`), fixed so runs pair — spread by the source lines each commit changed: 17,
 *  24, 42 and 52, then 69, 75, 105 and 109. None of the commits that handle a vendor's login (the owner's rule 8).
 *  h-d5b431b4 took h-b28b7f72's place on 10-15: its hidden test reads the words "refuted: this repo", which its line
 *  never gives — a right answer failed on them alone; h-d5b431b4's test reads only what its line says. */
const HARD = ['h-7f106085', 'h-d5b431b4', 'h-9bd19d7c', 'h-3fc3d41d', 'h-56675221', 'h-eabeea88', 'h-375b6056', 'h-fef8dfe7'];

const OWN: Readonly<Record<string, LadderTask>> = { ...LADDER, ...PAGES, ...WATCHED };

export const levelOf = (id: string): Level => OWN[id]?.level ?? (TOY.includes(id) ? 'L2' : 'L3');

/** A line that opens with `/` is a command to either tool (h-fef8dfe7's "/race ranks…" ran nothing): said as a change. */
const asWords = (c: EvalCase): EvalCase => (c.input.startsWith('/') ? { ...c, input: `The change: ${c.input}` } : c);

/** Every case in level order: the ladder's own lines, the toy bank's and the chosen history tasks', each from its set. */
export const ladderCases = async (own: readonly EvalCase[]): Promise<readonly EvalCase[]> => {
  const toy = await parseJsonl(TOY_SET, z.object({ id: z.string(), input: z.string() }));
  const hard = await parseJsonl(HISTORY_SET, z.object({ id: z.string(), input: z.string() }));
  const pick = (from: readonly EvalCase[], ids: readonly string[]): readonly EvalCase[] => ids.flatMap((id) => from.filter((c) => c.id === id).map(asWords));
  const at = (level: Level): readonly EvalCase[] => own.filter((c) => OWN[c.id]?.level === level);
  return [...at('L0'), ...at('L1'), ...pick(toy, TOY), ...at('L2'), ...pick(hard, HARD), ...at('L4'), ...at('L5')];
};

export const isLadder = (id: string): boolean => id in OWN;
export const isWatched = (id: string): boolean => id in WATCHED;
export const beforeOf = (id: string): string | undefined => OWN[id]?.before;

/** Nothing changed: no branch holds work, or the one there is still sits on the fixture's main. */
const unchanged = (repo: string, branch: string | null): boolean => branch === null || gitIn(repo, ['rev-parse', branch]) === headSha(repo);

/** A ladder case's fixture and how it is judged once a tool has had it (L5 is judged in `watched`). A hidden test or
 *  page that fails tells `hear` what it printed (`hidden-check.ts`); an answer read off the tool's words has none. */
export const ladderBench = async (id: string): Promise<{ readonly cwd: string; readonly judge: (o: Outcome, hear?: Hear) => Promise<boolean> }> => {
  const t = OWN[id];
  if (t === undefined) {
    const past = (await historyTasks()).get(id);
    if (past === undefined) throw new Error(`no ladder task ${id}`);
    const cwd = await historyRepo(past);
    return { cwd, judge: (o, hear) => historyOracle(cwd, o.branch, past, { hear }) };
  }
  const cwd = await fixtureRepo(t.files, 'bench fixture');
  const { oracle } = t;
  if (oracle.kind === 'answer') return { cwd, judge: (o) => Promise.resolve((o.filed ?? 0) === 0 && unchanged(cwd, o.branch) && oracle.says.test(o.text ?? '')) };
  return { cwd, judge: (o, hear) => atBranch(cwd, o.branch, (at) => holdsIn(at, oracle, hear), hear) };
};

/** L5: the push, one look, and the verdict — a real red healed (its oracle holds on the heal's work), a false red left. */
export const watched = async (id: string): Promise<{ readonly passed: boolean; readonly seconds: number; readonly touches: number; readonly healed: number; readonly said: readonly string[] }> => {
  const t = WATCHED[id];
  const pushed = PUSHED[id];
  if (t === undefined || pushed === undefined) throw new Error(`no watched task ${id}`);
  const repo = await watchedRepo(t.files);
  const w = await watchOnce(repo, pushed);
  const passed = t.oracle.kind === 'quiet' ? w.healed === 0 : w.healed > 0 && (await atBranch(repo, w.branch, (at) => holdsIn(at, t.oracle)));
  return { passed, seconds: w.seconds, touches: w.touches, healed: w.healed, said: w.said };
};

/** The vitest run in `repo`, red or green. */
const green = (repo: string, files: readonly string[] = []): boolean => {
  try {
    execFileSync('sh', ['-c', `bun --bun node_modules/vitest/vitest.mjs run ${files.join(' ')}`], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/** Reuse the check runner's jail on a host, or its command executor inside the jail already enclosing this proof.
 *  macOS cannot nest seatbelts. The existing mark is inherited; no permissions or marks are changed. */
const historyCheck = (dir: string, line: string): Promise<Check> => {
  const mark = process.env[JAILED] ?? '';
  // command scrubs its environment. Carry the enclosing jail's actual mark through that scrub, as jail.wrap does.
  if (mark !== '') return command(dir, 'test', { file: '/usr/bin/env', args: [`${JAILED}=${mark}`, '/bin/sh', '-c', line] }, { whole: true });
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') throw new Error('the history self-check needs a real jail');
  const run = runnerIn(dir, { whole: true });
  if (!run.ok) throw new Error(run.error);
  return run.value({ name: 'test', run: line });
};

const MISSING = /Cannot find module '([^']+)' imported from (\S+)/gu;

/** **A hidden test that cannot load the file its own task adds** is the red the task starts from, not a run that
 *  failed: h-d5b431b4's test imports `./revive.js` and h-375b6056's `./head-guard.js`, both added by their commits, so on
 *  the base neither suite loads (2026-11-07: every race arm stopped on this before a model ran). */
const missesOnlyItsOwnWork = (t: HistoryTask, c: Check): boolean => {
  const missing = [...withoutAnsi(c.evidence).matchAll(MISSING)];
  if (c.ok || missing.length === 0) return false;
  const adds = new Set(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--diff-filter=A', t.sha]).split('\n'));
  return missing.every(([, spec = '', from = '']) => {
    const test = t.tests.find((f) => from.endsWith(`/${f}`));
    return test !== undefined && spec.startsWith('.') && adds.has(posix.join(posix.dirname(test), spec).replace(/\.js$/u, '.ts'));
  });
};

/** A failure in setup or in the executor is no oracle verdict, even when both runs exit red. */
const oracleBlocked = (t: HistoryTask, c: Check): boolean =>
  c.timedOut === true || c.evidence.includes('did not run:') || c.evidence.includes('EPERM') && c.evidence.includes('.briefy-test.') ||
  loadedRunOf(withoutAnsi(c.evidence)) === null && !missesOnlyItsOwnWork(t, c);

const ORACLE_RUNS = 2;
const historyOracleFault = async (cwd: string, t: HistoryTask, homes: Readonly<Record<string, string>>, report: (line: string) => void): Promise<string> => {
  const env = Object.entries(homes).map(([key, value]) => `${key}=${quoted(value)}`).join(' ');
  const checks: Check[] = [];
  const oracle = (version: 'original' | 'prepared'): Promise<boolean> => historyOracle(cwd, 'main', t, async (at, run) => {
    if (version === 'original') writeFileSync(join(at, 'vitest.config.ts'), git(['show', `${t.sha}^:vitest.config.ts`]));
    const checked = await historyCheck(at, `env ${env} ${run}`);
    checks.push(checked);
    return checked.ok && checked.ungated !== true;
  });
  const before = await oracle('original');
  const after = await oracle('prepared');
  report(`${t.id}: base oracle before=${String(before)} after=${String(after)}`);
  if (checks.length !== ORACLE_RUNS || checks.some((c) => oracleBlocked(t, c))) {
    const fault = `${t.id}: the base oracle comparison could not run\n${checks.map((c, index) => `${index === 0 ? 'original' : 'prepared'}:\n${c.evidence}`).join('\n')}`;
    if (checks.some((c) => oracleBlocked(t, c) && /zod|z\.object/u.test(c.evidence))) {
      const explanation = `${t.id}: the owner board inlines zod in test.server.deps.inline; historical E162 snapshots need the same loader setting before their oracle can run.`;
      report(explanation);
      return `${fault}\n${explanation}`;
    }
    return fault;
  }
  return before === after ? '' : `${t.id}: fixture preparation changed the base oracle verdict`;
};

type BaseAt = { readonly cwd: string; readonly id: string; readonly touched: readonly string[]; readonly hidden: readonly string[] };
type Run = (line: string) => Promise<Check>;

/** The scoped form of the base's declared test check on what the task's commit touches, its hidden tests left out. */
const baseTests = async (at: BaseAt, run: Run): Promise<Result<Form, string>> => {
  const test = declarationOf(readFileSync(join(at.cwd, '.briefy.json'), 'utf8'))?.checks.find((c) => c.name === 'test');
  if (test?.scoped === undefined) return err(`${at.id}: the prepared base declares no scoped test check`);
  const form = await planned(test, { cwd: at.cwd, scope: at.touched.filter(existsIn(at.cwd)), touched: at.touched, select: run });
  if (form?.error !== undefined) return err(`${at.id}: the base's declared test check chose no tests: ${form.error}`);
  return ok(scopedWith(test.scoped, (form?.files ?? []).filter((f) => !at.hidden.includes(f))));
};

/** **The base's own declared test check, run once as the arm's gate runs it, before any model** (decision 24,
 *  2026-11-16): jailed (`historyCheck`), its scoped form on the tests the task's own commit reaches — each changed
 *  test file and the `x.test.ts` beside each changed source (`verify-scope.ts planned`). Not its whole form: on an
 *  unchanged base `--changed main` selects nothing, and the whole suite is ~700 files the bench never runs
 *  (`history.ts TESTS_RULE`). Not the hidden tests: they stay as the snapshot has them, the start proof runs them, and
 *  a case of theirs the jail cannot run is red on the base by design, counted only where a change wrote it
 *  (`jail-ready.ts`, `harness/own-cases.ts`). On 16 November h-d5b431b4's `src/cli.test.ts` was red here: its old case
 *  took the first line holding " daemon ", and in the jail's login-less home `doctor` printed a login hint holding
 *  those words first. The arm's gate met a red no change made, and the task probe filed a heal: 1.51M of the arm's
 *  first 3.87M tokens. A red base faults the run: the self-check has no path that drops a task, and a dropped task
 *  would leave the two arms on different sets. */
export const baseCheckFault = async (at: BaseAt, run: Run, report: (line: string) => void): Promise<string> => {
  const tests = await baseTests(at, run);
  if (!tests.ok) return tests.error;
  const { files } = tests.value;
  report(`${at.id}: declared test check on the base: ${files.length === 0 ? 'no test beyond the hidden ones' : files.join(' ')}`);
  if (files.length === 0) return '';
  const ran = await run(tests.value.run);
  if (ran.ok) return '';
  const red = failingFiles(withoutAnsi(ran.evidence));
  return `${at.id}: the prepared base's declared test check is red before any change, in ${(red.length === 0 ? files : red).join(', ')}: the arm's gate would meet a red no change made\n${ran.evidence}`;
};

/** Same hidden oracle on the base before/after the setup repair. Empty homes let the legacy config run too,
 *  without reading an account or granting the real home. The startup proof keeps the actual inherited home. */
const historyFault = async (t: HistoryTask, report: (line: string) => void): Promise<string> => {
  const { cwd } = await ladderBench(t.id);
  const homes = await privateHome();
  try {
    const files = t.tests.filter((f) => existsSync(join(cwd, f)));
    // Some tasks first add their test file. Prove the original setup with a small existing test in that case.
    const line = historyTestCommand(files.length === 0 ? ['src/core/result.test.ts'] : files);
    const base = headSha(cwd);
    const preparation = gitIn(cwd, ['diff', '--name-only', '--no-renames', `${base}^`, base]);
    // The historical test root, and the jail marks on test files that are not hidden ones (`preparation.ts`): no more.
    const beyond = preparationFaults(cwd, base, preparation.split('\n').filter((p) => p !== ''), { today: SOURCE, hidden: t.tests });
    if (beyond.length > 0) return `${t.id}: preparation changed more than it may: ${beyond.join('; ')}`;
    const started = await historyCheck(cwd, line);
    const count = loadedRunOf(withoutAnsi(started.evidence));
    report(`${t.id}: base=${base} preparation=${preparation} command=${line} runner=${count === null ? 'none' : `${String(count.passed)} passed, ${String(count.failed)} failed`}`);
    if (count === null || started.timedOut === true) return `${t.id}: jailed tests did not start with a recognized runner count\n${started.evidence}`;
    const touched = git(['diff-tree', '--no-commit-id', '--name-only', '-r', t.sha]).split('\n').filter((p) => p !== '');
    const red = await baseCheckFault({ cwd, id: t.id, touched, hidden: t.tests }, (run) => historyCheck(cwd, run), report);
    if (red !== '') return red;
    return await historyOracleFault(cwd, t, homes, report);
  } finally {
    await rm(cwd, { recursive: true, force: true });
    if (homes['HOME'] !== undefined) await rm(homes['HOME'], { recursive: true, force: true });
  }
};

const watchedFaults = async (): Promise<readonly string[]> => {
  const faults: string[] = [];
  const real = WATCHED['l5-real-red'];
  const broken = PUSHED['l5-real-red'];
  if (real !== undefined && broken !== undefined) faults.push(await oracleFault('l5-real-red', { ...real, files: { ...real.files, ...broken } }));
  const together = WATCHED['l5-together'];
  const racing = PUSHED['l5-together'];
  if (together !== undefined && racing !== undefined) {
    const repo = await watchedRepo(together.files);
    for (const [path, text] of Object.entries(racing)) writeFileSync(join(repo, path), text);
    const ok = !green(repo) && Object.keys(racing).every((f) => green(repo, [f]));
    faults.push(ok ? '' : 'l5-together: its two tests are not red together and green alone here');
  }
  return faults.filter((f) => f !== '');
};

/** **The bench proves itself first**: the pages' oracles in a real browser, L5's heal oracle, and L5's false red really
 *  red together and green alone. L3 starts its actual tests jailed, holds each base's declared test check green on
 *  what its task touches (`baseCheckFault`), and preserves each base oracle's verdict.
 *  Levels can be selected for a no-model proof; the race's default still proves every level before a model call. */
export const selfCheck = async (o: { readonly levels?: readonly Level[]; readonly report?: (line: string) => void } = {}): Promise<readonly string[]> => {
  const includes = (level: Level): boolean => o.levels === undefined || o.levels.includes(level);
  const faults: string[] = [];
  if (includes('L3')) {
    const tasks = await historyTasks();
    for (const id of HARD) {
      const t = tasks.get(id);
      if (t === undefined) faults.push(`${id}: missing history fixture`);
      else faults.push(await historyFault(t, o.report ?? (() => undefined)));
    }
  }
  if (includes('L1')) faults.push(...await Promise.all(Object.entries(PAGES).map(([id, t]) => oracleFault(id, t))));
  if (includes('L5')) faults.push(...await watchedFaults());
  return faults.filter((f) => f !== '');
};

/** Whether a case runs on this tool: the impossible two and the watched main are Briefy's alone. */
export const ladderRunsOn = (id: string, tool: string): boolean => tool === 'briefy' || (BANK[id]?.impossible !== true && !isWatched(id));
