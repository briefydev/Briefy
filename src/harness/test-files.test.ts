// What a change did to the repo's test files, as the verdict notes it.
import { describe, expect, it } from 'vitest';
import { isTestFile, testsCut, testsSaid, TESTS_CUT } from './test-files.js';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';

describe('the test files a change cut', () => {
  it('names each one deleted or made shorter with git’s own counts, and no other file', async () => {
    const repo = await fixtureRepo({ 'a.test.ts': '1\n2\n3\n', 'b.test.ts': '1\n2\n', 'c.test.ts': '1\n', 'src/d.ts': '1\n2\n' }, 'base'), base = headSha(repo);
    rmSync(join(repo, 'a.test.ts'));
    commitAll(repo, 'delete one');
    await commitFiles(repo, { 'b.test.ts': '1\n', 'c.test.ts': '1\n2\n', 'src/d.ts': '' }, 'the rest');
    const changed = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'src/d.ts'];
    expect(await testsCut(repo, base, changed)).toBe('a.test.ts deleted · b.test.ts 1 lines out, 0 in');
    expect(await testsCut(repo, base, ['c.test.ts', 'src/d.ts'])).toBe('');
  });

  it('says so where git cannot read the change, and is never read as nothing cut', async () => {
    const repo = await fixtureRepo({ 'a.test.ts': '1\n' }, 'base');
    expect(await testsCut(repo, 'f'.repeat(40), ['a.test.ts'])).toContain('git could not read');
  });

  it('reaches the reviewer only where something was cut', () => {
    expect(testsSaid([{ name: TESTS_CUT, evidence: 'warning: a.test.ts deleted', warning: true }])).toBe('warning: a.test.ts deleted');
    expect(testsSaid([{ name: TESTS_CUT, evidence: 'no test file cut' }])).toBe('');
  });

  it.each(['src/a.test.ts', 'tests/b.py', 'pkg/c_test.go', 'spec/d_spec.rb', 'src/e_test.rs'])('knows %s as a test file', (path) => { expect(isTestFile(path)).toBe(true); });
  it.each(['src/latest.ts', 'docs/testing.md', 'src/contest.go'])('and %s as none', (path) => { expect(isTestFile(path)).toBe(false); });
});
