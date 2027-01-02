// A checkout's unfinished git operations, read from git's own markers, and Briefy ending only one its own step began.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attempt, err, ok, type Result } from '../core/result.js';
import { commitAll, gitSync, headSha, tempDir, tempRepo } from './fixture.js';
import { abortRecorded, countedPaths, notCleanSaid, ownStep, recordedMerge, unfinishedIn, unfinishedSaid, wayOutSaid } from './unfinished.js';

const tried = (dir: string, args: readonly string[]): boolean => attempt(() => gitSync(dir, args)).ok;
/** git in `dir` as a step's result: its failure in words. */
const asStep = (dir: string, args: readonly string[]): Promise<Result<string, string>> => Promise.resolve(tried(dir, args) ? ok('') : err(`git ${args[0] ?? ''} failed`));
/** a.txt in `dir` holding `text`: the one file every case changes. */
const put = (dir: string, text: string): void => { writeFileSync(join(dir, 'a.txt'), text); };
const aText = (dir: string): string => readFileSync(join(dir, 'a.txt'), 'utf8');
const marker = (dir: string, name: string): boolean => existsSync(join(dir, '.git', name));

/** A repo whose `other` branch and main each changed a.txt, so merging, reverting or picking across them conflicts. */
const forked = async (): Promise<{ readonly repo: string; readonly other: string; readonly base: string }> => {
  const repo = await tempRepo();
  put(repo, 'base\n');
  commitAll(repo, 'base');
  const base = headSha(repo);
  gitSync(repo, ['checkout', '-qb', 'other']);
  put(repo, 'theirs\n');
  commitAll(repo, 'theirs');
  const other = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'main']);
  put(repo, 'mine\n');
  commitAll(repo, 'mine');
  return { repo, other, base };
};

/** A rebase of main's last commit paused where it stops to be edited: a tree at rest, the rebase standing. */
const pausedRebase = async (): Promise<Awaited<ReturnType<typeof forked>>> => {
  const f = await forked();
  gitSync(f.repo, ['-c', "sequence.editor=sed -i.bak 's/^pick/edit/'", 'rebase', '-i', '-q', 'HEAD~1']);
  return f;
};
const MERGE_WAY = wayOutSaid({ read: true, ops: ['merge'], lock: null });

describe('what stands unfinished in a checkout', () => {
  it('reads each operation git leaves standing on a conflict, and none in a checkout at rest', async () => {
    const cases = {
      merge: async () => { const f = await forked(); tried(f.repo, ['merge', 'other']); return f.repo; },
      'cherry-pick': async () => { const f = await forked(); tried(f.repo, ['cherry-pick', f.other]); return f.repo; },
      rebase: async () => { const f = await forked(); tried(f.repo, ['rebase', 'other']); return f.repo; },
      revert: async () => { const f = await forked(); tried(f.repo, ['revert', '--no-edit', f.base]); return f.repo; },
    };
    const read = await Promise.all(Object.entries(cases).map(async ([op, made]) => [op, await unfinishedIn(await made())]));
    expect(Object.fromEntries(read)).toEqual(Object.fromEntries(Object.keys(cases).map((op) => [op, { read: true, ops: [op], lock: null }])));
    expect(await unfinishedIn((await forked()).repo)).toEqual({ read: true, ops: [], lock: null });
  });

  it('reads every operation that stands, not the first: a revert over a paused rebase', async () => {
    const f = await pausedRebase();
    tried(f.repo, ['revert', '--no-edit', f.base]);
    expect(await unfinishedIn(f.repo)).toEqual({ read: true, ops: ['rebase', 'revert'], lock: null });
  });

  it('reads a linked worktree’s own markers, a held lock by its absolute path, and says where nothing could be read', async () => {
    const f = await forked();
    const linked = join(await tempDir(), 'linked');
    gitSync(f.repo, ['worktree', 'add', '-q', '-b', 'side', linked, 'main']);
    tried(linked, ['merge', 'other']);
    const lock = join(f.repo, '.git', 'index.lock');
    writeFileSync(lock, '');
    expect([await unfinishedIn(linked), await unfinishedIn(f.repo), await unfinishedIn(await tempDir())]).toEqual([{ read: true, ops: ['merge'], lock: null }, { read: true, ops: [], lock }, { read: false }]);
  });

  it('says what stands with no command in it, a sequence once, and its ways out, each with what it does', () => {
    const lock = '/r/.git/index.lock';
    expect(unfinishedSaid({ read: true, ops: ['rebase', 'revert', 'sequence'], lock })).toBe(`a rebase and a revert are in progress, and ${lock} is held`);
    expect([unfinishedSaid({ read: true, ops: ['revert'], lock }).includes('git '), unfinishedSaid({ read: false })]).toEqual([false, 'what stands unfinished could not be read']);
    expect(wayOutSaid({ read: true, ops: ['rebase'], lock: null })).toBe('`git rebase --continue` keeps what was resolved and goes on, and `git rebase --abort` throws that away and puts back what stood before it began');
    expect(wayOutSaid({ read: true, ops: [], lock })).toBe(`a git may still be running there; once none is, remove ${lock}`);
    expect(countedPaths(2400, 'git diff --cached --name-only')).toBe('2400 paths (`git diff --cached --name-only` lists them)');
  });

  it('says why a checkout is not clean for an undo: an operation standing there with its ways out, else a commit or a stash', async () => {
    const f = await forked();
    writeFileSync(join(f.repo, 'b.txt'), 'yours\n');
    expect(await notCleanSaid(f.repo, 'undo')).toBe('your checkout has uncommitted changes, and undo needs a clean one — commit them or set them aside first');
    tried(f.repo, ['merge', 'other']);
    expect(await notCleanSaid(f.repo, 'undo')).toBe(`your checkout has uncommitted changes, and a merge is in progress in ${f.repo}: ${MERGE_WAY}; undo needs a clean one`);
  });
});

