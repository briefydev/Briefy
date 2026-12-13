// A green declared check stands as it said (owner, 2026-12-05): Briefy's own re-runs never turn it red. A red one runs
// once more, and green then is a flaky note.
import { describe, expect, it } from 'vitest';
import { failedBy } from './check-words.js';
import { isFlaky, steadied, TEST_FILE } from './steady.js';
import type { Check } from './verify.js';
import { scopedCheck } from './verify-scope.js';

const green: Check = { name: 'test', ok: true, evidence: '63 passed' };
const red: Check = { name: 'test', ok: false, evidence: '1 failed: mock-saves … then shows success' };
/** A run killed at its time cap, as `verify.ts` says one: timed out, in `failedBy`'s words, no failure named. */
const cut: Check = { ...red, timedOut: true, evidence: failedBy({ exit: null, killed: true, stdout: '', stderr: '' }, '', '') };

/** A check that answers these runs in turn, and counts how many were asked. */
const runs = (...said: readonly Check[]): { readonly again: () => Promise<Check>; readonly asked: () => number } => {
  let asked = 0;
  return {
    again: () => {
      asked += 1;
      return Promise.resolve(said[asked - 1] ?? green);
    },
    asked: () => asked,
  };
};

describe('a green check', () => {
  // g307 (2026-12-04): a re-run of a subset Briefy picked turned a green declared check red and held the task.
  it('stands as it is: Briefy runs nothing again over a green, test or not', async () => {
    for (const first of [green, { ...green, name: 'lint' }]) {
      const r = runs(red, red);
      expect(await steadied({ first, again: r.again })).toEqual(first);
      expect(r.asked()).toBe(0);
    }
  });

  it('knows a test file by the names the usual runners find', () => {
    for (const path of ['src/a.test.ts', 'src/b.spec.tsx', 'src/__tests__/c.js', 'tests/test_api.py', 'test/x.js', 'pkg/y_test.go', 'lib/z_test.py']) expect(TEST_FILE.test(path)).toBe(true);
    for (const path of ['src/testing.ts', 'src/latest.ts', 'docs/tests.md', 'contest/a.ts']) expect(TEST_FILE.test(path)).toBe(false);
  });
});

// Task row 105: another app answered express's test calls, the check went red on a correct fix, and the task failed.
describe('a red check', () => {
  it('runs once more, and green it holds, said flaky, with what the red run said', async () => {
    const r = runs(green);
    const said = await steadied({ first: red, again: r.again });
    expect([said.ok, said.warning, isFlaky(said)]).toEqual([true, true, true]);
    expect(said.evidence).toBe('warning: flaky — red on run 1, green on run 2. Run 1 said:\n1 failed: mock-saves … then shows success');
    expect(r.asked()).toBe(1);
  });

  it('red again, stands as the first red', async () => {
    const r = runs({ ...red, evidence: 'run 2' });
    expect(await steadied({ first: red, again: r.again })).toEqual(red);
    expect(r.asked()).toBe(1);
  });

  it('green on its re-run is a flaky note even where the red named a test file the work changed', async () => {
    for (const evidence of ['✖ saves\n    at src/pages/Settings.test.tsx:12:5', 'Settings.test.tsx:12:5: expected true']) {
      const r = runs(green, red, red);
      const said = await steadied({ first: { ...red, evidence }, again: r.again });
      expect([said.ok, isFlaky(said)]).toEqual([true, true]);
      expect(r.asked()).toBe(1);
    }
  });

  // Briefy never reads a check's name to guess what it runs: a red `lint` gets the same one second run.
  it('runs once more whatever its name', async () => {
    const r = runs({ ...green, name: 'lint' });
    expect(isFlaky(await steadied({ first: { ...red, name: 'lint' }, again: r.again }))).toBe(true);
    expect(r.asked()).toBe(1);
  });

  it('is not run again when it was stopped at its time limit', async () => {
    const r = runs(green);
    expect(await steadied({ first: cut, again: r.again })).toEqual(cut);
    expect(r.asked()).toBe(0);
  });
});

