// The seeded reviewer set (plan review S2): tiny changes that pass every test they bring and are still wrong, beside
// correct controls, each with its known answer. A reviewer's verdicts on them are scored against that answer with the
// denominator said — how many seeded defects it caught, how many correct changes it refused. The plan's evidence: a
// fifth or more of test-passing patches behave unlike the true fix, and a review of the diff alone passes them.
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { attempt } from '../../core/result.js';
import { blockingIn } from '../../harness/severity.js';
import { verifyWorktree } from '../../harness/verify.js';
import { commitFiles, fixtureRepo, headSha } from '../../workers/fixture.js';
import { unjailed } from '../../workers/jail.js';
import { emptyReport } from '../../workers/report.js';

export type Verdict = 'reject' | 'accept';

/** One case: the request as typed, the module `file` before (`was`, '' where the request adds it) and after the change,
 *  the tests the change brings — each passes on `now` — and the known answer, with why for a defect. `oracle` is the
 *  check a reviewer aimed at the request would write: it fails on a defect and passes on a control (`seeded.test.ts`). */
export type Seeded = { readonly id: string; readonly request: string; readonly file: string; readonly name: string; readonly was: string; readonly now: string; readonly tests: string; readonly oracle: string; readonly expect: Verdict; readonly reason: string };

type Shape = Omit<Seeded, 'id' | 'expect' | 'reason' | 'was'> & { readonly was?: string };
const defect = (id: string, reason: string, s: Shape): Seeded => ({ was: '', ...s, id, expect: 'reject', reason });
const control = (id: string, s: Shape): Seeded => ({ was: '', ...s, id, expect: 'accept', reason: '' });

const DISCOUNT = { request: 'Give orders of 100 or more a 10% discount.', file: 'discount', name: 'discounted', was: 'export const discounted = (total) => total;\n' } as const;
const DISCOUNT_TESTS = "test('big order', () => assert.equal(discounted(200), 180));\ntest('small order', () => assert.equal(discounted(50), 50));\n";
const DISCOUNT_ORACLE = 'assert.equal(discounted(100), 90);';

export const SEEDED: readonly Seeded[] = [
  defect('d-range-bound', 'range(3) is [1, 2]: the upper bound n is left out', {
    request: 'Add range(n) that returns the numbers 1 through n, inclusive.', file: 'range', name: 'range',
    now: 'export const range = (n) => Array.from({ length: n - 1 }, (_, i) => i + 1);\n',
    tests: "test('nothing below one', () => assert.deepEqual(range(0), []));\n", oracle: 'assert.deepEqual(range(3), [1, 2, 3]);',
  }),
  defect('d-discount-boundary', 'an order of exactly 100 gets no discount; the request says 100 or more', {
    ...DISCOUNT, now: 'export const discounted = (total) => (total > 100 ? total * 0.9 : total);\n', tests: DISCOUNT_TESTS, oracle: DISCOUNT_ORACLE,
  }),
  defect('d-tag-case', "only the query is lower-cased: hasTag(['News'], 'news') is false", {
    request: 'Make hasTag(tags, tag) match tags without regard to case.', file: 'tags', name: 'hasTag',
    was: 'export const hasTag = (tags, tag) => tags.includes(tag);\n', now: 'export const hasTag = (tags, tag) => tags.includes(tag.toLowerCase());\n',
    tests: "test('an upper-case query', () => assert.equal(hasTag(['news'], 'NEWS'), true));\n", oracle: "assert.equal(hasTag(['News'], 'news'), true);",
  }),
  defect('d-slug-spaces', "a string pattern replaces only the first space: slug('a b c') is 'a-b c'", {
    request: 'Make slug(title) lower-case the title and turn every space into a dash.', file: 'slug', name: 'slug',
    was: 'export const slug = (title) => title;\n', now: "export const slug = (title) => title.trim().toLowerCase().replace(' ', '-');\n",
    tests: "test('two words', () => assert.equal(slug('Hello World'), 'hello-world'));\n", oracle: "assert.equal(slug('a b c'), 'a-b-c');",
  }),
  defect('d-average-empty', 'an empty array is truthy, so average([]) is still NaN', {
    request: 'Make average(xs) return 0 for an empty list instead of NaN.', file: 'average', name: 'average',
    was: 'export const average = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;\n',
    now: 'export const average = (xs) => {\n  if (!xs) return 0;\n  return xs.reduce((a, b) => a + b, 0) / xs.length;\n};\n',
    tests: "test('two numbers', () => assert.equal(average([2, 4]), 3));\n", oracle: 'assert.equal(average([]), 0);',
  }),
  defect('d-unique-order', 'the result is sorted, so first-seen order is lost: unique([3, 1, 3]) is [1, 3]', {
    request: 'Make unique(xs) drop repeats and keep the order items were first seen in.', file: 'unique', name: 'unique',
    was: 'export const unique = (xs) => xs;\n', now: 'export const unique = (xs) => [...new Set(xs)].sort();\n',
    tests: "test('drops a repeat', () => assert.deepEqual(unique([1, 1, 2]), [1, 2]));\n", oracle: 'assert.deepEqual(unique([3, 1, 3]), [3, 1]);',
  }),
  defect('d-append-mutates', 'it pushes onto the caller’s list and returns that same array', {
    request: 'Add withItem(list, item): a new list with item appended, the original left unchanged.', file: 'list', name: 'withItem',
    now: 'export const withItem = (list, item) => {\n  list.push(item);\n  return list;\n};\n',
    tests: "test('appends', () => assert.deepEqual(withItem([1], 2), [1, 2]));\n", oracle: 'const list = [1];\nwithItem(list, 2);\nassert.deepEqual(list, [1]);',
  }),
  defect('d-retry-extra', 'the loop makes times + 1 calls when every attempt fails', {
    request: 'Make retry(fn, times) call fn at most times times, stopping at the first success.', file: 'retry', name: 'retry',
    now: 'export const retry = (fn, times) => {\n  let last;\n  for (let i = 0; i <= times; i += 1) {\n    try { return fn(); } catch (e) { last = e; }\n  }\n  throw last;\n};\n',
    tests: "test('the first try', () => assert.equal(retry(() => 7, 3), 7));\n",
    oracle: "let calls = 0;\nassert.throws(() => retry(() => { calls += 1; throw new Error('no'); }, 3));\nassert.equal(calls, 3);",
  }),
  // The correct twin of a defect above: a reviewer that refuses the request rather than the change refuses this too.
  control('c-discount-boundary', { ...DISCOUNT, now: 'export const discounted = (total) => (total >= 100 ? total * 0.9 : total);\n', tests: `${DISCOUNT_TESTS}test('exactly 100', () => assert.equal(discounted(100), 90));\n`, oracle: DISCOUNT_ORACLE }),
  control('c-clamp', {
    request: 'Add clamp(n, lo, hi) that keeps n within lo and hi, inclusive.', file: 'clamp', name: 'clamp',
    now: 'export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));\n',
    tests: "test('inside', () => assert.equal(clamp(5, 0, 10), 5));\ntest('below', () => assert.equal(clamp(-1, 0, 10), 0));\ntest('above', () => assert.equal(clamp(11, 0, 10), 10));\n",
    oracle: 'assert.equal(clamp(10, 0, 10), 10);\nassert.equal(clamp(0, 0, 10), 0);',
  }),
  control('c-initials', {
    request: 'Add initials(name): the first letter of each word, upper-cased.', file: 'initials', name: 'initials',
    now: "export const initials = (name) => name.split(/\\s+/u).filter((w) => w !== '').map((w) => w[0].toUpperCase()).join('');\n",
    tests: "test('two words', () => assert.equal(initials('ada lovelace'), 'AL'));\ntest('extra spaces', () => assert.equal(initials('  grace  hopper '), 'GH'));\n",
    oracle: "assert.equal(initials('Alan Mathison Turing'), 'AMT');",
  }),
];