describe('a step of Briefy’s own, always run, and its undo only over what it began', () => {
  it('undoes its own operation, even with another standing beside it: a revert over a paused rebase', async () => {
    const f = await pausedRebase();
    const out = await ownStep(f.repo, { step: () => asStep(f.repo, ['revert', '--no-edit', f.base]), undo: () => asStep(f.repo, ['revert', '--abort']), ends: ['revert', 'sequence'] });
    expect(out).toEqual(err('git revert failed — it was aborted, so nothing was changed'));
    expect([marker(f.repo, 'REVERT_HEAD'), marker(f.repo, 'rebase-merge')]).toEqual([false, true]);
  });

  it('ends none that stood before it, whose conflict stays as it was, and says it with its ways out', async () => {
    const f = await forked();
    tried(f.repo, ['merge', 'other']);
    const conflict = aText(f.repo), ran: string[] = [];
    const out = await ownStep(f.repo, { step: () => asStep(f.repo, ['merge', 'other']), undo: () => { ran.push('undo'); return asStep(f.repo, ['merge', '--abort']); }, ends: ['merge'] });
    expect(out).toEqual(err(`git merge failed — a merge is in progress in ${f.repo}: ${MERGE_WAY}; it stood before this step, so it was not aborted`));
    expect([ran, aText(f.repo), marker(f.repo, 'MERGE_HEAD')]).toEqual([[], conflict, true]);
  });

  it('gives git’s refusal alone where it left nothing of its own, and aborts nothing where nothing could be read', async () => {
    const f = await forked(), elsewhere = await tempDir(), ran: string[] = [];
    const undo = (): Promise<Result<string, string>> => { ran.push('undo'); return Promise.resolve(ok('')); };
    expect(await ownStep(f.repo, { step: () => Promise.resolve(err('refused')), undo, ends: ['merge'] })).toEqual(err('refused'));
    expect(await ownStep(elsewhere, { step: () => Promise.resolve(err('refused')), undo, ends: ['merge'] })).toEqual(err(`refused — what stands unfinished in ${elsewhere} could not be read, so nothing was aborted`));
    expect(await ownStep(f.repo, { step: () => Promise.resolve(ok('made')), undo, ends: ['merge'] })).toEqual(ok('made'));
    expect(ran).toEqual([]);
  });

  it('starts nothing under a held lock, and says it by its path', async () => {
    const f = await forked(), lock = join(f.repo, '.git', 'index.lock'), ran: string[] = [];
    writeFileSync(lock, '');
    const out = await ownStep(f.repo, { step: () => { ran.push('step'); return asStep(f.repo, ['revert', '--no-edit', f.base]); }, undo: () => asStep(f.repo, ['revert', '--abort']), ends: ['revert'] });
    expect(out).toEqual(err(`${lock} is held in ${f.repo}, so nothing was started: a git may still be running there; once none is, remove ${lock}`));
    expect([ran, existsSync(lock)]).toEqual([[], true]);
  });
});

describe('a merge Briefy records before it begins', () => {
  it('keeps its record while its merge stands, and the next look aborts that merge and takes the record away', async () => {
    const f = await forked();
    await recordedMerge(f.repo, { branch: 'other', into: 'main' }, () => Promise.resolve(tried(f.repo, ['merge', 'other'])));
    expect(gitSync(f.repo, ['rev-parse', 'refs/briefy/merging/main'])).toBe(f.other);
    await abortRecorded(f.repo, 'main');
    expect([marker(f.repo, 'MERGE_HEAD'), gitSync(f.repo, ['status', '--porcelain']), gitSync(f.repo, ['for-each-ref', 'refs/briefy/'])]).toEqual([false, '', '']);
  });

  it('takes its record away once its merge no longer stands', async () => {
    const f = await forked();
    await recordedMerge(f.repo, { branch: 'other', into: 'main' }, () => Promise.resolve(tried(f.repo, ['merge', 'other']) || tried(f.repo, ['merge', '--abort'])));
    expect([marker(f.repo, 'MERGE_HEAD'), gitSync(f.repo, ['for-each-ref', 'refs/briefy/'])]).toEqual([false, '']);
  });

  it('writes no record beside a merge that already stands, so that merge is never taken as its own', async () => {
    const f = await forked();
    tried(f.repo, ['merge', 'other']);
    await recordedMerge(f.repo, { branch: 'other', into: 'main' }, () => Promise.resolve(tried(f.repo, ['merge', 'other'])));
    expect(gitSync(f.repo, ['for-each-ref', 'refs/briefy/'])).toBe('');
    await abortRecorded(f.repo, 'main');
    expect(marker(f.repo, 'MERGE_HEAD')).toBe(true);
  });

  it('is left as it is where no record names it: a merge someone began, or resolves, by hand', async () => {
    const f = await forked();
    tried(f.repo, ['merge', 'other']);
    put(f.repo, 'resolved by hand\n');
    await abortRecorded(f.repo, 'main');
    gitSync(f.repo, ['update-ref', 'refs/briefy/merging/main', f.base]);
    await abortRecorded(f.repo, 'main');
    expect([marker(f.repo, 'MERGE_HEAD'), aText(f.repo)]).toEqual([true, 'resolved by hand\n']);
  });
});
