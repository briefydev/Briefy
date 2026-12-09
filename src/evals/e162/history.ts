// E162's history bank (harness research round 5, 2026-10-01): the toy bank scores 96 % and its noise is ±20 pt, so no
// harness change can show on it. These tasks are this repo's own past commits, the way SWE-smith (2504.21798) and
// R2E-Gym (2504.07164) make them: the tree before the commit is the fixture, the commit's message is the line, and
// the commit's own test files are the hidden oracle. `mine.ts` keeps a commit only when that oracle fails before it
// and passes at it. The line also names what the oracle imports from files the commit touched (SWE-bench Pro's
// "interface"): a test of a name the line never gave is a trap, not a measure.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { commitAll, tempDir, tempRepo } from '../../workers/fixture.js';
import { RULES_FILES } from '../../workers/rules-files.js';
import { parseJsonl } from '../runner.js';
import { quoted } from '../../core/shell.js';
import { hashOf } from '../../core/prefix.js';
import { declarationOf } from '../../core/prefer.js';
import { NODE_MODULES, withInstall } from './arms.js';
import { benchModes } from './briefy-settings.js';
import { outsideInstallCommand, outsideTestCommand, outsideVisibleChecks, runHistoryCommand } from './history-setup.js';
import { NO_BRANCH, type Hear } from './hidden-check.js';
import { PREPARED, prepareSnapshot } from './preparation.js';
import { attempt } from '../../core/result.js';
import { outsidePinSchema, outsideRecord, type OutsideGrade } from './outside-data.js';
import { outsideRepo } from './outside-repo.js';
import { outsideFailure, outsideOracle } from './outside-grade.js';

/** The current repo's install: the one every snapshot clones (`cp -c`, ~0 disk). */
export const SOURCE = resolve(import.meta.dirname, '../../..');
/** Historical commits can live outside the current release; read the setting when used, not when imported. */
const historySource = (): string => {
  const configured = process.env['BRIEFY_HISTORY_REPO'] ?? '';
  return configured === '' ? SOURCE : configured;
};
export const HISTORY_SET = 'src/evals/sets/e162h.jsonl';
export const OUTSIDE_SET = 'src/evals/sets/e162o.jsonl';

const checkSchema = z.object({ command: z.string(), ok: z.boolean(), evidence: z.string() });
const historySchema = z.object({
  id: z.string(), input: z.string().default(''), sha: z.string().default(''), tests: z.array(z.string()).default([]),
  benchmark: outsidePinSchema.optional(),
  repository: z.url().optional(),
  validation: z.object({ before: checkSchema, at: z.tuple([checkSchema, checkSchema]) }).optional(),
});
export type HistoryTask = z.infer<typeof historySchema>;
export type HistorySource = { readonly repo: string; readonly repository?: string };
export const isOutside = (source?: HistorySource): source is HistorySource & { readonly repository: string } => source?.repository !== undefined;

export const historyTasks = async (set = HISTORY_SET): Promise<Map<string, HistoryTask>> => new Map((await parseJsonl(set, historySchema)).map((t) => {
  if (t.benchmark === undefined) return [t.id, t];
  const benchmark = t.benchmark;
  const row = attempt(() => outsideRecord({ id: t.id, benchmark }));
  return [t.id, { ...t, input: row.ok ? row.value.problem_statement : '' }];
}));

/** No credentials or checkout hooks are needed to read public history. Fixtures may use file: URLs. */
export const cloneHistory = async (repository: string): Promise<string> => {
  validateHistoryRepository(repository);
  const dir = await tempDir();
  const cloned = await runHistoryCommand(SOURCE, `git -c credential.helper= -c core.hooksPath=/dev/null clone --quiet --no-checkout --single-branch ${quoted(repository)} ${quoted(dir)}`);
  if (!cloned.ok) throw new Error(cloned.evidence);
  return dir;
};
export const validateHistoryRepository = (repository: string): void => {
  const url = new URL(repository);
  if (!['https:', 'file:'].includes(url.protocol) || url.username !== '' || url.password !== '') throw new Error('history needs a public https: or fixture file: URL');
};
const sources = new Map<string, Promise<string>>();
const taskSource = async (t: HistoryTask): Promise<HistorySource | undefined> => {
  if (t.repository === undefined) return undefined;
  let repo = sources.get(t.repository);
  if (repo === undefined) {
    repo = cloneHistory(t.repository);
    sources.set(t.repository, repo);
  }
  return { repo: await repo, repository: t.repository };
};

