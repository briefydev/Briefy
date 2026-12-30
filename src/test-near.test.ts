import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { browserLane, culpritsOf, evalsReached, hookProofs, importersOf, JAIL_LOG, keepDurations, nearTests, reaching, suspects, testDurations } from './test-near.js';
import { failureLines, testRunOf, unclocked } from './core/check-words.js';
import { planned } from './harness/verify-scope.js';
import { commitFiles, fixtureRepo, tempDir } from './workers/fixture.js';
import { insideJail } from './workers/jail-fixture.js';
import { taskTests } from '../scripts/near.mjs';
import { ciDurations } from '../scripts/ci-times.js';
import ShardsByTime, { jobsOf, ofJob, TIMES_FILE, timesIn } from '../scripts/test-shards.js';

/** A small repo: a hub, a leaf, the leaf's own test, and tests one and two steps out. */
const FILES: Readonly<Record<string, string>> = {
  'src/core/hub.ts': `export const hub = 1;`,
  'src/ui/leaf.ts': `import { hub } from '../core/hub.js';\nexport const leaf = hub;`,
  'src/ui/leaf.test.ts': `import { leaf } from './leaf.js';`,
  'src/ui/panel.ts': `export * from './leaf.js';`,
  'src/ui/panel.test.ts': `import { panel } from './panel.js';`,
  'src/core/hub.test.ts': `vi.mock('./hub.js'); const m = await import('./hub.js');`,
  'src/far/far.test.ts': `import { hub } from '../core/index.js';`,
  'src/core/index.ts': `export { hub } from './hub.js';`,
  'src/alone.test.ts': `import { x } from 'vitest';`,
};
const graph = importersOf(Object.keys(FILES), (f) => FILES[f] ?? '');
const known = (f: string): boolean => f in FILES;

