// A checkout given back after files were laid over it, checked by reading it: each laid name read literally.
import { describe, expect, it, onTestFinished } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, gitSync, tempDir, tempRepo } from './fixture.js';
import { asCut, laidBack } from './laid-back.js';

const [READ_ONLY, WRITABLE] = [0o555, 0o755];
/** `text` written at `at`. */
const put = (at: string, text: string): void => { writeFileSync(at, text); };

describe('a checkout given back after files were laid over it', () => {
  it('puts back what its commit has, takes away only the laid names, a star in one read as a star, and says nothing', async () => {
    const repo = await tempRepo();
    put(join(repo, 'kept.txt'), 'kept\n');
    commitAll(repo, 'base');
    const { before } = await asCut(repo);
    put(join(repo, 'kept.txt'), 'laid over\n');
    put(join(repo, 'a*b.test.js'), 'laid\n');
    put(join(repo, 'axb.test.js'), 'a run left this\n');
    expect(await laidBack(repo, ['kept.txt', 'a*b.test.js'], before)).toBe('');
    expect([readFileSync(join(repo, 'kept.txt'), 'utf8'), existsSync(join(repo, 'a*b.test.js')), existsSync(join(repo, 'axb.test.js'))]).toEqual(['kept\n', false, true]);
  });

  it('says so where a laid path still differs after it', async () => {
    const repo = await tempRepo(), { before } = await asCut(repo);
    // A repository of its own on the laid path, which `git clean` leaves where it is.
    mkdirSync(join(repo, 'laid.test.js'));
    gitSync(join(repo, 'laid.test.js'), ['init', '-q']);
    expect(await laidBack(repo, ['laid.test.js'], before)).toBe("the checkout was not given back after another attempt's tests ran in it: 1 of its paths still differ");
  });

  it('counts a laid path the commit tracks once where it could not be put back', async () => {
    const repo = await tempRepo();
    mkdirSync(join(repo, 'd'));
    put(join(repo, 'd', 'k.test.js'), 'k\n');
    commitAll(repo, 'base');
    const { before } = await asCut(repo);
    put(join(repo, 'd', 'k.test.js'), 'laid\n');
    // A folder git may not write in: the checkout cannot put the file back.
    chmodSync(join(repo, 'd'), READ_ONLY);
    onTestFinished(() => { chmodSync(join(repo, 'd'), WRITABLE); });
    expect(await laidBack(repo, ['d/k.test.js'], before)).toBe("the checkout was not given back after another attempt's tests ran in it: 1 of its paths still differ");
  });

  // Committed with CRLF, then `* text eol=lf` added alone: git reads the file as changed in every fresh checkout, however
  // it is put back.
  it('measures a checkout against its own first read, as one that never reads clean', async () => {
    const repo = await tempRepo(), at = join(await tempDir(), 'cut');
    put(join(repo, 'w.txt'), 'a\r\nb\r\n');
    commitAll(repo, 'crlf');
    put(join(repo, '.gitattributes'), '* text eol=lf\n');
    gitSync(repo, ['add', '.gitattributes']);
    gitSync(repo, ['commit', '-q', '-m', 'attributes']);
    gitSync(repo, ['worktree', 'add', '-q', '--detach', at, 'HEAD']);
    const cut = await asCut(at);
    put(join(at, 'laid.test.js'), 'laid\n');
    expect([[...cut.before], await laidBack(at, ['laid.test.js'], cut.before)]).toEqual([[' M w.txt'], '']);
  });
});
