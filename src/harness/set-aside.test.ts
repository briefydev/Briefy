// A task resumed while it lands: the landing sets its branch aside, and the resume cuts a checkout from that branch.
import { describe, expect, it } from 'vitest';
import type { Result } from '../core/result.js';
import { takingUp } from '../workers/branch-hold.js';
import { commitFiles, tempRepo } from '../workers/fixture.js';
import { git } from './results.js';
import { nameTaken, putBack, setAsideMerged, setAsideSpent } from './set-aside.js';

const BRANCH = 'feat/orders', ASIDE = 'refs/briefy/tasks/1';
const row = { id: '1', kind: 'task' as const, state: 'merged', branch: BRANCH, worktree: '' };
type Git = (repo: string, args: readonly string[]) => Promise<Result<string, string>>;

const gate = (): { readonly opened: Promise<void>; readonly open: () => void } => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open: () => { open(); } };
};

/** A repo with the task's branch, one commit ahead, and what stands of it. */
const landed = async (): Promise<{ readonly repo: string; readonly tip: string; readonly refs: () => Promise<readonly string[]> }> => {
  const repo = await tempRepo();
  await git(repo, ['switch', '-q', '-c', BRANCH]);
  await commitFiles(repo, { 'WORK.md': 'work\n' }, 'work');
  const tip = await git(repo, ['rev-parse', 'HEAD']);
  await git(repo, ['switch', '-q', 'main']);
  const refs = async (): Promise<readonly string[]> => {
    const all = await git(repo, ['for-each-ref', '--format=%(refname)']);
    return all.ok ? all.value.trim().split('\n').filter((ref) => ref !== 'refs/heads/main') : [all.error];
  };
  return { repo, tip: tip.ok ? tip.value.trim() : '', refs };
};
const cutFrom = (repo: string) => async (): Promise<string> => { const at = await git(repo, ['rev-parse', `${BRANCH}^{commit}`]); return at.ok ? at.value.trim() : at.error; };
const merged = (on: Git, repo: string): Promise<void> => setAsideMerged(on, repo, row, { reclaimed: 'gone', sha: 'abc' });

describe('the branch of a finished investigation', () => {
  it('stays while it holds files nothing has merged, and is set aside where it wrote none', async () => {
    const { repo, refs } = await landed();
    const spent = { ...row, state: 'done', mode: 'investigate' };
    expect([await setAsideSpent(git, repo, [{ ...spent, change: { added: 1, removed: 0, files: 1 } }]), await refs()]).toEqual([0, [`refs/heads/${BRANCH}`]]);
    expect([await setAsideSpent(git, repo, [{ ...spent, change: { added: 0, removed: 0, files: 0 } }]), await refs()]).toEqual([1, [ASIDE]]);
  });
});

describe('a branch a landing sets aside while its task is resumed', () => {
  it('is back for the resume that comes while it is being set aside', async () => {
    const { repo, tip, refs } = await landed(), reached = gate(), go = gate();
    const slow: Git = async (at, args) => { if (args[0] === 'branch' && args[1] === '-D') { reached.open(); await go.opened; } return git(at, args); };
    const landing = merged(slow, repo);
    await reached.opened;
    const resumed = takingUp(repo, row, { back: (at) => putBack(git, repo, at), cut: cutFrom(repo) });
    go.open();
    expect(await resumed).toBe(tip);
    await landing;
    expect(await refs()).toEqual([`refs/heads/${BRANCH}`]);
  });

  it('stays for a resume already taking it up, past the landing and the sweep, and goes at the next sweep', async () => {
    const { repo, tip, refs } = await landed(), reached = gate(), go = gate();
    const resumed = takingUp(repo, row, { back: (at) => putBack(git, repo, at), cut: async () => { reached.open(); await go.opened; return cutFrom(repo)(); } });
    await reached.opened;
    await merged(git, repo);
    expect([await setAsideSpent(git, repo, [row]), await refs()]).toEqual([0, [`refs/heads/${BRANCH}`]]);
    go.open();
    expect(await resumed).toBe(tip);
    expect([await setAsideSpent(git, repo, [row]), await refs()]).toEqual([1, [ASIDE]]);
  });

  it('is let go by a resume that fails, and is set aside once by a landing and a sweep at the same time', async () => {
    const { repo, refs } = await landed();
    await expect(takingUp(repo, row, { back: (at) => putBack(git, repo, at), cut: () => Promise.reject(new Error('no worker')) })).rejects.toThrow('no worker');
    const deletes: string[] = [];
    const counted: Git = (at, args) => { if (args[1] === '-D') deletes.push(args.join(' ')); return git(at, args); };
    await Promise.all([merged(counted, repo), merged(counted, repo)]);
    expect([deletes, await refs()]).toEqual([[`branch -D ${BRANCH}`], [ASIDE]]);
  });
});

describe('a set-aside name', () => {
  it('is no other branch’s where the branch put back holds its tip, though git left its aside ref', async () => {
    const { repo } = await landed(), at = { id: '1', branch: BRANCH };
    await merged(git, repo);
    // Put back and gone on, with the aside ref still there, as where git did not delete it.
    await git(repo, ['branch', BRANCH, ASIDE]);
    await git(repo, ['switch', '-q', BRANCH]);
    await commitFiles(repo, { 'MORE.md': 'more\n' }, 'more');
    await git(repo, ['switch', '-q', 'main']);
    expect(await nameTaken(git, repo, at)).toBe(false);
    await git(repo, ['branch', '-f', BRANCH, 'main']);
    expect(await nameTaken(git, repo, at)).toBe(true);
  });
});