describe('the tests nearest a change', () => {
  it('reads from, export from, dynamic import and vi.mock, .js as .ts and a folder as its index', () => {
    expect([...(graph.get('src/core/hub.ts') ?? [])].sort()).toEqual(['src/core/hub.test.ts', 'src/core/index.ts', 'src/ui/leaf.ts']);
    expect([...(graph.get('src/core/index.ts') ?? [])]).toEqual(['src/far/far.test.ts']);
    expect(graph.has('vitest')).toBe(false);
  });

  it('reads vi.importActual, a template as every file that fits it, and the extension’s build as all it is built from', () => {
    const build = ['extension', 'dist'].join('/');
    const files: Readonly<Record<string, string>> = {
      'extension/one.ts': '', 'extension/shown.css': '', 'extension/safari/app.html': '', 'src/core/hub.ts': '',
      'src/browser/loaded.test.ts': 'const load = (name: string) => vi.importActual<Extension>(`../../extension/${name}.ts`);',
      'src/core/hub.test.ts': `await vi.importActual('./hub.js');`,
      'src/core/any.test.ts': 'await import(`./${name}.js`);',
      'src/evals/stand.ts': `const EXTENSION = resolve('${build}');`,
      'src/browser/page.test.ts': `import { onStand } from '../evals/stand.js';`,
      'src/clients/look.test.ts': `readFileSync('extension/shown.css', 'utf8');`,
    };
    const g = importersOf(Object.keys(files), (f) => files[f] ?? '');
    const near = (f: string): readonly string[] => nearTests([f], g, (k) => k in files, { max: 10, ms: Infinity, durations: new Map(), estimate: 1 }).picked;
    expect(near('extension/one.ts')).toEqual(['src/browser/loaded.test.ts', 'src/browser/page.test.ts']);
    expect(near('extension/shown.css')).toEqual(['src/clients/look.test.ts', 'src/browser/page.test.ts']);
    expect(near('extension/safari/app.html')).toEqual([]);
    expect([...near('src/core/hub.ts')].sort()).toEqual(['src/core/any.test.ts', 'src/core/hub.test.ts']);
  });

  it('puts a changed test first, then the changed file’s twin, then its importers, then theirs', () => {
    const { picked, left } = nearTests(['src/alone.test.ts', 'src/ui/leaf.ts'], graph, known, { max: 10, ms: Infinity, durations: new Map(), estimate: 1 });
    expect(picked).toEqual(['src/alone.test.ts', 'src/ui/leaf.test.ts', 'src/ui/panel.test.ts']);
    expect(left).toBe(0);
  });

  // The test rule too, for a changed test file: a red-suspects test ran bash in the jail, and main went red at 473aa844e
  // because no near pick ran the rule.
  it('selects the daemon loop ratchet for daemon sources and the test rule for a changed test file, never otherwise', () => {
    const files: Readonly<Record<string, string>> = {
      ...FILES,
      'src/daemon.ts': `import type { hub } from './core/index.js'; import('./entry.js');`,
      'src/entry.ts': `import './core/hub.js';`,
      'src/daemon-loop.test.ts': '',
      'src/test-policy.test.ts': '',
    };
    const g = importersOf(Object.keys(files), (f) => files[f] ?? '');
    const exists = (f: string): boolean => f in files;
    const budget = { max: 1, ms: 1, durations: new Map<string, number>(), estimate: 1 };
    for (const changed of ['src/daemon.ts', 'src/core/hub.ts', 'src/core/index.ts', 'src/entry.ts']) {
      expect(taskTests([changed], g, exists, budget).picked, changed).toEqual(['src/daemon-loop.test.ts']);
    }
    expect(taskTests(['src/ui/leaf.ts'], g, exists, budget)).toEqual({ picked: ['src/ui/leaf.test.ts'], left: 1, leftOut: ['src/ui/panel.test.ts'] });
    expect(taskTests(['src/core/hub.test.ts'], g, exists, budget)).toEqual({ picked: ['src/test-policy.test.ts'], left: 1, leftOut: ['src/core/hub.test.ts'] });
    // A test rule timed over the whole budget (154 s in a loaded jail, 2026-10-29) still leaves the changed test its run.
    expect(taskTests(['src/core/hub.test.ts'], g, exists, { ...budget, max: 2, ms: 2, durations: new Map([['src/test-policy.test.ts', 3]]) }))
      .toEqual({ picked: ['src/core/hub.test.ts'], left: 1, leftOut: ['src/test-policy.test.ts'] });
    expect(taskTests(['README.md'], g, exists, budget)).toEqual({ picked: [], left: 0, leftOut: [] });
    const all = taskTests(['src/core/hub.ts', 'src/entry.ts', 'src/daemon-loop.test.ts'], g, exists, { ...budget, max: Infinity, ms: Infinity });
    expect(all.picked).toEqual(['src/daemon-loop.test.ts', 'src/test-policy.test.ts', 'src/core/hub.test.ts', 'src/far/far.test.ts', 'src/ui/leaf.test.ts', 'src/ui/panel.test.ts']);
    expect(all.left).toBe(0);
  });

  it('keeps the count bound without durations and estimates unmeasured files within the time budget', () => {
    const { picked, left } = nearTests(['src/core/hub.ts'], graph, known, { max: 2, ms: Infinity, durations: new Map(), estimate: 1 });
    expect(picked).toEqual(['src/core/hub.test.ts', 'src/far/far.test.ts']);
    expect(left).toBe(2);
    expect(nearTests(['src/core/hub.ts'], graph, known, { max: 10, ms: 4, durations: new Map([['src/core/hub.test.ts', 3]]), estimate: 2 }))
      .toEqual({ picked: ['src/core/hub.test.ts'], left: 3, leftOut: ['src/far/far.test.ts', 'src/ui/leaf.test.ts', 'src/ui/panel.test.ts'] });
  });

  // 2026-10-28/29: the test rule goes first for any changed test file, its newest jail timing was 154 s against the
  // 120 s task budget, and the walk stopped at it — no file picked, and seven tasks and a goal check failed "no test
  // files fit the near budget" while their own tests fit.
  it('skips a file the whole budget cannot hold and goes on, and never picks nothing where a test is near', () => {
    const budget = { max: 10, ms: 120_000, durations: new Map([['src/alone.test.ts', 154_000], ['src/ui/leaf.test.ts', 3_000], ['src/ui/panel.test.ts', 5_000]]), estimate: 16_666 };
    expect(nearTests(['src/alone.test.ts', 'src/ui/leaf.ts'], graph, known, budget)).toEqual({ picked: ['src/ui/leaf.test.ts', 'src/ui/panel.test.ts'], left: 1, leftOut: ['src/alone.test.ts'] });
    expect(nearTests(['src/alone.test.ts', 'src/ui/leaf.ts'], graph, known, { ...budget, ms: 2_000 })).toEqual({ picked: ['src/ui/leaf.test.ts'], left: 2, leftOut: ['src/alone.test.ts', 'src/ui/panel.test.ts'] });
    expect(nearTests(['README.md'], graph, known, budget)).toEqual({ picked: [], left: 0, leftOut: [] });
  });

  it.each([1, undefined])('prioritizes a local test with duration %s among tests of several same-folder importers', (duration) => {
    const far = Array.from({ length: 40 }, (_, i) => `src/engine/f${String(i).padStart(2, '0')}.test.ts`);
    const files: Readonly<Record<string, string>> = {
      'src/ui/change.ts': '',
      'src/ui/pane.ts': `export * from './change.js';`,
      'src/ui/parts.ts': `export * from './change.js';`,
      'src/engine/direct.test.ts': `import '../ui/change.js';`,
      ...Object.fromEntries(far.map((f) => [f, `import '../ui/parts.js';`])),
      'src/ui/fast.test.ts': `import './pane.js';`,
    };
    const g = importersOf(Object.keys(files), (f) => files[f] ?? '');
    const durations = new Map<string, number>([...far.map((f) => [f, 100] as const), ['src/engine/direct.test.ts', 2]]);
    if (duration !== undefined) durations.set('src/ui/fast.test.ts', duration);
    const budget = { max: 100, ms: 2 + (duration ?? 16_666), durations, estimate: 16_666 };
    expect(nearTests(['src/ui/change.ts'], g, (f) => f in files, budget))
      .toEqual({ picked: ['src/engine/direct.test.ts', 'src/ui/fast.test.ts'], left: 40, leftOut: far });
    expect(nearTests(['src/ui/change.ts'], g, (f) => f in files, { ...budget, max: 1 }))
      .toEqual({ picked: ['src/engine/direct.test.ts'], left: 41, leftOut: ['src/ui/fast.test.ts', ...far] });

    // A broad test can start importing the change directly, filling the first ring before local twins are reached.
    const crowded: Readonly<Record<string, string>> = {
      ...files,
      'src/ui/pane.test.ts': `import './pane.js';`,
      ...Object.fromEntries(far.map((f) => [f, `import '../ui/change.js'; import '../ui/parts.js';`])),
    };
    const crowdedGraph = importersOf(Object.keys(crowded), (f) => crowded[f] ?? '');
    if (duration !== undefined) durations.set('src/ui/pane.test.ts', duration);
    expect(nearTests(['src/ui/change.ts'], crowdedGraph, (f) => f in crowded, budget))
      .toEqual({ picked: ['src/ui/pane.test.ts', 'src/engine/direct.test.ts'], left: 41, leftOut: [...far, 'src/ui/fast.test.ts'] });
  });

  it.each([
    { changed: ['src/ui/screens/live-worker.ts'] },
    { changed: ['src/ui/screens/live-worker.ts', 'src/ui/screens/tool-rows.ts'] },
  ])('keeps the real S231 turn-fold test within the budget without a measurement ($changed)', ({ changed }) => {
    const root = join(import.meta.dirname, '..');
    const files = ['src', 'scripts', 'extension'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => `${dir}/${f}`));
    const known = new Set(files);
    const g = importersOf(files, (f) => readFileSync(join(root, f), 'utf8'));
    // Two minutes, far under the pick's own budget (`near.mts` NEAR_TESTS_MS): the test nearest the change comes first.
    const { picked } = nearTests(changed, g, (f) => known.has(f),
      { max: Infinity, ms: 120_000, durations: new Map(), estimate: 16_666, floor: 16_666 });
    expect(picked).toContain('src/ui/screens/turn-fold.test.ts');
  });

  // S261: #1218's tester.test.ts took 49 s in a task's jail, and its check, picked to host timings and the floor, hit
  // the five-minute cap four times.
  it('costs a file at its jail time, the rest at their host time times the jail’s median ratio, within 240 s', () => {
    const tests = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `src/jailed/${n}.test.ts`);
    const files: Readonly<Record<string, string>> = { 'src/jailed/change.ts': '', ...Object.fromEntries(tests.map((t) => [t, `import './change.js';`])) };
    const g = importersOf(Object.keys(files), (f) => files[f] ?? '');
    // a: 49 s in the jail, 5 s on the host. b, c, d and f: 5 s on the host, 49 s at that ratio. e: never timed, 16.7 s.
    const host = new Map(tests.filter((t) => !t.endsWith('/e.test.ts')).map((t) => [t, 5_000]));
    const budget = { max: Infinity, ms: 240_000, durations: host, estimate: 16_666, floor: 16_666 };
    expect(nearTests(['src/jailed/change.ts'], g, (f) => f in files, { ...budget, jail: new Map([['src/jailed/a.test.ts', 49_000]]) }))
      .toEqual({ picked: tests.slice(0, 5), left: 1, leftOut: tests.slice(5) });
    // Nothing timed in the jail: host time or the floor, as before.
    expect(nearTests(['src/jailed/change.ts'], g, (f) => f in files, { ...budget, jail: new Map() })).toEqual({ picked: tests, left: 0, leftOut: [] });
  });

  describe('a CI log’s per-file times', () => {
    /** A file's line as vitest prints it on CI, after what `gh` and CI put before it. */
    const line = (before: string, file: string, ms: number, esc = '\x1b'): string =>
      `${before}2026-12-27T07:44:01.1968174Z  ${esc}[32m✓${esc}[39m ${file} ${esc}[2m(${esc}[22m${esc}[2m3 tests${esc}[22m${esc}[2m)${esc}[22m${esc}[33m ${String(ms)}${esc}[2mms${esc}[22m${esc}[39m`;
    const by = (job: string): string => `${job} (ubuntu-24.04)\tRun the tests\t`;

    it.each([['as it is', '\x1b'], ['as two characters', '^[']])('are read where gh writes the escape character %s', (_how, esc) => {
      const log = [line(by('tests 1/8'), 'src/a.test.ts', 110562, esc), `${by('tests 1/8')}2026-12-27T07:44:02.1968174Z stdout`, line(by('tests 2/8'), 'src/b.test.ts', 48, esc)].join('\n');
      expect([...ciDurations(log)]).toEqual([['src/a.test.ts', 110562], ['src/b.test.ts', 48]]);
    });

    it('are those of the jobs that run a part of the suite, wherever another job that ran the same file stands', () => {
      const part = line(by('tests 1/8'), 'src/a.test.ts', 12), other = line(by('cli-hooks'), 'src/a.test.ts', 344000);
      for (const log of [[part, other], [other, part]]) expect([...ciDurations(log.join('\n'))]).toEqual([['src/a.test.ts', 12]]);
      expect(ciDurations(other).size).toBe(0);
    });

    it('are all counted where the log names no job', () => {
      expect([...ciDurations([line('', 'src/a.test.ts', 12), line('\uFEFF', 'src/b.test.ts', 7), ' ✓ src/c.test.ts (1 test) 5ms'].join('\n'))]).toEqual([['src/a.test.ts', 12], ['src/b.test.ts', 7], ['src/c.test.ts', 5]]);
    });
  });

  it('keeps a task check’s per-file times where testDurations reads them back, the newest 200', async () => {
    const dir = join(await tempDir(), 'logs');
    keepDurations('\x1b[32m ✓ src/a.test.ts (2 tests) 49146ms\x1b[39m\n ❯ src/b.test.tsx (1 test | 1 failed) 2.5ms\n Test Files  1 failed | 1 passed (2)\n', dir);
    keepDurations(' Test Files  no file finished\n', dir);
    const [kept = '', ...more] = readdirSync(dir);
    expect([kept, more]).toEqual([expect.stringMatching(JAIL_LOG), []]);
    expect([...testDurations(readFileSync(join(dir, kept), 'utf8'))]).toEqual([['src/a.test.ts', 49146], ['src/b.test.tsx', 2.5]]);
    for (let i = 0; i < 204; i += 1) keepDurations(' ✓ src/a.test.ts (1 test) 1ms\n', dir);
    expect(readdirSync(dir)).toHaveLength(200);
  });

  it('reads colored, singular, failed, zero and fractional per-file timings, ignoring unrelated lines', () => {
    expect([...testDurations('\x1b[32m ✓ src/a.test.ts (2 tests) 10ms\x1b[39m\n ❯ src/b.test.tsx (1 test | 1 failed) 2.5ms\n ✓ src/c.test.ts (1 test) 0ms\n ✓ src/missing.test.ts (1 test)\n Duration 10ms\nstdout | src/noise.test.ts > 10ms\n')])
      .toEqual([['src/a.test.ts', 10], ['src/b.test.tsx', 2.5], ['src/c.test.ts', 0]]);
  });

  it('names nothing for a file no test reaches, and skips a deleted test', () => {
    expect(nearTests(['README.md', 'src/gone.test.ts'], graph, known, { max: 10, ms: Infinity, durations: new Map(), estimate: 1 }).picked).toEqual([]);
  });

  // …and a red merge-queue round's nearest culprits (2026-10-27): it was halved blind, and `suspects` named four of five
  // entries for a red test that imports half the harness. The likeliest changed the red test or a file it imports.
  it('names the merges whose change reaches a red file, and the nearest of them as a red round’s culprits', () => {
    const merges = [
      { id: 'a1', changed: ['src/ui/panel.ts'] },
      { id: 'b2', changed: ['src/core/hub.ts'] },
      { id: 'c3', changed: ['README.md'] },
    ];
    expect(suspects(merges, ['src/far/far.test.ts'], graph, known)).toEqual(['b2']);
    expect(suspects(merges, ['src/ui/panel.test.ts'], graph, known)).toEqual(['a1', 'b2']);
    expect(culpritsOf(merges, ['src/ui/panel.test.ts'], graph)).toEqual(['a1']);
    expect(culpritsOf([...merges, { id: 'e5', changed: ['src/ui/panel.test.ts'] }], ['src/ui/panel.test.ts'], graph)).toEqual(['a1', 'e5']);
    expect(culpritsOf(merges, ['src/far/far.test.ts'], graph)).toEqual(['b2']);
    expect(culpritsOf(merges, ['src/alone.test.ts'], graph)).toEqual([]);
    // A known red run first names only an entry that changed the test or a file it imports (`gate.sh known_first`).
    expect([culpritsOf(merges, ['src/ui/panel.test.ts'], graph, 1), culpritsOf(merges, ['src/far/far.test.ts'], graph, 1)]).toEqual([['a1'], []]);
  });

  it('names the changed files that reach a target through what imports them, and none that do not', () => {
    expect(reaching(['src/core/hub.ts', 'src/ui/panel.ts', 'README.md'], graph, ['src/far/far.test.ts'])).toEqual(['src/core/hub.ts']);
    expect(reaching(['src/ui/leaf.ts'], graph, ['src/ui/leaf.ts'])).toEqual(['src/ui/leaf.ts']);
    expect(reaching(['src/alone.test.ts', 'docs/x.md'], graph, ['src/ui/panel.test.ts'])).toEqual([]);
  });

  it('runs the screen evals for a change to their own files, or to what their run.ts imports, and for nothing else', () => {
    const EVALS: Readonly<Record<string, string>> = {
      'src/evals/e44/run.ts': `import { screenOf } from '../../ui/screens/index.js';`,
      'src/evals/e63/run.ts': `import { paintRow } from '../../ui/paint/paint.js';`,
      'src/ui/screens/index.ts': `export * from './k3.js';`,
      'src/ui/screens/k3.ts': `export const k3 = 1;`,
      'src/ui/paint/paint.ts': `export const paintRow = 1;`,
      'src/harness/tasks.ts': `export const tasks = 1;`,
    };
    const g = importersOf(Object.keys(EVALS), (f) => EVALS[f] ?? '');
    const names = ['e44', 'e63'];
    expect(evalsReached(['src/ui/screens/k3.ts', 'src/harness/tasks.ts'], g, names)).toEqual(['src/ui/screens/k3.ts']);
    expect(evalsReached(['src/ui/paint/paint.ts'], g, names)).toEqual(['src/ui/paint/paint.ts']);
    expect(evalsReached(['src/harness/tasks.ts', 'README.md'], g, names)).toEqual([]);
    // Its own files are the eval's whether or not anything imports them: the spec, the snapshots, its cases, the runner.
    expect(evalsReached(['src/evals/e44/spec.jsonl', 'src/ui/screens/k3.ts'], g, names)).toEqual(['src/evals/e44/spec.jsonl']);
    expect(evalsReached(['src/evals/sets/e63.jsonl', 'scripts/evals.sh', 'src/evals/e630/run.ts'], g, names)).toEqual(['src/evals/sets/e63.jsonl', 'scripts/evals.sh']);
  });
});

