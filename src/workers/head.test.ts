import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { gitSync as git, refStoreOf, workedCheckout as worked } from './fixture.js';
import { refRootOf } from '../core/branch.js';
import * as daemon from './daemon-git.js';
import { advanceBranch, followHead } from './head.js';
import { gitDirsOf, removeWorktree, type Worktree } from './worktree.js';
import { gitWritableOf } from './checkout-common.js';

/** What `followHead` polls, each by its path, told here that its file has moved: no test waits for a poll. */
const polled = vi.hoisted(() => new Map<string, () => void>());
type Seen = { readonly mtimeMs: number; readonly ino: number };
vi.mock('node:fs', async (original) => ({
  ...(await original<object>()),
  watchFile: (file: string, _: object, moved: (now: Seen, was: Seen) => void) => { polled.set(file, () => { moved({ mtimeMs: 1, ino: 1 }, { mtimeMs: 0, ino: 1 }); }); },
}));
afterEach(() => { polled.clear(); vi.restoreAllMocks(); });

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
  it('takes in a commit made on a branch the checkout was switched to by hand, once however many times it is told', async () => {
    const { repo, w } = await worked();
    git(w.path, ['switch', '-qc', 'by-hand']);
    const follow = followHead(w), file = join(gitDirsOf(w.path)[0] ?? '', 'HEAD'), log = polled.get(join(dirname(file), 'logs', 'HEAD'));
    const before = readFileSync(file, 'utf8'), head = commitIn(w, 'a.txt', 'by hand\n');
    expect([polled.has(file), log !== undefined, readFileSync(file, 'utf8')]).toEqual([true, true, before]);
    const asked = vi.spyOn(daemon, 'daemonGit');
    const moves = (): number => asked.mock.calls.filter(([, args]) => args[0] === 'update-ref').length;
    log?.();
    log?.();
    await vi.waitFor(() => { expect(git(repo, ['rev-parse', w.branch])).toBe(head); }, { timeout: 10_000 });
    await follow.stop();
    // One for the two, and the last word.
    expect(moves()).toBe(2);
    expect(git(repo, ['cat-file', '-t', head])).toBe('commit');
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
