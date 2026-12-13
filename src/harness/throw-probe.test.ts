// The isolated throw-probe (the owner's quality rule, 2026-10-16): which files take a throw (where in them is
// `throw-plant.test.ts`'s), what a run's output says was hit, what the evidence makes of the failing tests — and the
// probe itself, on a repo of its own.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCLI } from 'vitest/node';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import { openStore } from '../memory/store.js';
import { fakeDone } from './completion-fixture.js';
import { commitAll, gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { real } from '../workers/jail.js';
import { onHost } from '../workers/jail-fixture.js';
import { git } from './results.js';
import * as results from './results.js';
import * as throwaway from './throwaway.js';
import * as checks from './checks.js';
import { evidenceLine, hitsIn, probedIn, probeOn, ruling, startupError, throwProbe, type Evidence, type Ruling, type Runs } from './throw-probe.js';
import { command } from './verify.js';
import { failedCasesOf, withFiles } from './red-alone.js';
import { goalRed, goalRedContext } from './goal-base.js';
import { judgeSaying, recordedHarness } from './fixture.js';
import { afterRefusal } from './recourse.js';
import { reportSchema } from '../workers/report.js';
import type { Git } from '../workers/deps.js';

it('runs an explicitly probed file even on the unchanged base of a changed-only Vitest check', () => {
  const parsed = parseCLI(withFiles('vitest run --changed main', ['src/drive/drive.test.ts']));
  expect(parsed.options.changed).toBe(false);
  expect(parsed.filter).toEqual(['src/drive/drive.test.ts']);
});

// node's spec reporter names a failing case only under `✖ failing tests:`, by `test at <file>:<line>:<col>` (the 17-job matrix).
it('reads each case node’s runner failed by file and name; an absolute path names nothing both checkouts share', () => {
  const said = (at: string): string => ['✖ adds (0.4ms)', 'ℹ fail 2', '', '✖ failing tests:', '', `test at ${at}:3:26`, '✖ adds (0.4ms)', '  AssertionError [ERR_ASSERTION]: 1 == 2', 'test at test/b.test.js:9:1', '✖ takes (1ms)'].join('\n');
  expect(failedCasesOf(said('test/a.test.js'))).toEqual(['test/a.test.js > adds', 'test/b.test.js > takes']);
  expect(failedCasesOf(said('/tmp/x/test/a.test.js'))).toBeNull();
});

describe('the files a throw is planted in', () => {
  it('are JS and TS code only — never a test, a spec or a declaration', () => {
    expect(['src/a.ts', 'src/a.mjs', 'src/a.tsx', 'src/a.test.ts', 'src/a.spec.js', 'src/a.d.ts', 'README.md'].map(probedIn)).toEqual([true, true, true, false, false, false, false]);
  });
});

describe('what a run’s output says was hit', () => {
  it('each planted line that threw, once — never a line its source was printed with', () => {
    const said = [
      'Error: briefy-throw-probe:src/add.ts:2',
      "  error: 'briefy-throw-probe:src/add.ts:2'",
      "  error: 'briefy-throw-probe:lib/x.mjs:40'",
      `> 2 |   throw new Error('briefy-throw' + '-probe:' + "src/add.ts:3"); return sum;`,
    ].join('\n');
    expect(hitsIn(said)).toEqual(['src/add.ts:2', 'lib/x.mjs:40']);
  });
});

describe('a reached red on the goal’s base', () => {
  afterEach(() => vi.restoreAllMocks());
  const shas = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
  const [root = '', green = '', introduced = '', tip = ''] = shas;
  const failure = (file: string) => ({ name: 'test', ok: false, evidence: `FAIL ${file}\nAssertionError: Expected 3, received 2\nTests  1 failed (1)` });
  const passed = { name: 'test', ok: true, evidence: 'Tests  1 passed (1)' };
  const history = (parents = `${introduced} ${green}`, subject = '', line: readonly string[] = [tip, introduced, green]): { readonly git: Git<string>; readonly calls: (readonly string[])[] } => {
    const calls: (readonly string[])[] = [];
    return { calls, git: (_repo, args) => {
      calls.push(args);
      if (args[0] === 'log') {
        const count = args.find((arg) => arg.startsWith('--max-count='))?.split('=')[1];
        return Promise.resolve(ok(args.includes('--first-parent') ? line.slice(0, Number(count ?? line.length)).join('\n') : subject));
      }
      if (args[0] === 'rev-parse') return Promise.resolve(ok(line[line.findIndex((sha) => `${sha}^1` === args[1]) + 1] ?? root));
      if (args[0] === 'rev-list') return Promise.resolve(ok(parents));
      return Promise.resolve(subject === '' ? err('no recorded goal landing') : ok(''));
    } };
  };
  const onGoal = (files = ['other.test.mjs']) => {
    const h = recordedHarness();
    const goal = h.store.addGoal('ship sums');
    if (!goal.ok) throw goal.error;
    h.store.updateGoal(goal.value, { branch: 'goal/sum', base: root });
    for (const id of ['1', '2', '3', '4']) {
      h.store.ensureTask(id, 'repair arithmetic', 'implement');
      h.store.updateTask(id, { goalId: id === '3' ? 'g999' : goal.value, state: id === '4' ? 'done' : 'running' });
      h.bus.emit({ type: 'task.created', taskId: id, brief: 'repair arithmetic', compiled: null, files: id === '2' ? files : ['sum.test.mjs'] });
    }
    const row = h.store.task('1');
    if (!row.ok || row.value === null) throw new Error('missing task');
    return { ...h, row: row.value, goalId: goal.value };
  };

  it('keeps failed held siblings as each other’s owner, while ordinary failures and ended tasks release their scope', () => {
    const h = onGoal();
    h.bus.emit({ type: 'task.created', taskId: '2', brief: 'repair arithmetic', compiled: null, files: ['sum.test.mjs'] });
    for (const id of ['1', '2']) h.store.updateTask(id, { state: 'failed', summary: 'held: test unresolved — red on the base too' });
    const rows = h.store.goalTasks(h.goalId);
    if (!rows.ok) throw rows.error;
    expect(rows.value.filter((row) => row.id === '1' || row.id === '2').map((row) => goalRedContext(h.store, row)?.ownerOf('sum.test.mjs')).sort()).toEqual(['1', '2']);
    const context = goalRedContext(h.store, h.row);
    for (const state of ['failed', 'done', 'merged', 'dropped'] as const) {
      h.store.updateTask('2', { state, summary: state === 'failed' ? 'test failed' : 'held: test unresolved' });
      expect(context?.ownerOf('sum.test.mjs')).toBe(null);
    }
    h.store.close();
  });

  it.each([
    { brief: 'repair arithmetic\nSpec:\nScope: sum.test.mjs', files: [], file: 'sum.test.mjs', owner: '2' },
    // A file the brief's words name is no claim: only the filing's files and the spec's Scope say whose a file is.
    { brief: 'repair sum.test.mjs', files: [], file: 'sum.test.mjs', owner: null },
    { brief: 'repair sum.test.mjs\nSpec:\nSize: small', files: [], file: 'sum.test.mjs', owner: null },
    { brief: 'repair arithmetic\nSpec:\nScope: sum.test.mjs', files: ['other.test.mjs'], file: 'sum.test.mjs', owner: null },
    { brief: 'repair arithmetic\nSpec:\nScope: src/**', files: [], file: 'src/client.test.ts', owner: '2' },
    { brief: 'repair arithmetic\nSpec:\nScope: src/**', files: [], file: 'src/harness/client.test.ts', owner: '2' },
    { brief: 'repair arithmetic\nSpec:\nScope: src/**', files: [], file: 'src-other/client.test.ts', owner: null },
    { brief: 'repair arithmetic\nSpec:\nScope: src/**', files: ['other.test.mjs'], file: 'src/client.test.ts', owner: null },
  ])('uses the brief scope when the event has no files, preserving explicit event claims: $brief / $files / $file', ({ brief, files, file, owner }) => {
    const h = onGoal();
    h.store.updateTask('2', { brief, state: 'failed', summary: 'held: test unresolved — red on the base too' });
    h.bus.emit({ type: 'task.created', taskId: '2', brief, compiled: null, files });
    expect(goalRedContext(h.store, h.row)?.ownerOf(file)).toBe(owner);
    h.store.close();
  });

  it.each([
    ['other.test.mjs', 'other.test.mjs'],
    ['src/ui', 'src/ui/view.test.ts'],
    ['src/ui/**', 'src/ui/view.test.ts'],
    ['src/ui/**/*.test.ts', 'src/ui/nested/view.test.ts'],
  ])('resolves each file from actual other open tasks scoped to %s and finds the introducing commit, not the latest red tip', async (scope, ownedFile) => {
    const h = onGoal([scope]), read = history();
    const context = goalRedContext(h.store, h.row);
    const ran: string[] = [];
    const evidence = await Promise.all(['sum.test.mjs', ownedFile].map((file) => goalRed(read.git, '.', { goal: context, file, sha: tip, head: failure(file), base: failure(file), run: 'node --test', runAt: (sha) => {
      ran.push(`${file}:${sha}`);
      return Promise.resolve(sha === green ? passed : failure(file));
    } })));
    expect(evidence.map((e) => e === null ? null : { file: e.file, owner: e.owner, goal: e.goalId, commit: e.introduced })).toEqual([
      { file: 'sum.test.mjs', owner: null, goal: h.goalId, commit: introduced },
      { file: ownedFile, owner: '2', goal: h.goalId, commit: introduced },
    ]);
    expect(ran).toEqual([`sum.test.mjs:${introduced}`, `${ownedFile}:${introduced}`, `sum.test.mjs:${green}`, `${ownedFile}:${green}`]);
    expect(read.calls.filter((args) => args[0] === 'log')).toEqual(Array.from({ length: 2 }, () => ['log', '--first-parent', '--max-count=8', '--format=%H', `${root}..goal/sum`]));
    expect(evidence[0]?.evidence).toContain(`on the base ${tip}:\n${failure('sum.test.mjs').evidence}`);
    expect(context?.ownerOf('src/ui-other/view.test.ts')).toBe(null);
    // Ownership is read after the awaits: a task that has since finished cannot keep a stale claim.
    expect(fakeDone(h.store, '2').ok).toBe(true);
    expect(context?.ownerOf(ownedFile)).toBe(null);
    // Ordinary goal landings are merges. A task association alone cannot relabel an imported main merge.
    h.store.updateTask('2', { branch: 'work/sum' });
    h.bus.emit({ type: 'goal.landed', goalId: h.goalId, taskId: '2', outcome: 'landed', detail: 'goal/sum', fixTaskId: '' });
    const merge = history(`${introduced} ${green} ${'e'.repeat(40)}`, 'Land task #2 on goal/sum: Repair arithmetic');
    const merged = await goalRed(merge.git, '.', { goal: context, file: 'sum.test.mjs', sha: tip, head: failure('sum.test.mjs'), base: failure('sum.test.mjs'), run: 'node --test', runAt: (sha) => Promise.resolve(sha === green ? passed : failure('sum.test.mjs')) });
    expect(merged?.introduced).toBe(introduced);
    expect(merge.calls.filter((args) => args[0] === 'merge-base')).toEqual([['merge-base', '--is-ancestor', 'e'.repeat(40), 'work/sum']]);
  });

  it('bounds attribution at eight historical runs and never jumps from a truncated history to the goal’s green base', async () => {
    const h = onGoal(), file = 'sum.test.mjs', goal = goalRedContext(h.store, h.row);
    const line = Array.from({ length: 9 }, (_, i) => String(i + 1).repeat(40));
    const at = { goal, file, sha: line[0] ?? '', head: failure(file), base: failure(file), run: 'node --test' };
    const truncated = history(undefined, '', line);
    const runAt = vi.fn<(sha: string) => Promise<typeof passed>>(() => Promise.resolve(passed));
    expect(await goalRed(truncated.git, '.', { ...at, runAt })).toBe(null);
    expect(runAt).not.toHaveBeenCalled();
    expect(truncated.calls).toEqual([
      ['log', '--first-parent', '--max-count=8', '--format=%H', `${root}..goal/sum`],
      ['rev-parse', `${line[7] ?? ''}^1`],
    ]);
    const bounded = history(undefined, '', line.slice(0, 8));
    runAt.mockImplementation((sha) => Promise.resolve(sha === root ? passed : failure(file)));
    const found = await goalRed(bounded.git, '.', { ...at, runAt });
    expect(found?.introduced).toBe(line[7]);
    expect(runAt.mock.calls).toEqual([...line.slice(1, 8), root].map((sha) => [sha]));
    h.store.close();
  });

  it.each([null, '2'])('returns goal evidence through the real probe for owner %s, keeping the isolated runs and cleanup', async (owner) => {
    const h = onGoal(), read = history(), file = 'other.test.mjs', head = 'e'.repeat(40);
    const scratch = mkdtempSync(join(tmpdir(), 'goal-probe-'));
    const dropped = vi.fn(() => Promise.resolve());
    h.store.updateTask('1', { worktree: '/task', base: tip, repo: '/repo', state: 'failed', summary: 'held: red on the base too' });
    expect((owner === null ? fakeDone(h.store, '2', { summary: 'held: red on the base too' }) : h.store.updateTask('2', { state: 'failed', summary: 'held: red on the base too' })).ok).toBe(true);
    const checkout = vi.spyOn(throwaway, 'checkoutAt').mockImplementation(async (_git, _repo, sha) => {
      const dir = join(scratch, sha);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'lib.mjs'), 'export const add = (a, b) => {\n  return a - b;\n};\n');
      return ok({ dir, drop: () => dropped() });
    });
    vi.spyOn(results, 'git').mockImplementation((repo, args) => {
      if (args.includes('--name-only')) return Promise.resolve(ok('lib.mjs\0'));
      if (args.includes('diff')) return Promise.resolve(ok('diff --git a/lib.mjs b/lib.mjs\n--- a/lib.mjs\n+++ b/lib.mjs\n@@ -2 +2 @@\n-  return a + b;\n+  return a - b;\n'));
      return args[0] === 'rev-parse' && args[1] === 'HEAD' ? Promise.resolve(ok(head)) : read.git(repo, args);
    });
    const check = { name: 'test', run: 'node --test' };
    vi.spyOn(checks, 'taskChecks').mockResolvedValue(ok({ ref: tip, checks: [check] }));
    vi.spyOn(checks, 'taskDiffBase').mockResolvedValue(ok(tip));
    const seen: { readonly sha: string; readonly run: string }[] = [];
    const runs: Runs = (dir) => ok(async (c) => {
      const sha = basename(dir);
      seen.push({ sha, run: c.run });
      const text = await readFile(join(dir, 'lib.mjs'), 'utf8');
      return text.includes('briefy-throw') ? { name: c.name, ok: false, evidence: 'Error: briefy-throw-probe:lib.mjs:2\nTests  1 failed (1)' } : sha === green ? passed : failure(file);
    });
    try {
      const evidence = await probeOn(h.store, runs)('1', [{ name: check.name, failing: [file] }]);
      expect(evidence).toEqual([{ kind: 'goal', file, goalId: h.goalId, branch: 'goal/sum', base: tip, introduced, owner, evidence: `with the change:\n${failure(file).evidence}\non the base ${tip}:\n${failure(file).evidence}`, run: check.run }]);
      expect(ruling(evidence).kind).toBe(owner === null ? 'worker' : 'unrelated');
      expect(evidence.map(evidenceLine).join('\n')).toContain(owner === null ? `Repair ${file} as your own responsibility` : `#2 owns the remaining red in ${file}`);
      expect(seen).toEqual([head, head, tip, introduced, green].map((sha) => ({ sha, run: `node --test '${file}'` })));
      expect(checkout.mock.calls.map((call) => [call[1], call[2]])).toEqual([head, tip, introduced, green].map((sha) => ['/repo', sha]));
      expect(dropped).toHaveBeenCalledTimes(4);
    } finally {
      h.store.close();
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('does not invent a goal cause for an existing baseline red, a different failure, an unloaded run, a new head case or an imported merge', async () => {
    const h = onGoal(), context = goalRedContext(h.store, h.row), file = 'sum.test.mjs';
    const at = { file, sha: tip, head: failure(file), base: failure(file), run: 'node --test' };
    const cases = [
      { read: history(), head: at.head, run: () => failure(file) },
      { read: history(), head: at.head, run: () => failure('different.test.mjs') },
      { read: history(), head: at.head, run: () => ({ name: 'test', ok: false, evidence: 'SyntaxError' }) },
      { read: history(), head: { name: 'test', ok: false, evidence: `FAIL ${file} > a new failure\nTests  1 failed (1)` }, run: () => passed },
      { read: history(`${introduced} ${green} ${'e'.repeat(40)}`), head: at.head, run: (sha: string) => sha === green ? passed : failure(file) },
    ];
    for (const c of cases) {
      expect(await goalRed(c.read.git, '.', { ...at, goal: context, head: c.head, runAt: (sha) => Promise.resolve(c.run(sha)) })).toBe(null);
    }
  });

  it('leaves unreadable ownership unknown and does not recover a goal paused by its owner or already ended', () => {
    const h = onGoal();
    const context = goalRedContext(h.store, h.row);
    Object.assign(h.store, { events: () => err(new Error('database is locked')) });
    expect(context?.ownerOf('other.test.mjs')).toBeUndefined();
    for (const state of ['awaiting', 'merged', 'dropped'] as const) {
      h.store.updateGoal(h.goalId, { state, summary: 'paused by you — /resume to continue' });
      expect(goalRedContext(h.store, h.row)).toBe(null);
    }
  });
});

describe('what the evidence makes of the failing tests', () => {
  const reached: Evidence = { kind: 'reachable', file: 'a.test.ts', hits: ['src/a.ts:3'], why: 'green on the base, red with the change' };
  const zero: Evidence = { kind: 'zero', file: 'b.test.ts', planted: 3, ran: { passed: 4, failed: 1 } };
  const load: Evidence = { kind: 'load', file: 'd.test.ts', ran: { passed: 3, failed: 0, failures: [] }, output: 'Tests  3 passed (3)' };
  const unsure: Evidence = { kind: 'inconclusive', file: 'c.test.ts', why: 'red on the base with a new failing case' };
  const based: Evidence = { kind: 'based', file: 'f.test.ts', base: 'b'.repeat(40), run: 'npm test', cases: { head: ['f.test.ts > adds'], base: ['f.test.ts > adds', 'f.test.ts > takes'] } };

  it('reachable: the worker’s, with the evidence that reached the change', () => {
    expect(ruling([load, zero, reached, unsure])).toEqual({ kind: 'worker', evidence: [reached] });
  });

  // S259: red on the base too with no new failing case is a red that was already there, both case lists kept.
  it('unrelated: every failing file is green alone, has zero-hit proof or was red on the base with no new case, which is kept', () => {
    for (const evidence of [[zero], [load], [load, zero], [based], [zero, based]]) expect(ruling(evidence)).toEqual({ kind: 'unrelated', evidence });
    expect(evidenceLine(based)).toBe('f.test.ts: red on the base bbbbbbbb too, no new failing case — with the change: f.test.ts > adds · on the base: f.test.ts > adds; f.test.ts > takes');
  });

  it('inconclusive or missing: unresolved, never the worker’s and never unrelated', () => {
    expect(ruling([load, zero, based, unsure])).toEqual({ kind: 'unresolved', evidence: [unsure] });
    expect(ruling([])).toEqual({ kind: 'unresolved', evidence: [] });
  });

  it('an empty change: unchanged, whatever else was said — nothing could be probed (S183)', () => {
    const empty: Evidence = { kind: 'unchanged', file: 'e.test.ts' };
    expect(ruling([unsure, empty])).toEqual({ kind: 'unchanged', evidence: [empty] });
    expect(evidenceLine(empty)).toBe('e.test.ts: not probed — the change is empty, no path differs from the base');
  });
});

describe('startup failures through the existing base comparison', () => {
  afterEach(() => vi.restoreAllMocks());
  const ERROR = "Error: EPERM: operation not permitted, mkdir '/head/.briefy-test.111'";
  const ORIGINAL = ERROR.replace('/head/', '/task/').replace('.111', '.333');
  const FAILED = `${ERROR}\n    at Vitest._initializeGlobalSetup`;
  const CHECK = { name: 'test', run: 'npm run -s test:unit', minutes: 2 };
  const checkoutsAt = (root = '/') => {
    const dropped = vi.fn(() => Promise.resolve());
    const checkout = vi.spyOn(throwaway, 'checkoutAt').mockImplementation((_git, _repo, ref) => Promise.resolve(ok({ dir: join(root, ref), drop: dropped })));
    return { dropped, checkout };
  };
  const replay = (o: { readonly head: string; readonly base: string; readonly okBase: boolean }) => {
    const seen: { readonly dir: string; readonly check: checks.DeclaredCheck }[] = [];
    const runs: Runs = (dir) => ok((check) => {
      seen.push({ dir, check });
      const base = dir.endsWith('/base');
      return Promise.resolve({ name: check.name, ok: base && o.okBase, evidence: base ? o.base : o.head });
    });
    return { seen, runs };
  };

  it.each([
    [FAILED, ERROR],
    ["Error: EACCES: permission denied, open '/repo/node_modules/.vite/cache'", "Error: EACCES: permission denied, open '/repo/node_modules/.vite/cache'"],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing'", "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing'"],
    ['SyntaxError: Unexpected token }', 'SyntaxError: Unexpected token }'],
    ['Error: setup failed\n    at Vitest._initializeGlobalSetup', 'Error: setup failed'],
    ['error: preload not found "./preload.ts"', 'error: preload not found "./preload.ts"'],
    ['no failing test file named', null],
    ['AssertionError: expected 1 to be 2\n    at globalSetup', null],
    ['Error: EPERM opening user data', null],
    [`${FAILED}\nTests  1 failed (1)`, null],
    [`${FAILED}\nTests  1 passed (1)`, null],
    [`${FAILED}\nTests  0 passed (0)`, null],
  ])('recognizes startup only from an uncounted setup/load/runner error: %s', (evidence, expected) => {
    expect(startupError(evidence)).toBe(expected);
  });

  it.each([
    ['same', false, FAILED.replaceAll('/head/', '/base/').replace('.111', '.222'), { kind: 'startup', verdict: 'unrelated', original: ORIGINAL }],
    ['started', true, 'Tests  1 passed (1)', { kind: 'startup-regression', verdict: 'worker', original: ORIGINAL }],
    ['red tests', false, 'FAIL a.test.ts > adds\nTests  1 failed (1)', { kind: 'startup-regression', verdict: 'worker', original: ORIGINAL }],
    ['different', false, FAILED.replace('EPERM', 'EACCES'), { kind: 'unavailable', verdict: 'unchecked', original: ORIGINAL }],
    ['empty', true, '', { kind: 'unavailable', verdict: 'unchecked', original: ORIGINAL }],
    ['head mismatch', false, FAILED.replaceAll('/head/', '/base/'), { kind: 'unavailable', verdict: 'unchecked', original: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing'" }],
  ] as const)('runs the unchanged declared check once per checkout, with the same policy: base %s', async (_label, okBase, baseOutput, { kind, verdict, original }) => {
    const { dropped, checkout } = checkoutsAt();
    vi.spyOn(results, 'git').mockImplementation((_dir, args) => Promise.resolve(ok(args.includes('--name-only') ? 'README.md\0' : 'head')));
    vi.spyOn(checks, 'taskChecks').mockResolvedValue(ok({ ref: 'base', checks: [CHECK] }));
    vi.spyOn(checks, 'taskDiffBase').mockResolvedValue(ok('base'));
    const { seen, runs } = replay({ head: FAILED, base: baseOutput, okBase });
    const store = openStore(':memory:');
    if (!store.ok) throw store.error;
    try {
      const id = store.value.addTask('startup', 'implement');
      if (!id.ok) throw id.error;
      store.value.updateTask(id.value, { worktree: '/task', base: 'base', repo: '/repo' });
      const evidence = await probeOn(store.value, runs)(id.value, [{ name: 'test', failing: [], startup: original }]);
      expect(evidence).toMatchObject([{ kind, file: 'test' }]);
      expect(ruling(evidence).kind).toBe(verdict);
      if (kind !== 'unavailable') expect(evidence).toEqual([{ kind, file: 'test', base: 'base', error: original }]);
      if (original !== ORIGINAL) expect(evidence).toEqual([{ kind: 'unavailable', file: 'test', why: `the startup failure did not repeat on the head — it said last: ${ERROR} / at Vitest._initializeGlobalSetup` }]);
      expect(seen).toEqual(original === ORIGINAL ? [{ dir: '/head', check: CHECK }, { dir: '/base', check: CHECK }] : [{ dir: '/head', check: CHECK }]);
      expect(checkout.mock.calls.map((call) => [call[1], call[2]])).toEqual(original === ORIGINAL ? [['/repo', 'head'], ['/repo', 'base']] : [['/repo', 'head']]);
      expect(dropped).toHaveBeenCalledTimes(original === ORIGINAL ? 2 : 1);
    } finally {
      store.value.close();
    }
  });

  it.each([
    ['SyntaxError: Unexpected token', true, 'Tests  1 passed (1)', { kind: 'startup-regression', verdict: 'worker' }],
    ["TypeError: undefined is not an object (evaluating 'z.object')", true, 'Tests  1 passed (1)', { kind: 'startup-regression', verdict: 'worker' }],
    ["Error: Cannot find package 'dep'", false, "Error: Cannot find package 'dep'", { kind: 'startup', verdict: 'unrelated' }],
    ["TypeError: undefined is not an object (evaluating 'z.object')", false, "TypeError: undefined is not an object (evaluating 'z.object')", { kind: 'unavailable', verdict: 'unchecked' }],
    ['Error: EPERM opening /head/node_modules/dep', false, 'Error: EPERM opening /base/node_modules/dep', { kind: 'unavailable', verdict: 'unchecked' }],
    ['error: preload not found "./preload.ts"', false, 'error: preload not found "./preload.ts"', { kind: 'startup', verdict: 'unrelated' }],
    ['sh: missing-tool: command not found', false, 'sh: missing-tool: command not found', { kind: 'unavailable', verdict: 'unchecked' }],
    ['SyntaxError: Unexpected token', false, "Error: Cannot find package 'dep'", { kind: 'unavailable', verdict: 'unchecked' }],
  ] as const)('compares an uncounted file with the same selection on the base: %s / %s / %s', async (headOutput, okBase, baseOutput, { kind, verdict }) => {
    const root = await tempDir();
    await mkdir(join(root, 'head'));
    await writeFile(join(root, 'head', 'lib.mjs'), 'export const add = () => {\n  return 2;\n};\n');
    const { dropped, checkout } = checkoutsAt(root);
    const diff: Git<string> = (_repo, args) => Promise.resolve(ok(args.includes('--name-only') ? 'lib.mjs\0' : 'diff --git a/lib.mjs b/lib.mjs\n--- a/lib.mjs\n+++ b/lib.mjs\n@@ -2 +2 @@\n-  return 1;\n+  return 2;\n'));
    const { seen, runs } = replay({ head: headOutput, base: baseOutput, okBase });
    const evidence = await throwProbe(diff, '/repo', { head: 'head', base: 'base', check: CHECK, files: ['broken.test.mjs'] }, runs);
    expect(evidence).toMatchObject([{ kind, file: 'broken.test.mjs' }]);
    expect(ruling(evidence).kind).toBe(verdict);
    if (kind === 'startup-regression' || kind === 'startup') expect(evidence).toEqual([{ kind, file: 'broken.test.mjs', base: 'base', error: headOutput }]);
    else expect(evidence.map(evidenceLine)[0]).toContain('broken.test.mjs: could not check —');
    expect(seen).toEqual(['head', 'base'].map((ref) => ({ dir: join(root, ref), check: { ...CHECK, run: "npm run -s test:unit -- 'broken.test.mjs'" } })));
    expect(checkout.mock.calls.map((call) => call[2])).toEqual(['head', 'base']);
    expect(dropped).toHaveBeenCalledTimes(2);
  });

  it.each([
    { baseStarts: false, kind: 'startup', verdict: 'unrelated' },
    { baseStarts: true, kind: 'startup-regression', verdict: 'worker' },
  ])('compares the loader despite an oversized non-code patch: base starts $baseStarts', async ({ baseStarts, kind, verdict }) => {
    const root = await tempDir(), file = 'loader.test.mjs';
    const missing = "Error: Cannot find package 'schema-runtime'";
    const diff: Git<string> = (_repo, args) => {
      if (args.includes('--name-only')) return Promise.resolve(ok('logic.mjs\0frames/board.svg\0'));
      return Promise.resolve(args.includes('--literal-pathspecs') && args.at(-1) === 'logic.mjs'
        ? ok('diff --git a/logic.mjs b/logic.mjs\n--- a/logic.mjs\n+++ b/logic.mjs\n@@ -2 +2 @@\n-  return 7;\n+  return 8;\n')
        : err('the complete patch exceeds the output limit'));
    };
    for (const ref of ['head', 'base']) {
      await mkdir(join(root, ref));
      await writeFile(join(root, ref, 'logic.mjs'), 'export function count() {\n  return 8;\n}\n');
    }
    const { dropped } = checkoutsAt(root);
    const { seen, runs } = replay({ head: missing, base: baseStarts ? 'Tests  1 passed (1)' : missing, okBase: baseStarts });
    const evidence = await throwProbe(diff, root, { head: 'head', base: 'base', files: [file], check: { name: 'test', run: 'unit-check' } }, runs);
    expect(evidence).toMatchObject([{ kind, file }]);
    expect(ruling(evidence).kind).toBe(verdict);
    expect(evidence.map(evidenceLine).join('\n')).toContain(missing);
    expect(seen.map(({ dir, check }) => `${basename(dir)}: ${check.run}`)).toEqual(["head: unit-check 'loader.test.mjs'", "base: unit-check 'loader.test.mjs'"]);
    expect(dropped).toHaveBeenCalledTimes(2);
  });
});

/** Each check run unjailed, as a test can where it runs in a task's own jail, every line it printed kept: the real path
 *  of every package its checkout holds goes in `seen`. */
const unjailed =
  (seen: string[] = []): Runs =>
  (dir) =>
    ok(async (c) => {
      const mods = join(dir, 'node_modules');
      if (existsSync(mods)) seen.push(...readdirSync(mods).map((e) => realpathSync(join(mods, e))));
      return command(dir, c.name, { file: '/bin/sh', args: ['-c', c.run] }, { whole: true });
    });

/** An inconclusive why said after a run that printed something: the why, then that run's own last words. */
const saidAfter = (why: string): unknown => expect.stringMatching(new RegExp(`^${why.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} — it said last: \\S`, 'u'));

/** What both probed repos say of their `add.test.mjs`, which reached the change, and their `stale.test.mjs`, which did not. */
const REACHED: Evidence = { kind: 'reachable', file: 'add.test.mjs', hits: ['lib.mjs:2'], why: 'green on the base, red with the change' };
const staleZero = (planted: number): Evidence => ({ kind: 'zero', file: 'stale.test.mjs', planted, ran: { passed: 0, failed: 1 } });
/** A `node --test` file whose one case `it` fails with the change as on the base: red there already, as node names it
 *  under `✖ failing tests:` (`red-alone.ts failedCasesOf`, the 17-job matrix). */
const redThere = (file: string, base: string): Evidence => ({ kind: 'based', file, base, run: 'node --test', cases: { head: [`${file} > it`], base: [`${file} > it`] } });

// A repo beside the run's temp dir, never in it: the jail makes every temp dir scratch (`merge-after.test.ts`).
describe('the probe on a repo of its own', () => {
  const TEST = (body: string): string => `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './lib.mjs';\ntest('it', () => {\n  ${body}\n});\n`;

  /** A repo whose base has `lib.mjs`, `other.mjs`, a test per file named, each with the body given, and `raw`'s files
   *  as they are; `head` is what the change writes, by path, after it renames each of `moves` (old name to new). */
  const changed = async (tests: Readonly<Record<string, string>>, head: Readonly<Record<string, string>>, raw: Readonly<Record<string, string>> = {}, moves: Readonly<Record<string, string>> = {}): Promise<{ readonly repo: string; readonly base: string; readonly head: string }> => {
    const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'probe-')));
    await writeFile(join(repo, 'lib.mjs'), 'export const add = (a, b) => {\n  const sum = a + b;\n  return sum;\n};\n');
    await writeFile(join(repo, 'other.mjs'), 'export const unused = () => {\n  return 1;\n};\n');
    for (const [file, body] of Object.entries(tests)) await writeFile(join(repo, file), TEST(body));
    for (const [file, text] of Object.entries(raw)) await writeFile(join(repo, file), text);
    commitAll(repo, 'base');
    const base = gitIn(repo, ['rev-parse', 'HEAD']);
    for (const [from, to] of Object.entries(moves)) gitIn(repo, ['mv', from, to]);
    for (const [path, text] of Object.entries(head)) await writeFile(join(repo, path), text);
    commitAll(repo, 'head');
    return { repo, base, head: gitIn(repo, ['rev-parse', 'HEAD']) };
  };
  const CHANGE = { 'lib.mjs': 'export const add = (a, b) => {\n  const sum = a - b;\n  return sum;\n};\n', 'other.mjs': 'export const unused = () => {\n  return 2;\n};\n' };
  const STALE = 'assert.equal(1, 2);';

  const NODE_TEST = { name: 'test', run: 'node --test' };
  /** What a check's script says first where a throw is planted in `lib.mjs`: the hit, as a run that reached the change does. */
  const PLANTED = "if grep -q briefy-throw lib.mjs; then echo 'Error: briefy-throw-probe:lib.mjs:2'; echo ' Tests  1 failed (1)'; exit 1; fi";

  /** Every ruling a run can give, by `runs`: the probe's own jail where none is handed in. */
  const rulings = async (runs?: Runs): Promise<void> => {
    const at = await changed({ 'add.test.mjs': 'assert.equal(add(1, 2), 3);', 'stale.test.mjs': STALE, 'green.test.mjs': 'assert.equal(1, 1);', 'both.test.mjs': 'add(1, 1);\n  assert.equal(1, 2);' }, CHANGE);
    const said = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: ['add.test.mjs', 'stale.test.mjs', 'green.test.mjs', 'both.test.mjs'] }, runs);
    expect(said.filter((e) => e.kind !== 'load')).toEqual([
      REACHED,
      redThere('stale.test.mjs', at.base),
      redThere('both.test.mjs', at.base),
    ]);
    expect(said.filter((e) => e.kind === 'load')).toMatchObject([{ kind: 'load', file: 'green.test.mjs', ran: { passed: 1, failed: 0 } }]);
    expect(gitIn(at.repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gmu)).toHaveLength(1);
  };

  /** No hit where a changed place took no throw, by `runs`. */
  const gapped = async (runs?: Runs): Promise<void> => {
    const at = await changed({ 'stale.test.mjs': STALE }, { ...CHANGE, 'lib.mjs': `import { unused } from './other.mjs';\n${CHANGE['lib.mjs']}`, 'data.json': '{}\n' });
    const said = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: ['stale.test.mjs'] }, runs);
    expect(said).toEqual([redThere('stale.test.mjs', at.base)]);
  };

  // Host only, as `merge-after.test.ts`'s jailed run is: the probe runs each check in a jail (`runnerIn`), and macOS
  // refuses a jail inside the jail a task's own run is in. The same rulings run everywhere unjailed; the jailed ones
  // run on the host in the full run after a push.
  onHost('reached and green on the base is the change’s; green alone is load; red on the base the same way, reached or not, was red there already', () => rulings());
  onHost('no hit is no proof where a changed place took no throw — an import, a file that is not code — so the base rules', () => gapped());
  it('rules the same on each kind of evidence where each run is unjailed', () => rulings(unjailed()));
  it('takes no hit for proof where a changed place took no throw, unjailed', () => gapped(unjailed()));

  // #1184, #1215, #1218, #1222, #1351, #1488 (10-21 → 10-22): the probe stopped at four files, the rest were
  // "inconclusive — past the 4 files probed", and 12 holds were of those files alone. A fifth file is probed like the first.
  it('probes every failing file, however many: a fifth one that reached the change is the worker’s, never held', async () => {
    const green = ['g1.test.mjs', 'g2.test.mjs', 'g3.test.mjs', 'g4.test.mjs'];
    const at = await changed({ ...Object.fromEntries(green.map((file) => [file, 'assert.equal(1, 1);'])), 'add.test.mjs': 'assert.equal(add(1, 2), 3);' }, CHANGE);
    const said = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: [...green, 'add.test.mjs'] }, unjailed());
    expect(said).toMatchObject([...green.map((file) => ({ kind: 'load', file })), REACHED]);
    expect(ruling(said)).toEqual({ kind: 'worker', evidence: [REACHED] });
  });

  // #3172, #3314, #3520, #3561 (2026-10-30): src/daemon-loop.test.ts and src/test-policy.test.ts read code as text, so
  // no planted throw can fire in them. With a docs path in the change the zero hits were held as proving nothing; with
  // none they were taken as unrelated, over a red the change wrote. Green on the base, red with the change: the worker's.
  it.each([{ docs: true }, { docs: false }])('a test that reads the change as text, green on the base, is the change’s (docs path: $docs)', async ({ docs }) => {
    const reads = "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { readFileSync } from 'node:fs';\ntest('reads', () => {\n  assert.match(readFileSync(new URL('./lib.mjs', import.meta.url), 'utf8'), /a \\+ b/u);\n});\n";
    const at = await changed({}, { ...CHANGE, ...(docs ? { 'notes.md': 'notes\n' } : {}) }, { 'reads.test.mjs': reads });
    const said = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: ['reads.test.mjs'] }, unjailed());
    expect(said).toEqual([{ kind: 'reachable', file: 'reads.test.mjs', hits: [], why: 'green on the base, red with the change' }]);
    expect(ruling(said).kind).toBe('worker');
    expect(said.map(evidenceLine)).toEqual(['reads.test.mjs hit no planted throw — green on the base, red with the change']);
  });

  // The two together (#3172's zero hits, #1720's new case): a file no throw hit, red on the base too, that fails a case
  // only with the change is the change's, by the same case lists a reached file is ruled by.
  it('a test no throw hit, red on the base too, with a case red only with the change, is the change’s', async () => {
    const { evidence: said } = await byScript(
      { 'text.test.mjs': STALE },
      "printf ' FAIL  text.test.mjs > sums > adds\\n FAIL  text.test.mjs > sums > takes\\n Tests  2 failed (2)\\n'\nexit 1",
      { 'run.sh': "printf ' FAIL  text.test.mjs > sums > adds\\n Tests  1 failed (1)\\n'\nexit 1\n" },
    );
    const why = 'red on the base too, but only with the change: text.test.mjs > sums > takes';
    expect(said).toEqual([{ kind: 'reachable', file: 'text.test.mjs', hits: [], why }]);
    expect(ruling(said).kind).toBe('worker');
    expect(said.map(evidenceLine)).toEqual([`text.test.mjs hit no planted throw — ${why}`]);
  });

  // Walk 5 (2026-11-29): a TypeScript conversion renamed its files and left the imports naming the old `.js` ones. node
  // counts a test file that died before any test of it ran as one failed test, so the run read as a loaded red and the
  // task was held "inconclusive — the failing file is the change's own". A file the base loads, by its old name where the
  // change renamed it, that the change left unable to load is the change's, with the error it died on — reached, on the
  // worker's normal rounds, as main sent the export it dropped back. The SyntaxError was worse: red on the base too, it
  // was taken as zero hits, a red that was already there.
  const GREEN = 'assert.equal(add(1, 2), 3);';
  /** `lib.mjs` as the change writes it: exporting `name`, its sum `sum`. */
  const libAs = (name: string, sum = 'a + b'): string => `export const ${name} = (a, b) => {\n  const sum = ${sum};\n  return sum;\n};\n`;
  it.each([
    { shape: 'the test and its module renamed, the import left on the old name', tests: { 'add.test.mjs': GREEN }, head: {}, moves: { 'lib.mjs': 'sum.mjs', 'add.test.mjs': 'sum.test.mjs' }, file: 'sum.test.mjs', error: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'lib.mjs' imported from sum.test.mjs" },
    { shape: 'a module it renamed', tests: { 'add.test.mjs': GREEN }, head: {}, moves: { 'lib.mjs': 'sum.mjs' }, file: 'add.test.mjs', error: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'lib.mjs' imported from add.test.mjs" },
    { shape: 'a SyntaxError it wrote, red on the base', tests: { 'add.test.mjs': 'assert.equal(add(1, 2), 4);' }, head: { 'lib.mjs': libAs('add', 'a +') }, moves: {}, file: 'add.test.mjs', error: "SyntaxError: Unexpected token ';' (lib.mjs:2)" },
    { shape: 'an export it dropped', tests: { 'add.test.mjs': GREEN }, head: { 'lib.mjs': libAs('plus') }, moves: {}, file: 'add.test.mjs', error: "SyntaxError: The requested module './lib.mjs' does not provide an export named 'add' (add.test.mjs:3)" },
  ])('a test file the change left unable to load, which loads on the base, is the change’s, with its error: $shape', async ({ tests, head, moves, file, error }) => {
    const at = await changed(tests, head, {}, moves);
    const said = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: [file] }, unjailed());
    const why = `it cannot load with the change, and loads on the base: ${error}`;
    expect({ said, verdict: ruling(said).kind, lines: said.map(evidenceLine) }).toEqual({ said: [{ kind: 'reachable', file, hits: [], why }], verdict: 'worker', lines: [`${file} hit no planted throw — ${why}`] });
  });

  // Walk 5's review: one that dies on the base with no error shown (`exits`, a `process.exit(1)` before its tests) did
  // not load there either, though no error said so.
  it('a test file that cannot load on the base either is ruled as it always was, under its old name or its new, however the base said so', async () => {
    const gone = "import { test } from 'node:test';\nimport { gone } from './gone.mjs';\ntest('it', () => {\n  gone();\n});\n";
    const exits = "import { test } from 'node:test';\nprocess.exit(1);\ntest('it', () => {});\n";
    const at = await changed({}, { ...CHANGE, 'exits.test.mjs': gone }, { 'gone.test.mjs': gone, 'lost.test.mjs': gone, 'exits.test.mjs': exits }, { 'lost.test.mjs': 'kept.test.mjs' });
    const own = { kind: 'inconclusive', why: saidAfter('the failing file is the change’s own, and no changed code ran') };
    expect(await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: ['gone.test.mjs', 'kept.test.mjs', 'exits.test.mjs'] }, unjailed())).toEqual([
      { kind: 'zero', file: 'gone.test.mjs', planted: 2, ran: { passed: 0, failed: 1 } },
      { ...own, file: 'kept.test.mjs' },
      { ...own, file: 'exits.test.mjs' },
    ]);
  });

  // Walk 5's second review: a file the change never touched, red on the base, whose clean run alone died once on a flaky
  // load while its run with the throws in loaded and failed as the base does, was charged "it cannot load with the change".
  it('a file whose clean run alone died loading once, while its run with the throws in loaded, is ruled as it always was', async () => {
    const flaky = 'if grep -q "a - b" lib.mjs && ! grep -q briefy-throw lib.mjs; then mv lib.mjs lib.gone; node --test "$@"; s=$?; mv lib.gone lib.mjs; exit $s; fi\nexec node --test "$@"';
    const { evidence } = await byScript({ 'stale.test.mjs': STALE }, flaky, { 'run.sh': `${flaky}\n` });
    expect([evidence, ruling(evidence).kind]).toEqual([[staleZero(2)], 'unrelated']);
  });

  // #2339 (2026-10-28): a change that wrote frames and pictures was over git's 16 MB of diff, and the probe read none of it.
  it('reads a change’s files that are not code as paths, never line by line', async () => {
    const frames = `${'frame '.repeat(200_000)}\n`;
    const at = await changed({ 'stale.test.mjs': STALE }, { ...CHANGE, 'frames.ans': frames });
    const read: number[] = [];
    const counted: typeof git = async (cwd, args) => {
      const r = await git(cwd, args);
      if (r.ok) read.push(r.value.length);
      return r;
    };
    const said = await throwProbe(counted, at.repo, { ...at, check: NODE_TEST, files: ['stale.test.mjs'] }, unjailed());
    expect(said).toEqual([redThere('stale.test.mjs', at.base)]);
    expect(Math.max(...read)).toBeLessThan(frames.length);
  });

  // S183: an empty change is unchanged; a change without code still checks loading before attribution.
  it('an empty change is unchanged; a change without code still checks loading', async () => {
    const at = await changed({ 'stale.test.mjs': STALE }, { 'README.md': 'docs\n' });
    const files = ['stale.test.mjs', 'other.test.mjs'];
    expect(await throwProbe(git, at.repo, { ...at, head: at.base, check: NODE_TEST, files }, unjailed())).toEqual(files.map((file) => ({ kind: 'unchanged', file })));
    expect(await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files }, unjailed())).toEqual([
      redThere('stale.test.mjs', at.base),
      { kind: 'unavailable', file: 'other.test.mjs', why: saidAfter('the run alone did not load on the base either') },
    ]);
  });

  /** The probe, unjailed, of `tests` by a check that runs `sh run.sh`: the change writes `run` there, `base` is the base's;
   *  it renames each of `moves`, and the tests are probed by the names it gave them. */
  const byScript = async (tests: Readonly<Record<string, string>>, run: string, base: Readonly<Record<string, string>> = {}, moves: Readonly<Record<string, string>> = {}): Promise<{ readonly evidence: readonly Evidence[]; readonly base: string }> => {
    const at = await changed(tests, { ...CHANGE, 'run.sh': `${run}\n` }, base, moves);
    return { evidence: await throwProbe(git, at.repo, { ...at, check: { name: 'test', run: 'sh run.sh' }, files: Object.keys(tests).map((file) => moves[file] ?? file) }, unjailed()), base: at.base };
  };

  // Walk 5's review: a run names each case by its file, so a renamed file's red on the base, by its old name, never
  // matched the head's and read as new — the worker sent back for a red that was already there. The base's names are
  // the head's: the same red stays as the head alone said (a test the change touched is never "red there already" by
  // the file's run, only by its held cases); a red only with the change is still the change's.
  it.each([
    { base: 'adds', said: { kind: 'inconclusive', file: 'new.test.mjs', why: saidAfter('the failing file is the change’s own, and no changed code ran') }, verdict: 'unresolved' },
    { base: 'takes', said: { kind: 'reachable', file: 'new.test.mjs', hits: [], why: 'red on the base too, but only with the change: new.test.mjs > sums > adds' }, verdict: 'worker' },
  ])('a renamed test file red on the base, by its old name, in case $base: the same red is never new by its path', async ({ base, said, verdict }) => {
    const prints = (c: string): string => `printf ' FAIL  %s > sums > ${c}\\n Tests  1 failed (1)\\n' "$1"\nexit 1`;
    const { evidence } = await byScript({ 'old.test.mjs': STALE }, prints('adds'), { 'run.sh': `${prints(base)}\n` }, { 'old.test.mjs': 'new.test.mjs' });
    expect([evidence, ruling(evidence).kind]).toEqual([[said], verdict]);
  });

  // S156 (2026-10-16): a run that counted no test did not load, whatever it exited, and says what it said last. Only
  // where the base does not load it either: one the base loads is a load the change broke, never "could not check".
  it('compares an uncounted head failure on the base and keeps unavailable runs as could not check', async () => {
    const RUN = [
      'case "$1" in',
      '  quiet.test.mjs) exit 0 ;;',
      "  broken.test.mjs) echo 'SyntaxError: Unexpected token'; exit 1 ;;",
      `  planted.test.mjs) if grep -q briefy-throw lib.mjs; then echo "Error: Cannot find package 'dep'"; exit 1; fi ;;`,
      'esac',
      'exec node --test "$@"',
    ].join('\n');
    const tests = { 'quiet.test.mjs': 'assert.equal(1, 1);', 'broken.test.mjs': 'assert.equal(1, 1);', 'planted.test.mjs': `add(1, 1);\n  ${STALE}`, 'gone.test.mjs': 'assert.equal(add(1, 2), 3);' };
    const { evidence, base } = await byScript(tests, RUN, { 'run.sh': 'if [ "$1" = broken.test.mjs ]; then exec node --test "$@"; fi\nexit 0\n' });
    expect(evidence).toEqual([
      { kind: 'unavailable', file: 'quiet.test.mjs', why: 'the run alone did not load — it said nothing' },
      { kind: 'startup-regression', file: 'broken.test.mjs', base, error: 'SyntaxError: Unexpected token' },
      { kind: 'unavailable', file: 'planted.test.mjs', why: "the planted run did not load — it said last: Error: Cannot find package 'dep'" },
      { kind: 'unavailable', file: 'gone.test.mjs', why: 'it reached the change, but its run on the base did not load — it said nothing' },
    ]);
    expect(ruling(evidence)).toEqual({ kind: 'worker', evidence: [evidence[1]] });
    const unavailable = evidence.filter((e) => e.file !== 'broken.test.mjs');
    expect(ruling(unavailable).kind).toBe('unchecked');
    expect(ruling([REACHED, ...unavailable])).toEqual({ kind: 'worker', evidence: [REACHED] });
    expect(evidence.map(evidenceLine)).toContain("planted.test.mjs: could not check — the planted run did not load — it said last: Error: Cannot find package 'dep'");
  });

  // Task #471's review: a green run whose count no dialect here reads is green alone; one whose runner found no test is not.
  it('a green run alone counted in a dialect no count here reads is green alone; one that found no test did not load', async () => {
    const RUN = ['case "$1" in', "  shown.test.mjs) echo '  3 passed (2s)'; exit 0 ;;", "  empty.test.mjs) echo 'No test files found, exiting with code 0'; exit 0 ;;", 'esac'].join('\n');
    const tests = { 'shown.test.mjs': STALE, 'empty.test.mjs': STALE };
    const { evidence: said } = await byScript(tests, RUN);
    expect(said).toEqual([
      { kind: 'load', file: 'shown.test.mjs', ran: null, output: '3 passed (2s)' },
      { kind: 'unavailable', file: 'empty.test.mjs', why: 'the run alone did not load — it said last: ran nothing: No test files found, exiting with code 0' },
    ]);
    expect(said.map(evidenceLine)[0]).toBe('accepted as load: shown.test.mjs green alone — it said last: 3 passed (2s)');
  });

  // S259 (the owner, 2026-10-22: "yes file fix A"): six of ten tasks held "test unresolved" were one file red on the base
  // too. Each run says its failing cases as vitest does, `FAIL file > suite > case`; a planted one says it hit lib.mjs.
  // vitest 4 in a jailed check says the case's place too, `FAIL file:12:3 > suite > case` (#2349, 2026-10-28).
  // #1720 (8 failing cases with the change, 1 on the base) and #2300 (6 and 1) were held "test unresolved" as red on the
  // base too: a case green on the base is the change's, read from the base run's names or, where its FAIL line names
  // only its file, from that case run alone by name there (`red-alone.ts withCase`; the check's `$3` is the name).
  it('reached and red on the base too: based where every case it fails failed there too by name; a case green there, by name or run alone by name, is the worker’s; every case red alone, or none named with the change, is inconclusive', async () => {
    const said = (lines: Readonly<Record<string, readonly string[]>>): string =>
      ['case "$1" in', ...Object.entries(lines).map(([file, out]) => `  ${file}) printf '${out.map((l) => ` ${l}\\n`).join('')}' ;;`), 'esac', 'exit 1'].join('\n');
    const fails = (file: string, cases: readonly string[]): readonly string[] => [...cases.map((c) => `FAIL  ${file} > sums > ${c}`), `Tests  ${String(cases.length)} failed (${String(cases.length)})`];
    const located = ['FAIL  located.test.mjs:12:3 > sums > adds', 'Tests  1 failed (1)'];
    const unnamed = (file: string): readonly string[] => [`FAIL  ${file}`, 'Tests  1 failed (1)'];
    const head = said({ 'same.test.mjs': fails('same.test.mjs', ['adds']), 'more.test.mjs': fails('more.test.mjs', ['adds', 'takes']), 'bare.test.mjs': unnamed('bare.test.mjs'), 'located.test.mjs': located, 'old.test.mjs': fails('old.test.mjs', ['adds']), 'new.test.mjs': fails('new.test.mjs', ['adds', 'takes']) });
    const byName = ['if [ "$2" = --testNamePattern ]; then', '  case "$1:$3" in', "    'new.test.mjs:^sums takes$') printf ' Tests  1 passed (1)\\n'; exit 0 ;;", '  esac', "  printf ' Tests  1 failed (1)\\n'; exit 1", 'fi'].join('\n');
    const base = said({ 'same.test.mjs': fails('same.test.mjs', ['adds', 'takes']), 'more.test.mjs': fails('more.test.mjs', ['adds']), 'bare.test.mjs': unnamed('bare.test.mjs'), 'located.test.mjs': located, 'old.test.mjs': unnamed('old.test.mjs'), 'new.test.mjs': unnamed('new.test.mjs') });
    const planted = `${PLANTED}\n${head}`;
    const files = ['same.test.mjs', 'more.test.mjs', 'bare.test.mjs', 'located.test.mjs', 'old.test.mjs', 'new.test.mjs'];
    const at = await changed(Object.fromEntries(files.map((f) => [f, STALE])), { ...CHANGE, 'run.sh': `${planted}\n` }, { 'run.sh': `${byName}\n${base}\n` });
    const run = 'sh run.sh';
    const ruled = await throwProbe(git, at.repo, { ...at, check: { name: 'test', run }, files }, unjailed());
    expect(ruled).toEqual([
      { kind: 'based', file: 'same.test.mjs', base: at.base, run, cases: { head: ['same.test.mjs > sums > adds'], base: ['same.test.mjs > sums > adds', 'same.test.mjs > sums > takes'] } },
      { kind: 'reachable', file: 'more.test.mjs', hits: ['lib.mjs:2'], why: 'red on the base too, but only with the change: more.test.mjs > sums > takes' },
      { kind: 'inconclusive', file: 'bare.test.mjs', why: saidAfter('it reached the change, but it is red on the base too') },
      { kind: 'based', file: 'located.test.mjs', base: at.base, run, cases: { head: ['located.test.mjs > sums > adds'], base: ['located.test.mjs > sums > adds'] } },
      { kind: 'inconclusive', file: 'old.test.mjs', why: saidAfter('it reached the change, but it is red on the base too, and none of its failing cases ran green alone by name there') },
      { kind: 'reachable', file: 'new.test.mjs', hits: ['lib.mjs:2'], why: 'red on the base too, but only with the change: new.test.mjs > sums > takes' },
    ]);
  });

  // The 17-job matrix (2026-11-30, "add a --json flag"): a `node --test` file the change never touched was red the same
  // way on the base, and the change also added a README no throw can stand for. node names a failing case only under
  // `✖ failing tests:`, so no case was read on either side, the file was held "inconclusive" and the card blamed the task.
  it('node’s own runner, red the same way on the base, beside a change no throw covers whole: red there already', async () => {
    const at = await changed({ 'stale.test.mjs': STALE }, { ...CHANGE, 'README.md': '# sums\n' });
    const evidence = await throwProbe(git, at.repo, { ...at, check: NODE_TEST, files: ['stale.test.mjs'] }, unjailed());
    expect(evidence).toEqual([{ kind: 'based', file: 'stale.test.mjs', base: at.base, run: 'node --test', cases: { head: ['stale.test.mjs > it'], base: ['stale.test.mjs > it'] } }]);
    expect(ruling(evidence).kind).toBe('unrelated');
  });

  // 2026-11-15/16, bench task h-9bd19d7c: one case of `throwaway.test.ts` is red inside the jail on the base. The worker
  // that left that file alone was taken as "red on the base too"; the one that added three cases to it was sent back and
  // failed "refused it twice with the same output", 1.39M tokens on. A file the change touched is its own by the cases it
  // wrote, and the base is run once for the ones it did not — never for a file it wrote whole.
  describe('a failing test file the change itself touched', () => {
    const FILE = 'kept.test.mjs';
    const CASE = (title: string, body = 'assert.equal(1, 2);'): string => `test('${title}', () => {\n  ${body}\n});\n`;
    const SUITE = (...cases: readonly string[]): string => `import { test } from 'node:test';\nimport assert from 'node:assert';\n${cases.join('')}`;
    const ERROR = 'AssertionError: expected true to be false';
    /** What a run prints of the file, `file` where it runs: each failing case as vitest says it, under `error` — or a pass
     *  where none fails. */
    const prints = (cases: readonly string[], error = ERROR, file = FILE): string =>
      cases.length === 0 ? "printf ' Tests  1 passed (1)\\n'\nexit 0\n" : `printf '${cases.map((c) => ` FAIL  ${file} > sums > ${c}\\n${error}\\n`).join('')} Tests  ${String(cases.length)} failed (${String(cases.length)})\\n'\nexit 1\n`;
    const named = (c: string): string => `${FILE} > sums > ${c}`;
    /** The file as the change's: reached, and why — its own test, where nothing says more. */
    const charged = (why = 'the test is the change’s own'): Evidence => ({ kind: 'reachable', file: FILE, hits: ['lib.mjs:2'], why });
    type Sides<T> = { readonly base: T; readonly head: T };

    /** The probe of the file, each run counted: `text` is the file on each side — none on the base where it is new — and
     *  `said` what the check prints of it there; `from`, its name on the base, where the change renamed it. */
    const probed = async (text: Sides<string>, said: Sides<string>, from = FILE): Promise<{ readonly evidence: readonly Evidence[]; readonly base: string; readonly runs: number }> => {
      const at = await changed({}, { ...CHANGE, [FILE]: text.head, 'run.sh': `${PLANTED}\n${said.head}` }, { ...(text.base === '' ? {} : { [from]: text.base }), 'run.sh': said.base }, from === FILE ? {} : { [from]: FILE });
      const ran: string[] = [];
      const counting: Runs = (dir) => { const run = unjailed()(dir); return run.ok ? ok((c) => { ran.push(c.run); return run.value(c); }) : run; };
      return { evidence: await throwProbe(git, at.repo, { ...at, check: { name: 'test', run: 'sh run.sh' }, files: [FILE] }, counting), base: at.base, runs: ran.length };
    };
    const ADDED: Sides<string> = { base: SUITE(CASE('old')), head: SUITE(CASE('old'), CASE('new', 'assert.equal(1, 1);')) };

    // Walk 5's review: a renamed file was read on the base by its new name, which the base lacks, so it held no case and
    // was always the change's own; its run there names its cases by the old name. Both are the file's name there.
    it.each([
      { name: 'in place', text: ADDED, from: FILE },
      { name: 'in a file the change renamed', text: { base: ADDED.base, head: ADDED.base }, from: 'was.test.mjs' },
    ])('red before and after the same way, in a case the change did not write, $name: red on the base, never the change’s — one run there', async ({ text, from }) => {
      const { evidence, base, runs } = await probed(text, { base: prints(['old'], ERROR, from), head: prints(['old']) }, from);
      expect(evidence).toEqual([{ kind: 'based', file: FILE, base, run: 'sh run.sh', cases: { head: [named('old')], base: [named('old')] } }]);
      expect([ruling(evidence).kind, runs]).toEqual(['unrelated', 3]);
    });

    it.each([
      { name: 'green before, red after', said: { base: prints([]), head: prints(['old']) }, why: undefined },
      { name: 'red before with another error', said: { base: prints(['old'], 'TypeError: add is not a function'), head: prints(['old']) }, why: undefined },
      { name: 'red before, and a case the change added red too', said: { base: prints(['old']), head: prints(['old', 'new']) }, why: `red on the base too, but only with the change: ${named('new')}` },
    ])('$name: the change’s, as it was — the base asked once', async ({ said, why }) => {
      const { evidence, runs } = await probed(ADDED, said);
      expect(evidence).toEqual([charged(why)]);
      expect([ruling(evidence).kind, runs]).toEqual(['worker', 3]);
    });

    it.each([
      { name: 'a case the change rewrote', text: { base: SUITE(CASE('old')), head: SUITE(CASE('old', 'assert.equal(1, 3);')) } },
      { name: 'a file the change added', text: { base: '', head: SUITE(CASE('old')) } },
    ])('$name, red: the change’s own whatever the base says of that name, and the base is not run', async ({ text }) => {
      const { evidence, runs } = await probed(text, { base: prints(['old']), head: prints(['old']) });
      expect([evidence, runs]).toEqual([[charged()], 2]);
    });
  });
});

