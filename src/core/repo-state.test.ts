import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempRepo } from '../workers/fixture.js';
import { repoLines, repoState } from './repo-state.js';

/** A checkout with one commit in it, which is the least a repo pane has anything to say about. */
const committed = async (): Promise<string> => {
  const repo = await tempRepo();
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add a.txt', '--no-verify']);
  return repo;
};

describe('your own checkout', () => {
  it('preserves the first unstaged path in the dirty list', async () => {
    const repo = await committed();
    writeFileSync(join(repo, 'a.txt'), 'edited\n');

    const state = await repoState(repo);
    if (!state.ok) throw new Error(state.error);
    expect(state.value.dirty).toEqual(['a.txt']);
  });

  it('says the branch, what is uncommitted and what just landed', async () => {
    const repo = await committed();
    writeFileSync(join(repo, 'b.txt'), 'two\n');

    const state = await repoState(repo);
    expect(state.ok).toBe(true);
    if (!state.ok) return;
    expect(state.value.dirty).toEqual(['b.txt']);
    expect(state.value.commits[0]).toContain('add a.txt');
    // A branch with no upstream is not "0 ahead" and not an error: it has nothing to be ahead of.
    expect(state.value.ahead).toBe(null);
    const drawn = repoLines(state.value).join('\n');
    expect(drawn).toContain('~ b.txt');
    expect(drawn).not.toContain('clean');
  });

  it('says so when there is nothing uncommitted', async () => {
    const state = await repoState(await committed());
    expect(state.ok && repoLines(state.value)[0]).toContain('clean');
  });
});
