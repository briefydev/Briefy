import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { recordedHarness, settled } from './fixture.js';
import { mutantsCheck, mutantsFor, mutantsOf, said, spread, untestedOf } from './mutants.js';
import { reviewLineOf } from './review-session.js';

const DIFF = [
  'diff --git a/src/m.js b/src/m.js',
  '+++ b/src/m.js',
  '@@ -0,0 +1,4 @@',
  '+export const big = (n) => n >= 10;',
  '+// a comment with === in it',
  '+export const both = (a, b) => a && b;',
  '+export const name = "constructor";',
  '+++ b/src/m.test.js',
  '@@ -0,0 +1 @@',
  "+test('x', () => assert.equal(big(1) === false, true));",
].join('\n');

describe('mutantsOf', () => {
  it('one flip per added source line, never in tests, comments or arrows, with the line it is on', () => {
    expect(mutantsOf(DIFF).map(said)).toEqual(['src/m.js:1 `>=` → `>`', 'src/m.js:3 `&&` → `||`']);
    expect(mutantsOf(DIFF)[0]?.text).toBe('export const big = (n) => n > 10;');
  });
  it('spreads three over a long change', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ path: 'a.js', line: i + 1, from: '<', to: '<=', text: '' }));
    expect(spread(many).map((m) => m.line)).toEqual([1, 4, 7]);
  });
});

const passes = (cwd: string, test: string) => (): Promise<boolean> => {
  try {
    execFileSync('node', ['--test', test], { cwd, stdio: 'ignore' });
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
};

/** A repo whose change is `adult(age) => age >= 18`, and a test of it. */
const repoWith = async (test: string): Promise<{ readonly cwd: string; readonly from: string }> => {
  const cwd = await fixtureRepo({ 'package.json': '{"type":"module"}' }, 'base');
  const from = headSha(cwd);
  await commitFiles(cwd, { 'src/age.js': 'export const adult = (age) => age >= 18;\n', 'src/age.test.js': `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { adult } from './age.js';\n${test}\n` }, 'work');
  return { cwd, from };
};

describe('mutantsCheck', () => {
  onHost('a test that never reaches the boundary lets the break live, said with its line, and the file is put back', async () => {
    const { cwd, from } = await repoWith("test('grown', () => assert.equal(adult(30), true));");
    const c = await mutantsCheck({ cwd, from, testsPass: passes(cwd, 'src/age.test.js') });
    expect(c).toMatchObject({ name: 'mutants', ok: true, warning: true });
    expect(c?.evidence).toContain('src/age.js:1 `>=` → `>`');
    expect(readFileSync(join(cwd, 'src/age.js'), 'utf8')).toBe('export const adult = (age) => age >= 18;\n');
  });
  onHost('a test at the boundary catches it', async () => {
    const { cwd, from } = await repoWith("test('exactly 18', () => assert.equal(adult(18), true));");
    const c = await mutantsCheck({ cwd, from, testsPass: passes(cwd, 'src/age.test.js') });
    expect(c).toEqual({ name: 'mutants', ok: true, evidence: 'the tests caught 1 of 1 deliberate breaks of the change' });
  });
  onHost('runs only with a tester, a green verdict and a test check', async () => {
    const { cwd, from } = await repoWith("test('grown', () => assert.equal(adult(30), true));");
    const tests = [passes(cwd, 'src/age.test.js')];
    expect(await mutantsFor({ cwd, from, tested: '', green: true, tests })).toEqual([]);
    expect(await mutantsFor({ cwd, from, tested: 'a..b', green: false, tests })).toEqual([]);
    expect(await mutantsFor({ cwd, from, tested: 'a..b', green: true, tests: [] })).toEqual([]);
    expect(await mutantsFor({ cwd, from, tested: 'a..b', green: true, tests })).toHaveLength(1);
  });
});

describe('untestedOf', () => {
  it('reads the newest verdict’s surviving breaks, for the reviewer', async () => {
    const h = recordedHarness();
    const verdict = (check: { readonly evidence: string; readonly warning?: true }): void => {
      h.bus.emit({ type: 'task.verified', taskId: '7', passed: true, checks: [{ name: 'mutants', ok: true, rule: '', ...check }] });
    };
    verdict({ evidence: 'warning: the tests caught 0 of 1 deliberate breaks — no test pins:\nsrc/a.js:3 `<` → `<=`', warning: true });
    await settled();
    expect(untestedOf(h.store, '7')).toEqual(['src/a.js:3 `<` → `<=`']);
    verdict({ evidence: 'the tests caught 1 of 1 deliberate breaks of the change' });
    await settled();
    expect(untestedOf(h.store, '7')).toEqual([]);
  });
  // Decision 21 (2026-11-16): what the verdict calls a warning is a nit to the reviewer too, unless the request asks for it.
  it('hands them to the reviewer as lines no test pins, a warning and never a refusal', () => {
    expect(reviewLineOf({ id: '7', brief: 'add adult()', base: 'abc' }, 'git', { untested: ['src/a.js:3 `<` → `<=`'] })).toContain('no test pins them — a warning, never a refusal: a missing test there is a nit on that line unless the request itself asks for that test: src/a.js:3 `<` → `<=`');
  });
});
