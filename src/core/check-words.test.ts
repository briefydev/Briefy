// Task row 102: a goal's verdict said `test ✗` and nothing else, then `test ✗ (diff: 'simple')` — the tail of a stack.
import { describe, expect, it } from 'vitest';
import { ALONE_RUN, crashedIn, executionLines, executionOf, failedBy, failingFiles, failureLines, loadedRunOf, printedCases, ranNoTest, ranOwnTest, ranPastTime, testRunOf, unloadedFile } from './check-words.js';
import { fill, slowShapes } from '../harness/speed-fixture.js';
import { CARGO_FAIL, JEST_FAIL, JEST_PASS, NODE_FAIL, PYTEST_FAIL, VITEST_FAIL, VITEST_PASS } from '../harness/test-run-fixture.js';

/** What node:test prints for one failing assertion: the mark inline, its tally, then the failure again with its stack. */
const NODE = [
  '✖ one and two never both (0.5ms)',
  'ℹ tests 1',
  'ℹ fail 1',
  '✖ failing tests:',
  '✖ one and two never both (0.5ms)',
  '  AssertionError [ERR_ASSERTION]: one.txt and two.txt are never both here',
  '      at TestContext.<anonymous> (file:///repo/test/apart.test.js:5:10)',
  '  {',
  "    generatedMessage: false,",
  "    diff: 'simple'",
  '  }',
].join('\n');

