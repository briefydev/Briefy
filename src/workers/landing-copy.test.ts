import { describe, expect, it } from 'vitest';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { err } from '../core/result.js';
import { commitAll, gitSync as git, tempDir, tempRepo } from './fixture.js';
import { landingCopies } from './landing-copy.js';

/** A repo whose `main` holds `kept.txt` and `changed.txt`, checked out on a work branch with all three paths written. */
const checkout = async (): Promise<{ readonly dir: string; readonly commit: string }> => {
  const dir = await tempRepo();
  await writeFile(join(dir, 'kept.txt'), 'same\n');
  await writeFile(join(dir, 'changed.txt'), 'on main\n');
  commitAll(dir, 'landed');
  const commit = git(dir, ['rev-parse', '--short', 'HEAD']);
  git(dir, ['checkout', '-q', '-b', 'work']);
  git(dir, ['rm', '-q', '--cached', 'kept.txt', 'changed.txt']);
  await writeFile(join(dir, 'changed.txt'), 'rebuilt here\n');
  await writeFile(join(dir, 'new.txt'), 'only here\n');
  return { dir, commit };
};

describe('what the landing branch holds of a checkout’s uncommitted paths', () => {
  it('says, per path, whether it is on the branch, the commit that last changed it, and whether the copy differs', async () => {
    const { dir, commit } = await checkout();
    expect(await landingCopies(dir, 'main', ['changed.txt', 'kept.txt', 'new.txt'])).toEqual([
      `changed.txt is on main, last changed there in ${commit}, and this checkout's copy differs`,
      `kept.txt is on main, last changed there in ${commit}, and this checkout's copy is the same`,
      'new.txt is not on main',
    ]);
  });

  it('reads no copy through a link to a file outside the checkout', async () => {
    const { dir } = await checkout();
    const outside = join(await tempDir(), 'kept.txt');
    await writeFile(outside, 'same\n');
    await symlink(outside, join(dir, 'linked.txt'));
    expect(await landingCopies(dir, 'main', ['linked.txt'])).toEqual([]);
  });

  it('reads a name with pattern characters as the file it names', async () => {
    const { dir } = await checkout();
    git(dir, ['checkout', '-q', '-f', 'main']);
    await writeFile(join(dir, '[a].txt'), 'bracketed\n');
    commitAll(dir, 'bracketed');
    const bracketed = git(dir, ['rev-parse', '--short', 'HEAD']);
    await writeFile(join(dir, 'a.txt'), 'plain\n');
    commitAll(dir, 'plain');
    expect(await landingCopies(dir, 'main', ['[a].txt'])).toEqual([`[a].txt is on main, last changed there in ${bracketed}, and this checkout's copy is the same`]);
  });

  it('adds nothing for a path whose read fails', async () => {
    const { dir } = await checkout();
    expect(await landingCopies(dir, 'main', ['changed.txt'], () => Promise.resolve(err(new Error('git timed out'))))).toEqual([]);
    expect(await landingCopies(dir, 'main', ['changed.txt'], () => Promise.reject(new Error('spawn failed')))).toEqual([]);
  });
});
