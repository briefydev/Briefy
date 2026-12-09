// A must-fix shown, not said (`prove.ts`): each written as a test, run jailed on the PR's own code, and run again
// with its one-line suggestion in — the verdict is what the test did, never what the review claimed.
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { attempt, ok, type Result } from '../core/result.js';
import { commitAll, fixtureRepo, gitIn, headSha } from '../workers/fixture.js';
import { proofBody, proveClaims, proveClean, shownOnly, type Claim } from './prove.js';
import { onHost } from '../workers/jail-fixture.js';
import { assertReviewRoute, reviewerHarness } from './review-fixture.js';
import { WORKER_MARK } from './spec.js';
import * as checkLane from './check-lane.js';
// onHost cases (from main's #523) need a real nested check, which a jail refuses (S168): they skip inside the jail and run on the host.

const SRC = 'export const half = (n) => n / 3;\nexport const twice = (n) => n * 2;\n';

/** A test file that exits 1, saying why, when `expr` is not `want`. */
const probe = (expr: string, want: number): string => `import { half, twice } from '../src/m.js';\nconst got = ${expr};\nif (got !== ${String(want)}) { console.error('\\u001b[31mgot', got, '\\u001b[39m'); process.exit(1); }\n`;

const HALF: Claim = { path: 'src/m.js', line: 1, claim: 'half divides by 3', suggestion: 'export const half = (n) => n / 2;' };
const TWICE: Claim = { path: 'src/m.js', line: 2, claim: 'twice is wrong', suggestion: '' };

const CLAIMS: readonly Claim[] = [
  HALF,
  TWICE,
  { path: 'src/m.js', line: 1, claim: 'half again', suggestion: '' },
  { path: 'src/m.js', line: 2, claim: 'a load that fails', suggestion: '' },
  { path: 'src/m.js', line: 2, claim: 'over a file the PR has', suggestion: '' },
];

const TESTS = [
  { n: 1, file: 'proof/one.mjs', content: probe('half(4)', 2), run: 'node proof/one.mjs' },
  { n: 2, file: 'proof/two.mjs', content: probe('twice(2)', 4), run: 'node proof/two.mjs' },
  { n: 3, file: 'proof/three.mjs', content: probe('half(3)', 2), run: 'node proof/three.mjs' },
  { n: 4, file: 'proof/four.mjs', content: "import { gone } from '../src/gone.js';\n", run: 'node proof/four.mjs' },
  { n: 5, file: 'src/m.js', content: 'process.exit(1)\n', run: 'node src/m.js' },
];

const rung = { name: 'model-b', ask: (): Promise<Result<string, string>> => Promise.resolve(ok(JSON.stringify({ tests: TESTS }))) };

afterEach(() => { vi.restoreAllMocks(); });

const SCRIPT = 'module.exports = (n) => n / 3;\n';
const SCRIPT_CLAIM: Claim = { ...HALF, path: 'src/m.cjs', suggestion: 'module.exports = (n) => n / 2;' };
const SCRIPT_TEST = { n: 1, file: 'proof/half.cjs', content: "const half = require('../src/m.cjs'); const got = half(6); if (got !== 3) throw new Error('half(6): ' + got);\n", run: 'node proof/half.cjs' };