// S75: a check's wider pass ran `vitest related`, which followed every import — one change to checks.ts reached 579 test
// files. `near.mts related` picks them as `test` does, nearest first, to the same budget.
describe('a wider pass’s related tests', () => {
  // A hub: its twin, three tests beside it, thirty a folder away, and one two steps out — 35 in all.
  const far = Array.from({ length: 30 }, (_, i) => `src/far/f${String(i).padStart(2, '0')}.test.ts`);
  const REPO: Readonly<Record<string, string>> = {
    'src/core/hub.ts': `export const hub = 1;`,
    'src/core/hub.test.ts': `import { hub } from './hub.js';`,
    ...Object.fromEntries(['a1', 'a2', 'a3'].map((a) => [`src/core/${a}.test.ts`, `import { hub } from './hub.js';`])),
    ...Object.fromEntries(far.map((f) => [f, `import { hub } from '../core/hub.js';`])),
    'src/ui/mid.ts': `import { hub } from '../core/hub.js';\nexport const mid = hub;`,
    'src/ui/mid.test.ts': `import { mid } from './mid.js';`,
    'src/lone.ts': `export const lone = 1;`,
  };
  /** `near.mts related` (or `test`) on `changed` in a checkout of REPO, with a `bun` that writes down what it was handed
   *  to run; `then` adds history to the checkout first. */
  const related = async (changed: readonly string[], options: { logs?: Readonly<Record<string, string>>; max?: string; verb?: string; then?: (cwd: string) => Promise<void> } = {}): Promise<{ cwd: string; out: string; code: number | null; ran: readonly string[]; runs: readonly (readonly string[])[] }> => {
    const [cwd, bin] = [await fixtureRepo({ ...REPO, '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'bun scripts/near.mts test', minutes: 10 }] }) }, 'hub'), await tempDir()];
    await options.then?.(cwd);
    // Each run's arguments, a run a block ended by `@@`: the suite runs vitest twice (`near.mts suite`).
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\nprintf '%s\\n' "$@" @@ >> '${join(bin, 'ran')}'\n`, { mode: 0o755 });
    mkdirSync(join(bin, 'logs'));
    for (const [i, [name, log]] of Object.entries(options.logs ?? {}).entries()) {
      const path = join(bin, 'logs', name);
      writeFileSync(path, log);
      utimesSync(path, i + 1, i + 1);
    }
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/near.mts'), options.verb ?? 'related', ...changed], { cwd, encoding: 'utf8', env: { ...process.env, BRIEFY_GATE_STATE: bin, BRIEFY_NEAR_MAX: options.max ?? 'Infinity', PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
    const said = readFileSync(join(bin, 'ran'), 'utf8');
    const ran = said.split('\n').filter((a) => a.endsWith('.ts'));
    const runs = said.split('@@\n').filter((b) => b !== '').map((b) => b.split('\n').filter((a) => a !== '' && !a.endsWith('.mjs') && !['--bun', 'run', '--configLoader', 'runner'].includes(a)));
    return { cwd, out: r.stdout + r.stderr, code: r.status, ran, runs };
  };

  // 2026-12-16: a task had two minutes of tests and a pull request fifteen, so #58's check left out tests its own change
  // had edited, and GitHub found them red. One budget now (`near.mts` NEAR_TESTS_MS), whatever the declared cap.
  it('gives a task’s check the pull request’s budget with or without host or jail timings, without the verifier adding files past it (S242)', async () => {
    const tests = Object.keys(REPO).filter((f) => f.endsWith('.test.ts'));
    const changed = ['src/core/hub.ts', ...tests];
    const host = (ms: number): string => tests.map((f) => ` ✓ ${f} (1 test) ${String(ms)}ms\n`).join('');
    // S261: a task's jail took 49 s over a file the host ran in 1 ms, so each file costs its host time at that ratio.
    const jailed = { 'full-aa.log': host(1), 'jail-1-aa.log': ' ✓ src/core/hub.test.ts (1 test) 49000ms\n' };
    const cases = [[undefined, 35], [{ 'full-aa.log': host(1) }, 35], [{ 'full-aa.log': host(90_000) }, 10], [jailed, 18]] as const;
    for (const [logs, count] of cases) {
      const { out, code, ran } = await related(changed, logs === undefined ? {} : { logs });
      expect(code).toBe(0);
      expect(ran).toEqual(tests.slice(0, count));
      expect(out).toContain(`near: ${String(count)} test files for 36 changed files${count === 35 ? '\n' : ` (${String(35 - count)} more reach it: the full run has them)`}`);
    }
    const { cwd, ran } = await related(changed, { logs: jailed });
    const form = await planned({ name: 'test', run: 'full', scoped: 'vitest {tests}', select: 'near select {files}', of: ['.ts'] },
      { cwd, scope: changed, select: () => Promise.resolve({ name: 'test', ok: true, evidence: JSON.stringify({ picked: ran, left: tests.length - ran.length }) }) });
    expect(form?.files).toEqual(ran);
    expect(form?.reason).toContain('the merge queue runs the whole test suite');
  });

  it('combines primary full-run logs using each file’s newest timing, retaining an explicit file ceiling', async () => {
    const timings = Object.keys(REPO).filter((f) => f.endsWith('.test.ts')).map((f) => `\x1b[32m ✓ ${f} (1 test) ${f === 'src/core/hub.test.ts' ? '500001' : '1'}ms\x1b[39m\n`).join('');
    const slow = ' ✓ src/core/hub.test.ts (1 test) 500001ms\n';
    const logs = { 'full-ff.log': timings, 'full-aa.log': slow, 'full-00.log': ' ✓ src/core/hub.test.ts (1 test) 1ms\n', 'full-00.log.alone': slow, 'full-00.log.evals': slow };
    const { out, code, ran } = await related(['src/core/hub.ts'], { logs });
    expect(code).toBe(0);
    // Every file at the floor fits the fifteen minutes; the hub's older 500 s would have pushed the last ones out.
    expect(ran).toEqual(['src/core/hub.test.ts', 'src/core/a1.test.ts', 'src/core/a2.test.ts', 'src/core/a3.test.ts', ...far, 'src/ui/mid.test.ts']);
    expect(out).toContain('near: 35 test files for 1 changed files\n');
    const capped = await related(['src/core/hub.ts'], { logs, max: '2' });
    expect(capped.ran).toEqual(['src/core/hub.test.ts', 'src/core/a1.test.ts']);
    expect(capped.out).toContain('near: 2 test files for 1 changed files (33 more reach it: the full run has them)');
  });

  it('reports every reachable test omitted by the select budget to the verifier', async () => {
    const cwd = await fixtureRepo({ ...REPO, '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'near', minutes: 5 }] }) }, 'select reach');
    const state = await tempDir();
    const command = [join(import.meta.dirname, '../scripts/near.mts'), 'select', 'src/core/hub.ts'];
    const result = spawnSync(process.execPath, command, { cwd, encoding: 'utf8', env: { ...process.env, BRIEFY_GATE_STATE: state, BRIEFY_NEAR_MAX: '2' } });
    expect(result.status).toBe(0);
    const selection: unknown = JSON.parse(result.stdout);
    expect(selection).toEqual({ picked: ['src/core/hub.test.ts', 'src/core/a1.test.ts'], left: 33, leftOut: ['src/core/a2.test.ts', 'src/core/a3.test.ts', ...far, 'src/ui/mid.test.ts'] });
  });

  it('runs every one, nearest first, where 30 or fewer reach the change', async () => {
    const { out, ran } = await related(['src/ui/mid.ts', 'src/core/a2.test.ts']);
    expect(ran).toEqual(['src/core/a2.test.ts', 'src/ui/mid.test.ts']);
    expect(out).toContain('near: 2 test files for 2 changed files\n');
  });

  // 2026-10-27: origin/dev stopped on 10-20, 1272 commits behind main, and every check counted 1285 files as changed and
  // ran 14 tests of them, nearly at random: the gate's quick run missed what a change broke, twice in a day.
  it('counts the change from the nearer of where the checkout left dev and main', async () => {
    const then = async (cwd: string): Promise<void> => {
      spawnSync('git', ['-C', cwd, 'update-ref', 'refs/remotes/origin/dev', 'HEAD']);
      await commitFiles(cwd, { 'src/core/hub.ts': 'export const hub = 2;' }, 'on main');
      spawnSync('git', ['-C', cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
      await commitFiles(cwd, { 'src/ui/mid.ts': `import { hub } from '../core/hub.js';\nexport const mid = hub + 1;` }, 'the change');
    };
    const { out, ran } = await related([], { verb: 'test', then });
    expect(ran).toEqual(['src/ui/mid.test.ts']);
    expect(out).toContain('near: 1 test files for 1 changed files\n');
  });

  // Tests that start a real Chrome go red beside 800 other files in one parallel pass, and green alone. `npm test` runs
  // them after the rest, two at a time.
  it('runs the suite in two passes, the browser lane after the rest on two workers, and a file given in one', async () => {
    const then = async (cwd: string): Promise<void> => {
      await commitFiles(cwd, { 'src/browser/eyes.test.ts': `import { findChrome } from './chrome-find.js';`, 'src/browser/chrome-find.ts': 'export const findChrome = 1;' }, 'a test that starts Chrome');
    };
    const { runs, code } = await related([], { verb: 'suite', then });
    expect([code, runs]).toEqual([0, [['--exclude', 'src/browser/eyes.test.ts'], ['--maxWorkers=2', 'src/browser/eyes.test.ts']]]);
    expect((await related(['src/ui/mid.test.ts'], { verb: 'suite', then })).runs).toEqual([['src/ui/mid.test.ts']]);
    // One of CI's side-by-side jobs (`ci.yml tests`): both passes cut the same way, and a cut with no lane file passes.
    expect((await related(['--shard=2/4'], { verb: 'suite', then })).runs).toEqual([
      ['--shard=2/4', '--exclude', 'src/browser/eyes.test.ts'],
      ['--shard=2/4', '--passWithNoTests', '--maxWorkers=2', 'src/browser/eyes.test.ts'],
    ]);
  });

  it('leaves the cases on real CLIs out of the suite and of each shard, and runs them where they are named', async () => {
    const proof = 'src/workers/some-hook-proof.test.ts', then = async (cwd: string): Promise<void> => { await commitFiles(cwd, { [proof]: '' }, 'a case on a real CLI'); };
    const cases: readonly (readonly [readonly string[], readonly string[]])[] = [[[], ['--exclude', proof]], [['--shard=2/4'], ['--shard=2/4', '--exclude', proof]], [[proof], [proof]]];
    for (const [args, run] of cases) expect((await related([...args], { verb: 'suite', then })).runs, args.join(' ')).toEqual([run]);
  });

  it('hands vitest the files themselves where no test reaches them, so it says it found none', async () => {
    const { out, ran } = await related(['src/lone.ts']);
    expect(ran).toEqual(['src/lone.ts']);
    expect(out).not.toContain('near:');
  });
});

describe('the suite cut into jobs by time', () => {
  const root = join(import.meta.dirname, '..');
  const all = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.test\.tsx?$/u.test(f)).map((f) => `src/${f}`);
  const lane = browserLane(all, (f) => readFileSync(join(root, f), 'utf8')), apart = new Set([...lane, ...hookProofs(all)]);
  const passes = [all.filter((f) => !apart.has(f)), lane];
  const committed = timesIn(readFileSync(join(root, TIMES_FILE), 'utf8'));
  const jobs = (files: readonly string[], count: number, times: ReadonlyMap<string, number>): readonly (readonly string[])[] => {
    const specs = files.map((f) => ({ moduleId: join(root, f) }));
    return Array.from({ length: count }, (_, i) => ofJob(specs, root, { index: i + 1, count }, times).map((s) => s.moduleId.slice(root.length + 1)));
  };

  it('is what vitest runs, on times that name test files', async () => {
    const { default: config } = await import('../vitest.config.js');
    expect(config.test?.sequence?.sequencer).toBe(ShardsByTime);
    expect(committed.size).toBeGreaterThan(0);
    expect([...committed.keys()].filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'))).toEqual([]);
  });

  it.each([
    ['the committed times', committed],
    ['no times file', timesIn('')],
    ['times of other files alone', timesIn('# a line that is no time\n40 src/gone.test.ts\nx src/cli.test.ts\n')],
    ['one file far above the rest', new Map([[all[0] ?? '', 100_000]])],
  ])('puts every file of both passes in exactly one of 4 and of 8 jobs: %s', (_, times) => {
    expect(lane.length).toBeGreaterThan(0);
    for (const files of passes) for (const count of [4, 8]) expect(jobs(files, count, times).flat().sort()).toEqual([...files].sort());
  });

  it('puts a new file in exactly one job too, and cuts the same whatever order the files come in', () => {
    for (const files of passes) {
      const more = [...files, 'src/brand-new.test.ts'];
      for (const count of [4, 8]) {
        const cut = jobs(more, count, committed);
        expect(cut.filter((job) => job.includes('src/brand-new.test.ts'))).toHaveLength(1);
        expect(jobs([...more].reverse(), count, committed).map((job) => [...job].sort())).toEqual(cut.map((job) => [...job].sort()));
      }
    }
  });

  it('gives each job as near the same time as its files allow, a file with no time counted as the median', () => {
    const times = timesIn('90 long\n40 b\n30 a\n20 c\n');
    expect([...jobsOf(['a', 'b', 'c', 'long'], 2, times)]).toEqual([['long', 1], ['b', 2], ['a', 2], ['c', 2]]);
    // 30 s, the median by nearest rank, puts the new file before `c` and after `b`.
    expect([...jobsOf(['c', 'new', 'b', 'long'], 2, times)]).toEqual([['long', 1], ['b', 2], ['new', 2], ['c', 2]]);
  });
});

it('keeps the default reporter and records execution, with module start lines only when enabled', async () => {
  try {
    for (const starts of [undefined, '0', '1']) {
      vi.stubEnv('BRIEFY_VITEST_STARTS', starts);
      vi.resetModules();
      const { default: config } = await import('../vitest.config.js');
      const { default: VitestStartReporter } = await import('../scripts/vitest-start-reporter.js');
      expect(config.test?.reporters).toEqual(['default', expect.any(VitestStartReporter)]);
      const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const reporters = config.test?.reporters;
      const reporter = Array.isArray(reporters) ? reporters[1] : undefined;
      if (!(reporter instanceof VitestStartReporter)) throw new Error('execution reporter missing');
      const module = { relativeModuleId: 'src/a.test.ts', state: () => 'failed' as const };
      reporter.onTestModuleStart(module);
      reporter.onTestModuleEnd(module);
      reporter.onTestCaseReady({ module });
      reporter.onTestCaseReady({ module });
      reporter.onTestModuleEnd(module);
      expect(output.mock.calls.map(([line]) => line)).toEqual([
        ...(starts === '1' ? ['start src/a.test.ts\n'] : []),
        'briefy-test-setup src/a.test.ts\n', 'briefy-test-ran src/a.test.ts\n',
      ]);
      output.mockRestore();
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

it('says how many tests a run left out, and nothing where every test ran', async () => {
  const { default: VitestStartReporter } = await import('../scripts/vitest-start-reporter.js');
  const module = (ran: number, skipped: number) => ({ children: { allTests: (state?: 'skipped') => Array.from({ length: state === 'skipped' ? skipped : ran + skipped }) } });
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    const reporter = new VitestStartReporter();
    reporter.onTestRunEnd([module(3, 0)]);
    expect(output.mock.calls).toEqual([]);
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    reporter.onTestRunEnd([module(3, 1), module(0, 2), module(4, 0)]);
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    reporter.onTestRunEnd([module(3, 1)]);
    expect(output.mock.calls.map(([line]) => line)).toEqual([
      'briefy-test-left-out 3 of 10 tests did not run on this machine (darwin); CI runs the Linux-only ones\n',
      'briefy-test-left-out 1 of 4 tests did not run on this machine (linux)\n',
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

it('says how long the machine stood still only after a red run, in words no check reads as a failure', async () => {
  const { default: VitestStartReporter } = await import('../scripts/vitest-start-reporter.js');
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    const reporter = new VitestStartReporter();
    for (const reason of ['passed', 'failed', 'failed'] as const) {
      reporter.onTestRunStart();
      reporter.onTestRunEnd([], [], reason);
    }
    const said = output.mock.calls.map(([line]) => String(line));
    expect(said).toHaveLength(2);
    expect(said.map(unclocked)).toEqual(Array.from({ length: 2 }, () => 'briefy-test-stalls longest timer delay # (# UTC), longest process start # (# UTC)\n'));
    expect(testRunOf(said.join(''))).toBeNull();
    expect(failureLines(said.join(''))).toEqual([]);
  } finally {
    vi.restoreAllMocks();
  }
});

/** One function of `scripts/gate.sh`, run in bash on a vitest log: the script itself cds, locks and runs the suite. */
const GATE = readFileSync(join(import.meta.dirname, '../scripts/gate.sh'), 'utf8');
const gateFn = (name: string): string => new RegExp(`^${name}\\(\\) \\{(?:.*\\}$|[\\s\\S]*?^\\}$)`, 'm').exec(GATE)?.[0] ?? '';

// The queue's red round, split (2026-10-27): the rest land first, then each suspect alone; where none or every entry is
// named, the split says nothing and the halving stands.
describe.skipIf(insideJail())('a red merge-queue round', () => {
  const splitRed = (named: string, ...entries: readonly string[]): string => spawnSync('bash', ['-c', `${gateFn('split_red')}\nsplit_red "$@"`, 'gate', named, ...entries], { encoding: 'utf8' }).stdout;
  it('sets its suspects aside, and leaves the halving where the split changes nothing', () => {
    expect(splitRed('b', 'a', 'sha1', 'b', 'sha2', 'c', 'sha3')).toBe('a sha1 c sha3\nb sha2\n');
    expect(splitRed('', 'a', 'sha1', 'b', 'sha2')).toBe('');
    expect(splitRed('a\nb', 'a', 'sha1', 'b', 'sha2')).toBe('');
  });
});
// The machine is quiet unless a test says otherwise: no test reads the real load or waits on it.
const QUIET = 'load1() { echo 0.5; }\ncores() { echo 10; }';
const gate = async (script: string, log: string, env: Readonly<Record<string, string>> = {}): Promise<{ out: string; code: number | null; dir: string }> => {
  const dir = await tempDir();
  writeFileSync(join(dir, 'tests.log'), log);
  const fns = ['reds', 'waits', 'busy', 'quiet', 'alone'].map(gateFn).join('\n');
  const r = spawn('bash', ['-c', `set -uo pipefail\n${fns}\n${QUIET}\n${script}`, 'gate', join(dir, 'tests.log')], { detached: true, env: { ...process.env, ...env } });
  let stdout = '', stderr = '';
  r.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  r.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => { r.once('error', reject); r.once('close', resolve); });
  return { out: stdout + stderr, code, dir };
};
// vitest 4's own line (` FAIL ` is `c.bgRed(c.bold(…))`, the location `c.dim`), as a log gets it when FORCE_COLOR is on.
const RED = '\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m src/a.test.ts\x1b[2m:87:3\x1b[22m > a > goes red\x1b[2m [ src/a.test.ts ]\x1b[22m';
const PLAIN = ' FAIL  src/b.test.ts:12:5 > b > goes red [ src/b.test.ts ]';

describe.skipIf(insideJail())('the gate’s red test files, run again alone (S160)', () => {
  it('reads a colored FAIL line as the same file as its plain one', async () => {
    expect((await gate('reds "$1"', `${RED}\n${PLAIN}\n${PLAIN}\n`)).out.trim().split('\n')).toEqual(['src/a.test.ts', 'src/b.test.ts']);
    expect((await gate('reds "$1"', `${RED.replace('a.test', 'b.test')}\n`)).out).toBe((await gate('reds "$1"', `${PLAIN}\n`)).out);
  });

  // a58db472 (2026-10-23): every file passed and one unhandled error made the run red, a `red check` naming nothing — and in
  // ef8f1adb's run the same error stood beside a flaky FAIL that went green alone, so the run was called green.
  it('reads the file an unhandled error came from as red too, so it is run alone and named', async () => {
    const unhandled = 'This error originated in "src/harness/c.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.';
    expect((await gate('reds "$1"', `${PLAIN}\n${unhandled}\n`)).out.trim().split('\n')).toEqual(['src/b.test.ts', 'src/harness/c.test.ts']);
  });

  it('counts each day’s full runs and the red ones, a record with no commit name too (root-fix step 0)', async () => {
    const tree = 'a'.repeat(40);
    const record = [`${tree} 1234abc 2026-10-21 09:00 green`, `${tree} 1234abc 2026-10-22 09:00 red src/a.test.ts (log)`, 'src/b.test.ts', `${tree}  2026-10-22 10:00 red  e143 (log)`, `${tree} 1234abc 2026-10-22 11:00 green`].join('\n');
    expect((await gate(`${gateFn('days')}\ndays "$1"`, `${record}\n`)).out).toBe('gate: full runs red by day: 10-21 0/1 · 10-22 2/3\n');
  });

  // Main moves only to a candidate whose full run is green. The full run is a stub here: a candidate is
  // red where its tree holds RED. Entries, oldest first: task-1 green, sess red, task-3 green but beside task-1 (a merge),
  // task-4 at odds with task-1 in one file. Then task-5 lands on main by hand at a maintainer's word, its entry left on
  // the queue: the next round lands it at once and runs no suite for it. Then main goes red by hand, and task-6 is red
  // only where main is: nothing is sent back for main's own red. Main goes red by hand again with no run of its own on
  // record: the red file is run on main alone, red there, and task-6 is held again. Then main is fixed by hand, and
  // task-7 and task-8 each fit big.ts's cap alone but not together: the red check names big.ts, so they are the
  // suspects — task-9 lands first, then each alone — never a blind halving. Last, task-10 comes back with the red that
  // sent sess out, beside task-11: the red test is run first on the candidate and task-10 goes back with no round run
  // for it, then task-11 lands.
  it('lands the green entries of a batch, halves a red one until the red entry is alone, and sends back one that does not merge', async () => {
    const fns = ['seen', 'note', 'running', 'lock', 'fresh', 'unlock', 'queue_on', 'queued_tree', 'fetched', 'entries', 'first_seen', 'waited_min', 'qnote', 'told', 'out', 'reap_hand', 'land_entry', 'held_landed', 'landed', 'candidate', 'said_of', 'red_files', 'mains_red', 'red_names', 'red_on', 'hold', 'unheld', 'check_files', 'touching', 'split_red', 'known_reds', 'known_first', 'without', 'sha_in', 'signalled', 'checks_wait', 'turn', 'full_step', 'batch', 'queue', 'queue_days', 'said', 'queue_said'].map(gateFn).join('\n');
    const run = await gate(`${fns}
      self=/dev/null own=$(cksum < /dev/null)
      checkout() { git -C "$2" checkout -q --detach -f "$1"; }
      full_once() {
        local tree; tree=$(git rev-parse "$1^{tree}")
        [ -z "$(seen "$tree" full)" ] || return 1
        echo "$1" >> "$state/runs"
        if git cat-file -e "$1:RED" 2>/dev/null; then note "$tree" "$1" "red src/x.test.ts (log)" full
        elif [ "$(git show "$1:big.ts" 2>/dev/null | wc -l)" -gt 5 ]; then
          printf '%s/big.ts\n  6:1  error  File has too many lines (6)  max-lines\n' "$2" > "$state/logs/full-$1.log"
          note "$tree" "$1" "red check ($state/logs/full-$1.log)" full
        else note "$tree" "$1" green full; fi
      }
      export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
      top=$(dirname "$1") state="$top/state"
      mkdir -p "$state/logs" && cd "$top" || exit 2
      git init -q --bare origin.git && git init -q -b main repo && cd repo || exit 2
      git config core.hooksPath /dev/null && git config commit.gpgsign false && git config briefy.queue on
      git remote add origin ../origin.git
      echo one > shared.txt && git add . && git commit -q -m base && git push -q origin main
      n=0
      entry() {
        n=$((n + 1))
        git checkout -q -B "e$n" origin/main && echo "$3" > "$2" && git add . && GIT_COMMITTER_DATE="2026-10-23T10:0$n:00" git commit -q -m "$1" && git push -q origin "HEAD:queue/$1"
      }
      entry task-1 shared.txt two
      entry sess RED red
      entry task-3 c.txt c
      entry task-4 shared.txt four
      cat > "$top/say" <<'EOF'
#!/bin/sh
echo "$1" >> "$(dirname "$0")/said"
EOF
      chmod +x "$top/say"
      # \`bun scripts/near.mts\` here: a test is red where RED is; culprits --direct (KNOWN) names the entries that change RED.
      mkdir -p "$top/bin" && cat > "$top/bin/bun" <<'EOF'
#!/bin/sh
if [ "$2" = culprits ]; then
  [ "$3" = --direct ] && [ -n "\${KNOWN:-}" ] || exit 0
  base=$4; shift 6
  while [ $# -gt 1 ]; do git diff --name-only "$base...$2" | grep -qx RED && echo "$1"; shift 2; done
  exit 0
fi
[ ! -e RED ]
EOF
      chmod +x "$top/bin/bun" && export PATH="$top/bin:$PATH"
      fetched && queue_said | head -1
      BRIEFY_QUEUE_SAY="$top/say" queue
      git fetch -q origin && git checkout -q -B e5 origin/main && echo h > h.txt && git add . && git commit -q -m hand && git push -q origin HEAD:main HEAD:queue/task-5
      BRIEFY_QUEUE_SAY="$top/say" queue
      git fetch -q origin && git checkout -q -B e6 origin/main && echo red > RED && git add . && git commit -q -m 'red by hand' && git push -q origin HEAD:main && full_once "$(git rev-parse HEAD)"
      entry task-6 f.txt f
      BRIEFY_QUEUE_SAY="$top/say" queue
      git fetch -q origin && git checkout -q -B e6b origin/main && echo again > RED && git add . && git commit -q -m 'still red by hand' && git push -q origin HEAD:main
      BRIEFY_QUEUE_SAY="$top/say" queue
      git checkout -q -B e7 origin/main && git rm -q RED && printf 'a\nb\nc\nd\n' > big.ts && git add . && git commit -q -m 'fixed by hand' && git push -q origin HEAD:main
      BRIEFY_QUEUE_SAY="$top/say" queue
      entry task-7 big.ts "$(printf 'top\na\nb\nc\nd')"
      entry task-8 big.ts "$(printf 'a\nb\nc\nd\nend')"
      entry task-9 g.txt g
      BRIEFY_QUEUE_SAY="$top/say" queue
      entry task-10 RED red
      entry task-11 k.txt k
      KNOWN=1 BRIEFY_QUEUE_SAY="$top/say" queue
      git fetch -q --prune origin
      echo "main: $(git log --first-parent --format=%s origin/main | paste -sd, -)"
      echo "merges: $(git log --first-parent --merges --grep='^Land queue/' --format=%s origin/main | paste -sd, -)"
      echo "left: $(git for-each-ref --format='%(refname:lstrip=3)' refs/remotes/origin/queue/ | paste -sd, -)"
      echo "runs: $(wc -l < "$state/runs" | tr -d ' ')"
      echo "said: $(paste -sd, - < "$top/said")"
      cut -d' ' -f3-4 "$state/queue"
      said | sed -nE 's/^gate: last full run: [^ ]+ [^ ]+ [^ ]+ green//p'
      queue_days "$state/queue" | sed -E 's/[0-9]{2}-[0-9]{2} /DAY /'`, '');
    expect(run.out).toContain('gate: queue: sent back queue/task-4');
    // The send-back names the known red and the log of its run first, whose red lines go back with the work (`queue-out.ts`).
    expect(run.out).toMatch(/gate: queue: sent back queue\/task-10 \([0-9a-f]{8}\): still red alone on a test file red in a recent round: src\/x\.test\.ts \(\S+\/logs\/known-[0-9a-f]+\.log\)\n/u);
    // What waits, said once each (14:47 it said `ui-star-revertui-star-revert`).
    expect(run.out).toContain('gate: queue: on · waiting (as last fetched): task-1 sess task-3 task-4\n');
    const tail = run.out.slice(run.out.indexOf('main: '), run.out.indexOf('wait 0m') + 'wait 0m'.length);
    expect(tail).toBe([
      // task-1 fast-forwards; task-3 lands by the queue's own merge; sess and task-4 never reach main.
      // A merge of the queue's says what its entry changed, the entry's own subject; its body names the entry (2026-10-29).
      'main: task-11,task-7,task-9,task-6,fixed by hand,still red by hand,red by hand,hand,task-3,task-1,base',
      'merges: task-7,task-6,task-3',
      'left: ',
      // abc red, ab red, a green · the next round's trees are on record (main+b+c is abc's, main+b is ab's), so no run · c green.
      // …and main's own red run, and task-6's round, held · its round on main red again, held · task-6 green · 789 red check, then 9 and 7 green, and 8 alone
      // is 789's tree again, on record: no run · task-10 out on its known red, no run · task-11 green.
      'runs: 12',
      'said: /merge 4,/merge 1,/merge 3,/merge 5,/merge 6,/merge 9,/merge 7,/merge 8,/merge 10,/merge 11',
      'out queue/task-4',
      'landed queue/task-1',
      'out queue/sess',
      'landed queue/task-3',
      'landed queue/task-5',
      'held: red',
      'held: red',
      'landed queue/task-6',
      'landed queue/task-9',
      'landed queue/task-7',
      'out queue/task-8',
      'out queue/task-10',
      'landed queue/task-11',
      // The last run was task-11's candidate, which landed: said as a candidate, and never as main red or still.
      ' (a merge queue candidate: main moves to it only when green)',
      'gate: queue by day: DAY 7 landed, 4 sent back, wait 0m',
    ].join('\n'));
  });

  // Main is locked against every direct push, one with the queue's word too.
  it('with the queue on, the pre-push hook refuses a push to main but the queue’s own of a tree green on record, and lets a queue branch go', async () => {
    const hooks = join(import.meta.dirname, '../.githooks');
    const state = await tempDir();
    const run = await gate(`
      export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
      cd "$(dirname "$1")" && git init -q --bare origin.git && git init -q -b main repo && cd repo || exit 2
      git config core.hooksPath '${hooks}' && git config commit.gpgsign false && git remote add origin ../origin.git
      tip() { git ls-remote origin "refs/heads/$1" | cut -c1-7; }
      echo one > a.txt && git add . && git commit -q -m one -m 'R7 M11' && git push -q origin main && echo "off: main $(tip main)"
      git config briefy.queue on
      echo two > a.txt && git commit -qam two -m 'R7 M11'
      git push -q origin main 2>&1 | head -1
      echo "refused: main $(tip main)"
      git push -q origin HEAD:queue/me && echo "queued: $(tip queue/me)"
      BRIEFY_QUEUE_LAND=1 git push -q origin main 2>&1 | head -1
      echo "untested: main $(tip main)"
      echo "$(git rev-parse 'HEAD^{tree}') $(git rev-parse --short HEAD) 2026-10-29 15:00 green" >> "$BRIEFY_GATE_STATE/full"
      BRIEFY_QUEUE_LAND=1 git push -q origin main && echo "landed: main $(tip main)"`, '', { BRIEFY_GATE_STATE: state });
    const one = /^off: main (\S+)$/mu.exec(run.out)?.[1] ?? '';
    const two = /^queued: (\S+)$/mu.exec(run.out)?.[1] ?? '';
    expect(run.out).toBe([
      `off: main ${one}`,
      'blocked: main moves only through the merge queue (git config briefy.queue on): git push origin HEAD:queue/<name>, and scripts/gate.sh status says when it lands',
      `refused: main ${one}`,
      `queued: ${two}`,
      `blocked: main moves only to a tree whose full run is green on record, and ${two} has none: git push origin HEAD:queue/<name>`,
      `untested: main ${one}`,
      `landed: main ${two}`,
      '',
    ].join('\n'));
    expect(one).not.toBe(two);
  });

  // 2026-10-28 02:17: a round run by a push of 23:51 read the gate of 23:51, and waited 15 min for the load before a rerun
  // alone, a wait main had cut to two minutes at 01:45. Each round runs the script on disk now, and keeps its lock.
  it('runs each queue round and full run from the gate on disk now, with the lock it holds', async () => {
    const fns = ['running', 'lock', 'unlock', 'fresh', 'queue_on', 'queue', 'full'].map(gateFn).join('\n');
    const run = await gate(`
      top=$(dirname "$1") && cd "$top" && git init -q repo && cd repo && git config briefy.queue on || exit 2
      export STATE="$top/state" && mkdir -p "$STATE"
      cat > "$top/fns.sh" <<'EOF'
${fns}
state=$STATE
git() { [ "$1" = fetch ] || command git "$@"; }
fetched() { return 0; }
entries() { echo task-1 abc; }
unheld() { cat; }
first_seen() { :; }
batch() { echo "the round of the gate it started with"; return 1; }
full_once() { echo "the full run of the gate it started with"; return 1; }
EOF
      cat > "$top/today.sh" <<'EOF'
. "$(dirname "$0")/fns.sh"
[ "$(cat "$state/lock/pid")" = "$$" ] && lock && echo "today's gate: $*, its lock its own" && unlock
EOF
      for mode in 'queue' 'full main' 'queue unchanged'; do
        echo 'echo the gate it started with' > "$top/gate.sh"
        bash -c '. "$0" && self=$1 own=$(cksum < "$1") && { [ "$3" = "queue unchanged" ] || cp "$2" "$1"; } && \${3%% unchanged}' "$top/fns.sh" "$top/gate.sh" "$top/today.sh" "$mode"
        [ -d "$STATE/lock" ] && echo "locked after $mode"
      done`, '');
    expect(run.out).toBe("today's gate: --queue, its lock its own\ntoday's gate: --full main, its lock its own\nthe round of the gate it started with\n");
  });

  // 2026-10-28 13:3x: 18 pushes' waiters for the lock asleep, the oldest for 3h52m, each on an entry another push's round
  // had landed or sent back hours before.
  it('ends a push’s wait for the lock once a round decides its entry, never on a line from before the push', async () => {
    const fns = ['running', 'lock', 'unlock', 'queue_on', 'queue'].map(gateFn).join('\n');
    const run = await gate(`
      top=$(dirname "$1") && cd "$top" && git init -q repo && cd repo && git config briefy.queue on || exit 2
${fns}
      state="$top/state" && mkdir -p "$state/lock"
      command sleep 60 & echo $! > "$state/lock/pid"
      git() { case $1 in fetch) return 0 ;; rev-parse) echo abcdef1234 ;; *) command git "$@" ;; esac; }
      first_seen() { :; }
      echo "2026-10-28 09:00 out queue/task-1 abcdef12 red" > "$state/queue"
      sleep() {
        echo nap >> "$top/naps"
        [ "$(wc -l < "$top/naps")" -lt 4 ] || { echo "still waiting"; exit 1; }
        echo "2026-10-28 13:00 landed queue/task-1 abcdef12 3m" >> "$state/queue"
      }
      ( queue task-1 abcdef1234 ); echo "ended $? after $(wc -l < "$top/naps" | tr -d ' ') nap"
      kill "$(cat "$state/lock/pid")"`, '');
    expect(run.out).toBe('ended 0 after 1 nap\n');
  });

  // A hand worktree whose work is on main is only disk space taken beside the checkout.
  it('removes the clean hand worktree beside the checkout that holds a landed entry, and keeps a changed one and Briefy’s own', async () => {
    const fns = ['qnote', 'waited_min', 'told', 'reap_hand', 'land_entry'].map(gateFn).join('\n');
    const run = await gate(`${fns}
      export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
      top=$(cd "$(dirname "$1")" && pwd -P) && state="$top/state" && mkdir -p "$state" && cd "$top" || exit 2
      git init -q --bare origin.git && git init -q -b main repo && cd repo || exit 2
      git config core.hooksPath /dev/null && git config commit.gpgsign false && git remote add origin ../origin.git
      git commit -q --allow-empty -m base && git push -q origin main
      git worktree add -q -b fix ../wt-fix && (cd ../wt-fix && echo f > f.txt && git add . && git commit -q -m fix && git push -q origin HEAD:queue/fix) || exit 2
      sha=$(git rev-parse fix)
      git worktree add -q --detach ../wt-changed "$sha" && echo new > ../wt-changed/new.txt
      git worktree add -q --detach ../wt-later "$sha" && (cd ../wt-later && git commit -q --allow-empty -m later)
      git worktree add -q --detach "$top/home/worktrees/task-1" "$sha"
      land_entry fix "$sha"
      git worktree list --porcelain | sed -n "s#^worktree $top/##p" | sort
      cut -d' ' -f3- "$state/queue" | sed "s#$top/##; s#\${sha:0:8}#SHA#"`, '');
    expect(run.out).toBe('home/worktrees/task-1\nrepo\nwt-changed\nwt-later\nlanded queue/fix SHA 0m\nremoved the hand worktree wt-fix (its work landed)\n');
  });

  it('runs each colored red file again in its own call, one after another, and keeps only those still red alone red', async () => {
    const bin = await tempDir();
    // Says each call as it starts and as it ends: two calls at once would overlap. The files named in RED_ALONE stay red.
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\necho "ran: $*"\nsleep 0.1\necho "done: $3"\ncase " ${RED_ALONE:-} " in *" $3 "*) exit 1 ;; esac\n', { mode: 0o755 });
    const PATH = `${bin}:${process.env['PATH'] ?? ''}`;
    const both = 'ran: scripts/near.mts test src/a.test.ts\ndone: src/a.test.ts\nran: scripts/near.mts test src/b.test.ts\ndone: src/b.test.ts\n';
    const green = await gate('alone "$1"', `${RED}\n${PLAIN}\n`, { PATH });
    expect(green.code).toBe(0);
    expect(green.out).toContain('gate: red test files again, each alone: src/a.test.ts src/b.test.ts\ngate: waited 0s for load 0.5 below half of 10 cores\ngate: green alone, so load, not the change');
    expect(readFileSync(join(green.dir, 'tests.log.alone'), 'utf8')).toBe(both);
    // a goes green alone, b stays red: only b is said, and only b is left for the record.
    const red = await gate('alone "$1"', `${RED}\n${PLAIN}\n`, { PATH, RED_ALONE: 'src/b.test.ts' });
    expect(red.code).toBe(1);
    expect(red.out).toContain(`gate: still red alone (${join(red.dir, 'tests.log.alone')}): src/b.test.ts\n${both}`);
    expect(readFileSync(join(red.dir, 'tests.log.alone'), 'utf8')).toBe(both);
    expect(readFileSync(join(red.dir, 'tests.log.still'), 'utf8')).toBe('src/b.test.ts\n');
  });

  /** `npm` as a full run calls it: `npm run check:static` is `steps.static`, green unless said; anything else, `npm test`,
   *  is `steps.check`, red on two files unless said. */
  const fakeNpm = (bin: string, steps: { check?: string; static?: string }): void => {
    writeFileSync(join(bin, 'npm-static'), steps.static ?? '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'npm-test'), steps.check ?? `#!/bin/sh\nprintf '%s\\n' '${RED}' '${PLAIN}'\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\n[ "$2" = check:static ] && exec "${bin}/npm-static"\nexec "${bin}/npm-test"\n`, { mode: 0o755 });
  };
  /** One full run (`fakeNpm`); `bun` is `stub`, `scripts/evals.sh` reds e12 alone. Each runs in the run's own `dir`. */
  const fullRun = async (stub: string, steps: { check?: string; static?: string; evals?: string; /** A merge queue's round: its tree is a candidate. */ queued?: true } = {}): Promise<{ out: string; code: number | null; locked: boolean; record: string; tip: string; log: string; lines: number; suspects: string; skipped: string; dir: string }> => {
    const bin = await tempDir();
    writeFileSync(join(bin, 'bun'), stub, { mode: 0o755 });
    fakeNpm(bin, steps);
    const evals = steps.evals ?? '#!/bin/sh\ncase "$1" in ci) echo "failed: e12 e40"; exit 1 ;; flaky) echo "failed: e7"; exit 1 ;; e12) exit 1 ;; esac\n';
    const fns = ['seen', 'note', 'running', 'queued_tree', 'said', 'lock', 'unlock', 'evals_alone', 'blame', 'signalled', 'checks_wait', 'turn', 'full_step', 'beside', 'unfinished', 'killed', 'full_once'].map(gateFn).join('\n');
    const run = await gate(`${fns}
      checkout() { :; }
      wt=$(dirname "$1") state="$wt/state"
      mkdir -p "$wt/scripts" "$state/logs" && cd "$wt" || exit 2
      printf '%s' '${evals}' > scripts/evals.sh && chmod +x scripts/evals.sh
      git init -q && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q --allow-empty -m one || exit 2
      tip=$(git rev-parse HEAD)
      echo "tree0 $(git rev-parse --short HEAD) 2026-10-16 09:00 green" > "$state/full"
      [ -z "\${QUEUED:-}" ] || git rev-parse 'HEAD^{tree}' > "$state/queue-trees"
      # Status belongs outside the runner: its EXIT trap releases the lock.
      (
        lock || exit 2
        full_once "$tip" "$wt"
        full_once "$tip" "$wt"
        echo "$?" > "$state/skipped"
      )
      said`, '', { PATH: `${bin}:${process.env['PATH'] ?? ''}`, ...(steps.queued === true ? { QUEUED: '1' } : {}) });
    const full = readFileSync(join(run.dir, 'state/full'), 'utf8').split('\n');
    const [, record = ''] = full;
    const tip = /^\S+ (\S+)/.exec(record)?.[1] ?? '';
    const log = join(run.dir, 'state/logs', `full-${tip}.log`);
    const stateFiles = readdirSync(join(run.dir, 'state'));
    return { out: run.out, code: run.code, locked: stateFiles.includes('lock'), record, tip, log, lines: full.length,
      suspects: stateFiles.includes('full-suspects') ? readFileSync(join(run.dir, 'state/full-suspects'), 'utf8') : '',
      skipped: readFileSync(join(run.dir, 'state/skipped'), 'utf8'), dir: run.dir };
  };
  // `suspects` says each file it was handed in brackets.
  const suspect = (tip: string, files: string): RegExp => new RegExp(`^  suspect: \\[scripts/near\\.mts\\]\\[suspects\\]\\[${tip}\\]\\[[0-9a-f]{40}\\]${files}$`, 'm');

  it('writes a full run with two red files as one record, which status reads whole and blame splits again', async () => {
    // Both still red alone.
    const { out, record, tip, log, lines, suspects, skipped } = await fullRun('#!/bin/sh\nprintf "[%s]" "$@"; echo\n[ "$2" = suspects ]\n');
    expect(lines).toBe(3);
    expect(record).toMatch(/^[0-9a-f]{40} [0-9a-f]{7,} \d{4}-\d\d-\d\d \d\d:\d\d red src\/a\.test\.ts src\/b\.test\.ts e12 \(/);
    expect(record.endsWith(` red src/a.test.ts src/b.test.ts e12 (${log}) (flaky red: e7)`)).toBe(true);
    expect(out).toBe(`gate: last full run: ${record.split(' ').slice(1).join(' ')}\ngate: dev is red: if a suspect is your merge, fix that first (scripts/gate.sh status)\n`);
    expect(suspects).toMatch(suspect(tip, '\\[src/a\\.test\\.ts\\]\\[src/b\\.test\\.ts\\]'));
    expect(readFileSync(`${log}.alone`, 'utf8')).toBe('[scripts/near.mts][test][src/a.test.ts]\n[scripts/near.mts][test][src/b.test.ts]\n');
    expect(skipped).toBe('1\n');
  });

  // 2026-10-27: a queue round red on its tests ran its evals and flaky set too, minutes the next round waited through,
  // though it is split or sent back whatever they say.
  it('says a queue round red on its tests at once, without running its evals', async () => {
    const { record, log } = await fullRun('#!/bin/sh\nprintf "[%s]" "$@"; echo\n[ "$2" = suspects ]\n', { queued: true });
    expect(record.endsWith(` red src/a.test.ts src/b.test.ts (${log})`)).toBe(true);
    expect([existsSync(`${log}.evals`), existsSync(`${log}.flaky`)]).toEqual([false, false]);
  });

  // The static checks run beside the suite, and the flaky set beside the CI evals. Each stub says it started, then
  // waits (100 looks at most) until its pair has started too.
  it('runs the static checks beside the suite and the flaky set beside the CI evals, each read from its own log', async () => {
    const meet = 'meet() { echo "start $1" >> met; n=0; while [ "$(grep -c "^start" met)" -lt "$2" ] && [ "$n" -lt 100 ]; do sleep 0.05; n=$((n + 1)); done; echo "end $1" >> met; }';
    const steps = {
      static: `#!/bin/sh\n${meet}\nmeet static 2\necho 'src/big.ts(3,1): error TS2322'\nexit 1\n`,
      check: `#!/bin/sh\n${meet}\nmeet test 2\nprintf '%s\\n' '${PLAIN}'\nexit 1\n`,
      evals: `#!/bin/sh\n${meet}\ncase "$1" in ci) meet ci 4 ;; flaky) meet flaky 4; echo "failed: e7"; exit 1 ;; esac\n`,
    };
    for (const queued of [false, true]) {
      const { record, log, dir } = await fullRun('#!/bin/sh\nexit 0\n', { ...steps, ...(queued ? { queued } : {}) });
      const met = readFileSync(join(dir, 'met'), 'utf8').trim().split('\n');
      expect(met.slice(0, 2).sort()).toEqual(['start static', 'start test']);
      const staticLog = log.replace(/\.log$/u, '.static.log');
      // A red static check is the run's word, named by its own log; the suite's red lines stay in the run's.
      expect(readFileSync(staticLog, 'utf8')).toBe('src/big.ts(3,1): error TS2322\n');
      expect(readFileSync(log, 'utf8').replace(/ in \d+s$/gmu, ' in Ns')).toBe(`${PLAIN}\ngate: npm test RED in Ns\ngate: npm run check:static RED in Ns\n`);
      if (queued) {
        expect(record.endsWith(` red check (${staticLog})`)).toBe(true);
        continue;
      }
      // Both of a pair start before either ends.
      expect(met.map((line) => line.replace(/ .*/u, ''))).toEqual(['start', 'start', 'end', 'end', 'start', 'start', 'end', 'end']);
      expect(met.slice(4, 6).sort()).toEqual(['start ci', 'start flaky']);
      expect(record.endsWith(` red check (${staticLog}) (flaky red: e7)`)).toBe(true);
      expect(readFileSync(`${log}.flaky`, 'utf8')).toBe('failed: e7\n');
    }
  });

  // 2026-10-27: a full step waited up to 15 min while any task check waited; after check-room a check waits only for other
  // checks' lanes, so holding the full run back frees none and it holds a minute at most.
  it('holds a full step a minute at most for task checks still waiting', async () => {
    const { out } = await gate(`${gateFn('checks_wait')}\n${gateFn('turn')}\nchecks_wait() { return 0; }\nsleep() { :; }\nturn`, '');
    expect(out).toBe('gate: task checks still wait after 60s: the next step starts\n');
  });

  it('names in a full run’s record only the red files still red alone, not one green alone', async () => {
    // src/a.test.ts goes green alone, src/b.test.ts stays red.
    const { record, tip, log, lines, suspects } = await fullRun('#!/bin/sh\nprintf "[%s]" "$@"; echo\n[ "$2" = suspects ] || [ "$3" = src/a.test.ts ]\n');
    expect(lines).toBe(3);
    expect(record.endsWith(` red src/b.test.ts e12 (${log}) (flaky red: e7)`)).toBe(true);
    expect(suspects).toMatch(suspect(tip, '\\[src/b\\.test\\.ts\\]'));
    expect(readFileSync(log, 'utf8')).toContain('gate: still red alone (');
    expect(readFileSync(log, 'utf8')).toContain(`.alone): src/b.test.ts\n`);
  });

  it('survives a full step or rerun killing its own group, records its signal and unfinished files, and releases the lock (S236)', async () => {
    // gate() has a group of its own too: before the fix the fake check kills that gate, without killing vitest.
    const progress = '\x1b[90mstdout | src/a.test.ts > done\x1b[39m\n ✓ src/a.test.ts (1 test) 1ms\nstderr | src/b.test.ts > running\n ❯ src/c.test.ts 0/1\nstdout | src/b.test.ts > still running\n FAIL  src/unstarted.test.ts:1:1 > unrelated\n';
    // The flaky set runs in the CI evals' step (`beside`): its kill is that step's.
    for (const [step, suffix] of Object.entries({ check: '', alone: '.alone', ci: '.evals', evals_alone: '.evals.e12', flaky: '.evals' })) {
      const kill = `printf "%s\\n" "${step === 'ci' ? '' : progress}"; kill -KILL 0`;
      const { out, code, locked, record, log, lines, skipped } = await fullRun(step === 'alone' ? `#!/bin/sh\n${kill}\n` : '#!/bin/sh\nexit 0\n', {
        check: step === 'check' ? `#!/bin/sh\n${kill}\n` : step === 'alone' ? `#!/bin/sh\nprintf "%s\\n" "${RED}"\nexit 1\n` : '#!/bin/sh\nexit 0\n',
        evals: `#!/bin/sh\ncase "$1" in ${step === 'evals_alone' ? 'ci) echo "failed: e12"; exit 1 ;; e12' : step}) ${kill} ;; esac\nexit 0\n`,
      });
      const killedLog = `${log}${suffix}`;
      expect(code, step).toBe(0);
      expect(locked, step).toBe(false);
      expect(lines, step).toBe(3);
      expect(record, step).toMatch(/^[0-9a-f]{40} [0-9a-f]{7,} \d{4}-\d\d-\d\d \d\d:\d\d red /);
      expect(record, step).toContain(` red check killed by signal 9 (${killedLog})`);
      expect(out, step).toContain(`gate: last full run: ${record.split(' ').slice(1).join(' ')}\n`);
      expect(readFileSync(killedLog, 'utf8'), step).toContain(`gate: test files started but unfinished (as shown in log):\n${step === 'ci' || step === 'flaky' ? '(none visible in log)' : 'src/b.test.ts\nsrc/c.test.ts'}\n`);
      expect(skipped, step).toBe('1\n');
    }
  });

  it('names only the unfinished start line in a killed full check’s log (S236)', async () => {
    const progress = 'start src/a.test.ts\nstart src/b.test.ts\n ✓ src/a.test.ts (1 test) 1ms\n';
    const { record, log } = await fullRun('#!/bin/sh\nexit 0\n', {
      check: `#!/bin/sh\ntest "$BRIEFY_VITEST_STARTS" = 1 || exit 2\nprintf '%s' '${progress}'\nexit 137\n`,
    });
    expect(record).toContain(` red check killed by signal 9 (${log})`);
    expect(readFileSync(log, 'utf8')).toContain('gate: test files started but unfinished (as shown in log):\nsrc/b.test.ts\n');
  });

  it('cleans background children after green, red and signalled steps, and when the gate receives TERM', async () => {
    const fns = ['lock', 'unlock', 'running', 'said', 'full_step'].map(gateFn).join('\n');
    for (const [mode, code] of Object.entries({ green: 0, red: 1, signal: 137, term: 143 })) {
      const run = await gate(`${fns}
        wt=$(dirname "$1") state="$(dirname "$1")/state"
        mkdir "$state" || exit 2
        (
          lock || exit 2
          full_step sh -c '
            (sleep 1; echo leaked > "$1/leaked") &
            case "$2" in
              green) exit 0 ;;
              red) exit 1 ;;
              signal) kill -KILL "$$" ;;
              term) kill -TERM "$PPID"; wait ;;
            esac
          ' step "$state" "${mode}"
        )
        echo "runner:$?"
        said`, '');
      expect(run.code, mode).toBe(0);
      expect(run.out, mode).toContain(`runner:${String(code)}\n`);
      expect(run.out, mode).not.toContain('gate: a full run is on:');
      const stateFiles = readdirSync(join(run.dir, 'state'));
      expect(stateFiles, mode).not.toContain('lock');
      // A surviving child holds the output pipe open until it writes this marker.
      expect(stateFiles, mode).not.toContain('leaked');
    }
  });
});

describe.skipIf(insideJail())('the gate’s reruns alone wait for a quiet machine (S194)', () => {
  /**
   * A clock and a load of their own: `sleep` only writes its seconds down, and the one-minute load is 5.0 — not below
   * half of 10 cores — until `quietAfter` sleeps have passed, then 4.9. `bun` and `scripts/evals.sh` say each rerun.
   * The daemon's `checks-waiting`, in `bin` as its home, goes once `admitAfter` sleeps have passed: its check is let in.
   */
  const machine = async (quietAfter: number, admitAfter = 0): Promise<{ bin: string; slept: () => string[]; ran: () => string; PATH: string; load: string }> => {
    const bin = await tempDir();
    const exe = (name: string, body: string): void => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    };
    exe('sleep', `echo "$1" >> "${bin}/slept"\n[ "$(wc -l < "${bin}/slept")" -lt ${String(admitAfter)} ] || rm -f "${bin}/checks-waiting"`);
    exe('bun', `echo "$3" >> "${bin}/ran"`);
    mkdirSync(join(bin, 'scripts'));
    exe('scripts/evals.sh', `echo "$1" >> "${bin}/ran"; [ "$1" != e12 ]`);
    writeFileSync(join(bin, 'slept'), '');
    writeFileSync(join(bin, 'ran'), '');
    const read = (name: string): string => readFileSync(join(bin, name), 'utf8');
    return {
      bin,
      slept: () => read('slept').split('\n').filter(Boolean),
      ran: () => read('ran'),
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      load: `load1() { [ "$(wc -l < "${bin}/slept")" -ge ${String(quietAfter)} ] && echo 4.9 || echo 5.0; }`,
    };
  };
  const TWO_RED = `${RED}\n${PLAIN}\n`;

  it('waits in 15 s steps until the one-minute load is below half the cores, says how long, then reruns', async () => {
    const m = await machine(3);
    const run = await gate(`${m.load}\nalone "$1"`, TWO_RED, { PATH: m.PATH });
    expect(m.slept()).toEqual(['15', '15', '15']);
    expect(run.out).toContain('gate: waited 45s for load 4.9 below half of 10 cores\n');
    expect(m.ran()).toBe('src/a.test.ts\nsrc/b.test.ts\n');
    expect(run.out).toContain('gate: green alone, so load, not the change');
    expect(run.code).toBe(0);
    // 2026-10-27, on purpose: with task checks beside the full run at any load the wait ran 105-810 s, and past 15 min no
    // rerun was made, so a load-red file stood as red. Past 2 min each runs again alone anyway: a rerun can only clear it.
    const busy = await machine(1000);
    const late = await gate(`${busy.load}\nalone "$1"`, TWO_RED, { PATH: busy.PATH });
    expect([busy.slept().length, busy.ran(), late.code]).toEqual([8, 'src/a.test.ts\nsrc/b.test.ts\n', 0]);
    expect(late.out).toContain('gate: load 5.0 still not below half of 10 cores after 120s: each runs again alone anyway\n');
  });

  it('reruns at once on a machine already quiet, and says it waited 0 s', async () => {
    const m = await machine(0);
    const run = await gate(`${m.load}\nalone "$1"`, TWO_RED, { PATH: m.PATH });
    expect(m.slept()).toEqual([]);
    expect(run.out).toContain('gate: waited 0s for load 4.9 below half of 10 cores\n');
    expect(m.ran()).toBe('src/a.test.ts\nsrc/b.test.ts\n');
  });


  it('waits the same way before a full run’s red evals run again, and past the wait runs them anyway', async () => {
    const evals = async (quietAfter: number): Promise<{ red: string; log: string; ran: string; slept: number }> => {
      const m = await machine(quietAfter);
      const run = await gate(`${gateFn('evals_alone')}\n${m.load}\ncd "${m.bin}" && echo "red:[$(evals_alone "$1")]"`, 'failed: e12 e40\n', { PATH: m.PATH });
      return { red: run.out, log: readFileSync(join(run.dir, 'tests.log'), 'utf8'), ran: m.ran(), slept: m.slept().length };
    };
    const quiet = await evals(2);
    expect(quiet).toEqual({ red: 'red:[ e12]\n', log: 'failed: e12 e40\ngate: waited 30s for load 4.9 below half of 10 cores\n', ran: 'e12\ne40\n', slept: 2 });
    const busy = await evals(1000);
    expect(busy.red).toBe('red:[ e12]\n');
    expect(busy.log).toContain('after 120s: each runs again alone anyway\n');
    expect(busy.ran).toBe('e12\ne40\n');
    expect(busy.slept).toBe(8);
  });

  // Review of #1499: with `turn` gone from full_step every test stayed green, as vitest's home has no checks-waiting.
  it('starts a full run’s next step only once the daemon’s waiting task check is let in, and says how long it held', async () => {
    const m = await machine(0, 3);
    const run = await gate(`${['checks_wait', 'turn', 'full_step'].map(gateFn).join('\n')}
      wt="${m.bin}"
      echo "1 $$" > "$BRIEFY_HOME/checks-waiting"
      full_step sh -c 'echo "step after $(grep -c . slept) sleeps, $(ls checks-waiting 2>/dev/null | grep -c .) waiting" >> ran'`, '', { PATH: m.PATH, BRIEFY_HOME: m.bin });
    expect(m.slept()).toEqual(['15', '15', '15']);
    expect(m.ran()).toBe('step after 3 sleeps, 0 waiting\n');
    expect(run.out).toBe('gate: waited 45s for task checks to take their turn\n');
    expect(run.code).toBe(0);
  });

  it('reads this machine’s one-minute load and its cores', () => {
    const r = spawnSync('bash', ['-c', `${gateFn('load1')}\n${gateFn('cores')}\nload1; cores`], { encoding: 'utf8' });
    expect(r.stdout).toMatch(/^\d+(\.\d+)?\n[1-9]\d*\n$/);
  });
});
