import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { gitSync as git, refStoreOf, workedCheckout as worked } from './fixture.js';
import { refRootOf } from '../core/branch.js';
import { advanceBranch, followHead } from './head.js';
import { gitDirsOf, removeWorktree, type Worktree } from './worktree.js';
import { gitWritableOf } from './checkout-common.js';

/** How long a followed commit is waited for, and how far apart the commits are: several polls of `followHead` each. */
const SEEN_MS = 20_000, BETWEEN_MS = 1000;

/** `merge-base --is-ancestor` answers with its exit status, which `execFileSync` turns into a throw. */
const isAncestor = (repo: string, older: string, newer: string): boolean => {
  try {
    execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', older, newer]);
    return true;
  } catch {
    return false;
  }
};

/** The daemon's move, and where the branch is afterwards. */
const advancedTo = async (repo: string, w: Worktree): Promise<string> => {
  expect((await advanceBranch(w)).ok).toBe(true);
  return git(repo, ['rev-parse', w.branch]);
};

const commitIn = (w: Worktree, file: string, text: string): string => {
  writeFileSync(join(w.path, file), text);
  git(w.path, ['add', file]);
  git(w.path, ['commit', '-qm', `write ${file}`]);
  return git(w.path, ['rev-parse', 'HEAD']);
};

describe('a worker does not write the shared ref store', () => {
  it('commits on a detached HEAD and leaves refs and their reflogs byte-identical', async () => {
    const { repo, w } = await worked();
    expect(git(w.path, ['branch', '--show-current'])).toBe('');
    expect(git(w.path, ['status', '-sb'])).toContain('HEAD (no branch)');

    const before = refStoreOf(repo);
    const head = commitIn(w, 'a.txt', 'the work\n');
    // The accept line this item exists for: the commit landed, and nothing under the developer's `refs` or
    // `logs/refs` moved by a byte — not the branch, not its reflog.
    expect(head).not.toBe(w.base);
    expect(refStoreOf(repo)).toBe(before);
    expect(git(repo, ['rev-parse', w.branch])).toBe(w.base);

    // And the daemon, from outside, is what puts the branch on it.
    expect(await advancedTo(repo, w)).toBe(head);
  });

  it('is not fast-forward only — a rebase, an amend or a squash still lands on the branch', async () => {
    const { repo, w } = await worked();
    commitIn(w, 'a.txt', 'first\n');
    await advanceBranch(w);
    const first = git(repo, ['rev-parse', w.branch]);

    // What a worker that rebases onto origin, amends or squashes leaves behind: a HEAD that is **not** a
    // descendant of the branch's tip. A fast-forward-only advance refuses here and freezes the branch on work
    // that no longer exists, which `/diff` would then read and nobody would be told.
    git(w.path, ['reset', '--hard', w.base]);
    const rewritten = commitIn(w, 'a.txt', 'first, rewritten\n');
    expect(isAncestor(repo, first, rewritten)).toBe(false);
    expect(await advancedTo(repo, w)).toBe(rewritten);
  });

  it('advances the branch before the checkout is spent, never after', async () => {
    const { repo, w } = await worked();
    const head = commitIn(w, 'a.txt', 'the last thing the worker did\n');
    // Nothing advanced it yet: the branch is still at the base, and the checkout is about to go.
    expect(git(repo, ['rev-parse', w.branch])).toBe(w.base);
    expect((await removeWorktree(w)).ok).toBe(true);
    // `/diff` reads a finished task through the repo at its branch precisely so it answers once the checkout is
    // gone (A14) — so a reclaim that ran first would have put the work out of reach of everything that reads it.
    expect(git(repo, ['rev-parse', w.branch])).toBe(head);
    expect(git(repo, ['show', '--format=', '--name-only', w.branch])).toContain('a.txt');
  });

  it('follows the worker while it works, and says the last word when it stops', async () => {
    const { repo, w } = await worked();
    const follow = followHead(w);
    const head = commitIn(w, 'a.txt', 'work\n');
    await follow.stop();
    expect(git(repo, ['rev-parse', w.branch])).toBe(head);
  });

  // Such a commit moves the branch the checkout is on and never its `HEAD` file: only HEAD's log says it was made.
  it('takes in a commit made on a branch the checkout was switched to by hand, while it is still followed', async () => {
    const { repo, w } = await worked();
    git(w.path, ['switch', '-qc', 'by-hand']);
    const follow = followHead(w);
    // Commits until one is seen: the first may land before the poll has read what it compares with.
    let made = 0;
    await vi.waitFor(() => {
      const seen = git(repo, ['rev-parse', w.branch]);
      if (seen === w.base) commitIn(w, 'a.txt', `${String((made += 1))}\n`);
      expect(seen).not.toBe(w.base);
    }, { timeout: SEEN_MS, interval: BETWEEN_MS });
    await follow.stop();
    expect(git(repo, ['cat-file', '-t', git(w.path, ['rev-parse', 'by-hand'])])).toBe('commit');
  });

  it('is granted nothing under refs/heads for its own branch', async () => {
    const { repo, w } = await worked();
    const { writable, guarded } = gitWritableOf(w.path);
    const [gitdir] = gitDirsOf(w.path);
    // The grant this item gives back: the worktree's own gitdir — where a detached commit's HEAD and reflog land,
    // and its own object store. **Not the directory this task's branch lives in**, which is the whole of 1.40, and
    // no other ref directory either: Briefy's own `refs/heads/briefy` and the remotes' refs are not a worker's.
    expect(writable).toContain(gitdir);
    for (const type of ['feat', 'fix', 'refactor', 'docs', 'test', 'chore', 'goal']) {
      expect(writable.some((p) => p.endsWith(join('refs', 'heads', type)))).toBe(false);
      expect(writable.some((p) => p.endsWith(join('logs', 'refs', 'heads', type)))).toBe(false);
    }
    expect(writable.some((p) => p.endsWith(join('refs', 'heads', refRootOf(w.branch))))).toBe(false);
    expect(writable.filter((p) => p.includes(`${sep}refs`) || p.includes(`${sep}logs`))).toEqual([]);
    expect(guarded).toContain(realpathSync(join(repo, '.git')));
    await removeWorktree(w);
    expect(git(repo, ['rev-parse', '--verify', w.branch]).length).toBe(40);
  });
});
