import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeConfig } from 'vitest/config';
import { z } from 'zod';
import ownerConfig from '../../../vitest.config.js';
import { LADDER } from './ladder-bank.js';
import { withInstall } from './arms.js';
import * as judge from './ladder-judge.js';
import * as history from './history.js';
import * as fixture from '../../workers/fixture.js';
import * as verify from '../../harness/verify.js';
import * as mergeAfter from '../../harness/merge-after.js';
import * as jail from '../../workers/jail.js';
import { loadedRunOf } from '../../core/check-words.js';
import { quoted } from '../../core/shell.js';
import * as deps from '../../workers/deps.js';
import { RULES_FILES } from '../../workers/rules-files.js';
import { withoutAnsi } from '../../workers/filter.js';
import { JAILED } from '../../workers/jail-backend.js';
import { onHost } from '../../workers/jail-fixture.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as disk from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ladderCases, levelOf, selfCheck } from './ladder-run.js';
import { wallTestHome } from './jail-ready.js';
import { repairTestRoot } from './preparation.js';
import { mine, mineRepository } from './mine.js';
import * as historySetup from './history-setup.js';
import { pathToFileURL } from 'node:url';
import { hashOf } from '../../core/prefix.js';
import * as evalRunner from '../runner.js';
import * as arms from './arms.js';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof import('node:fs/promises')>();
  return { ...actual, cp: vi.fn(actual.cp), access: vi.fn(actual.access) };
});

const ORACLE_MS = 30_000;
const ROOT = 'const root = join(homedir(), `.briefy-test.${String(process.pid)}`);';
const NO_ORIGINAL_TEST = new Set(['h-d5b431b4', 'h-375b6056']);
const historicalFile = (id: string, file: string): string =>
  readFileSync(new URL(`./history-fixtures/${id}-${file.replace('src/', '')}.txt`, import.meta.url), 'utf8');
const mockPreparedBase = (): void => {
  vi.spyOn(fixture, 'headSha').mockReturnValue('prepared-base');
  vi.spyOn(fixture, 'gitIn').mockReturnValue('vitest.config.ts');
};

describe("the ladder's hidden oracles (E162, 2026-10-14)", () => {
  it.each([
    ['', { deps: { inline: ['zod'] } }],
    ['server: {},', { deps: { inline: ['zod'] } }],
    ["server: { deps: { inline: ['other'], external: ['keep'] }, sourcemap: true },", { deps: { inline: ['zod', 'other'], external: ['keep'] }, sourcemap: true }],
    ["server: { deps: { inline: true } },", { deps: { inline: true } }],
    ["server: { deps: { inline: ['zod'] } },", { deps: { inline: ['zod'] } }],
  ])('prepares pre-bun snapshots with the board’s zod loader setting, preserving their test selection: %s', (server, expected) => {
    const config = `const config = defineConfig({ test: { ${server} include: ['src/**/*.test.ts'], testTimeout: 20000 } });`;
    const prepared = repairTestRoot(config);
    const evaluated: unknown = runInNewContext(`${prepared.replace(/^import .*;\n/u, '')}\nconfig`, { defineConfig: (value: unknown) => value, briefyTestConfig: mergeConfig });
    expect(evaluated).toEqual({ test: { include: ['src/**/*.test.ts'], testTimeout: 20000, server: expected } });
    expect(repairTestRoot(prepared)).toBe(prepared);
  });

  it('prepares the historical test root for a marked jail, keeping the host root and the rest of the config', () => {
    const config = `before\n${ROOT}\nafter\n`;
    const repaired = repairTestRoot(config);
    expect(repaired).toBe(`before\nconst root = join((process.env['BRIEFY_JAILED'] ?? '') !== '' ? '/tmp' : homedir(), \`.briefy-test.\${String(process.pid)}\`);\nafter\n`);
    expect(repairTestRoot(repaired)).toBe(repaired);
    expect(repairTestRoot('const root = testRoot();')).toBe('const root = testRoot();');
    const evaluate = (env: NodeJS.ProcessEnv): unknown => runInNewContext(`${repairTestRoot(ROOT)}\nroot`, { join, homedir: () => '/empty-home', process: { env, pid: 42 } });
    expect(evaluate({ BRIEFY_JAILED: 'seatbelt' })).toBe('/tmp/.briefy-test.42');
    expect(evaluate({ BRIEFY_JAILED: 'bwrap' })).toBe('/tmp/.briefy-test.42');
    expect(evaluate({})).toBe('/empty-home/.briefy-test.42');
  });

  onHost('commits only the setup repair below the base both arms and the oracle receive', { timeout: ORACLE_MS }, async () => {
    const task = (await history.historyTasks()).get('h-7f106085');
    if (task === undefined) throw new Error('missing history fixture');
    const repo = await fixture.tempRepo();
    const prepared: string[] = [];
    try {
      await writeFile(join(repo, 'vitest.config.ts'), historicalFile(task.id, 'vitest.config.ts'));
      await writeFile(join(repo, '.gitignore'), 'node_modules/\n');
      fixture.commitAll(repo, 'Historical setup');
      await writeFile(join(repo, 'task.txt'), 'historical task\n');
      fixture.commitAll(repo, 'Historical task');
      vi.stubEnv('BRIEFY_HISTORY_REPO', repo);
      const tempRepo = fixture.tempRepo;
      vi.spyOn(fixture, 'tempRepo').mockImplementation(async () => {
        const dir = await tempRepo();
        prepared.push(dir);
        return dir;
      });
      const cwd = await history.historyRepo({ ...task, sha: fixture.headSha(repo) });
      const base = fixture.headSha(cwd);
      // The root line, the jailed run's own home on the env line, and the import that writes its placeholder sign-in
      // (`jail-ready.ts wallTestHome`).
      expect(fixture.gitIn(cwd, ['diff', '--numstat', `${base}^`, base])).toBe('3\t2\tvitest.config.ts');
      expect(existsSync(join(cwd, 'node_modules', 'vitest', 'vitest.mjs'))).toBe(true);
      expect(fixture.gitIn(cwd, ['status', '--porcelain'])).toBe('');
      const config = fixture.gitIn(cwd, ['show', `${base}:vitest.config.ts`]);
      const original = fixture.gitIn(cwd, ['show', `${base}^:vitest.config.ts`]);
      expect(config).toBe(wallTestHome(repairTestRoot(original)));
      await writeFile(join(cwd, 'task-change.txt'), 'the task work\n');
      fixture.commitAll(cwd, 'Task work\n\nR7 M11: prove the prepared base excludes compatibility work.');
      expect(fixture.gitIn(cwd, ['diff', '--name-only', base, 'HEAD'])).toBe('task-change.txt');
      expect(fixture.gitIn(cwd, ['show', 'HEAD:vitest.config.ts'])).toBe(config);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await Promise.all([...prepared, repo].map((dir) => rm(dir, { recursive: true, force: true })));
    }
  });

  // The pages need a browser, so they prove themselves at the start of every run instead (`ladder-run.ts`).
  for (const [id, task] of Object.entries(LADDER)) {
    it(`${id}: passes its reference and fails its untouched fixture`, { timeout: ORACLE_MS }, async () => {
      expect(await judge.oracleFault(id, task)).toBe('');
    });
  }
});

