// What a change did to the repo's test files, as the verdict notes it.
import { describe, expect, it } from 'vitest';
import { isTestFile, testsTouched, testsSaid, TEST_FILES } from './test-files.js';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';

describe('the test files of the base a change touched', () => {
  it('names each one deleted or modified at all with git’s own counts, and no other file', async () => {
    const same = Array.from({ length: 270 }, (_, i) => `it('case ${String(i)}', () => { expect(run(${String(i)})).toBe(true); });`);
    const repo = await fixtureRepo({ 'a.test.ts': '1\n2\n3\n', 'b.test.ts': '1\n2\n', 'c.test.ts': '1\n', 'big.test.ts': `${same.join('\n')}\n`, 'skip.test.ts': "it('holds', () => {\n  expect(1).toBe(1);\n});\n", 'src/d.ts': '1\n2\n' }, 'base'), base = headSha(repo);
    rmSync(join(repo, 'a.test.ts'));
    commitAll(repo, 'delete one');
    // A rewrite at the same size, one skipped case and one added line are each a change to a test the base had; a new
    // test file is none.
    await commitFiles(repo, { 'b.test.ts': '1\n', 'c.test.ts': '1\n2\n', 'big.test.ts': `${same.map((line) => line.replace('toBe(true)', 'toBeDefined()')).join('\n')}\n`, 'skip.test.ts': "it.skip('holds', () => {\n  expect(1).toBe(1);\n});\n", 'new.test.ts': '1\n', 'src/d.ts': '' }, 'the rest');
    const changed = ['a.test.ts', 'b.test.ts', 'big.test.ts', 'c.test.ts', 'new.test.ts', 'skip.test.ts', 'src/d.ts'];
    expect(await testsTouched(repo, base, changed)).toBe('a.test.ts deleted · b.test.ts -1 +0 · big.test.ts -270 +270 · c.test.ts -0 +1 · skip.test.ts -1 +1');
    expect(await testsTouched(repo, base, ['new.test.ts', 'src/d.ts'])).toBe('');
  });

  // A file moved out of the names a runner finds is gone from the suite; one moved among them is said with both names.
  it('says a test file moved, and one renamed to no test file as deleted', async () => {
    const repo = await fixtureRepo({ 'a.test.ts': '1\n2\n3\n', 'b.test.ts': 'x\ny\nz\n', 'img.test.ts': '\u0000\u0001' }, 'base'), base = headSha(repo);
    gitSync(repo, ['mv', 'a.test.ts', 'a.ts.bak']);
    gitSync(repo, ['mv', 'b.test.ts', 'moved.test.ts']);
    commitAll(repo, 'move them');
    await commitFiles(repo, { 'img.test.ts': '\u0000\u0002' }, 'binary');
    expect(await testsTouched(repo, base, ['a.test.ts', 'a.ts.bak', 'b.test.ts', 'img.test.ts', 'moved.test.ts'])).toBe('a.test.ts deleted · img.test.ts changed (binary) · b.test.ts moved to moved.test.ts, -0 +0');
  });

  it('says so where git cannot read the change, and is never read as nothing cut', async () => {
    const repo = await fixtureRepo({ 'a.test.ts': '1\n' }, 'base');
    expect(await testsTouched(repo, 'f'.repeat(40), ['a.test.ts'])).toContain('git could not read');
  });

  it('reaches the reviewer only where one was touched, off an older verdict too', () => {
    expect(testsSaid([{ name: 'tests cut', evidence: 'warning: a.test.ts deleted', warning: true }])).toBe('warning: a.test.ts deleted');
    expect(testsSaid([{ name: TEST_FILES, evidence: 'warning: a.test.ts deleted', warning: true }])).toBe('warning: a.test.ts deleted');
    expect(testsSaid([{ name: TEST_FILES, evidence: 'no test file of the base changed' }])).toBe('');
  });

  it.each(['src/a.test.ts', 'tests/b.py', 'pkg/c_test.go', 'spec/d_spec.rb', 'src/e_test.rs'])('knows %s as a test file', (path) => { expect(isTestFile(path)).toBe(true); });
  it.each(['src/latest.ts', 'docs/testing.md', 'src/contest.go'])('and %s as none', (path) => { expect(isTestFile(path)).toBe(false); });
});