describe('the words a failed check says', () => {
  it('are the assertion and what failed, never a runner’s tally or its stack, in every dialect', () => {
    expect(failureLines(NODE)).toEqual(['✖ one and two never both (0.5ms)', 'AssertionError [ERR_ASSERTION]: one.txt and two.txt are never both here', 'tests: 1 failed']);
    expect(failureLines(' FAIL  src/a.test.ts > adds\nAssertionError: expected 1 to be 2\n    at src/a.test.ts:3:7')).toEqual(['FAIL  src/a.test.ts > adds', 'AssertionError: expected 1 to be 2']);
    expect(failureLines("src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.")).toEqual(["src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'."]);
    expect(failureLines('--- FAIL: TestAdd (0.00s)\nFAIL\texample.com/a\t0.002s')).toEqual(['--- FAIL: TestAdd (0.00s)', 'FAIL\texample.com/a\t0.002s']);
    expect(failureLines('all good\n3 passed')).toEqual([]);
    // A test that passed is never what failed, however its name reads (task row 102's review).
    expect(failureLines(`✔ returns an error for bad input (0.4ms)\n✔ rejects unexpected tokens (0.2ms)\nok 3 - throws an Error\n${NODE}`)).toEqual(['✖ one and two never both (0.5ms)', 'AssertionError [ERR_ASSERTION]: one.txt and two.txt are never both here', 'tests: 1 failed']);
    expect(failureLines('ok 1 - adds\nnot ok 2 - subtracts')).toEqual(['not ok 2 - subtracts']);
  });

  // Task row 105: 4 of 33 tests failed, the verdict kept the first failure alone, and the chat said "1 test fails".
  it('count the failed tests in each runner’s own words, once, before what failed', () => {
    const TALLY = ['tests: 4 failed, 29 passed'];
    expect(failureLines('Test Suites: 1 failed, 3 passed, 4 total\nTests:       4 failed, 29 passed, 33 total')).toEqual(TALLY);
    expect(failureLines(' Test Files  1 failed | 3 passed (4)\n      Tests  4 failed | 29 passed (33)')[0]).toBe(TALLY[0]);
    expect(failureLines('ℹ tests 33\nℹ pass 29\nℹ fail 4')).toEqual(TALLY);
    expect(failureLines('# tests 33\n# pass 29\n# fail 4')).toEqual(TALLY);
    expect(failureLines('  29 passing (120ms)\n  4 failing\n\n  1) app.listen()\n     Error: expected 200 "OK", got 403')).toEqual([...TALLY, 'Error: expected 200 "OK", got 403']);
    expect(failureLines('==== 4 failed, 29 passed in 0.12s ====')).toEqual(TALLY);
    expect(failureLines('test result: FAILED. 29 passed; 4 failed; 0 ignored')).toEqual(TALLY);
    expect(failureLines('tests: 4 failed, 29 passed\nTypeError: x is not a function')).toEqual([...TALLY, 'TypeError: x is not a function']);
    expect(failureLines('ℹ tests 3\nℹ pass 3\nℹ fail 0')).toEqual([]);
    // Cargo prints a line per test binary, its unit tests first: every line counts (row 105's review).
    expect(failureLines('test result: ok. 10 passed; 0 failed; 0 ignored\ntest result: FAILED. 19 passed; 4 failed; 0 ignored')).toEqual(TALLY);
  });

  // The third 17-job matrix, 2026-11-30: the check's evidence held the run with the change, then its failing file run
  // alone (`steady.ts alone`), and the tip said "tests: 2 failed, 7 passed" of a run that had 1 failed and 5 passed.
  it('count only the run with the change, never the reruns of its failing files alone after it', () => {
    const run = (passed: number): string => `✖ average word length has one decimal (0.8ms)\nAssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\nℹ tests ${String(passed + 1)}\nℹ pass ${String(passed)}\nℹ fail 1`;
    const evidence = `${run(5)}${ALONE_RUN}test/stats.test.js:\n${run(2)}`;
    expect(failureLines(evidence)).toEqual(['✖ average word length has one decimal (0.8ms)', 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', 'tests: 1 failed, 5 passed']);
    expect(testRunOf(evidence)).toMatchObject({ failed: 1, passed: 5 });
  });

  // Row 105's review: a count read anywhere took jest's suites, and a test's own words, for failed tests.
  it('count only a runner’s own count line, never a suite that failed to run or a test’s own words', () => {
    expect(failureLines('Test Suites: 1 failed, 3 passed, 4 total\nTests:       29 passed, 29 total')).toEqual(['Test Suites: 1 failed, 3 passed, 4 total']);
    expect(failureLines('--- FAIL: TestRetry (0.00s)\n    retry_test.go:12: got 2 failed, want 0')).toEqual(['--- FAIL: TestRetry (0.00s)', 'retry_test.go:12: got 2 failed, want 0']);
    expect(failureLines(" FAIL  src/a.test.ts > counts\nAssertionError: expected '2 failed, 1 passed' to be '1 failed'")).toContain("AssertionError: expected '2 failed, 1 passed' to be '1 failed'");
  });

  it('lead with the limit a check was stopped at, then what failed before the last words reach', () => {
    const killed = failedBy({ exit: null, killed: true, stdout: NODE, stderr: '' }, NODE, "    diff: 'simple'\n  }");
    expect(killed.split('\n')[0]).toBe('stopped at 5m00s: it ran past its time — it said last: ✖ one and two never both (0.5ms)');
    expect(failureLines(killed)[0]).toMatch(/^stopped at 5m00s/u);
    expect(failedBy({ exit: 1, killed: false, stdout: '', stderr: '' }, '', '')).toBe('exited 1, saying nothing');
  });

  it('keeps errors outside named tests even when they fall outside the retained tail', () => {
    const header = 'FAIL src/a.test.ts > adds';
    const assertion = 'AssertionError: expected 1 to be 2';
    const diagnostic = "src/b.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.";
    const error = 'Error: the build could not load its configuration';
    const log = '2026-10-29T17:51:04.517Z the ledger could not read a chat turn: Error: no sealed session';
    const last = '    at build (src/build.ts:1:1)\n'.repeat(30);
    const said = [log, header, log, assertion, 'Tests 1 failed (1)', diagnostic, error, last].join('\n');
    const expected = [header, assertion, 'tests: 1 failed', diagnostic, error];
    expect(failureLines(said)).toEqual(expected);
    expect(failedBy({ exit: 1, killed: false, stdout: said, stderr: '' }, said, last)).toBe(`${expected.join('\n')}\n…\n${last}`);
  });

  it('keeps a timestamped error without a named test ahead of a stack-only tail', () => {
    const error = '2026-10-29T17:51:04.517Z Error: could not load configuration';
    const last = '    at load (src/config.ts:1:1)\n'.repeat(30);
    const said = `${error}\n${last}`;
    expect(failureLines(said)).toEqual(['2026-10-29T17:51:04.517Z Error: could not load configuration']);
    expect(failedBy({ exit: 1, killed: false, stdout: said, stderr: '' }, said, last)).toBe(`${error}\n…\n${last}`);
  });

  it('keeps every clone’s two locations ahead of a consoleFull summary tail', () => {
    const longPath = `src/${'nested-directory/'.repeat(15)}shared.ts`;
    const summary = [
      '│ typescript │ 2000 │ 120000 │ 900000 │ 2 │ 12 │'.repeat(20),
      'Found 2 clones.',
      'ERROR: jscpd found too many duplicates (0.0%) over threshold (0.0%)',
    ].join('\n');
    const said = [
      'Clone found (typescript):',
      ' - src/harness/first.ts [12:3 - 18:8] (6 lines, 47 tokens)',
      '   src/harness/second.test.ts [40:2 - 46:7]',
      ' 12 │ const shared = value;',
      'Clone found (typescript)',
      ` - ${longPath} [101:1 - 108:2]`,
      '   src/harness/fourth.ts [201:4 - 208:5]',
      summary,
    ].join('\n');
    const evidence = failedBy({ exit: 1, killed: false, stdout: said, stderr: '' }, said, summary);
    expect(evidence).toContain('src/harness/first.ts [12:3 - 18:8]');
    expect(evidence).toContain('src/harness/second.test.ts [40:2 - 46:7]');
    expect(evidence).toContain(`${longPath} [101:1 - 108:2]`);
    expect(evidence).toContain('src/harness/fourth.ts [201:4 - 208:5]');
    expect(evidence).toContain('ERROR: jscpd found too many duplicates');
    expect(failureLines('Clone found (typescript):\n - src/incomplete.ts [1:1 - 4:2]\nmissing a second location')).toEqual([]);
  });

  // 2026-10-13: a repo gives a slow check its own time (`.briefy.json` minutes), and the stop says that time.
  it('say the limit the repo gave the check, and read as a stop whatever that limit was', () => {
    const fifteen = failedBy({ exit: null, killed: true, stdout: '', stderr: '' }, '', '', 15 * 60_000);
    expect(fifteen).toBe('stopped at 15m00s: it ran past its time');
    expect([ranPastTime(fifteen), ranPastTime('stopped at 5m00s: it ran past its time — it said last: x'), ranPastTime('stopped at the door: it said no')]).toEqual([true, true, false]);
  });
});

// #184 (2026-10-13): the heal's brief kept one of its failing files. Lines cut from that run's own vitest log
// (/tmp/full1.log, 54 failed tests in 26 files) and from node 24's runner, read for the files that failed.
const VITEST_RUN = [
  '⎯⎯⎯⎯⎯⎯ Failed Tests 54 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  src/ui/draft-speed.test.ts > a key on a long draft costs time in proportion to it (row 41) > in the composer, on short lines',
  'AssertionError: expected [ …(5) ] to deeply equal []',
  ' FAIL  src/ui/draft-speed.test.ts > a key on a long draft costs time in proportion to it (row 41) > in the composer, on a run of spaces',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/54]⎯',
  ' FAIL  src/engine/way-back.test.ts > the way back to the board > keeps `briefy` on the strip with twelve agents open, and the tab in front whole',
  'Error: Test timed out in 20000ms.',
  ' Test Files  26 failed | 718 passed | 13 skipped (757)',
].join('\n');
/** #687's red run: the failing test named only by the frame vitest points at. */
const JUDGE_RUN = ['AssertionError: expected 2 to be 1 // Object.is equality', ' ❯ src/harness/judge-verdicts.test.ts:490:21', '    488|     const v = verdictOf(said);'].join('\n');
/** #776's red run (g42): an unhandled error, named by the file it originated in and never by a FAIL line. */
const UNHANDLED_RUN = [
  '⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯',
  'Error: listen EPERM: operation not permitted 127.0.0.1',
  'This error originated in "src/ui/client.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.',
  'The latest test that might\'ve caused the error is "reaches its caller whole". It might mean one of the following:',
].join('\n');
const NODE_RUN = ['✖ failing tests:', '', 'test at src/b.test.js:4:1', '✖ keeps its word (401.2ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:'].join('\n');

describe('the test files a red check names', () => {
  it("reads vitest's FAIL lines, each file once", () => {
    expect(failingFiles(VITEST_RUN)).toEqual(['src/ui/draft-speed.test.ts', 'src/engine/way-back.test.ts']);
  });
  it("reads node's own runner", () => {
    expect(failingFiles(NODE_RUN)).toEqual(['src/b.test.js']);
  });
  it('names none where the runner says no file', () => {
    expect(failingFiles('src/a.ts(3,1): error TS2322: Type string is not assignable\nFAIL build')).toEqual([]);
  });
  // S211: #687 was held on "named no failing test file" over vitest's ❯ line, #776 over its unhandled-error lines.
  it("reads vitest's ❯ <file>:<line>:<col>, without its line and column", () => {
    expect(failingFiles(JUDGE_RUN)).toEqual(['src/harness/judge-verdicts.test.ts']);
  });
  it('reads the file an unhandled error originated in', () => {
    expect(failingFiles(UNHANDLED_RUN)).toEqual(['src/ui/client.test.ts']);
  });
  it('reads every form at once, each file once', () => {
    expect(failingFiles([VITEST_RUN, JUDGE_RUN, UNHANDLED_RUN, ' ❯ src/ui/draft-speed.test.ts:12:3'].join('\n'))).toEqual(['src/ui/draft-speed.test.ts', 'src/engine/way-back.test.ts', 'src/harness/judge-verdicts.test.ts', 'src/ui/client.test.ts']);
  });
  it('names no source file a ❯ line points into', () => {
    expect(failingFiles(' ❯ src/harness/judge.ts:41:7')).toEqual([]);
  });
});

// Design #286 slice 9, block 5: a test run in a worker pane reads as its counts and the tests that failed — read off
// what the runner printed, never off the command that ran it.
describe('a test run, read off its output', () => {
  const TEN = { name: 'sample.test.ts > sum > carries a ten', why: 'AssertionError: expected 10 to be 11 // Object.is equality' };

  it('reads vitest’s and jest’s counts, how long they took, and each failed test with its first assertion line', () => {
    expect(testRunOf(VITEST_FAIL)).toEqual({ passed: 18, failed: 2, ms: 117, failures: [TEN, { name: 'sample.test.ts > sum > keeps a sign', why: 'AssertionError: expected -2 to be 2 // Object.is equality' }] });
    expect(testRunOf(VITEST_PASS)).toEqual({ passed: 20, failed: 0, ms: 105, failures: [] });
    expect(testRunOf(JEST_FAIL)).toEqual({ passed: 2, failed: 1, ms: 173, failures: [{ name: 'sum › carries a ten', why: 'expect(received).toBe(expected) // Object.is equality' }] });
    expect(testRunOf(JEST_PASS)).toEqual({ passed: 3, failed: 0, ms: 142, failures: [] });
  });

  it('reads this repo’s own vitest run: its totals, its seconds, and a FAIL row with the AssertionError under it', () => {
    const log = '2026-10-29T17:51:04.517Z the ledger could not read a chat turn: Error: no sealed session';
    const run = [' FAIL  src/ui/a.test.ts > the pane > draws it', ...Array.from({ length: 5 }, () => log), 'AssertionError: expected 1 to be 2', '', ' Test Files  1 failed (1)', '      Tests  2 failed | 18 passed (20)', '   Duration  64.42s (transform 1.2s)'].join('\n');
    expect(testRunOf(run)).toEqual({ passed: 18, failed: 2, ms: 64_420, failures: [{ name: 'src/ui/a.test.ts > the pane > draws it', why: 'AssertionError: expected 1 to be 2' }] });
    expect(failureLines(run)).toEqual(['FAIL  src/ui/a.test.ts > the pane > draws it', 'AssertionError: expected 1 to be 2', 'tests: 2 failed, 18 passed']);
    // A file alone is no test: vitest's ` FAIL  file` row for a file that failed to load names none.
    expect(testRunOf(' FAIL  src/ui/a.test.ts\nError: cannot find module\n      Tests  1 failed (1)')?.failures).toEqual([]);
  });

  it('reads node:test, cargo and pytest too, each failure once', () => {
    expect(testRunOf(NODE_FAIL)).toEqual({ passed: 1, failed: 1, ms: 54.193083, failures: [{ name: 'carries a ten', why: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:' }] });
    expect(testRunOf(CARGO_FAIL)).toEqual({ passed: 1, failed: 1, ms: 0, failures: [{ name: 'tests::carries_a_ten', why: 'assertion `left == right` failed' }] });
    expect(testRunOf(PYTEST_FAIL)).toEqual({ passed: 1, failed: 1, ms: 20, failures: [{ name: 'test_sum.py::test_carries_a_ten', why: 'assert 10 == 11' }] });
  });

  // The 17-job matrix, 2026-11-30: a plain Python folder's review check ran `python3 -m unittest`, read as no run.
  it('reads Python’s unittest count, its skips and each failed or broken test', () => {
    const pass = 'test_chart (proof.test_chart.Chart.test_chart) ... ok\n\n----------------------------------------------------------------------\nRan 1 test in 0.250s\n\nOK\n';
    expect(testRunOf(pass)).toEqual({ passed: 1, failed: 0, ms: 250, failures: [] });
    expect(loadedRunOf(pass)).not.toBeNull();
    const fail = 'FAIL: test_a (t.Case.test_a)\nAssertionError: 2 != 3\n\nERROR: test_b (t.Case.test_b)\n\nRan 4 tests in 0.010s\n\nFAILED (failures=1, errors=1, skipped=1)\n';
    expect(testRunOf(fail)).toEqual({ passed: 1, failed: 2, ms: 10, failures: [{ name: 'test_a (t.Case.test_a)', why: '' }, { name: 'test_b (t.Case.test_b)', why: '' }] });
    expect(loadedRunOf('\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n')).toBeNull();
  });

  // Review #377: past eight the pane says how many more failed, and a name cut to its row's limit says it was cut.
  it('hands the pane eight failed tests at most, and a name or a why too long cut with `…`', () => {
    const name = `src/a.test.ts > ${'deep suite > '.repeat(20)}its test`;
    const run = [...Array.from({ length: 10 }, (_, i) => ` FAIL  src/a.test.ts > case ${String(i)}`), ` FAIL  ${name}`, `AssertionError: expected ${'1 '.repeat(200)}`, '      Tests  11 failed (11)'].join('\n');
    const failures = testRunOf(run)?.failures ?? [];
    expect([failures.length, failures.at(-1)?.name]).toEqual([8, 'src/a.test.ts > case 7']);
    const [long] = testRunOf(run.split('\n').slice(10).join('\n'))?.failures ?? [];
    const { name: cut, why } = long ?? { name: '', why: '' };
    expect([cut.length, cut.includes('…'), cut.endsWith('its test')]).toEqual([160, true, true]);
    expect([why.length <= 160, why.endsWith('…')]).toEqual([true, true]);
  });

  it('is no run where no runner counted anything, whatever the output says', () => {
    expect(testRunOf('building chunk 1 of 9 … dist/chunk-1.js  12 kB\nError: expected a module\nFAIL build')).toBeNull();
    expect(testRunOf('')).toBeNull();
  });

  // Row 120 rewrote 80 slow patterns: a long line, and many lines that start like a count or a name, read in time —
  // weighed in reads (rule 3); what one pattern does inside a scan is `regexp/no-super-linear-*`'s (eslint.config.js).
  it('reads a long line and twenty thousand near-misses in time', () => {
    const counted = '\n      Tests  1 failed | 2 passed (3)';
    const nearMiss = `● ${'a'.repeat(80)}\nTests ${' '.repeat(50)}x  FAIL ${'b'.repeat(40)}\n`;
    expect(slowShapes(() => testRunOf, { 'a long line': (n) => `${fill('x ', n)}${counted}`, 'near-misses': (n) => `${fill(nearMiss, n)}${counted}` })).toEqual([]);
    expect(testRunOf(`${'x '.repeat(100_000)}\n${nearMiss.repeat(10_000)}${counted}`)?.failed).toBe(1);
  });
});

describe('bun test, piped', () => {
  it('is counted from its own pass and fail lines, and a case that printed the ran line is seen', () => {
    const green = 'bun test v1.4.2 (744846f84)\n\nsrc/__proof__/a.test.ts:\nbriefy-test-ran src/__proof__/a.test.ts\n\n 1 pass\n 0 fail\n 1 expect() calls\nRan 1 test across 1 file. [3.00ms]\n';
    expect(loadedRunOf(green)).toMatchObject({ passed: 1, failed: 0 });
    expect(executionOf(green).ran).toEqual(['src/__proof__/a.test.ts']);
    expect(testRunOf(' 5 pass\n 2 fail\n 9 expect() calls\nRan 7 tests across 2 files. [8.00ms]\n')).toMatchObject({ passed: 5, failed: 2 });
    expect(loadedRunOf('bun test v1.4.2\n\n 0 pass\n 0 fail\nRan 0 tests across 0 files.\n')).toBeNull();
  });
});

// Read off vitest 4.1.11, bun 1.4.2 and node 24.18 (spec), each printing from inside `console.group('inside')`.
describe('a review check’s own marker line', () => {
  const file = 'src/__proof__/a.test.ts';
  it('counts after the blanks a runner put before it, and the verifier’s own list still reads it only at a line’s start', () => {
    const said = `stdout | ${file} > outer > a\ninside\n  briefy-test-ran ${file}\n\n Test Files  1 passed (1)\n      Tests  1 passed (1)`;
    expect(printedCases(said)).toEqual([file]);
    expect(executionOf(said).ran).toEqual([]);
    expect(executionOf(`briefy-test-setup ${file}\n  briefy-test-ran ${file}`).setupFailed).toEqual([file]);
    expect(printedCases(`\tbriefy-test-ran ${file}\nbriefy-test-ran ${file}`)).toEqual([file]);
  });

  it.each([`log: briefy-test-ran ${file}`, `"briefy-test-ran ${file}"`, `> briefy-test-ran ${file}`, `#   briefy-test-ran ${file}`, `+ briefy-test-ran ${file}`, `  console.log('briefy-test-ran ${file}');`, `tests/a.py briefy-test-ran ${file}`])('never counts inside other text: %s', (line) => {
    expect(printedCases(`  ${line}\n${line}`)).toEqual([]);
  });
});

// S156 and task #471's review: a run that ran no test did not load; one whose count no dialect here reads is no such run.
describe('a program that died on an uncaught error', () => {
  it('is known by its runtime’s own shape: node’s caret then the error, python’s traceback then the error', () => {
    expect(crashedIn(['/repo/a.js:3', "    throw new Error('boom');", '    ^', '', 'Error: boom', '    at main (/repo/a.js:3:11)'])).toBe(true);
    expect(crashedIn(['Traceback (most recent call last):', '  File "a.py", line 1, in <module>', "ModuleNotFoundError: No module named 'x'"])).toBe(true);
  });
  it('is not a line that holds the word, nor an error a run logged and went on from', () => {
    expect(crashedIn(['src/a.ts:12: throw new TypeError("x")', 'found 1 Error'])).toBe(false);
    expect(crashedIn(['✔ rejects bad input', 'Error: bad input', '    at parse (a.js:2:9)', 'ℹ pass 1'])).toBe(false);
  });
});

// Walk 5 (2026-11-29): node counted each test file a TypeScript conversion left unable to load as one failed test, and
// the throw-probe read the run as a loaded red. The words are node 24.18's own.
describe('a test file node:test could not load', () => {
  const MISSING = "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/src/store.js' imported from /repo/test/store.test.ts";
  const RESOLVE = ['node:internal/modules/esm/resolve:271', '    throw new ERR_MODULE_NOT_FOUND(', '          ^'];
  /** node's spec reporter on a run of `file` that died on `error`, under `above`: the place, source line and caret. */
  const died = (file: string, o: { readonly error?: string; readonly above?: readonly string[]; readonly pass?: number; readonly more?: string } = {}): string => [
    ...(o.above ?? RESOLVE), '', o.error ?? MISSING, '    at finalizeResolution (node:internal/modules/esm/resolve:271:11)', '', 'Node.js v24.18.0',
    `✖ ${file} (33.1ms)`, ...(o.more === undefined ? [] : [o.more]), `ℹ tests ${String(1 + (o.pass ?? 0))}`, `ℹ pass ${String(o.pass ?? 0)}`, 'ℹ fail 1', '',
    '✖ failing tests:', '', `test at ${file}:1:1`, `✖ ${file} (33.1ms)`, "  'test failed'",
  ].join('\n');

  it('is the error the file died on, with the place node showed where it is the run’s own file', () => {
    expect(unloadedFile(died('test/store.test.ts'), 'test/store.test.ts')).toBe(MISSING);
    const syntax = { error: "SyntaxError: Unexpected token ';'", above: ['file:///repo/src/lib.js:2', '  const sum = a +;', '                 ^'] };
    expect(unloadedFile(died('./test/a.test.js', syntax), 'test/a.test.js')).toBe("SyntaxError: Unexpected token ';' (file:///repo/src/lib.js:2)");
  });

  it('is read the same off node’s TAP reporter', () => {
    const tap = ['TAP version 13', ...RESOLVE.map((line) => `# ${line}`), `# ${MISSING}`, '# Subtest: test/store.test.ts', 'not ok 1 - test/store.test.ts', '  ---', "  error: 'test failed'", '  ...', '1..1', '# tests 1', '# pass 0', '# fail 1'];
    expect(unloadedFile(tap.join('\n'), 'test/store.test.ts')).toBe(MISSING);
  });

  it('is not a run where a case ran, one of another file, or one that showed no error it died on', () => {
    const file = 'test/store.test.ts';
    for (const said of [died(file, { pass: 1 }), died(file, { more: '✖ adds a link (0.3ms)' }), died('test/other.test.ts'), died(file, { above: [], error: 'it exited 1' })]) expect(unloadedFile(said, file)).toBe(null);
  });

  // Walk 5's review: a base that died with no error shown was taken for one where the file loaded.
  it('ran a test of the file only where one passed or one that is not the file failed — never by an error it cannot read', () => {
    const file = 'test/store.test.ts';
    const runs = [died(file, { pass: 1 }), died(file, { more: '✖ adds a link (0.3ms)' }), died(file), died(file, { above: [], error: 'it exited 1' }), 'ℹ tests 0'];
    expect(runs.map((said) => ranOwnTest(said, file))).toEqual([true, true, false, false, false]);
  });
});

describe('the lists a check recorded, as lines', () => {
  const none = { ran: [], setupFailed: [], leftOut: [] };
  // Live, 2026-11-27: `node --test` passed 11 tests and the Changes pane said `tests run: none recorded`.
  it('says nothing where no list was recorded', () => {
    expect(executionLines([{ execution: none }, {}])).toEqual([]);
  });
  it('says only the lists that hold a file, with the tests line first', () => {
    expect(executionLines([{ execution: { ...none, ran: ['a.test.ts'] } }])).toEqual(['tests run: a.test.ts']);
    expect(executionLines([{ execution: { ...none, setupFailed: ['b.test.ts'] } }])).toEqual(['tests run: none', 'setup failed: b.test.ts']);
  });
});

describe('a run that ran no test', () => {
  it('counted none, said so in its runner’s words, or said nothing at all', () => {
    const none = [' Test Files  0 passed\n      Tests  0 passed (0)', 'ℹ tests 0\nℹ pass 0\nℹ fail 0', '  0 passing (1ms)', 'test result: ok. 0 passed; 0 failed; 0 ignored', '', '  \n'];
    expect(none.filter((evidence) => !ranNoTest({ evidence }))).toEqual([]);
    expect(ranNoTest({ evidence: 'ran nothing: ok  \texample.com/pkg\t0.002s [no tests to run]', ungated: true })).toBe(true);
  });

  it('is never one that counted a test, or one in a dialect no count here reads', () => {
    const unread = ['ok  \texample.com/pkg\t0.012s', '  3 passed (2.1s)', 'Finished in 0.01 seconds\n3 examples, 0 failures'];
    expect([VITEST_PASS, NODE_FAIL, ...unread].filter((evidence) => ranNoTest({ evidence }))).toEqual([]);
  });
});