const VITEST = 'bun --bun node_modules/vitest/vitest.mjs run';
const TEST_MS = 180_000;
/** The gate a developer of this repo would declare for one change: the types, and the tests the change reaches. */
const SELECTOR = 'scripts/near.mts';
const TYPES = { name: 'typecheck', run: 'npx tsc --noEmit' };
const TEST = { name: 'test', run: `${VITEST} --changed main`, scoped: `${VITEST} --configLoader runner {tests}`, of: ['.ts'] };
/** A snapshot older than the selector script cannot run it: declaring it there made the default loop refuse every
 *  task with "test selection failed; no test files were run" (2026-11-12, all eight L3 snapshots). Such a tree
 *  declares the scoped form alone, which runs the change's own test files. */
const declarationAt = (dir: string): { readonly checks: readonly object[] } => ({ checks: [TYPES, existsSync(join(dir, SELECTOR)) ? { ...TEST, select: `bun ${SELECTOR} select --daemon-loop {files}` } : TEST] });
const DECLARATION_CHARS = 12;

/** Every arm receives the same declaration. */
export const writeBenchDeclaration = (dir: string, env: NodeJS.ProcessEnv = process.env): void => {
  benchModes(env);
  writeFileSync(join(dir, '.briefy.json'), `${JSON.stringify(declarationAt(dir), null, 1)}\n`);
};

/** What the preparation changed, where the fixture's base is it: its diff, so a different preparation is a
 *  different hash. null where the base is not one (a tree written by hand, or nothing needed preparing). */
const preparedAt = (dir: string): string | null => {
  const read = attempt(() => [git(['log', '-1', '--format=%s'], dir).trim(), git(['diff', 'HEAD^', 'HEAD'], dir)] as const);
  return read.ok && read.value[0] === PREPARED ? hashOf(read.value[1]) : null;
};

/** Hash the checks actually handed to the arm, and the preparation under them. Until 2026-11-16 the hash was of the
 *  checks alone (`33e9b8ab6453` on every row of that week): a base made green in the jail (`jail-ready.ts`) is another
 *  fixture, and its rows must not read as the earlier ones'. */
export const benchDeclarationAt = (dir: string): string | null => {
  const declaration = declarationOf(readFileSync(join(dir, '.briefy.json'), 'utf8'));
  if (declaration === null) return null;
  const prepared = preparedAt(dir);
  return hashOf(JSON.stringify({ checks: declaration.checks, ...(prepared === null ? {} : { prepared }) })).slice(0, DECLARATION_CHARS);
};

/** The worker sees only parent-tree checks; oracle metadata is not an input to this declaration. */
export const writeOutsideDeclaration = (dir: string, env: NodeJS.ProcessEnv = process.env): void => {
  const checks = outsideVisibleChecks(dir);
  benchModes(env);
  writeFileSync(join(dir, '.briefy.json'), `${JSON.stringify({ checks })}\n`);
  for (const f of RULES_FILES) writeFileSync(join(dir, f), "Test your change with this repository's package.json test script, passing only relevant existing or newly written test files. Never run the whole suite. The declared check is a visible parent-tree smoke test; the hidden oracle runs separately.\n");
};

const run = promisify(execFile);
/** Expected setup failure: the CLI prints this diagnostic without an implementation stack. */
export class HistoryError extends Error {
  constructor(args: readonly string[]) {
    super(`E162 cannot read history (${args.join(' ').replace(/\s+/gu, ' ')}); set BRIEFY_HISTORY_REPO to a clone of the full-history repository.`);
  }
}

/** A commit's whole message or test file, read through git. */
const GIT_BUFFER = 64_000_000;
const historyGit = (args: readonly string[], cwd = historySource()): Buffer => {
  try {
    return execFileSync('git', args, { cwd, maxBuffer: GIT_BUFFER, stdio: 'pipe' });
  } catch {
    throw new HistoryError(args);
  }
};
export const git = (args: readonly string[], cwd?: string): string => historyGit(args, cwd).toString('utf8');

