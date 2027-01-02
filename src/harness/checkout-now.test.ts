// The checkout in one line (S6/S62, S16): the branch, its commit, its upstream as last fetched, the tree, a merge.
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkoutLine, UNSAFE_CHECKOUT } from './checkout-now.js';
import { commitAll, gitIn, headSha, tempDir, tempRepo } from '../workers/fixture.js';
import { attempt } from '../core/result.js';

const commit = async (repo: string, file: string): Promise<string> => {
  await writeFile(join(repo, file), `${file}\n`);
  commitAll(repo, file);
  return headSha(repo).slice(0, 8);
};

describe('the checkout as it is now', () => {
  it('says how main stands to its upstream as last fetched, ahead and behind', async () => {
    const repo = await tempRepo();
    const base = headSha(repo);
    gitIn(repo, ['remote', 'add', 'origin', repo]);
    gitIn(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    gitIn(repo, ['branch', '-q', '-u', 'origin/main']);
    expect(await checkoutLine(repo)).toBe(`main at ${base.slice(0, 8)} · level with origin/main as last fetched · clean`);
    const ours = await commit(repo, 'ours.txt');
    expect(await checkoutLine(repo)).toBe(`main at ${ours} · 1 ahead and 0 behind origin/main as last fetched · clean`);
    gitIn(repo, ['switch', '-q', '--detach', base]);
    await commit(repo, 'theirs.txt');
    gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    gitIn(repo, ['switch', '-q', 'main']);
    expect(await checkoutLine(repo)).toBe(`main at ${ours} · 1 ahead and 1 behind origin/main as last fetched · clean`);
  });

  it('says an upstream whose ref is gone is not found, never level with it', async () => {
    const repo = await tempRepo();
    const head = headSha(repo);
    gitIn(repo, ['remote', 'add', 'origin', repo]);
    gitIn(repo, ['update-ref', 'refs/remotes/origin/main', head]);
    gitIn(repo, ['branch', '-q', '-u', 'origin/main']);
    gitIn(repo, ['update-ref', '-d', 'refs/remotes/origin/main']);
    expect(await checkoutLine(repo)).toBe(`main at ${head.slice(0, 8)} · upstream origin/main not found · clean`);
  });

  it('says a detached HEAD and the paths not committed, and nothing where there is no repo', async () => {
    const repo = await tempRepo();
    const head = headSha(repo).slice(0, 8);
    gitIn(repo, ['switch', '-q', '--detach']);
    await writeFile(join(repo, 'x.txt'), 'x\n');
    await writeFile(join(repo, 'y.txt'), 'y\n');
    expect(await checkoutLine(repo)).toBe(`detached HEAD at ${head} · no remote, so no push or pull request · 2 paths changed, not committed`);
    gitIn(repo, ['remote', 'add', 'origin', repo]);
    expect(await checkoutLine(repo)).toBe(`detached HEAD at ${head} · no upstream · 2 paths changed, not committed`);
    expect(await checkoutLine('')).toBe('');
  });

  // Read on every turn, where an agent reads it too: what stands is said, and how to end it is not.
  it('says a revert in progress as it stands, with no command in it', async () => {
    const repo = await tempRepo();
    await commit(repo, 'a.txt');
    const made = headSha(repo);
    await writeFile(join(repo, 'a.txt'), 'changed\n');
    commitAll(repo, 'changed');
    expect(attempt(() => gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'revert', '--no-edit', made])).ok).toBe(false);
    const line = await checkoutLine(repo);
    expect([line.endsWith(' · 1 path in conflict · a revert is in progress'), line.includes('git ')]).toEqual([true, false]);
  });
});

// Read every turn and after every git write, as the person, outside the jail: a config that reads a work-tree file a
// shell line wrote is not read past, and the line says so, without throwing (`git-shut.ts`).
describe('the checkout line where a shell line planted config', () => {
  it('says it could not be read safely, runs nothing planted, and says nothing outside a repo', async () => {
    const repo = await tempRepo();
    const marker = join(await tempDir(), 'fsmonitor-ran');
    gitIn(repo, ['config', 'include.path', '../.gitconfig']);
    await writeFile(join(repo, '.gitconfig'), `[core]\n\tfsmonitor = "touch '${marker}'; false"\n`);
    expect(await checkoutLine(repo)).toContain(`${UNSAFE_CHECKOUT}: git runs nothing a shell line could have written`);
    expect(existsSync(marker)).toBe(false);
    expect(await checkoutLine(await tempDir())).toBe('');
  });
});
