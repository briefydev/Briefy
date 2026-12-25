// Which folders count as one project, for a call of the person's own session.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { gitIn, tempDir } from '../workers/fixture.js';
import { projectAt, sameProject } from './call-place.js';
import { remotePair } from './fixture.js';

/** A project, a worktree of it, and the file in which the project's repository keeps where that worktree is. */
const withWorktree = async () => {
  const { work } = await remotePair(), tree = join(work, 'side');
  gitIn(work, ['worktree', 'add', '-q', '-b', 'side', tree]);
  return { work, tree, entry: join(work, '.git', 'worktrees', 'side') };
};
/** Whether `from` is of the project a chat in `cwd` works on, and the project a call made there is decided in. */
const placed = async (cwd: string, from: string): Promise<readonly [boolean, string]> => [await sameProject(cwd, from), await projectAt(cwd, from)];

it('takes a worktree and its main checkout as one project, from either side', async () => {
  const { work, tree } = await withWorktree(), under = join(tree, 'src');
  mkdirSync(under);
  expect([await placed(work, tree), await placed(work, under), await placed(tree, work)]).toEqual([[true, tree], [true, tree], [true, work]]);
});

it('takes a worktree that the repository lists by a relative path as one of the project', async () => {
  const { work, tree, entry } = await withWorktree();
  writeFileSync(join(entry, 'gitdir'), `${relative(entry, join(tree, '.git'))}\n`);
  expect(await placed(work, tree)).toEqual([true, tree]);
});

it('takes a folder that the repository does not list as another folder', async () => {
  const { work, tree } = await withWorktree(), other = await tempDir();
  writeFileSync(join(other, '.git'), readFileSync(join(tree, '.git')));
  expect([await placed(work, other), await placed(other, work)]).toEqual([[false, work], [false, other]]);
});