// S156 (2026-10-16): every probe of the owner's said "the planted run did not load". The task's checkout lives under
// Briefy's home, the throwaways were cut from it and linked its packages from there, and the jail reads nothing there.
describe('the probe on a task whose checkout lives under Briefy’s home', () => {
  const TEST = (body: string): string => `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { one } from 'dep';\nimport { add } from './lib.mjs';\ntest('it', () => {\n  ${body}\n});\n`;
  const LIB = (op: string): string => `export const add = (a, b) => {\n  const sum = a ${op} b;\n  return sum;\n};\n`;

  /** The owner's repo, with no packages, and a task's checkout of its head under Briefy's home, which installed `dep`. */
  const owned = async (): Promise<{ readonly repo: string; readonly worktree: string; readonly base: string }> => {
    const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'probe-')));
    await writeFile(join(repo, '.briefy.json'), '{"checks":[{"name":"test","run":"node --test"}]}\n');
    await writeFile(join(repo, 'lib.mjs'), LIB('+'));
    await writeFile(join(repo, 'add.test.mjs'), TEST('assert.equal(add(one, 2), 3);'));
    await writeFile(join(repo, 'stale.test.mjs'), TEST('assert.equal(one, 2);'));
    commitAll(repo, 'base');
    const base = gitIn(repo, ['rev-parse', 'HEAD']);
    await writeFile(join(repo, 'lib.mjs'), LIB('-'));
    commitAll(repo, 'head');
    mkdirSync(paths.worktrees, { recursive: true });
    const worktree = join(mkdtempSync(join(paths.worktrees, 'probe-')), 'app');
    gitIn(repo, ['worktree', 'add', '--detach', worktree, 'HEAD']);
    const dep = join(worktree, 'node_modules', 'dep');
    await mkdir(dep, { recursive: true });
    await writeFile(join(dep, 'package.json'), '{"name":"dep","type":"module","main":"index.mjs"}\n');
    await writeFile(join(dep, 'index.mjs'), 'export const one = 1;\n');
    await writeFile(join(worktree, 'node_modules', '.package-lock.json'), '{}\n');
    return { repo, worktree, base };
  };

  /** The probe of a task on it, its row naming the repo or not, by `runs`: real counts, and no package `runs` saw read
   *  from under Briefy's home. */
  const probed = async (o: { readonly named: boolean; readonly runs?: Runs; readonly seen?: readonly string[] }): Promise<void> => {
    const at = await owned();
    const store = openStore(':memory:');
    if (!store.ok) throw store.error;
    const id = store.value.addTask('probe', 'implement');
    if (!id.ok) throw id.error;
    store.value.updateTask(id.value, { worktree: at.worktree, base: at.base, ...(o.named ? { repo: at.repo } : {}) });
    const said = await probeOn(store.value, o.runs)(id.value, [{ name: 'test', failing: ['add.test.mjs', 'stale.test.mjs'] }]);
    expect(said).toEqual([REACHED, redThere('stale.test.mjs', at.base)]);
    const home = real(paths.home);
    expect((o.seen ?? []).filter((p) => p.startsWith(home))).toEqual([]);
    expect(gitIn(at.repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gmu)).toHaveLength(2);
  };

  it.each([true, false])('cuts its throwaways from the repo it belongs to — the row names it: %s', async (named) => {
    const seen: string[] = [];
    await probed({ named, runs: unjailed(seen), seen });
    expect(seen.length).toBeGreaterThan(0);
  });
  // The same in the probe's own jail, which reads nothing under Briefy's home: host only, as above.
  onHost('loads its tests in the probe’s own jail', () => probed({ named: true }));
});