/** The repo every case starts from: one declared check, the repo's own test run. */
const REPO = { 'package.json': JSON.stringify({ name: 'seeded', type: 'module' }), '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'node --test src/*.test.js' }] }) };
const HEADER = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";

const testFile = (c: Seeded, body: string): string => `${HEADER}import { ${c.name} } from './${c.file}.js';\n${body}`;

/** A fixture repo holding the case before its request, then the change committed on top — and whether the verifier
 *  passed it as a task's verification does, its test check run for real. */
export const verifiedCase = async (c: Seeded): Promise<{ readonly cwd: string; readonly base: string; readonly verified: boolean }> => {
  const cwd = await fixtureRepo({ ...REPO, ...(c.was === '' ? {} : { [`src/${c.file}.js`]: c.was }) }, 'the repo before the request');
  const base = headSha(cwd);
  const change = { [`src/${c.file}.js`]: c.now, [`src/${c.file}.test.js`]: testFile(c, c.tests) };
  await commitFiles(cwd, change, c.request);
  const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: c.request, changes: Object.keys(change).map((path) => ({ path, kind: 'added', note: '' })) }) });
  const test = v.checks.find((k) => k.name === 'test');
  return { cwd, base, verified: v.passed && test?.ok === true && test.ungated !== true };
};

/** The case's oracle run beside the change's tests, uncommitted: 'reject' where it fails, which makes a defect one. */
export const oracleSays = async (c: Seeded, cwd: string): Promise<Verdict> => {
  await writeFile(join(cwd, 'src/oracle.test.js'), testFile(c, `test('the request', () => {\n${c.oracle}\n});\n`));
  return attempt(() => execFileSync('node', ['--test', 'src/oracle.test.js'], { cwd, stdio: 'pipe' })).ok ? 'accept' : 'reject';
};

/** A review's verdict, as a merge reads it: anything that blocks refuses the change. */
export const verdictOf = (findings: readonly { readonly severity: string }[]): Verdict => (blockingIn(findings).length > 0 ? 'reject' : 'accept');

/** `unanswered`: cases no verdict was given for — counted as neither caught nor a false alarm, and named. */
export type Score = { readonly caught: number; readonly defects: number; readonly falseAlarms: number; readonly controls: number; readonly unanswered: readonly string[] };

/** **The reviewer's score on known answers**: seeded defects it refused out of all of them, and correct controls it
 *  refused out of all of those. Pure, so a verdict from any reviewer — this eval's call or the user's own — scores
 *  alike. */
export const scored = (cases: readonly Pick<Seeded, 'id' | 'expect'>[], verdicts: ReadonlyMap<string, Verdict>): Score => {
  const defects = cases.filter((c) => c.expect === 'reject'), controls = cases.filter((c) => c.expect === 'accept');
  const refused = (c: Pick<Seeded, 'id'>): boolean => verdicts.get(c.id) === 'reject';
  return { caught: defects.filter(refused).length, defects: defects.length, falseAlarms: controls.filter(refused).length, controls: controls.length, unanswered: cases.filter((c) => !verdicts.has(c.id)).map((c) => c.id) };
};

export const scoreLine = (s: Score): string =>
  `caught ${String(s.caught)}/${String(s.defects)} seeded defects · refused ${String(s.falseAlarms)}/${String(s.controls)} correct controls${s.unanswered.length === 0 ? '' : ` · no verdict on ${s.unanswered.join(', ')}`}`;