/** The tree at `sha` written into `dir`, with no history: a clone would carry the answer in its own log. The
 *  owner's session rules files go (/clear, findings before code, a day file): they are for the owner's sessions, and
 *  a worker on a snapshot that kept them would stop to report findings before it built anything. */
export const extract = (sha: string, dir: string, repo = historySource()): void => {
  try {
    // Stream the archive: snapshots need not fit the buffer used for individual Git reads.
    execFileSync('bash', ['-o', 'pipefail', '-c', `git -C ${quoted(repo)} archive ${quoted(sha)} | tar -x -C ${quoted(dir)}`], { stdio: 'pipe' });
  } catch {
    throw new HistoryError(['archive', sha]);
  }
  for (const f of RULES_FILES) rmSync(join(dir, f), { force: true });
};

/** The current source's packages, independently writable even on disks without copy-on-write support. */
export const install = async (dir: string, outside = false): Promise<void> => {
  if (outside) {
    const checked = await runHistoryCommand(dir, outsideInstallCommand(dir));
    if (!checked.ok) throw new Error(`outside install failed: ${checked.evidence}`);
    return;
  }
  await access(join(SOURCE, NODE_MODULES));
  await withInstall(SOURCE, dir);
};

/** **How a change is tested here, said to both tools** (owner, 2026-10-15: "strictly no full test suites"). With the
 *  rules files gone (`extract`) nothing said it, and both ran the whole suite (~700 files, up to an hour) on every task:
 *  two arms side by side took the machine to load 86. Written into every rules file a tool reads (`RULES_FILES`), the
 *  ones `extract` takes out: the same line for both tools. */
const TESTS_RULE = 'Test a change with only the test files that cover it: `bun --bun node_modules/vitest/vitest.mjs run <path.test.ts> …`. Never run the whole suite (`npm test`, `npm run check`, `vitest run` with no files): it is ~700 files and takes up to an hour here.\n';

/** A task's fixture: the tree before its commit, one commit on `main`, the gate declared, the tests rule said, the
 *  test compatibility committed below the task base, the install in place. Both arms start at this same base. */
export const historyRepo = async (t: HistoryTask): Promise<string> => {
  if (t.benchmark !== undefined) return outsideRepo({ id: t.id, benchmark: t.benchmark });
  const source = await taskSource(t);
  const dir = await tempRepo();
  extract(`${t.sha}^`, dir, source?.repo);
  if (source !== undefined) {
    writeOutsideDeclaration(dir);
    execFileSync('git', ['-C', dir, 'add', '-f', ...RULES_FILES]);
    commitAll(dir, 'snapshot');
    await install(dir, true);
    return dir;
  }
  writeBenchDeclaration(dir);
  for (const f of RULES_FILES) writeFileSync(join(dir, f), TESTS_RULE);
  // Forced in: this repo ignores its rules files, so `add -A` left them out of the checkout the CLI works in, and the
  // ignored copy beside Briefy failed its snapshot's `add` (10-15 17:50).
  execFileSync('git', ['-C', dir, 'add', '-f', ...RULES_FILES]);
  commitAll(dir, 'snapshot');
  // The historical test root, and green under the verifier's jail before the worker starts, as on the host: what it may
  // change is `preparation.ts`'s, which the self-check holds the base to (`ladder-run.ts selfCheck`). The hidden test
  // files stay as the snapshot has them.
  if (prepareSnapshot(dir, { today: SOURCE, hidden: t.tests }).length > 0) {
    commitAll(dir, `${PREPARED}\n\nKeep test setup writable and zod loadable, give a jailed run a home of its own, and skip inside a jail the cases this tree runs or ran only on the host, without changing task code, a hidden test file or any assertion.`);
  }
  await install(dir);
  return dir;
};

/** The same file-scoped Vitest command for the oracle and the ladder's jailed-start proof. Never an empty suite. */
export const historyTestCommand = (tests: readonly string[]): string => {
  if (tests.length === 0) throw new Error('a history test run needs named test files');
  return `${VITEST} ${tests.map(quoted).join(' ')}`;
};