describe("the ladder's no-model L3 preparation proof", () => {
  const lines: string[] = [];
  let startup = { name: 'test', ok: true, evidence: ' Tests  3 passed (3)' };
  let preparedPass = false;
  let oracleRuns = 0;
  /** What each task's commit touched (`git diff-tree`), and the files of it its base holds beyond its hidden tests. */
  let touched = '';
  let held: readonly string[] = [];

  beforeEach(() => {
    vi.stubEnv('BRIEFY_JAILED', 'seatbelt');
    lines.length = 0;
    startup = { name: 'test', ok: true, evidence: ' Tests  3 passed (3)' };
    preparedPass = false;
    oracleRuns = 0;
    touched = '';
    held = [];
    mockPreparedBase();
    vi.spyOn(history, 'git').mockImplementation((args) => (args[0] === 'diff-tree' ? touched : ROOT));
    vi.spyOn(history, 'historyRepo').mockImplementation(async (task) => {
      const cwd = await fixture.tempDir();
      const files = NO_ORIGINAL_TEST.has(task.id) ? ['src/core/result.test.ts'] : task.tests;
      for (const file of [...files, ...held]) {
        await mkdir(dirname(join(cwd, file)), { recursive: true });
        await writeFile(join(cwd, file), 'the original test\n');
      }
      history.writeBenchDeclaration(cwd, {});
      return cwd;
    });
    vi.spyOn(history, 'historyOracle').mockImplementation((cwd, _branch, task, options) => {
      const check = typeof options === 'function' ? options : options?.check;
      if (check === undefined) throw new Error('the proof must run the actual oracle command');
      return check(cwd, history.historyTestCommand(task.tests));
    });
    vi.spyOn(verify, 'command').mockImplementation((_cwd, _name, jailed) => {
      expect(jailed.file).toBe('/usr/bin/env');
      expect(jailed.args[0]).toBe('BRIEFY_JAILED=seatbelt');
      const line = jailed.args.at(-1) ?? '';
      lines.push(line);
      if (!line.startsWith('env ')) return Promise.resolve(startup);
      oracleRuns += 1;
      const ok = preparedPass && oracleRuns % 2 === 0;
      return Promise.resolve({ name: 'test', ok, evidence: ok ? ' Tests  1 passed (1)' : ' Tests  1 failed (1)' });
    });
    vi.spyOn(judge, 'oracleFault').mockRejectedValue(new Error('an L3-only proof must not launch other levels'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const rejectsAll = async (message: string): Promise<void> => {
    const faults = await selfCheck({ levels: ['L3'] });
    expect(faults).toHaveLength(8);
    expect(faults.every((f) => f.includes(message))).toBe(true);
  };

  it('starts all eight original fixtures and compares the exact hidden tests on identical empty homes', async () => {
    const reports: string[] = [];
    expect(await selfCheck({ levels: ['L3'], report: (line) => { reports.push(line); } })).toEqual([]);
    const tasks = await history.historyTasks();
    const hard = (await ladderCases([])).filter((c) => levelOf(c.id) === 'L3');
    expect(hard).toHaveLength(8);
    expect(lines).toHaveLength(24);
    for (const c of hard) {
      const task = tasks.get(c.id);
      if (task === undefined) throw new Error(`missing ${c.id}`);
      expect(history.historyRepo).toHaveBeenCalledWith(task);
      expect(history.historyOracle).toHaveBeenCalledWith(expect.any(String), 'main', task, expect.any(Function));
      expect(reports).toContain(`${c.id}: base oracle before=false after=false`);
      expect(reports.some((r) => r.startsWith(`${c.id}: base=prepared-base preparation=vitest.config.ts command=`) && r.endsWith('runner=3 passed, 0 failed'))).toBe(true);
    }
    for (let at = 0; at < lines.length; at += 3) {
      expect(lines[at + 1]).toBe(lines[at + 2]);
      expect(lines[at + 1]).toContain('HOME=');
    }
    expect(lines.filter((l) => l === history.historyTestCommand(['src/core/result.test.ts']))).toHaveLength(2);
    expect(judge.oracleFault).not.toHaveBeenCalled();
  });

  it.each([' FAIL src/core/result.test.ts\nEPERM creating test root', ' Tests  3 skipped (3)', ' Tests  0 passed (0)'])('rejects startup without a positive runner count: %s', async (evidence) => {
    startup = { name: 'test', ok: false, evidence };
    await rejectsAll('jailed tests did not start with a recognized runner count');
    expect(history.historyOracle).not.toHaveBeenCalled();
  });

  it('rejects a repair that changes the base oracle verdict', async () => {
    preparedPass = true;
    await rejectsAll('fixture preparation changed the base oracle verdict');
  });

  // 2026-11-16: h-d5b431b4 changed `src/cli.ts`, and its base's `src/cli.test.ts` was red in the jail before any change.
  it('runs each base’s declared test check jailed on the tests its commit reaches, and faults a red one by its file', async () => {
    touched = 'src/cli.ts\nsrc/revive.ts';
    held = ['src/cli.ts', 'src/cli.test.ts'];
    // The start proof takes a red run with a count; the base's own check may not be red.
    startup = { name: 'test', ok: false, evidence: ' FAIL  src/cli.test.ts > stops doctor promising a daemon that starts itself\n Tests  1 failed | 13 passed | 5 skipped (19)' };
    await rejectsAll("the prepared base's declared test check is red before any change, in src/cli.test.ts");
    expect(lines.filter((l) => l === "bun --bun node_modules/vitest/vitest.mjs run --configLoader runner 'src/cli.test.ts'")).toHaveLength(8);
    expect(history.historyOracle).not.toHaveBeenCalled();
  });

  it('rejects matching false verdicts when the oracle never ran', async () => {
    vi.mocked(history.historyOracle).mockResolvedValue(false);
    await rejectsAll('the base oracle comparison could not run');
  });

  it('takes a hidden test that cannot load the file its own task adds as the red before, and any other missing file as no run', async () => {
    // 2026-11-07: both tasks' suites import a file their commit adds, so on the base they load no test at all.
    const imports: Readonly<Record<string, string>> = { 'src/revive.test.ts': './revive.js', 'src/harness/head-guard.test.ts': './head-guard.js' };
    let added = ['src/revive.ts', 'src/harness/head-guard.ts'];
    vi.mocked(history.git).mockImplementation((args) => (args[0] === 'diff-tree' ? added.join('\n') : ROOT));
    vi.mocked(verify.command).mockImplementation((_cwd, _name, jailed) => {
      const line = jailed.args.at(-1) ?? '';
      const oracle = line.startsWith('env ');
      const test = Object.keys(imports).find((f) => oracle && line.includes(f));
      const unloaded = ` FAIL  ${test ?? ''}\nError: Cannot find module '${imports[test ?? ''] ?? ''}' imported from /tmp/oracle-x/${test ?? ''}\n      Tests  no tests\n`;
      return Promise.resolve({ name: 'test', ok: !oracle, evidence: test === undefined ? (oracle ? ' Tests  1 failed (1)' : ' Tests  3 passed (3)') : unloaded });
    });
    expect(await selfCheck({ levels: ['L3'] })).toEqual([]);
    added = ['src/core/other.ts'];
    const faults = await selfCheck({ levels: ['L3'] });
    expect(faults.map((f) => f.split(':')[0])).toEqual(['h-d5b431b4', 'h-375b6056']);
    expect(faults.every((f) => f.includes('the base oracle comparison could not run'))).toBe(true);
  });

  it.each([
    { step: 1, version: 'original', diagnostic: "TypeError: undefined is not an object (evaluating 'z.object')" },
    { step: 2, version: 'prepared', diagnostic: "Error: Cannot find package 'zod'" },
  ])('returns owner-board guidance without a reporter when the $version oracle cannot load', async ({ step, version, diagnostic }) => {
    let calls = 0;
    vi.mocked(verify.command).mockImplementation(() => {
      const at = calls++ % 3; // Startup, original oracle, prepared oracle for each L3 fixture.
      return Promise.resolve({
        name: 'test',
        ok: at === 0,
        evidence: at === step ? diagnostic : at === 0 ? ' Tests  1 passed (1)' : ' Tests  1 failed (1)',
      });
    });

    const faults = await selfCheck({ levels: ['L3'] });

    expect(faults).toHaveLength(8);
    for (const fault of faults) {
      expect(fault).toContain(`${version}:\n${diagnostic}`);
      expect(fault).toContain('the owner board inlines zod in test.server.deps.inline; historical E162 snapshots need the same loader setting before their oracle can run.');
    }
  });
});

describe("E162's zod loading in the historical package layout", () => {
  const TEST = 'src/zod-load.test.ts';
  const TASK = 'h-56675221';
  const ZOD_LOAD_LINE = "TypeError: undefined is not an object (evaluating 'z.object')";
  // Recorded from the real layout capture, not an executor-generated error or a sandbox refusal.
  const LOAD_OUTPUT = ` FAIL  src/zod-load.test.ts [ src/zod-load.test.ts ]\n${ZOD_LOAD_LINE}\n ❯ src/core/types.ts:2:23\n Test Files  1 failed (1)\n      Tests  no tests\n`;
  const settings = z.object({ test: z.object({ server: z.object({ deps: z.object({ inline: z.array(z.string()) }) }).optional() }) });
  type Capture = { readonly original: verify.Check; readonly prepared: verify.Check; readonly owner: verify.Check; readonly explanation: string };

  /** The snapshot, schema, runtime and package links stay fixed; only the loader setting changes.
   *  The owner board already inlines zod; the historical E162 config has no server.deps.inline. */
  const captureZodLoad = async (): Promise<Capture> => {
    const root = await mkdtemp(join(history.SOURCE, '.e162-zod-'));
    const fixtureRoot = join(root, 'e162', 'tmp', 'briefy-fixture');
    const task = join(root, 'e162', 'home', 'worktrees', 'briefy-fixture-hash', 'feat', 'task');
    const probe = join(root, 'e162', 'tmp', 'briefy-probe', 'app');
    try {
      for (const dir of [fixtureRoot, task, probe]) {
        await mkdir(join(dir, 'src', 'core'), { recursive: true });
        for (const file of ['package.json', 'vitest.config.ts', 'src/test-home.ts']) {
          await writeFile(join(dir, file), historicalFile(TASK, file));
        }
        // A schema created during import fails before any test can register if the namespace is lost.
        await writeFile(join(dir, 'src', 'core', 'types.ts'), "import { z } from 'zod';\nexport const record = z.object({ value: z.string() });\n");
        await writeFile(join(dir, TEST), "import { expect, it } from 'vitest';\nimport { record } from './core/types.js';\nit('loads and validates a schema', () => { expect(record.safeParse({ value: 42 }).success).toBe(false); });\n");
      }
      await history.install(fixtureRoot);
      if (!await deps.linkInto(fixtureRoot, task, 'node_modules')) throw new Error('could not prepare E162 task links');
      await withInstall(task, probe);
      // Keep the historical global setup, with its original test home inside this fixture.
      const config = (await readFile(join(probe, 'vitest.config.ts'), 'utf8'))
        .replace('join(homedir(), `.briefy-test.${String(process.pid)}`)', JSON.stringify(join(root, 'test-home')));
      const run = async (text: string): Promise<verify.Check> => {
        await writeFile(join(probe, 'vitest.config.ts'), text);
        const mark = process.env[JAILED] ?? '';
        const line = history.historyTestCommand([TEST]);
        return verify.command(probe, 'test', {
          file: '/usr/bin/env',
          args: [`${JAILED}=${mark}`, '/bin/sh', '-c', line],
        }, { whole: true });
      };
      const original = await run(config);
      const prepared = await run(repairTestRoot(config));
      const owner = await run(config.replace('test: {', `test: { server: ${JSON.stringify(ownerConfig.test?.server)},`));
      return {
        original, prepared, owner,
        explanation: `The owner board inlines zod; the historical E162 snapshot does not. With identical package links and ${quoted(TEST)}, original=${loadedRunOf(withoutAnsi(original.evidence)) === null ? 'did not load' : 'loaded'}, prepared=${prepared.ok ? 'passed' : 'failed'}, owner=${owner.ok ? 'passed' : 'failed'}.`,
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };

  /** Evaluate the config with its root supplied, without executing setup or reading a home. */
  const inlineOf = (text: string): readonly string[] => {
    const value: unknown = runInNewContext(`const config = ${text.slice(text.indexOf('export default ') + 'export default '.length)}\nconfig`, {
      defineConfig: (config: unknown) => config,
      briefyTestConfig: mergeConfig,
      root: '/fixture-root',
      join,
    });
    return settings.parse(value).test.server?.deps.inline ?? [];
  };

  onHost('WHEN tests use E162’s historical config and package links, THE SYSTEM SHALL capture the zod load error and load with the owner board’s setting', async () => {
    const captured = await captureZodLoad();
    expect(captured.original.ok).toBe(false);
    expect(captured.original.evidence).toContain(ZOD_LOAD_LINE);
    expect(loadedRunOf(withoutAnsi(captured.original.evidence))).toBeNull();
    for (const checked of [captured.prepared, captured.owner]) {
      expect(checked.ok, checked.evidence).toBe(true);
      expect(loadedRunOf(withoutAnsi(checked.evidence))?.passed).toBeGreaterThan(0);
      expect(checked.evidence).not.toContain(ZOD_LOAD_LINE);
    }
    process.stdout.write(`${JSON.stringify(captured, null, 2)}\n`);
  });

  it('WHEN the E162 snapshot cannot load zod, THE SYSTEM SHALL retain the failing load line and explain the owner board’s different loader setting', async () => {
    const target = (await history.historyTasks()).get(TASK);
    if (target === undefined) throw new Error(`missing historical fixture ${TASK}`);
    const reports: string[] = [];
    const runs: { readonly inline: readonly string[]; readonly command: string }[] = [];
    const directories: string[] = [];
    const original = historicalFile(TASK, 'vitest.config.ts');
    try {
      vi.stubEnv('BRIEFY_HISTORY_REPO', undefined);
      vi.spyOn(history, 'historyTasks').mockResolvedValue(new Map([[target.id, target]]));
      mockPreparedBase();
      // The original-oracle read and prepared snapshot use the same unchanged carried config.
      vi.spyOn(history, 'git').mockReturnValue(original);
      vi.spyOn(history, 'historyRepo').mockImplementation(async (task) => {
        const dir = await fixture.tempDir();
        directories.push(dir);
        await writeFile(join(dir, 'vitest.config.ts'), repairTestRoot(original));
        for (const file of task.tests) {
          await mkdir(dirname(join(dir, file)), { recursive: true });
          await writeFile(join(dir, file), '// Existing test selected by the executor stand-in.\n');
        }
        history.writeBenchDeclaration(dir, {});
        return dir;
      });
      vi.spyOn(history, 'historyOracle').mockImplementation(async (cwd, _branch, task, options) => {
        const check = typeof options === 'function' ? options : options?.check;
        if (check === undefined) throw new Error('the comparison must run its file-scoped check');
        const at = await fixture.tempDir();
        directories.push(at);
        await writeFile(join(at, 'vitest.config.ts'), readFileSync(join(cwd, 'vitest.config.ts'), 'utf8'));
        return check(at, history.historyTestCommand(task.tests));
      });
      vi.spyOn(verify, 'command').mockImplementation((cwd, _name, program) => {
        const line = program.args.at(-1) ?? '';
        const inline = inlineOf(readFileSync(join(cwd, 'vitest.config.ts'), 'utf8'));
        if (target.tests.some((file) => line.includes(file))) runs.push({ inline, command: line });
        // Both oracle verdicts are false: only the prepared run reaches an assertion.
        const evidence = inline.includes('zod') ? ' Tests  1 failed (1)' : LOAD_OUTPUT;
        return Promise.resolve({ name: 'test', ok: false, evidence });
      });

      const faults = await selfCheck({ levels: ['L3'], report: (line) => { reports.push(line); } });
      const evidence = [...reports, ...faults].filter((line) => line.includes(TASK)).join('\n');

      // What the task's commit touched, for the base's own declared test check, then the original config.
      expect(vi.mocked(history.git).mock.calls).toEqual([[['diff-tree', '--no-commit-id', '--name-only', '-r', target.sha]], [['show', `${target.sha}^:vitest.config.ts`]]]);
      expect(runs.map((run) => run.inline)).toEqual([['zod'], [], ['zod']]);
      expect(runs.every((run) => !run.command.includes('vitest.bun.config'))).toBe(true);
      expect(settings.parse(ownerConfig).test.server?.deps.inline).toContain('zod');
      expect(evidence).toContain('the base oracle comparison could not run');
      expect.soft(evidence, 'failing load line: preserve the executor’s diagnostic even when before=false and after=false').toContain(ZOD_LOAD_LINE);
      expect.soft(evidence, 'layout explanation: connect the owner board’s zod inlining to its successful load').toMatch(/(?:owner|board)[^\n]*inline[^\n]*zod/iu);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await Promise.all(directories.map((dir) => rm(dir, { recursive: true, force: true })));
    }
  });
});

describe("the ladder's returned L3 fault", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('ladder-run.ts:127: WHEN L3 selfCheck has no report callback, THE SYSTEM SHALL return the owner-board loader explanation with the zod diagnostic', async () => {
    const task: history.HistoryTask = {
      id: 'h-56675221',
      input: 'Historical oracle fixture',
      sha: '5667522137a873bbf7d0266f3c736cfa328f321c',
      tests: ['src/zod-load.test.ts'],
    };
    const loadError = "TypeError: undefined is not an object (evaluating 'z.object')";
    // Startup succeeds; the original oracle cannot load, while the prepared oracle reaches a failing test.
    const checks: verify.Check[] = [
      { name: 'test', ok: true, evidence: ' Tests  3 passed (3)' },
      { name: 'test', ok: false, evidence: ` FAIL src/zod-load.test.ts\n${loadError}\n Tests  no tests\n` },
      { name: 'test', ok: false, evidence: ' Tests  1 failed (1)' },
    ];
    const nextCheck = (): Promise<verify.Check> => {
      const check = checks.shift();
      if (check === undefined) throw new Error('unexpected extra oracle execution');
      return Promise.resolve(check);
    };
    vi.spyOn(history, 'historyTasks').mockResolvedValue(new Map([[task.id, task]]));
    vi.spyOn(history, 'historyRepo').mockImplementation(async () => {
      const dir = await fixture.tempDir();
      history.writeBenchDeclaration(dir, {});
      return dir;
    });
    vi.spyOn(history, 'git').mockReturnValue('export default {};\n');
    mockPreparedBase();
    vi.spyOn(history, 'historyOracle').mockImplementation((cwd, _branch, target, options) => {
      const run = typeof options === 'function' ? options : options?.check;
      if (run === undefined) throw new Error('the oracle must use the supplied executor');
      return run(cwd, history.historyTestCommand(target.tests));
    });
    // Stand-ins cover both host and jailed callers without changing the inherited jail mark.
    vi.spyOn(jail, 'detectJailBackend').mockReturnValue({ ok: true, value: 'seatbelt' });
    vi.spyOn(mergeAfter, 'runnerIn').mockReturnValue({ ok: true, value: nextCheck });
    vi.spyOn(verify, 'command').mockImplementation(nextCheck);

    const faults = await selfCheck({ levels: ['L3'] });
    const returned = faults.find((fault) => fault.startsWith(`${task.id}:`));

    expect(returned).toContain('the base oracle comparison could not run');
    expect(returned).toContain(loadError);
    expect(returned, 'line 127: the returned fault must explain why the owner board loads zod').toContain('the owner board inlines zod in test.server.deps.inline');
    expect(returned, 'line 127: the returned fault must explain what the historical snapshot needs').toContain('historical E162 snapshots need the same loader setting');
  });
});

describe('E162 history repositories', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const snapshot = async (text: string | Buffer): Promise<string> => {
    const repo = await fixture.tempRepo();
    writeFileSync(join(repo, 'oracle.test.ts'), text);
    fixture.commitAll(repo, 'Historical oracle');
    return repo;
  };

  it.each(['npm', 'pnpm', 'yarn'])('mines an outside fixture with its own %s install and package test command, retaining only measured oracles', async (manager) => {
    const dir = await fixture.tempDir();
    const set = join(dir, 'outside.jsonl');
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const excluded = 'fedcba9876543210fedcba9876543210fedcba98';
    const source = { repo: dir, repository: 'https://example.test/outside' };
    const test = 'src/value.test.ts';
    const message = 'Return the corrected value';
    const oracle = "import { expect, it } from 'vitest';\nimport { value } from './value';\nit('corrects the value', () => expect(value).toBe(2));\n";
    vi.spyOn(history, 'git').mockImplementation((args) => {
      if (args[0] === 'log') return [excluded, sha].map((commit) => `@${commit}\n15\t1\tsrc/value.ts\n4\t0\t${test}\n`).join('');
      if (args.includes('--format=%B')) return args.includes(excluded) ? `${message}\n\n${['Co', 'authored', 'by:'].join('-')} Someone` : message;
      if (args[0] === 'show') return oracle;
      throw new Error(`unexpected git read: ${args.join(' ')}`);
    });
    vi.spyOn(history, 'extract').mockImplementation((ref, at, repo) => {
      expect(repo).toBe(dir);
      writeFileSync(join(at, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run --reporter=verbose' } }));
      if (manager !== 'npm') writeFileSync(join(at, manager === 'pnpm' ? 'pnpm-lock.yaml' : 'yarn.lock'), '');
      mkdirSync(join(at, 'src'));
      writeFileSync(join(at, 'src/package.json'), JSON.stringify({ scripts: { test: 'vitest run --root package-only' } }));
      writeFileSync(join(at, 'src/value.ts'), ref.endsWith('^') ? 'export const value = 1;\n' : 'export const value = 2;\n');
      writeFileSync(join(at, 'src/smoke.test.ts'), "import { expect, it } from 'vitest';\nimport { value } from './value';\nit('exports a number', () => expect(typeof value).toBe('number'));\n");
    });
    vi.spyOn(history, 'testsPass').mockImplementation((at, _sha, tests, options) => {
      if (typeof options !== 'object' || options.check === undefined) throw new Error('the miner must measure the oracle');
      expect(options.source).toEqual(source);
      writeFileSync(join(at, test), oracle);
      return options.check(at, historySetup.outsideTestCommand(at, tests));
    });
    const commands: string[] = [];
    vi.spyOn(historySetup, 'runHistoryCommand').mockImplementation((at, command) => {
      commands.push(command);
      if (command.includes(' install ')) {
        if (manager !== 'npm') expect(command).toBe(`corepack enable --install-directory '${join(at, 'node_modules', '.bin')}' ${manager} && corepack ${manager} install --frozen-lockfile`);
        return Promise.resolve({ command, ok: true, evidence: 'installed fixture dependencies' });
      }
      const ok = readFileSync(join(at, 'src/value.ts'), 'utf8').includes('= 2');
      return Promise.resolve({ command, ok, evidence: ok ? ' Tests  1 passed (1)' : ' Tests  1 failed (1)' });
    });
    const report: string[] = [];
    const tasks = await mineRepository(source, { max: 1, jobs: 1, set, report: (line) => { report.push(line); } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ input: message, sha, repository: source.repository, tests: [test], validation: { before: { ok: false }, at: [{ ok: true }, { ok: true }] } });
    expect(commands.slice(2)).toEqual([
      `${manager === 'npm' ? 'npm run test --' : `corepack ${manager} run test`} --run --config '.e162-vitest.config.mjs' 'src/value.test.ts'`,
      `${manager === 'npm' ? 'npm run test --' : `corepack ${manager} run test`} --run --config '.e162-vitest.config.mjs' 'src/value.test.ts'`,
      `${manager === 'npm' ? 'npm run test --' : `corepack ${manager} run test`} --run --config '.e162-vitest.config.mjs' 'src/value.test.ts'`,
    ]);
    expect(commands).toHaveLength(5);
    if (manager === 'npm') expect(commands.slice(0, 2)).toEqual(['npm install --no-audit --no-fund', 'npm install --no-audit --no-fund']);
    expect(await history.historyTasks(set)).toEqual(new Map([[tasks[0]?.id, tasks[0]]]));
    expect(report.join('\n')).toContain('kept before=false at=true,true');
    expect(report.join('\n')).toContain(`${excluded} dropped: R18 content restriction in original outside record`);
    expect(history.extract).toHaveBeenCalledTimes(2);
    const parent = await fixture.tempDir();
    history.extract(`${sha}^`, parent, dir);
    history.writeOutsideDeclaration(parent, {});
    const declarationText = readFileSync(join(parent, '.briefy.json'), 'utf8');
    const declaration: unknown = JSON.parse(declarationText);
    expect(declaration).toEqual({ checks: [{ name: 'test', run: `${manager === 'npm' ? 'npm run test --' : `corepack ${manager} run test`} --run --config '.e162-vitest.config.mjs' 'src/smoke.test.ts'` }] });
    for (const file of ['.briefy.json', ...RULES_FILES]) expect(readFileSync(join(parent, file), 'utf8')).not.toContain(test);
    expect(existsSync(join(parent, test))).toBe(false);
    const checks = z.object({ checks: z.array(z.object({ name: z.string(), run: z.string() })) }).parse(declaration).checks;
    expect(history.benchDeclarationAt(parent)).toBe(hashOf(JSON.stringify({ checks })).slice(0, 12));
    vi.mocked(historySetup.runHistoryCommand).mockImplementation((_at, command) => Promise.resolve({ command, ok: false, evidence: 'Cannot load fixture configuration' }));
    const dropped = await mineRepository(source, { max: 1, jobs: 1, set, report: (line) => { report.push(line); } });
    expect(dropped).toEqual([]);
    expect(report.join('\n')).toContain('outside install failed:');
    expect(report.at(-1)).toBe('No validated tasks; see drop reasons above.');
    await expect(mine(['--outside', '--max', '0'])).rejects.toThrow('max and jobs must be positive integers');
  });

  it('records the outside fixture declaration and the default loop on the actual runner sample', async () => {
    const dir = await fixture.tempDir();
    const task: history.HistoryTask = { id: 'o-sample', input: 'Fix the value', sha: '0123456789abcdef0123456789abcdef01234567', repository: 'https://example.test/outside', tests: ['src/secret.test.ts'] };
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/value.ts'), 'export const value = 1;\n');
    writeFileSync(join(dir, 'src/visible.test.ts'), "import { expect, it } from 'vitest'; import { value } from './value'; it('visible', () => expect(value).toBe(1));\n");
    history.writeOutsideDeclaration(dir, {});
    for (const [key, value] of Object.entries({ BENCH_BANK: 'outside', BENCH_K: '1', BENCH_TOOL: 'cli' })) vi.stubEnv(key, value);
    vi.spyOn(history, 'historyTasks').mockResolvedValue(new Map([[task.id, task]]));
    vi.spyOn(history, 'historyRepo').mockResolvedValue(dir);
    vi.spyOn(history, 'historyOracle').mockResolvedValue(true);
    vi.spyOn(arms, 'armOf').mockResolvedValue({ run: () => Promise.resolve({ branch: 'main', seconds: 1, result: null, done: true, tokens: 10, usd: 0, touches: 0, models: [], error: '' }) });
    const samples: unknown[] = [];
    vi.spyOn(evalRunner, 'runEval').mockImplementation(async (spec) => {
      const groups = await spec.run([{ id: task.id, input: task.input }], { cwd: dir, only: undefined });
      samples.push(...groups.flatMap((group) => group.samples));
    });
    await import('./run.js');
    expect(samples).toHaveLength(1);
    const sample = z.object({ metrics: z.object({ declaration: z.string(), loop: z.string() }) }).parse(samples[0]);
    expect(sample.metrics).toEqual({ declaration: history.benchDeclarationAt(dir), loop: 'default' });
  });

  it('keeps concurrent outside candidates in history order at the task cap', async () => {
    const dir = await fixture.tempDir();
    const first = '1111111111111111111111111111111111111111';
    const second = '2222222222222222222222222222222222222222';
    const refs = new Map<string, string>();
    let releaseFirst: () => void = () => { throw new Error('missing barrier'); };
    const secondFinished = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let secondRuns = 0;
    vi.spyOn(history, 'git').mockImplementation((args) => args[0] === 'log'
      ? [first, second].map((sha) => `@${sha}\n15\t0\tsrc/value.ts\n4\t0\tsrc/value.test.ts\n`).join('')
      : 'Correct the value');
    vi.spyOn(history, 'extract').mockImplementation((ref, at) => { refs.set(at, ref); });
    vi.spyOn(history, 'install').mockResolvedValue();
    vi.spyOn(history, 'testsPass').mockImplementation(async (at, _sha, _tests, options) => {
      if (typeof options !== 'object' || options.check === undefined) throw new Error('missing oracle executor');
      return options.check(at, 'fixture test command');
    });
    vi.spyOn(historySetup, 'runHistoryCommand').mockImplementation(async (at, command) => {
      const ref = refs.get(at);
      if (ref === undefined) throw new Error('missing snapshot ref');
      if (ref === `${first}^`) await secondFinished;
      if (ref.startsWith(second) && ++secondRuns === 3) releaseFirst();
      const ok = !ref.endsWith('^');
      return { command, ok, evidence: ok ? ' Tests  1 passed (1)' : ' Tests  1 failed (1)' };
    });
    const set = join(dir, 'outside.jsonl');
    const tasks = await mineRepository({ repo: dir, repository: 'https://example.test/outside' }, { max: 2, jobs: 2, set, report: () => undefined });
    expect(tasks.map((task) => task.sha)).toEqual([first, second]);
    expect([...(await history.historyTasks(set)).values()].map((task) => task.sha)).toEqual([first, second]);
  });

  onHost('mines a cloned TypeScript fixture through its own installed Vitest script and replays its hidden oracle', async () => {
    const repo = await fixture.tempRepo();
    await fixture.commitFiles(repo, {
      '.gitignore': 'node_modules/\n',
      'package.json': JSON.stringify({ type: 'module', scripts: { test: 'vitest run --reporter=verbose' }, devDependencies: { vitest: '3.2.4' } }),
      'src/value.ts': 'export function value() {\n  return 1;\n}\n',
      'src/smoke.test.ts': "import { expect, it } from 'vitest';\nimport { value } from './value';\nit('exports a number', () => expect(typeof value()).toBe('number'));\n",
    }, 'Before the correction');
    await fixture.commitFiles(repo, {
      'src/value.ts': `export function value() {\n${Array.from({ length: 15 }, (_, i) => `  // correction step ${String(i)}`).join('\n')}\n  return 2;\n}\n`,
      'src/value.test.ts': "import { expect, it } from 'vitest';\nimport { value } from './value';\nit('returns the corrected value', () => expect(value()).toBe(2));\n",
    }, 'Return the corrected value');
    const repository = pathToFileURL(repo).href;
    const clone = await history.cloneHistory(repository);
    const set = join(await fixture.tempDir(), 'outside.jsonl');
    const tasks = await mineRepository({ repo: clone, repository }, { max: 1, jobs: 1, set });
    expect(tasks).toHaveLength(1);
    const task = tasks[0];
    if (task === undefined) throw new Error('outside fixture was dropped');
    expect(task.sha).toBe(fixture.headSha(repo));
    expect(task.validation?.before.evidence).toContain('1 failed');
    const prepared = await history.historyRepo(task);
    expect(readFileSync(join(prepared, 'src/value.ts'), 'utf8')).toContain('return 1');
    expect(existsSync(join(prepared, 'src/value.test.ts'))).toBe(false);
    const declaration = z.object({ checks: z.array(z.object({ run: z.string() })) }).strict().parse(JSON.parse(readFileSync(join(prepared, '.briefy.json'), 'utf8')));
    for (const file of ['.briefy.json', ...RULES_FILES]) expect(readFileSync(join(prepared, file), 'utf8')).not.toContain('src/value.test.ts');
    const smoke = declaration.checks[0];
    if (smoke === undefined) throw new Error('missing visible smoke check');
    const startup = await historySetup.runHistoryCommand(prepared, smoke.run);
    expect(startup.ok, startup.evidence).toBe(true);
    expect(loadedRunOf(startup.evidence)?.passed).toBeGreaterThan(0);
    expect(await history.historyOracle(prepared, 'main', task)).toBe(false);
    writeFileSync(join(prepared, 'src/value.ts'), 'export function value() { return 2; }\n');
    fixture.commitAll(prepared, 'Correct the value');
    expect(await history.historyOracle(prepared, 'main', task)).toBe(true);
  });

  it.each([undefined, ''])('uses the current repo when BRIEFY_HISTORY_REPO is %s', (setting) => {
    vi.stubEnv('BRIEFY_HISTORY_REPO', setting);
    expect(history.git(['show', 'HEAD:package.json'])).toBe(fixture.gitIn(history.SOURCE, ['show', 'HEAD:package.json']) + '\n');
  });

  it('extracts from the current repo with no history override', async () => {
    vi.stubEnv('BRIEFY_HISTORY_REPO', undefined);
    const dir = await fixture.tempDir();
    history.extract('HEAD:src/evals/e162/history-fixtures', dir);
    const file = 'h-56675221-package.json.txt';
    expect(readFileSync(join(dir, file), 'utf8')).toBe(readFileSync(join(history.SOURCE, 'src/evals/e162/history-fixtures', file), 'utf8'));
  });

  it('resolves the configured repo at each read and preserves an explicit checkout', async () => {
    const first = await snapshot('first historical oracle\n');
    const second = await snapshot('second historical oracle\n');
    vi.stubEnv('BRIEFY_HISTORY_REPO', first);
    expect(history.git(['show', 'HEAD:oracle.test.ts'])).toBe('first historical oracle\n');
    vi.stubEnv('BRIEFY_HISTORY_REPO', second);
    expect(history.git(['show', 'HEAD:oracle.test.ts'])).toBe('second historical oracle\n');
    vi.stubEnv('BRIEFY_HISTORY_REPO', join(second, 'missing'));
    expect(history.git(['show', 'HEAD:oracle.test.ts'], first)).toBe('first historical oracle\n');
    expect(await history.atBranch(first, 'main', (at) => Promise.resolve(readFileSync(join(at, 'oracle.test.ts'), 'utf8') === 'first historical oracle\n'))).toBe(true);
  });

  it('extracts the selected commit above 64 MB with binary bytes and removes session rules, including quoted paths', async () => {
    const repo = await snapshot('old oracle\n');
    const parent = await fixture.tempDir();
    const dir = join(parent, "snapshot's files");
    mkdirSync(dir);
    const binary = Buffer.alloc(64_000_001, 128);
    binary.set([0, 128, 255, 10]);
    writeFileSync(join(repo, 'binary'), binary);
    for (const rule of RULES_FILES) writeFileSync(join(repo, rule), 'session rules\n');
    fixture.commitAll(repo, 'Historical files');
    vi.stubEnv('BRIEFY_HISTORY_REPO', repo);
    const sha = fixture.headSha(repo);
    writeFileSync(join(repo, 'oracle.test.ts'), 'new oracle\n');
    fixture.commitAll(repo, 'Later task');
    history.extract(sha, dir);
    expect(readFileSync(join(dir, 'oracle.test.ts'), 'utf8')).toBe('old oracle\n');
    expect(readFileSync(join(dir, 'binary')).equals(binary)).toBe(true);
    expect(RULES_FILES.filter((rule) => existsSync(join(dir, rule)))).toEqual([]);
  });

  it('writes oracle files from the selected commit before running the file-scoped check', async () => {
    const bytes = Buffer.concat([Buffer.from('historical assertions\n'), Buffer.from([128, 255, 0])]);
    const repo = await snapshot(bytes);
    const sha = fixture.headSha(repo);
    writeFileSync(join(repo, 'oracle.test.ts'), 'later assertions\n');
    fixture.commitAll(repo, 'Later oracle');
    const dir = await fixture.tempDir();
    vi.stubEnv('BRIEFY_HISTORY_REPO', repo);
    const check = vi.fn((at: string, line: string) => {
      expect(readFileSync(join(at, 'oracle.test.ts'))).toEqual(bytes);
      expect(line).toBe("bun --bun node_modules/vitest/vitest.mjs run 'oracle.test.ts'");
      return Promise.resolve(false);
    });
    expect(await history.testsPass(dir, sha, ['oracle.test.ts'], check)).toBe(false);
    expect(check).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'configured', 'missing-directory', 'not-a-repo'])('refuses unavailable history with one actionable line (%s)', async (setting) => {
    const dir = await fixture.tempDir();
    const repo = setting === 'configured' ? await fixture.tempRepo() : join(dir, 'missing');
    vi.stubEnv('BRIEFY_HISTORY_REPO', setting === undefined ? undefined : setting === 'not-a-repo' ? dir : repo);
    const stderr = vi.spyOn(process.stderr, 'write');
    for (const action of [
      () => history.git(['show', '0000000000000000000000000000000000000000:oracle.test.ts']),
      () => { history.extract('0000000000000000000000000000000000000000', dir); },
    ]) {
      expect(action).toThrow(/^E162 cannot read history \([^\n]+\); set BRIEFY_HISTORY_REPO to a clone of the full-history repository\.$/u);
    }
    expect(stderr).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
    const cases = join(dir, history.HISTORY_SET);
    mkdirSync(dirname(cases), { recursive: true });
    writeFileSync(cases, `${JSON.stringify({ id: 'missing-history', input: 'Missing history', sha: '0000000000000000000000000000000000000000', tests: ['oracle.test.ts'] })}\n`);
    const cli = spawnSync(process.execPath, [join(history.SOURCE, 'src/evals/e162/run.ts'), '--limit', '1'], {
      cwd: dir,
      env: { ...process.env, BENCH_BANK: 'history', BENCH_K: '1' },
      encoding: 'utf8',
    });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toMatch(/^E162 cannot read history \([^\n]+\); set BRIEFY_HISTORY_REPO to a clone of the full-history repository\.\n$/u);
  });

  it('keeps the install in SOURCE, copies without reflinks, and surfaces copy failures', async () => {
    vi.stubEnv('BRIEFY_HISTORY_REPO', '/unavailable-history');
    const dir = await fixture.tempDir();
    const clone = vi.spyOn(deps, 'cloned').mockResolvedValue(true);
    await history.install(dir);
    expect(clone).toHaveBeenCalledExactlyOnceWith(join(history.SOURCE, 'node_modules'), join(dir, 'node_modules'));
    clone.mockResolvedValue(false);
    const repo = await fixture.tempDir();
    const packages = join(repo, 'node_modules');
    await mkdir(join(packages, 'package'), { recursive: true });
    await writeFile(join(packages, 'package', 'index.js'), 'original package\n');
    await disk.symlink('package', join(packages, 'linked-package'));
    const linked = await fixture.tempDir();
    await disk.symlink(packages, join(linked, 'node_modules'));
    await withInstall(linked, dir);
    expect((await disk.lstat(join(dir, 'node_modules'))).isDirectory()).toBe(true);
    expect(await disk.readlink(join(dir, 'node_modules', 'linked-package'))).toBe('package');
    const copied = join(dir, 'node_modules', 'package', 'index.js');
    expect(await readFile(copied, 'utf8')).toBe('original package\n');
    await writeFile(copied, 'changed package\n');
    expect(await readFile(join(packages, 'package', 'index.js'), 'utf8')).toBe('original package\n');
    const refused = await fixture.tempDir();
    vi.spyOn(disk, 'cp').mockImplementationOnce(async () => {
      await mkdir(join(refused, 'node_modules'));
      await writeFile(join(refused, 'node_modules', 'partial'), 'incomplete install\n');
      throw new Error('fixture copy refused');
    });
    await expect(history.install(refused)).rejects.toThrow('fixture copy refused');
    expect(existsSync(join(refused, 'node_modules'))).toBe(false);
    clone.mockResolvedValue(true);
    vi.spyOn(disk, 'access').mockRejectedValueOnce(new Error('source install missing'));
    await expect(history.install(await fixture.tempDir())).rejects.toThrow('source install missing');
  });
});
