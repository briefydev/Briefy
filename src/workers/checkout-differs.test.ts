import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sayDiffering } from './checkout-differs.js';
import { fixtureRepo, tempDir } from './fixture.js';

const told = async (cwd: string | undefined, ms?: number): Promise<readonly string[]> => {
  const said: string[] = [];
  await sayDiffering(cwd, (text) => said.push(text), ms);
  return said;
};

describe('the files a checkout holds apart from its last commit', () => {
  it('are counted by git, changed, removed and new alike', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n' }, 'the start');
    expect(await told(repo)).toEqual([]);
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    expect(await told(repo)).toEqual(['1 file in your checkout differs from its last commit']);
    rmSync(join(repo, 'b.txt'));
    writeFileSync(join(repo, 'c.txt'), 'new\n');
    expect(await told(repo)).toEqual(['3 files in your checkout differ from its last commit']);
  });

  it('say nothing with no repository, no folder, or a read past its bound', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'one\n' }, 'the start');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    expect([await told(await tempDir()), await told(undefined), await told(repo, 1)]).toEqual([[], [], []]);
  });
});