// #2590 review: named loader failures need a head/base comparison even when no changed path can take a throw.
describe.each(['package.json', 'frames/board.svg'])('named failing test with only %s changed', (path) => {
  afterEach(() => vi.restoreAllMocks());
  it.each([
    { baseLoads: false, expectedKind: 'startup', expectedRuling: 'unrelated' },
    { baseLoads: true, expectedKind: 'startup-regression', expectedRuling: 'worker' },
  ])('compares loading before the no-code return: base loads $baseLoads → $expectedKind / $expectedRuling', async ({ baseLoads, expectedKind, expectedRuling }) => {
    const file = 'loader.test.mjs';
    const missing = "Error: Cannot find package 'schema-runtime'";
    const released: string[] = [];
    const checkout = vi.spyOn(throwaway, 'checkoutAt').mockImplementation((_git, _repo, ref) => Promise.resolve(ok({
      dir: `/loader-comparison/${ref}`,
      drop: () => {
        released.push(ref);
        return Promise.resolve();
      },
    })));
    const diff: Git<string> = (_repo, args) => Promise.resolve(args.includes('--name-only') ? ok(`${path}\0`) : err('non-code patches must not be read'));
    const selected: { readonly dir: string; readonly run: string }[] = [];
    const runs: Runs = (dir) => ok((check) => {
      selected.push({ dir, run: check.run });
      const starts = dir === '/loader-comparison/base' && baseLoads;
      return Promise.resolve({ name: check.name, ok: starts, evidence: starts ? 'Tests  1 passed (1)' : missing });
    });

    const evidence = await throwProbe(diff, '/fixture', {
      head: 'head',
      base: 'base',
      check: { name: 'test', run: 'unit-check' },
      files: [file],
    }, runs);

    expect(evidence).toEqual([{ kind: expectedKind, file, base: 'base', error: missing }]);
    expect(ruling(evidence).kind).toBe(expectedRuling);
    expect(evidence.map(evidenceLine)).toEqual([baseLoads
      ? `loader.test.mjs: tests started on the base base, but could not start with the change: ${missing}`
      : `tests could not start here: ${missing}`]);
    expect(selected).toEqual([
      { dir: '/loader-comparison/head', run: "unit-check 'loader.test.mjs'" },
      { dir: '/loader-comparison/base', run: "unit-check 'loader.test.mjs'" },
    ]);
    expect(checkout.mock.calls.map((call) => call[2])).toEqual(['head', 'base']);
    expect(released).toEqual(['head', 'base']);
  });
});