type TestRun = (dir: string, line: string) => Promise<boolean>;
/** `hear`: told what a failing run printed, or why none ran, for the result row (`hidden-check.ts`). */
type OracleOptions = { readonly check?: TestRun; readonly source?: HistorySource | undefined; readonly hear?: Hear | undefined; readonly graded?: (grade: OutsideGrade) => void };
const oracleOptions = (options?: TestRun | OracleOptions): OracleOptions =>
  typeof options === 'function' ? { check: options } : options ?? {};

/** These test files, as the commit has them, written over `dir`, and whether they all pass there. */
export const testsPass = async (dir: string, sha: string, tests: readonly string[], options?: TestRun | OracleOptions): Promise<boolean> => {
  const { source, check, hear } = oracleOptions(options);
  for (const t of tests) {
    if (t.startsWith('/') || t.split('/').includes('..')) throw new Error(`invalid oracle path: ${t}`);
    mkdirSync(dirname(join(dir, t)), { recursive: true });
    writeFileSync(join(dir, t), historyGit(['show', `${sha}:${t}`], source?.repo));
  }
  const line = source?.repository === undefined ? historyTestCommand(tests) : outsideTestCommand(dir, tests);
  if (check !== undefined) return check(dir, line);
  try {
    await run('sh', ['-c', line], { cwd: dir, timeout: TEST_MS });
    return true;
  } catch (error) {
    hear?.(error);
    return false;
  }
};

/** The work's own checkout, detached at `ref` in the task's fixture. A ref the fixture lacks is the work's, never the
 *  history repository's: on 2 and 3 December h-d5b431b4's branch was deleted by its merge, and the old words sent the
 *  reader to BRIEFY_HISTORY_REPO, which was set and whole. */
const checkoutOf = (repo: string, at: string, ref: string): void => {
  try {
    execFileSync('git', ['worktree', 'add', '-q', '--detach', at, ref], { cwd: repo, stdio: 'pipe' });
  } catch (error) {
    const said = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error);
    throw new Error(`E162 cannot check out the work at ${ref} in the task's fixture ${repo}: ${said}. The fixture lacks it, not the history repository: a branch deleted by its merge is read at the commit the task ended on.`, { cause: error });
  }
};

/** A check run at the branch's tip, in a checkout of its own so nothing of the worker's is touched — the toy bank's
 *  oracle (`run.ts`) and the history bank's alike. A branch that is not there, or a check that throws, does not hold —
 *  and says why to `hear`: a setup that threw is not the work failing its tests, and the row must be able to tell. */
export const atBranch = async (repo: string, branch: string | null, check: (at: string) => Promise<boolean>, hear?: Hear): Promise<boolean> => {
  if (branch === null) {
    hear?.(NO_BRANCH, 'unavailable');
    return false;
  }
  const at = await mkdtemp(join(tmpdir(), 'oracle-'));
  try {
    checkoutOf(repo, at, branch);
    return await check(at);
  } catch (error) {
    hear?.(error, 'unavailable');
    return false;
  } finally {
    await rm(at, { recursive: true, force: true });
  }
};

/** The hidden oracle at the branch's tip: the task's own tests, on its installed checkout. */
export const historyOracle = async (repo: string, branch: string | null, t: HistoryTask, options?: TestRun | Pick<OracleOptions, 'check' | 'hear' | 'graded'>): Promise<boolean> => {
  const { check, hear, graded } = oracleOptions(options);
  if (t.benchmark !== undefined) {
    const grade = await outsideOracle(repo, branch, { id: t.id, benchmark: t.benchmark });
    graded?.(grade);
    if (grade.status !== 'passed') hear?.(outsideFailure(grade));
    return grade.status === 'passed';
  }
  return atBranch(repo, branch, async (at) => {
    const source = await taskSource(t);
    await install(at, source !== undefined);
    return testsPass(at, t.sha, t.tests, { ...(check === undefined ? {} : { check }), ...(source === undefined ? {} : { source }), hear });
  }, hear);
};
