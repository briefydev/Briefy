// A branch Briefy moves takes its checkout with it (`carry.ts`): a branch moved alone was moved back by the next
// `/diff` or reclaim, since a task's branch mirrors its checkout's HEAD.
import { describe, expect, it } from 'vitest';
import { gitSync as git, workedCheckout } from '../workers/fixture.js';
import { advanceBranch } from '../workers/head.js';
import { carryTo } from './carry.js';
import { editNotes, keptNotes, notedCheckout } from './task-fixture.js';

/** A fix made by `make` on a branch of its own off `from`, in your checkout — left where it was after — and its commit. */
const fixOn = async (repo: string, from: string, make: () => unknown): Promise<string> => {
  git(repo, ['checkout', '-q', '-b', 'fix', from]);
  await make();
  const fix = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', '-']);
  return fix;
};

describe('a task’s branch moved by Briefy', () => {
  it('moves its checkout too, so the next advance keeps it where it was put', async () => {
    const { repo, w } = await workedCheckout();
    const fix = await fixOn(repo, w.branch, () => git(repo, ['commit', '-q', '--allow-empty', '-m', 'the fix']));
    expect((await carryTo(repo, { worktree: w.path, branch: w.branch, said: () => undefined }, fix)).ok).toBe(true);
    expect(git(w.path, ['rev-parse', 'HEAD'])).toBe(fix);
    await advanceBranch(w);
    expect(git(repo, ['rev-parse', w.branch])).toBe(fix);
  });

  it.each([['a branch of the user’s', ['switch', '-q', '-c', 'mine']], ['a commit', ['checkout', '-q', '--detach']]] as const)('moves the branch alone where its checkout is on %s, and says so', async (_what, go) => {
    const { repo, w } = await workedCheckout(), said: string[] = [], told = { worktree: w.path, branch: w.branch, said: (line: string) => { said.push(line); } };
    git(w.path, ['commit', '-q', '--allow-empty', '-m', 'the work']);
    await advanceBranch(w);
    const fix = await fixOn(repo, w.branch, () => git(repo, ['commit', '-q', '--allow-empty', '-m', 'the fix']));
    git(w.path, [...go, w.base]);
    expect((await carryTo(repo, told, fix)).ok).toBe(true);
    await advanceBranch(w);
    expect([git(w.path, ['rev-parse', 'HEAD']), git(repo, ['rev-parse', w.branch])]).toEqual([w.base, fix]);
    expect(said).toEqual([`the fix is on ${w.branch}. Its own checkout is left where you have it, and \`git switch --detach ${w.branch}\` there goes to the fix`]);
    // A commit without the work it fixes is not taken.
    expect((await carryTo(repo, told, w.base)).ok).toBe(false);
    expect(git(repo, ['rev-parse', w.branch])).toBe(fix);
  });

  it('moves the branch alone where its checkout is gone', async () => {
    const { repo, w } = await workedCheckout();
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'on main']);
    const sha = git(repo, ['rev-parse', 'HEAD']);
    expect((await carryTo(repo, { worktree: '/no/such/checkout', branch: w.branch, said: () => undefined }, sha)).ok).toBe(true);
    expect(git(repo, ['rev-parse', w.branch])).toBe(sha);
  });

  // Row 53: a fix that changed the repo's own AGENTS.md — a PR comment asking for a line there — never reached the task:
  // git refused to move its checkout, whose copy of that file holds Briefy's block and is left alone by git ("Your
  // local changes to the following files would be overwritten by checkout", git 2.50 and 2.55, 2026-10-03).
  it('moves its checkout onto a fix that changed the repo’s own AGENTS.md, Briefy’s block kept beside it', async () => {
    const { repo, w, block } = await notedCheckout();
    expect(block).toMatch(/^<!-- briefy:managed start -->/u);
    const fix = await fixOn(repo, w.branch, () => editNotes(repo, 'line two', 'line two, as the fix has it'));
    expect(await carryTo(repo, { worktree: w.path, branch: w.branch, said: () => undefined }, fix)).toEqual({ ok: true, value: fix });
    expect(git(w.path, ['show', 'HEAD:AGENTS.md'])).toBe('line one\nline two, as the fix has it\nline three');
    expect(await keptNotes(w.path)).toBe(block);
  });
});