// A successful exit that counted no tests still needs the base comparison when no changed code can take a throw.
describe('a no-code change whose head exits zero', () => {
  afterEach(() => vi.restoreAllMocks());
  type Output = { readonly ok: boolean; readonly evidence: string };
  const compare = async (head: Output, base: Output, paths = 'package.json\0', files: readonly string[] = ['loader.test.mjs']) => {
    const selected: { readonly ref: string; readonly run: string }[] = [];
    const released: string[] = [];
    const diff: Git<string> = (_repo, args) => Promise.resolve(ok(args.includes('--name-only') ? paths : ''));
    vi.spyOn(throwaway, 'checkoutAt').mockImplementation((_git, _repo, ref) => {
      const drop = () => { released.push(ref); return Promise.resolve(); };
      return Promise.resolve(ok({ dir: `/loading/${ref}`, drop }));
    });
    const runs: Runs = (dir) => ok((check) => {
      const ref = dir.endsWith('/head') ? 'head' : 'base';
      selected.push({ ref, run: check.run });
      const output = ref === 'head' ? head : base;
      return Promise.resolve({ name: check.name, ...output });
    });
    const evidence = await throwProbe(diff, '/repo', { head: 'head', base: 'base', check: { name: 'test', run: 'unit-check' }, files }, runs);
    return { evidence, selected, released };
  };

  it('shows an unavailable empty state when neither no-code revision loads a test', async () => {
    const ran = await compare(
      { ok: true, evidence: 'No test files found, exiting with code 0' },
      { ok: true, evidence: 'No test files found, exiting with code 0' },
    );
    expect(ran.evidence.map((e) => e.kind)).toEqual(['unavailable']);
    expect(ran.selected.map((s) => s.ref)).toEqual(['head', 'base']);
    expect(ran.evidence.map(evidenceLine).join('\n')).toContain('No test files found, exiting with code 0');
    expect(ruling(ran.evidence).kind).toBe('unchecked');
  });

  // A green run in a dialect `loadedRunOf` cannot count is load without the base (review of task #2686): playwright,
  // go and rspec say they ran tests without a count read here. A green run that counted tests did load too, whatever
  // words its test names or logs say (review of fix #2754).
  it.each([
    ['3 passed (2s)', null],
    ['ok example.com/pkg  0.01s', null],
    ['3 examples, 0 failures', null],
    ['✓ parse > rejects with SyntaxError\n Tests  3 passed (3)', 3],
    ['warn: Failed to load config, using defaults\n Tests  3 passed (3)', 3],
  ])('accepts a green "%s" alone as load when only docs changed', async (said, passed) => {
    const ran = await compare({ ok: true, evidence: said }, { ok: false, evidence: 'Error: the base must not run' }, 'README.md\0');
    expect(ran.evidence.map((e) => (e.kind === 'load' ? { ...e, ran: e.ran?.passed ?? null } : e))).toEqual([{ kind: 'load', file: 'loader.test.mjs', ran: passed, output: said }]);
    expect(ran.selected.map((s) => s.ref)).toEqual(['head']);
  });

  // A run that counted its tests loaded, whatever a test's name or log says (review of goal g171).
  it.each(['✓ rejects with SyntaxError', 'stderr | Failed to load config, using defaults'])('accepts a counted green run that says "%s" as load when only docs changed', async (said) => {
    const output = `${said}\n Tests  3 passed (3)`;
    const ran = await compare({ ok: true, evidence: output }, { ok: false, evidence: 'Error: the base must not run' }, 'README.md\0');
    expect(ran.selected.map((s) => s.ref)).toEqual(['head']);
    expect(ran.evidence.map(evidenceLine)).toEqual(['accepted as load: loader.test.mjs green alone, 3 passed']);
  });

  it('reports a zero-exit head loader error to the caller when the no-code base loads', async () => {
    const error = "Error: Cannot find package 'schema-runtime'";
    const ran = await compare({ ok: true, evidence: error }, { ok: true, evidence: 'Tests  1 passed (1)' });
    expect(ran.evidence).toEqual([{ kind: 'startup-regression', file: 'loader.test.mjs', base: 'base', error }]);
    expect(ran.evidence.map(evidenceLine)).toEqual([
      `loader.test.mjs: tests started on the base base, but could not start with the change: ${error}`,
    ]);
  });

  it('refuses to attribute an unusable base run even when the no-code head exits zero', async () => {
    const ran = await compare(
      { ok: true, evidence: 'No test files found' },
      { ok: false, evidence: 'Error: test runner is missing' },
    );
    expect(ran.evidence.map(evidenceLine).join('\n')).toContain('Error: test runner is missing');
    expect(ruling(ran.evidence).kind).toBe('unchecked');
  });

  it('compares a selected file on both revisions when only an SVG changed and no test was counted at the head', async () => {
    const ran = await compare(
      { ok: true, evidence: 'No test files found' },
      { ok: true, evidence: 'Tests  1 passed (1)' },
      'frames/board.svg\0',
      ["loader's.test.mjs"],
    );
    expect(ran.selected).toEqual([
      { ref: 'head', run: "unit-check 'loader'\\''s.test.mjs'" },
      { ref: 'base', run: "unit-check 'loader'\\''s.test.mjs'" },
    ]);
    expect(ran.evidence).toEqual([{ kind: 'startup-regression', file: "loader's.test.mjs", base: 'base', error: 'No test files found' }]);
    expect(ran.released).toEqual(['head', 'base']);
  });

  it('carries typed evidence across the no-code loader boundary into a worker ruling', async () => {
    const ran = await compare(
      { ok: true, evidence: 'No test files found' },
      { ok: false, evidence: 'FAIL loader.test.mjs > loads\nTests  1 failed (1)' },
    );
    const evidence: readonly Evidence[] = ran.evidence;
    const verdict: Ruling = ruling(evidence);
    expect(verdict).toEqual({
      kind: 'worker',
      evidence: [{ kind: 'startup-regression', file: 'loader.test.mjs', base: 'base', error: 'No test files found' }],
    });
  });
});