// S176: a test file red in every run runs alone before the red goes back to the worker — a timeout green alone is the
// load, not the change, said with the red runs counted; red alone is the worker's.
describe('a test file red in every run', () => {
  const named = (file: string): Check => ({ ...red, evidence: ` FAIL  ${file} > saves\nError: Test timed out in 20000ms.\n1 failed`, failing: [file] });
  /** The lone runs: each file asked, answered by `said`. */
  const lone = (said: (file: string) => Check): { readonly alone: (file: string) => Promise<Check>; readonly files: string[] } => {
    const files: string[] = [];
    return { alone: (file) => (files.push(file), Promise.resolve(said(file))), files };
  };

  it('isolates timeouts directly, green alone a load warning; an assertion green on its re-run is a flaky note', async () => {
    const l = lone(() => green);
    const batch = runs(red);
    const said = await steadied({ first: { ...named('src/a.test.ts'), evidence: `${named('src/a.test.ts').evidence}\n${named('src/b.test.ts').evidence}`, failing: ['src/a.test.ts', 'src/b.test.ts'] }, again: batch.again, alone: l.alone });
    expect([said.ok, isFlaky(said)]).toEqual([true, true]);
    expect(said.evidence).toMatch(/^warning: load, not the change — red on 1 of 1 runs, green alone: src\/a\.test\.ts, src\/b\.test\.ts\./u);
    expect(batch.asked()).toBe(0);
    expect(l.files).toEqual(['src/a.test.ts', 'src/b.test.ts']);
    const confirmation = runs(green);
    const passing = lone(() => green);
    const asserted = await steadied({ first: { ...named('src/a.test.ts'), evidence: ' FAIL  src/a.test.ts > saves\nAssertionError: expected 1 to be 2' }, again: confirmation.again, alone: passing.alone });
    expect([asserted.ok, isFlaky(asserted)]).toEqual([true, true]);
    expect(confirmation.asked()).toBe(1);
    expect(passing.files).toEqual([]);
  });

  it('red twice, red alone goes back to the worker, with what the lone run said', async () => {
    const l = lone((file) => ({ ...red, evidence: `alone: ${file} red` }));
    const first: Check = { ...red, evidence: ' FAIL  src/a.test.ts > saves\nAssertionError: expected 1 to be 2', failing: ['src/a.test.ts', 'src/b.test.ts'] };
    const said = await steadied({ first, again: runs(red).again, alone: l.alone });
    expect([said.ok, isFlaky(said)]).toEqual([false, false]);
    expect(said.evidence).toContain("not green alone either, so not the load's — src/a.test.ts:\nalone: src/a.test.ts red");
    expect(said.evidence).toContain("not green alone either, so not the load's — src/b.test.ts:\nalone: src/b.test.ts red");
    expect(l.files).toEqual(['src/a.test.ts', 'src/b.test.ts']);
  });

  it('is not green alone where the lone run ran no test, and stays red where no file was named or none can run alone', async () => {
    const empty = await steadied({ first: named('src/a.test.ts'), again: runs(red).again, alone: lone(() => ({ ...green, evidence: '      Tests  0 passed (0)' })).alone });
    expect(empty.ok).toBe(false);
    const l = lone(() => green);
    expect(await steadied({ first: red, again: runs(red).again, alone: l.alone })).toEqual(red);
    expect((await steadied({ first: named('src/a.test.ts'), again: runs(red).again })).ok).toBe(false);
    expect(l.files).toEqual([]);
  });

  // S261: a check that selects its files keeps each whole-file run's per-file times for the next selection, never a
  // one-case run's; a check that selects nothing keeps none.
  it.each([[undefined, [undefined, undefined]], ['near select {files}', [true, undefined]]] as const)('runs alone by the check’s own command with the file named, in a task’s verification, with select %s', async (select, keeps) => {
    const lines: string[] = [];
    const kept: (true | undefined)[] = [];
    const c = { name: 'test', run: 'npm test', scoped: 'vitest run {tests}', ...(select === undefined ? {} : { select }) };
    const run = (line: string, _ms?: number, keep?: true): Promise<Check> => {
      lines.push(line);
      kept.push(keep);
      return Promise.resolve(lines.length === 1 ? named('src/a.test.ts') : green);
    };
    const said = await scopedCheck(c, { run: "vitest run 'src/a.test.ts'", files: ['src/a.test.ts'] }, { run, wider: null, ms: 60_000 });
    expect(lines).toEqual(["vitest run 'src/a.test.ts'", "vitest run 'src/a.test.ts' --testNamePattern '^saves$'"]);
    expect(kept).toEqual(keeps);
    expect([said.ok, said.warning]).toEqual([true, true]);
    expect(said.evidence).toMatch(/red on 1 of 1 runs, green alone: src\/a\.test\.ts/u);
  });
});