/** Execute the saved source; only the child-process boundary is a stand-in because macOS refuses nested jails. */
const proofExecutor = (options: { readonly execution?: true; readonly alias?: 'absolute' | 'dotted' } = {}): { readonly dirs: string[]; readonly ran: MockInstance<typeof checkLane.runCheck> } => {
  const dirs: string[] = [];
  const ran = vi.spyOn(checkLane, 'runCheck').mockImplementation((cwd, jailed) => {
    dirs.push(cwd);
    expect(jailed.args.at(-1)).toBe(SCRIPT_TEST.run);
    const at = join(cwd, SCRIPT_TEST.file);
    const require = createRequire(at);
    Reflect.deleteProperty(require.cache, require.resolve(join(cwd, SCRIPT_CLAIM.path)));
    const executed = options.alias === 'absolute' ? at : options.alias === 'dotted' ? `./${SCRIPT_TEST.file}` : SCRIPT_TEST.file;
    const result = attempt((): void => { runInNewContext(readFileSync(at, 'utf8'), { require, Error }); });
    const output = result.ok ? 'half(6): passed' : result.error.message;
    const execution = options.execution === true ? `\nbriefy-test-ran ${executed}\nTests 1 ${result.ok ? 'passed' : 'failed'}` : '';
    return Promise.resolve({ exit: result.ok ? 0 : 1, stdout: `${output}${execution}`, stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
  });
  return { dirs, ran };
};

describe('a review’s must-fix', () => {
  it.each([{ word: 'off', answerIn: 'notes' }, { word: 'on', answerIn: 'notes' }, { word: 'on', answerIn: 'summary' }, { word: 'on', answerIn: 'earlier' }] as const)('$word / $answerIn: the proof writer returns its verdict through the selected path', async ({ word, answerIn }) => {
    const r = reviewerHarness({ word, answerIn, answer: '{"tests":[{"n":1,"not":"the requirement was explicitly waived"}]}' });
    const proofs = await proveClaims({ cwd: '/r', rung: r.rung, job: r.job }, { head: 'abc123', claims: [HALF] });
    expect(proofs).toEqual([{ claim: HALF, verdict: 'opinion', test: null, evidence: 'the requirement was explicitly waived' }]);
    assertReviewRoute(r, word, 1, 'half divides by 3');
  });

  it('on reports a worker failure or unusable proof answer instead of silently clearing findings', async () => {
    const failed = reviewerHarness({ word: 'on', answer: '{}', failure: 'reviewer unavailable' });
    await expect(proveClaims({ cwd: '/r', rung: failed.rung, job: failed.job }, { head: 'abc123', claims: [HALF] })).rejects.toThrow('proof writer: reviewer unavailable');
    const bad = reviewerHarness({ word: 'on', answer: '{}' });
    await expect(proveClaims({ cwd: '/r', rung: bad.rung, job: bad.job }, { head: 'abc123', claims: [HALF] })).rejects.toThrow('proof writer answered something other than tests');
    expect([...failed.asked, ...bad.asked]).toEqual([]);
  });

  it.each(['off', 'on'] as const)('%s: saves and executes finding tests in writable scratch, returns evidence, and leaves the reviewed tree alone', async (word) => {
    const repo = await fixtureRepo({ 'src/m.cjs': SCRIPT }, 'reviewed');
    const head = headSha(repo);
    const r = reviewerHarness({
      word,
      answer: (prompt) => JSON.stringify({ tests: prompt.includes('Briefy saves and runs those tests in an isolated writable scratch checkout') ? [SCRIPT_TEST] : [] }),
    });
    const { dirs, ran } = proofExecutor();
    const proofs = await proveClaims({ cwd: repo, rung: r.rung, job: r.job }, { head, claims: [SCRIPT_CLAIM] });
    expect(proofs).toEqual([{ claim: SCRIPT_CLAIM, verdict: 'proven', test: SCRIPT_TEST, evidence: 'half(6): 2' }]);
    expect(ran.mock.results).toHaveLength(2);
    expect(dirs[0]).not.toBe(repo);
    expect(new Set(dirs).size).toBe(1);
    expect(existsSync(dirs[0] ?? '')).toBe(false);
    expect(readFileSync(join(repo, 'src/m.cjs'), 'utf8')).toBe(SCRIPT);
    expect(existsSync(join(repo, SCRIPT_TEST.file))).toBe(false);
    expect(gitIn(repo, ['status', '--porcelain'])).toBe('');
    expect(headSha(repo)).toBe(head);
    const body = proofBody(head, proofs);
    expect(body).toContain(SCRIPT_TEST.content.trim());
    expect(body).toContain('half(6): 2');
    assertReviewRoute(r, word, 1, 'half divides by 3');
    if (word === 'on') expect(r.starts[0]?.line).not.toContain('do not edit files, run checks');
  });

  const cleanRepo = (): Promise<string> => fixtureRepo({ 'src/m.cjs': SCRIPT.replace('/ 3', '/ 2') }, 'reviewed');
  const unchangedSource = (repo: string, source: string): void => {
    expect(readFileSync(join(repo, 'src/m.cjs'), 'utf8')).toBe(source);
    expect(existsSync(join(repo, SCRIPT_TEST.file))).toBe(false);
  };
  const checkHalf = (repo: string, check = SCRIPT_TEST) => proveClean({ cwd: repo, by: 'review-cli:model-b', check }, { head: headSha(repo), path: 'src/m.cjs', requirement: 'half(6) equals 3' });

  it('a verdict’s positive check executes new source once on the captured head', async () => {
    const source = SCRIPT.replace('/ 3', '/ 2');
    const repo = await cleanRepo();
    const head = headSha(repo);
    const { dirs, ran } = proofExecutor({ execution: true });
    const result = await checkHalf(repo);
    expect(result.by).toBe('review-cli:model-b');
    expect(result.proof).toMatchObject({ verdict: 'passed', test: SCRIPT_TEST });
    expect(result.proof?.evidence).toContain('half(6): passed');
    expect(ran).toHaveBeenCalledTimes(1);
    expect(dirs[0]).not.toBe(repo);
    expect(existsSync(dirs[0] ?? '')).toBe(false);
    unchangedSource(repo, source);
    expect(headSha(repo)).toBe(head);
  });

  it.each(['absolute', 'dotted'] as const)('recognises the exact proof file through its %s execution path', async (alias) => {
    const repo = await cleanRepo();
    const { ran } = proofExecutor({ execution: true, alias });
    const result = await checkHalf(repo);
    expect(result.proof?.verdict).toBe('passed');
    expect(ran).toHaveBeenCalledTimes(1);
  });

  // The 17-job matrix, 2026-11-30: two reviews of a plain Python folder named their check as a module or a discover
  // pattern, never the path. The bank, 2026-12-05: a Go review ran its check by package and test name (`go test -run`),
  // never the file, and two reviews were read as no check at all. Whatever the command, the file's own printed line
  // says whether it ran: none is a check that did not run, never no check.
  it.each([
    'python3 -m unittest -v proof.half',
    'python3 -m unittest discover -s proof -p "half.cjs" -t .',
    'go test -run TestProofHalf -v .',
  ])('runs a check whatever its command names it by: %s', async (run) => {
    const ran = vi.spyOn(checkLane, 'runCheck').mockResolvedValue({ exit: 0, stdout: `briefy-test-ran ${SCRIPT_TEST.file}\n`, stderr: 'test_half ... ok\n\nRan 1 test in 0.001s\n\nOK\n', timedOut: false, peakBytes: 0, ranMs: 0 });
    const result = await checkHalf(await cleanRepo(), { ...SCRIPT_TEST, run });
    expect(result.proof?.verdict).toBe('passed');
    expect(ran).toHaveBeenCalledTimes(1);
    ran.mockResolvedValue({ exit: 0, stdout: 'ok\n', stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
    expect((await checkHalf(await cleanRepo(), { ...SCRIPT_TEST, run: 'python3 -m unittest proof.other' })).proof?.verdict).toBe('unloaded');
  });

  it('a failed positive check is not inverted into a clean result', async () => {
    const repo = await fixtureRepo({ 'src/m.cjs': SCRIPT }, 'reviewed');
    const { ran } = proofExecutor({ execution: true });
    const result = await checkHalf(repo);
    expect(result.proof?.verdict).toBe('shown');
    expect(ran).toHaveBeenCalledTimes(1);
  });

  const unseen = (kind: string): string => {
    if (kind.endsWith('unrelated')) return `the run of ${SCRIPT_TEST.file} counted 1 passed and 0 failed`;
    return kind === 'echo-file' ? `${SCRIPT_TEST.file} exited 0 and no test case was counted` : `${SCRIPT_TEST.file} ran zero test cases`;
  };
  it.each(['zero-tests', 'refused-jail', 'syntax-only', 'echo-file', 'unreported-script', 'syntax-unrelated', 'echo-unrelated'] as const)('%s never certifies an executed independent assertion', async (kind) => {
    const source = SCRIPT.replace('/ 3', '/ 2');
    const repo = await cleanRepo();
    const command = kind.startsWith('syntax') ? `node --check ${SCRIPT_TEST.file}` : kind.startsWith('echo') ? `echo ${SCRIPT_TEST.file}` : SCRIPT_TEST.run;
    const ran = vi.spyOn(checkLane, 'runCheck').mockResolvedValue({ exit: 0, stdout: kind.endsWith('unrelated') ? 'briefy-test-ran proof/unrelated.test.ts\nTests 1 passed' : kind === 'zero-tests' ? 'No test files found, exiting with code 0' : kind === 'refused-jail' ? '' : kind === 'echo-file' ? SCRIPT_TEST.file : '', stderr: kind === 'refused-jail' ? 'sandbox-exec: sandbox_apply: Operation not permitted' : '', timedOut: false, peakBytes: 0, ranMs: 0 });
    const result = await checkHalf(repo, { ...SCRIPT_TEST, run: command });
    expect(result.proof?.verdict).toBe('unloaded');
    expect(result.proof?.evidence).toContain(`execution unknown: ${unseen(kind)}`);
    expect(ran).toHaveBeenCalledTimes(1);
    unchangedSource(repo, source);
  });

  const MARKER = `briefy-test-ran ${SCRIPT_TEST.file}`;
  it.each([
    { what: 'a case that failed before its line', exit: 1, stdout: 'Tests 1 failed', verdict: 'unloaded', says: `the run of ${SCRIPT_TEST.file} counted 0 passed and 1 failed, but no \`${MARKER}\` line was printed` },
    { what: 'a file that failed with no case counted', exit: 1, stdout: 'boom', verdict: 'unloaded', says: `${SCRIPT_TEST.file} failed and no test case was counted` },
    { what: 'a hang', exit: null, stdout: 'waiting\n'.repeat(200), verdict: 'unloaded', says: `${SCRIPT_TEST.file} did not finish: it was stopped at its time limit\nstopped at 5m00s: it ran past its time\n…\n` },
    { what: 'a counted run stopped after its line', exit: null, stdout: `${MARKER}\nTests 1 passed`, verdict: 'unloaded', says: `${SCRIPT_TEST.file} did not finish: it was stopped at its time limit\nstopped at 5m00s: it ran past its time — it said last: ` },
    { what: 'a hang whose words just pass the cut', exit: null, stdout: 'x'.repeat(570), verdict: 'unloaded', says: `time limit\nstopped at 5m00s: it ran past its time — it said last: ${'x'.repeat(570)}` },
    { what: 'a pass in a count Briefy does not read', exit: 0, stdout: 'ok  \texample.com/pkg\t0.012s', verdict: 'unloaded', says: `${SCRIPT_TEST.file} exited 0 and no test case was counted — no \`${MARKER}\` line was printed` },
    { what: 'a run with its line and no count', exit: 0, stdout: MARKER, verdict: 'passed', says: MARKER },
    { what: 'a go test pass, its line inside the case', exit: 0, stdout: `=== RUN   TestProof\n${MARKER}\n--- PASS: TestProof (0.00s)\nPASS\nok  \tbankhttp\t0.4s`, verdict: 'passed', says: '--- PASS' },
    { what: 'a go test failure, its line inside the case', exit: 1, stdout: `=== RUN   TestProof\n${MARKER}\n--- FAIL: TestProof (0.00s)\nFAIL`, verdict: 'shown', says: '--- FAIL' },
    { what: 'a run with its line whose runner counted no case', exit: 0, stdout: `${MARKER}\nTests 0 passed`, verdict: 'unloaded', says: `no completed, counted run of ${SCRIPT_TEST.file}` },
    { what: 'an indented line in a counted pass', exit: 0, stdout: `inside\n  ${MARKER}\nTests 1 passed`, verdict: 'passed', says: MARKER },
    { what: 'an indented line in a counted failure', exit: 1, stdout: `inside\n  ${MARKER}\nTests 1 failed`, verdict: 'shown', says: 'tests: 1 failed' },
    { what: 'a quoted line in a counted pass', exit: 0, stdout: `  > ${MARKER}\nTests 1 passed`, verdict: 'unloaded', says: 'counted 1 passed and 0 failed, but no' },
  ] as const)('$what is said as what happened, $verdict', async ({ exit, stdout, verdict, says }) => {
    vi.spyOn(checkLane, 'runCheck').mockResolvedValue({ exit, stdout, stderr: '', timedOut: exit === null, peakBytes: 0, ranMs: 0 });
    const result = await checkHalf(await cleanRepo());
    expect(result.proof?.verdict).toBe(verdict);
    expect(result.proof?.evidence).toContain(says);
    if (verdict === 'unloaded') expect(result.proof?.evidence).not.toContain('ran zero test cases');
  });

  it('a check no lane could run is said as not run', async () => {
    vi.spyOn(checkLane, 'runCheck').mockRejectedValue(new Error('the daemon is gone'));
    const result = await checkHalf(await cleanRepo());
    expect(result.proof).toMatchObject({ verdict: 'unloaded' });
    expect(result.proof?.evidence).toContain(`${SCRIPT_TEST.file} did not run\ndid not run: no lane`);
  });

  it('refuses linked test destinations and suggestions before any daemon write can escape scratch', async () => {
    const repo = await fixtureRepo({ 'src/m.cjs': SCRIPT }, 'reviewed');
    await symlink(join(repo, 'src'), join(repo, 'escape'));
    await symlink(join(repo, 'src', 'new.cjs'), join(repo, 'dangling.cjs'));
    commitAll(repo, 'link fixtures');
    const claims = [SCRIPT_CLAIM, { ...SCRIPT_CLAIM }, { ...SCRIPT_CLAIM, path: 'escape/m.cjs' }];
    const tests = [{ ...SCRIPT_TEST, file: 'escape/nested/proof.cjs' }, { ...SCRIPT_TEST, n: 2, file: 'dangling.cjs' }, { ...SCRIPT_TEST, n: 3 }];
    const writer = { name: 'model-b', ask: () => Promise.resolve(ok(JSON.stringify({ tests }))) };
    const { ran } = proofExecutor();
    const proofs = await proveClaims({ cwd: repo, rung: writer }, { head: headSha(repo), claims });
    expect(proofs.map((p) => p.verdict)).toEqual(['none', 'none', 'unfixed']);
    expect(ran.mock.results).toHaveLength(2);
    expect(existsSync(join(repo, 'src', 'nested'))).toBe(false);
    expect(existsSync(join(repo, 'src', 'new.cjs'))).toBe(false);
    expect(readFileSync(join(repo, 'src/m.cjs'), 'utf8')).toBe(SCRIPT);
    expect(gitIn(repo, ['status', '--porcelain'])).toBe('');
  });

  // The final race, 2026-12-03: three reviews of a task about branch names chased how commit labels are named, each
  // shown by a failing test. Only evidence that nobody asked sets a shown defect down. The rule's first build never ran
  // with own calls on — the answer's strict parse dropped the word — and failed a true quote on its wording.
  const REQUEST = ['Task: halve a number', 'Constraint: keep the old name\n| for every caller', 'Done when: half of six is three', `Accept: when given a half\n| it rounds to even${WORKER_MARK}`, `Accept: a failed write causes no data loss${WORKER_MARK}`].join('\n');
  it.each([
    { said: 'a line of the request', breaks: 'half of six is three', blocks: true },
    { said: 'that line in other spacing, capitals and quotes', breaks: '“Half of  six is three.”', blocks: true },
    { said: 'the owner’s limit, across the break it was written with', breaks: 'keep the old name for every caller', blocks: true },
    { said: 'a harm no request has to ask for, with its detail', breaks: 'Security hole: path traversal', blocks: true },
    { said: 'words code cannot place in the request', breaks: 'thirds are rounded up', blocks: true },
    { said: 'no word of it, as an older answer', breaks: undefined, blocks: true },
    { said: 'nothing', breaks: '', blocks: false },
    { said: 'the worker’s own line, by the first of its two', breaks: 'when given a half', blocks: false },
    // The second read, 2026-12-03: a harm is a harm in a quote of the worker's own line, and two words name no line.
    { said: 'a harm the worker’s own line names', breaks: 'a failed write causes no data loss', blocks: true },
    { said: 'two words of the worker’s own line', breaks: 'rounds to', blocks: true },
  ].flatMap((c) => (['on', 'off'] as const).map((word) => ({ ...c, word }))))('own calls $word: a must-fix a test shows, breaking $said, blocks: $blocks', async ({ breaks, blocks, word }) => {
    const repo = await fixtureRepo({ 'src/m.cjs': SCRIPT }, 'reviewed');
    const r = reviewerHarness({ word, answer: JSON.stringify({ tests: [{ ...SCRIPT_TEST, ...(breaks === undefined ? {} : { breaks }) }] }) });
    proofExecutor();
    const out = await shownOnly({ cwd: repo, rung: r.rung, job: r.job }, { head: headSha(repo), found: [{ ...SCRIPT_CLAIM, severity: 'must-fix' }], request: REQUEST });
    expect(out.map((f) => [f.severity, f.claim])).toEqual([blocks ? ['must-fix', SCRIPT_CLAIM.claim] : ['nit', `not a blocker, as a test shows it, but it breaks no line of the request — ${SCRIPT_CLAIM.claim}`]]);
    assertReviewRoute(r, word, 1, 'Each test entry also carries "breaks"');
    // A PR's review has no request to quote: its proof asks for no such word, and a failing test stands as it did.
    expect((await proveClaims({ cwd: repo, rung: r.rung }, { head: headSha(repo), claims: [SCRIPT_CLAIM] })).map((p) => p.verdict)).toEqual(['proven']);
    expect(r.asked.at(-1)).not.toContain('Each test entry also carries "breaks"');
  });

  onHost('is proven by a test that fails on the code and passes with the suggestion; the rest say what their test did', async () => {
    const repo = await fixtureRepo({ 'package.json': '{"type":"module"}\n', 'src/m.js': SRC }, 'base');
    const proofs = await proveClaims({ cwd: repo, rung }, { head: headSha(repo), claims: CLAIMS });
    expect(proofs.map((p) => p.verdict)).toEqual(['proven', 'passed', 'shown', 'unloaded', 'none']);
    expect(proofs[0]?.evidence).toContain('got 1.3333333333333333');
    expect(proofs[0]?.evidence).not.toContain('\u001b');
  }, 60_000);

  // Its red is a test that ran: in a jail the proof's own jail cannot start and runs nothing (S168), so on the host only.
  onHost('whose suggestion does not fix it is said to be wrong', async () => {
    const repo = await fixtureRepo({ 'package.json': '{"type":"module"}\n', 'src/m.js': SRC }, 'base');
    const wrong = [{ ...HALF, suggestion: 'export const half = (n) => n / 4;' }];
    const proofs = await proveClaims({ cwd: repo, rung }, { head: headSha(repo), claims: wrong });
    expect(proofs.map((p) => p.verdict)).toEqual(['unfixed']);
  }, 60_000);

  it('is posted as each verdict, then each test with how it failed', () => {
    const body = proofBody('abcdef123456', [
      { claim: HALF, verdict: 'proven', test: TESTS[0] ?? null, evidence: 'got 1.33' },
      { claim: TWICE, verdict: 'passed', test: TESTS[1] ?? null, evidence: '' },
    ]);
    expect(body).toContain('### Briefy proof · 1 of 2 must-fix shown failing on `abcdef12`');
    expect(body).toContain('`src/m.js:1` **proven**');
    expect(body).toContain('`src/m.js:2` **not shown** — its test passed');
    expect(body).toContain('Run: `node proof/one.mjs`');
    expect(body).toContain('It failed with:\n```\ngot 1.33\n```');
  });

  onHost('that is no defect of behaviour, or whose test passes, stops blocking; one a test shows still blocks', async () => {
    const repo = await fixtureRepo({ 'package.json': '{"type":"module"}\n', 'src/m.js': SRC }, 'base');
    const said = { tests: [TESTS[0], { n: 2, not: 'a missing test, not a defect' }, { ...TESTS[1], n: 3 }] };
    const judge = { name: 'model-b', ask: (): Promise<Result<string, string>> => Promise.resolve(ok(JSON.stringify(said))) };
    const found = [
      { ...HALF, severity: 'must-fix' },
      { ...TWICE, claim: 'no test covers twice', severity: 'must-fix' },
      { ...TWICE, severity: 'must-fix' },
      { ...TWICE, claim: 'a far nit', severity: 'nit' },
    ];
    const out = await shownOnly({ cwd: repo, rung: judge }, { head: headSha(repo), found });
    expect(out.map((f) => f.severity)).toEqual(['must-fix', 'nit', 'nit', 'nit']);
    expect(out[1]?.claim).toBe('not a blocker, as it names no defect of behaviour (a missing test, not a defect) — no test covers twice');
    expect(out[2]?.claim).toBe('not a blocker, as a test written for it passes on this code — twice is wrong');
  }, 60_000);
});