// The merge must keep goal ownership and unavailable-probe recourse together: neither alone covers this refusal.
describe('the probe behind a refused report', () => {
  afterEach(() => vi.restoreAllMocks());
  it('keeps goal ownership and matching base setup failures beside the remaining checks', async () => {
    const h = recordedHarness();
    const root = await tempDir();
    const [origin = '', introduced = '', base = '', head = ''] = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40));
    const goal = h.store.addGoal('repair arithmetic');
    if (!goal.ok) throw goal.error;
    h.store.updateGoal(goal.value, { branch: 'goal/sums', base: origin });
    for (const id of ['1', '2']) {
      h.store.ensureTask(id, 'repair arithmetic', 'implement');
      h.store.updateTask(id, { goalId: goal.value, state: 'running', repo: '/fixture', worktree: join(root, head), base });
    }
    h.bus.emit({ type: 'task.created', taskId: '2', brief: 'repair arithmetic', compiled: null, files: ['sum.test.mjs'] });

    const check = { name: 'test', run: 'unit-runner' };
    const diff = 'diff --git a/lib.mjs b/lib.mjs\n--- a/lib.mjs\n+++ b/lib.mjs\n@@ -2 +2 @@\n-  return 1;\n+  return 2;\n';
    vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
      if (args.includes('diff')) return Promise.resolve(ok(args.includes('--name-only') ? 'lib.mjs\0' : diff));
      if (args.includes('--first-parent')) return Promise.resolve(ok(`${base}\n${introduced}`));
      if (args[0] === 'rev-list') return Promise.resolve(ok(`${introduced} ${origin}`));
      if (args[0] === 'rev-parse') return Promise.resolve(ok(args[1] === 'HEAD' ? head : origin));
      return Promise.resolve(err(`unexpected git call: ${args.join(' ')}`));
    });
    vi.spyOn(checks, 'taskChecks').mockResolvedValue(ok({ ref: base, checks: [check] }));
    vi.spyOn(checks, 'taskDiffBase').mockResolvedValue(ok(base));
    vi.spyOn(throwaway, 'checkoutAt').mockImplementation(async (_git, _repo, ref) => {
      const dir = join(root, ref);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'lib.mjs'), 'export const sum = () => {\n  return 2;\n};\n');
      return ok({ dir, drop: () => Promise.resolve() });
    });

    const missing = "Error: Cannot find package 'probe-only-dependency'";
    const red = 'FAIL sum.test.mjs > arithmetic > adds\nAssertionError: expected 3, received 2\nTests  1 failed (1)';
    const runs: Runs = (dir) => ok(async (c) => {
      if (c.run.includes('unloaded.test.mjs')) return { name: c.name, ok: false, evidence: missing };
      if (basename(dir) === origin) return { name: c.name, ok: true, evidence: 'Tests  1 passed (1)' };
      const planted = (await readFile(join(dir, 'lib.mjs'), 'utf8')).includes('briefy-throw');
      return { name: c.name, ok: false, evidence: planted ? 'Error: briefy-throw-probe:lib.mjs:2\nTests  1 failed (1)' : red };
    });
    const { judge, asked } = judgeSaying({ recourse: { kind: 'accept', why: 'the remaining check is unrelated' } });
    const report = reportSchema.parse({ kind: 'report', summary: 'fixed arithmetic', changes: [{ path: 'lib.mjs', kind: 'modified', note: 'repair arithmetic' }] });
    try {
      const next = await afterRefusal({ ...h, judge, probe: probeOn(h.store, runs), nobodyAsked: () => true }, { taskId: '1', line: 'repair arithmetic' }, {
        report,
        v: { passed: false, checks: [
          { name: 'test', ok: false, tests: true, failing: ['sum.test.mjs', 'unloaded.test.mjs'], evidence: red },
          { name: 'typecheck', ok: false, evidence: 'TS2322: unrelated existing error' },
        ] },
      }, { retries: 0, refused: '' });

      expect(asked.recourse.map((ask) => ask.failed)).toEqual([[{ name: 'typecheck', tail: 'TS2322: unrelated existing error' }]]);
      expect(next).toMatchObject({ outcome: { ok: true } });
      if (!('outcome' in next) || !next.outcome.ok) throw new Error('normal checks did not accept the report');
      expect(next.outcome.value.notes).toContain('#2 owns the remaining red in sum.test.mjs');
      expect(next.outcome.value.decisions).toContain(`tests could not start here: ${missing}`);
      expect(next.outcome.value.notes).toContain(`introduced by ${introduced}`);
      expect(next.outcome.value.notes).toContain('expected 3, received 2');
      expect(h.seen.filter((event) => event.type === 'question.asked')).toEqual([]);
    } finally {
      h.store.close();
    }
  });
});
