import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { gitSync as git, NO_RULES, refStoreOf, workedCheckout as worked } from './fixture.js';
import { refRootOf } from '../core/branch.js';
import * as daemon from './daemon-git.js';
import { advanceBranch, awayOf, followHead, lastMove, renamedBranch, takenOver } from './head.js';
import { slotFrom } from './slots.js';
import { pins } from './git-pins.js';
import { gitDirsOf, removeWorktree, type Worktree } from './worktree.js';
import { gitWritableOf, storeTo } from './checkout-common.js';
import { lockedBranch } from './head-fixture.js';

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

  /** A commit the worker makes while its branch is followed, and the follow stopped: the commit. */
  const followedCommit = async (w: Worktree, text = 'work\n'): Promise<string> => {
    const follow = followHead(w);
    const head = commitIn(w, 'a.txt', text);
    await follow.stop();
    return head;
  };

  it('follows the worker while it works, says the last word when it stops, and makes a branch the user deleted again', async () => {
    const { repo, w } = await worked();
    const first = await followedCommit(w);
    expect(git(repo, ['rev-parse', w.branch])).toBe(first);
    git(repo, ['update-ref', '-d', `refs/heads/${w.branch}`]);
    // A read answers the commit the work stands on, HEAD, and makes no branch; the task's own follow makes it again.
    expect(await advanceBranch(w)).toEqual({ ok: true, value: git(w.path, ['rev-parse', 'HEAD']) });
    expect(git(repo, ['for-each-ref', `refs/heads/${w.branch}`])).toBe('');
    const after = await followedCommit(w, 'more work\n');
    expect(git(repo, ['rev-parse', w.branch])).toBe(after);
  });

  it('moves a renamed branch under its new name, and makes the old one again from no mover', async () => {
    const { repo, w } = await worked();
    const to = await renamedBranch(w, () => {
      git(repo, ['branch', 'feat/renamed', w.branch]);
      git(repo, ['update-ref', '-d', `refs/heads/${w.branch}`]);
      return Promise.resolve('feat/renamed');
    });
    const head = commitIn(w, 'a.txt', 'work\n');
    expect((await advanceBranch(w)).ok).toBe(true);
    const follow = followHead(w);
    await follow.stop();
    expect([to, git(repo, ['rev-parse', 'feat/renamed']), git(repo, ['for-each-ref', `refs/heads/${w.branch}`])]).toEqual(['feat/renamed', head, '']);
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

/** A checkout as a session with no sandbox has it: its git writes to the repository's store. `beside`: a branch of other work. */
const freed = async (beside?: string): Promise<{ readonly repo: string; readonly w: Worktree }> => {
  const made = await worked(), { gitdir, common } = await daemon.storeAt(made.w.path) ?? {};
  if (gitdir === undefined || common === undefined) throw new Error('the checkout has no store of its own');
  await storeTo({ gitdir, common }, 'yours');
  if (beside !== undefined) git(made.repo, ['branch', beside, git(made.repo, ['commit-tree', '-m', 'other work', `${made.w.base}^{tree}`])]);
  return made;
};
const STAYS = (w: Worktree): string => `this task’s branch ${w.branch} stays at its last commit, and \`git switch --detach ${w.branch}\` goes back to it`;

describe('a checkout that goes to other work', () => {
  it.each([['another branch', 'elsewhere', ['switch', '-q', 'elsewhere']], ['a commit of its own', 'commit ', ['checkout', '-q', '--detach', 'elsewhere']]] as const)(
    'leaves the task’s branch at the last commit made before it went to %s, and says where it is', async (_what, named, go) => {
      const { repo, w } = await freed('elsewhere');
      // Both between two looks of the daemon's.
      const work = commitIn(w, 'a.txt', 'work\n');
      git(w.path, go);
      expect(await advancedTo(repo, w)).toBe(work);
      const away = await awayOf(w);
      expect([away?.startsWith(`on ${named}`), away?.endsWith(STAYS(w))]).toEqual([true, true]);
      commitIn(w, 'b.txt', 'other work\n');
      expect(await advancedTo(repo, w)).toBe(work);
      git(w.path, ['switch', '-q', '--detach', w.branch]);
      expect([await awayOf(w), await advancedTo(repo, w)]).toEqual([null, work]);
    });

  it('has its branch go along to a branch that holds the task’s work, and with an amend or a rebase of it', async () => {
    const { repo, w } = await freed();
    commitIn(w, 'a.txt', 'work\n');
    await advanceBranch(w);
    git(w.path, ['switch', '-qc', 'mine']);
    const more = commitIn(w, 'b.txt', 'more\n');
    expect(await advancedTo(repo, w)).toBe(more);
    git(w.path, ['commit', '-q', '--amend', '-m', 'said again']);
    expect(await advancedTo(repo, w)).toBe(git(w.path, ['rev-parse', 'HEAD']));
    git(w.path, ['rebase', '-q', '--onto', w.base, 'HEAD~1']);
    expect(await advancedTo(repo, w)).toBe(git(w.path, ['rev-parse', 'HEAD']));
    expect(await awayOf(w)).toBeNull();
  });

  it('goes along with an entry of git’s log that is no checkout, whatever its words say', async () => {
    const { repo, w } = await freed('elsewhere');
    commitIn(w, 'a.txt', 'work\n');
    await advanceBranch(w);
    git(w.path, ['update-ref', '--no-deref', '-m', 'another: checkout: moving from a to b', 'HEAD', 'elsewhere']);
    expect([await advancedTo(repo, w), await awayOf(w)]).toEqual([git(repo, ['rev-parse', 'elsewhere']), null]);
  });

  it('is on no branch once a sandboxed program has it: no branch of the user’s moves, and commits made there are named', async () => {
    const { repo, w } = await freed('elsewhere');
    const work = commitIn(w, 'a.txt', 'work\n'), other = git(repo, ['rev-parse', 'elsewhere']);
    git(w.path, ['switch', '-q', 'elsewhere']);
    await daemon.asWorkers(w.path);
    expect(git(w.path, ['branch', '--show-current'])).toBe('');
    const stray = commitIn(w, 'b.txt', 'other work\n'), away = await awayOf(w);
    expect([away?.startsWith(`on commit ${stray.slice(0, 12)}`), away?.endsWith(STAYS(w))]).toEqual([true, true]);
    expect((await removeWorktree(w)).ok).toBe(true);
    expect([w.branch, 'elsewhere', `refs/briefy/left/${w.branch}/${stray.slice(0, 12)}`].map((name) => git(repo, ['rev-parse', name]))).toEqual([work, other, stray]);
  });

  it.each([['a branch', ['switch', '-q', 'elsewhere']], ['a commit', ['checkout', '-q', '--detach', 'elsewhere']]] as const)('left on %s with nothing uncommitted, is on the task’s last commit again for a worker', async (_what, go) => {
    const { repo, w } = await freed('elsewhere'), said: string[] = [];
    const work = commitIn(w, 'a.txt', 'work\n');
    git(w.path, go);
    const other = commitIn(w, 'b.txt', 'other work\n'), onBranch = go[0] === 'switch';
    await takenOver(w, (line) => { said.push(line); });
    expect([git(w.path, ['rev-parse', 'HEAD']), git(w.path, ['branch', '--show-current']), await awayOf(w)]).toEqual([work, '', null]);
    expect(git(repo, ['rev-parse', onBranch ? 'elsewhere' : `refs/briefy/left/${w.branch}/${other.slice(0, 12)}`])).toBe(other);
    expect(said.at(-1)).toBe(`its checkout was on ${onBranch ? 'elsewhere' : `commit ${other.slice(0, 12)}`} with nothing uncommitted, and is on this task’s last commit again`);
  });

  it('left on other work with uncommitted changes, stays there for a worker, and says how to go back', async () => {
    const { repo, w } = await freed('elsewhere'), said: string[] = [];
    git(w.path, ['switch', '-q', 'elsewhere']);
    writeFileSync(join(w.path, 'mine.txt'), 'mine\n');
    await takenOver(w, (line) => { said.push(line); });
    expect([git(w.path, ['rev-parse', 'HEAD']), readFileSync(join(w.path, 'mine.txt'), 'utf8')]).toEqual([git(repo, ['rev-parse', 'elsewhere']), 'mine\n']);
    expect([said.length, said[0]?.startsWith('its checkout has uncommitted changes, so it is left on commit '), said[0]?.endsWith(STAYS(w))]).toEqual([1, true, true]);
  });

  it('commits on the task’s own branch in the sandbox after a switch to it, and the branch follows', async () => {
    const { repo, w } = await freed();
    git(w.path, ['switch', '-q', w.branch]);
    await daemon.asWorkers(w.path);
    const head = commitIn(w, 'a.txt', 'work\n');
    expect([git(w.path, ['branch', '--show-current']), await advancedTo(repo, w)]).toEqual(['', head]);
  });

  it('says so once, and once more as it comes back', async () => {
    const { w } = await freed('elsewhere'), heard: (string | null)[] = [];
    git(w.path, ['switch', '-q', 'elsewhere']);
    const follow = followHead(w, (away) => { heard.push(away); });
    await vi.waitFor(() => { expect(heard).toEqual([`on elsewhere: ${STAYS(w)}`]); }, { timeout: 10_000 });
    commitIn(w, 'b.txt', 'other work\n');
    git(w.path, ['switch', '-q', '--detach', w.branch]);
    await follow.stop();
    expect(heard).toEqual([`on elsewhere: ${STAYS(w)}`, null]);
  });

  it('keeps a name for commits no branch holds when it is given back', async () => {
    const { repo, w } = await freed(), said: string[] = [];
    git(w.path, ['checkout', '-q', '--detach', git(repo, ['commit-tree', '-m', 'other work', `${w.base}^{tree}`])]);
    const stray = commitIn(w, 'b.txt', 'other work\n'), name = `refs/briefy/left/${w.branch}/${stray.slice(0, 12)}`;
    expect((await removeWorktree(w, { uncommitted: 'keep', said: (line) => { said.push(line); } })).ok).toBe(true);
    expect([git(repo, ['rev-parse', name]), git(repo, ['rev-parse', w.branch])]).toEqual([stray, w.base]);
    expect(said).toContain(`commits its checkout held on no branch are kept at ${name}`);
  });

  it('keeps a name for commits it made and left before it came back, and for no amended one', async () => {
    const { repo, w } = await freed('elsewhere'), left = (): string => git(repo, ['for-each-ref', '--format=%(objectname)', `refs/briefy/left/${w.branch}`]);
    git(w.path, ['checkout', '-q', '--detach', 'elsewhere']);
    commitIn(w, 'b.txt', 'other work\n');
    const stray = commitIn(w, 'c.txt', 'more of it\n');
    git(w.path, ['switch', '-q', '--detach', w.branch]);
    commitIn(w, 'a.txt', 'work\n');
    git(w.path, ['commit', '-q', '--amend', '-m', 'the work']);
    const work = git(w.path, ['rev-parse', 'HEAD']);
    expect((await removeWorktree(w)).ok).toBe(true);
    expect([left(), git(repo, ['rev-parse', w.branch])]).toEqual([stray, work]);
  });

  it('keeps a name for its last commit where the branch cannot be moved', async () => {
    const { repo, w } = await freed(), work = commitIn(w, 'a.txt', 'work\n');
    const lock = join(repo, '.git', 'refs', 'heads', `${w.branch}.lock`);
    writeFileSync(lock, '');
    await removeWorktree(w);
    expect(git(repo, ['rev-parse', `refs/briefy/left/${w.branch}/${work.slice(0, 12)}`])).toBe(work);
  });

  it('has its branch follow an amend where git keeps no log of HEAD', async () => {
    const { repo, w } = await freed(), { gitdir = '' } = await daemon.storeAt(w.path) ?? {};
    git(repo, ['config', 'core.logAllRefUpdates', 'false']);
    rmSync(join(gitdir, 'logs', 'HEAD'), { force: true });
    commitIn(w, 'a.txt', 'work\n');
    await advanceBranch(w);
    git(w.path, ['commit', '-q', '--amend', '-m', 'the work']);
    expect([await advancedTo(repo, w), await awayOf(w)]).toEqual([git(w.path, ['rev-parse', 'HEAD']), null]);
  });
});

describe('the store a checkout’s git writes to', () => {
  it('is the repository’s for a session with no sandbox, so a commit on any branch is read there at once', async () => {
    const { repo, w } = await freed();
    git(w.path, ['switch', '-qc', 'mine']);
    const head = commitIn(w, 'a.txt', 'work\n');
    expect([git(repo, ['rev-parse', 'mine']), git(repo, ['cat-file', '-t', head]), git(repo, ['fsck', '--connectivity-only', '--no-dangling'])]).toEqual([head, 'commit', '']);
  });

  it('stays so when the daemon starts again, and is the checkout’s own again for a worker, which reads every commit', async () => {
    const { repo, w } = await freed(), first = commitIn(w, 'a.txt', 'work\n');
    pins.delete(w.path);
    expect((await daemon.pinFromRepo(w.path, repo)).ok).toBe(true);
    const second = commitIn(w, 'b.txt', 'more\n');
    expect(git(repo, ['cat-file', '-t', second])).toBe('commit');
    await daemon.asWorkers(w.path);
    const third = commitIn(w, 'c.txt', 'a worker’s\n');
    expect(isAncestor(w.path, first, third)).toBe(true);
    expect(() => git(repo, ['cat-file', '-t', third])).toThrow();
    expect(await advancedTo(repo, w)).toBe(third);
  });
});

describe('a branch that does not take the checkout’s last commit', () => {
  const unfollowed = /^feat\/add-dark-mode did not take the checkout's last commit \([0-9a-f]+, in /u;

  it('keeps the checkout it would remove, unless its removal was asked for, and names the commit either way', async () => {
    const { repo, w } = await freed();
    // The lock is in the checkout's own git folder, so the removal asked for takes it with the checkout.
    const work = commitIn(w, 'a.txt', 'work\n'), name = `refs/briefy/left/${w.branch}/${work.slice(0, 12)}`;
    lockedBranch(w.path, w.branch);
    const kept = await removeWorktree(w, { uncommitted: 'keep' });
    expect([kept.ok ? '' : kept.error.message, existsSync(w.path), git(repo, ['rev-parse', name])]).toEqual([expect.stringMatching(unfollowed), true, work]);
    expect((await removeWorktree(w, { uncommitted: 'discard' })).ok).toBe(true);
    expect([existsSync(w.path), git(repo, ['rev-parse', name])]).toEqual([false, work]);
  });

  it('makes no warm slot of the checkout, which a slot would reset off its commit', async () => {
    const { w } = await freed();
    commitIn(w, 'a.txt', 'work\n');
    const lock = lockedBranch(w.path, w.branch), slot = await slotFrom(w, join(dirname(w.path), 'slot'), NO_RULES);
    expect([slot.ok ? '' : slot.error.message, existsSync(w.path)]).toEqual([expect.stringMatching(unfollowed), true]);
    rmSync(lock);
  });

  it('answers no reason where the checkout is gone from disk: the branch is then all there is', async () => {
    const { w } = await freed();
    rmSync(w.path, { recursive: true, force: true });
    expect(await lastMove(w)).toEqual({ ok: true, value: null });
  });
});
