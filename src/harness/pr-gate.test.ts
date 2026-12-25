// Green alone is not green together (`pr-gate.ts`): the owner's run of 2026-09-26 merged five PRs, each green on its
// own branch, into a main that no longer type-checked.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { bareOrigin } from './task-fixture.js';
import { git } from './results.js';
import { gateMerge } from './pr-gate.js';
import { onHost } from '../workers/jail-fixture.js';
import { err } from '../core/result.js';
import * as mergeAfter from './merge-after.js';
// onHost cases (from main's #523) need a real nested check, which a jail refuses (S168): they skip inside the jail and run on the host.

/** A repo whose check fails where two files meet: the PR adds one, main has since gained the other. */
const twoGreenBranches = async (): Promise<{ readonly repo: string; readonly pushed: string; readonly base: string }> => {
  const repo = await fixtureRepo({ '.briefy.json': '{"checks":[{"name":"apart","run":"! (test -f a && test -f b)"}]}\n', 'README.md': 'x\n' }, 'base');
  bareOrigin(repo);
  const main = gitSync(repo, ['symbolic-ref', '--short', 'HEAD']);
  gitSync(repo, ['checkout', '-q', '-b', 'pr']);
  await commitFiles(repo, { a: 'a\n' }, 'the PR');
  const pushed = headSha(repo);
  gitSync(repo, ['checkout', '-q', main]);
  await commitFiles(repo, { b: 'b\n' }, 'another PR, merged first');
  gitSync(repo, ['push', '-q', 'origin', main]);
  return { repo, pushed, base: main };
};

describe('a PR about to merge', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['fetch', 'could not read from remote repository'],
    ['commit-tree', 'unable to write new commit object'],
  ])('holds the PR when %s fails and carries git’s reason', async (command, message) => {
    const { repo, pushed, base } = await twoGreenBranches();
    const failing: typeof git = (cwd, args) => args[0] === command ? Promise.resolve(err(message)) : git(cwd, args);
    const ran = vi.spyOn(mergeAfter, 'ranIn');
    expect(await gateMerge(failing, repo, { base, pushed, branch: 'feature' })).toEqual([
      { name: `merge (merged with ${base})`, state: 'fail', url: '', tail: message },
    ]);
    expect(ran).not.toHaveBeenCalled();
  });

  it.each([
    ['missing-pr-head', 'missing-pr-head'],
    ['bad pr head', 'Invalid merge revision'],
  ])('holds the PR on an invalid merge revision: %s', async (pushed, reason) => {
    const { repo, base } = await twoGreenBranches();
    const red = await gateMerge(git, repo, { base, pushed, branch: 'feature' });
    expect(red.map((c) => [c.name, c.state, c.url])).toEqual([[`merge (merged with ${base})`, 'fail', '']]);
    expect(red[0]?.tail).toContain(reason);
  });

  it('leaves a genuine conflict on the existing conflict path', async () => {
    const { repo, pushed, base } = await twoGreenBranches();
    await commitFiles(repo, { a: 'a different addition\n' }, 'conflicting addition');
    gitSync(repo, ['push', '-q', 'origin', base]);
    const ran = vi.spyOn(mergeAfter, 'ranIn');
    expect(await gateMerge(git, repo, { base, pushed, branch: 'feature' })).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'empty', 'failed', 'passed'])('holds the PR unless declared checks ran green: %s', async (outcome) => {
    const { repo, pushed, base } = await twoGreenBranches();
    const ran = vi.spyOn(mergeAfter, 'ranIn');
    if (outcome === 'rejected') ran.mockRejectedValue(new Error('cannot start checks'));
    else ran.mockResolvedValue(outcome === 'empty' ? [] : [{ name: 'apart', ok: outcome === 'passed', evidence: 'check output' }]);
    const red = await gateMerge(git, repo, { base, pushed, branch: 'feature' });
    expect(red).toEqual(outcome === 'passed' ? [] : [{
      name: `${outcome === 'failed' ? 'apart' : 'checks'} (merged with ${base})`,
      state: 'fail', url: '',
      tail: outcome === 'rejected' ? 'cannot start checks' : outcome === 'empty' ? 'No declared checks ran' : 'check output',
    }]);
    expect(ran).toHaveBeenCalledTimes(1);
    const request = ran.mock.calls[0];
    expect(request?.slice(0, 2)).toEqual([git, repo]);
    expect(request?.[2].sha).toMatch(/^[0-9a-f]{40}$/u);
    expect(request?.[2].checks).toEqual([{ name: 'apart', run: '! (test -f a && test -f b)' }]);
  });

  it('holds the PR, with nothing to repair, where a check had no packages to run on, and says what the others ran on', async () => {
    const { repo, pushed, base } = await twoGreenBranches();
    vi.spyOn(mergeAfter, 'ranIn').mockResolvedValue([
      { name: 'apart', ok: false, notChecked: true, evidence: 'exited 1', packages: 'no packages' },
      { name: 'unlaid', ok: false, unrun: true, notChecked: true, evidence: 'not run' },
      { name: 'red', ok: false, evidence: 'exited 1', packages: 'the task’s' },
      { name: 'green', ok: true, evidence: '', packages: 'the task’s' },
      { name: 'plain', ok: true, evidence: '' },
    ]);
    expect(await gateMerge(git, repo, { base, pushed, branch: 'feature' })).toEqual([
      { name: `apart (merged with ${base})`, state: 'pending', url: '', tail: 'no packages' },
      { name: `unlaid (merged with ${base})`, state: 'fail', url: '', tail: 'not run' },
      { name: `red (merged with ${base})`, state: 'fail', url: '', tail: 'exited 1\nthe task’s' },
      { name: `green (merged with ${base})`, state: 'pass', url: '', tail: 'the task’s' },
    ]);
  });

  it('holds the PR when its base declares checks that cannot be read', async () => {
    const { repo, pushed, base } = await twoGreenBranches();
    await commitFiles(repo, { '.briefy.json': '{"checks":[{"name":"missing command"}]}\n' }, 'invalid checks');
    gitSync(repo, ['push', '-q', 'origin', base]);
    const red = await gateMerge(git, repo, { base, pushed, branch: 'feature' });
    expect(red.map((c) => [c.name, c.state, c.url])).toEqual([[`checks (merged with ${base})`, 'fail', '']]);
    expect(red[0]?.tail).toContain("doesn't read as a checks list");
  });

  // Its red is a check that ran: in a jail the gate's own jail cannot start and runs nothing (S168), so on the host only.
  onHost('is checked with its base: green alone, red together, and said as the check that failed', async () => {
    const { repo, pushed } = await twoGreenBranches();
    const main = gitSync(repo, ['symbolic-ref', '--short', 'HEAD']);
    const red = await gateMerge(git, repo, { base: main, pushed, branch: 'feature' });
    expect(red.map((c) => [c.name, c.state])).toEqual([[`apart (merged with ${main})`, 'fail']]);
  });

  onHost('passes where the merged result is green', async () => {
    const { repo } = await twoGreenBranches();
    const main = gitSync(repo, ['symbolic-ref', '--short', 'HEAD']);
    expect(await gateMerge(git, repo, { base: main, pushed: headSha(repo), branch: 'feature' })).toEqual([]);
  });
});
