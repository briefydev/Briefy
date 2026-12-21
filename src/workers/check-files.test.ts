import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ownOf, pinnedCheck, pinnedNote } from './check-files.js';
import { commitFiles, gitSync, headSha, tempRepo } from './fixture.js';

describe('a check’s own files', () => {
  it('are the changed paths its globs name, as covers reads them', () => {
    expect(ownOf(['scripts/**', 'tsconfig.json', 'spec/*.lean'], ['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean', 'spec/deep/b.lean', 'src/a.ts'])).toEqual(['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean']);
    expect(ownOf(undefined, ['scripts/tsc.sh'])).toEqual([]);
  });

  it('are named five to a check, the rest counted', () => {
    const pinned = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(pinnedNote([{ name: 'test', pinned }, { name: 'lint' }])).toBe('this task changed files its declared checks run, and they ran as the base has them — test: a, b, c, d, e and 2 more');
  });

  it('run nothing, and delete nothing, where git cannot say what changed or a file the commit lacks is on disk', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'scripts/old.sh': 'old\n', 'scripts/tsc.sh': 'tsc\n' }, 'the project');
    const base = headSha(cwd);
    gitSync(cwd, ['rm', '-q', 'scripts/old.sh']);
    gitSync(cwd, ['commit', '-qm', 'the work']);
    await writeFile(join(cwd, 'scripts/old.sh'), 'kept beside the commits\n');
    let runs = 0;
    const run = (): Promise<{ readonly name: string; readonly ok: boolean; readonly evidence: string }> => { runs += 1; return Promise.resolve({ name: 'lint', ok: true, evidence: 'clean' }); };
    const refused = await pinnedCheck(cwd, { name: 'lint', from: base, paths: ['scripts/old.sh'] }, run);
    const unknown = await pinnedCheck(cwd, { name: 'lint', from: base, paths: null }, run);
    expect([refused, unknown].map((r) => [r.ok, 'notChecked' in r, r.evidence])).toEqual([
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — scripts/old.sh is on disk but not committed'],
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — git did not say what the task changed'],
    ]);
    expect([runs, await readFile(join(cwd, 'scripts/old.sh'), 'utf8')]).toEqual([0, 'kept beside the commits\n']);
  });
});
