// The gate the R20 review asked for: taking back two hunks must take back the two you were looking at.
//
// Rejecting adds a revert commit, so that hunk leaves the branch's diff and every later one shifts down a
// place. A caller holding a list from before — the review pane holds one for as long as you are in it — asked
// for "hunk 2" and got what had been hunk 3, reverted and committed on the developer's own branch, silently.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { createBus } from '../core/events.js';
import { oneAtATime } from '../core/serialize.js';
import { doneTask } from './fixture.js';
import { hunksFor, rejectHunk } from './branch-diff.js';
import { mergeTask, uncommittedIn } from './results.js';
import { board, commitMore, readyTask } from './task-fixture.js';
import { decoyGit } from '../workers/fixture.js';
import type { Store } from '../memory/store.js';
import { lockedBranch } from '../workers/head-fixture.js';

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

const LINES = 40;
const body = (marks: readonly number[]): string => Array.from({ length: LINES }, (_, i) => (marks.includes(i) ? `changed ${String(i)}` : `line ${String(i)}`)).join('\n');

/** A branch with three separate hunks in one file, and a store that knows where its checkout is. */
const threeHunks = async (): Promise<{ readonly repo: string; readonly store: Store; readonly id: string }> => {
  const repo = await mkdtemp(join(tmpdir(), 'briefy-reject-'));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'e@e']);
  git(repo, ['config', 'user.name', 'e']);
  await writeFile(join(repo, 'f.txt'), `${body([])}\n`);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  await writeFile(join(repo, 'f.txt'), `${body([5, 20, 35])}\n`);
  git(repo, ['commit', '-qam', 'three changes']);

  return doneTask({ repo, base });
};

describe('taking a hunk back', () => {
  it('takes back the one you were looking at, not the one that moved into its place', async () => {
    const { repo, store, id } = await threeHunks();
    const bus = createBus();
    const before = await hunksFor(store, repo, id);
    if (!before.ok) throw new Error(before.error);
    expect(before.value).toHaveLength(3);

    // The pane holds this list. Reject the first, then the second — the second is now at index 0 of the diff.
    const first = before.value[0];
    const second = before.value[1];
    if (!first || !second) throw new Error('fixture');
    expect((await rejectHunk({ store, bus }, repo, id, { file: first.file, lines: first.lines })).ok).toBe(true);
    expect((await rejectHunk({ store, bus }, repo, id, { file: second.file, lines: second.lines })).ok).toBe(true);

    // What is left must be the third change and nothing else: lines 5 and 20 back as they were, 35 changed.
    const text = git(repo, ['show', 'HEAD:f.txt']);
    expect(text).toContain('line 5\n');
    expect(text).toContain('line 20\n');
    expect(text).toContain('changed 35\n');
  });

  it('says so when the hunk is no longer in the diff, instead of taking back its neighbour', async () => {
    const { repo, store, id } = await threeHunks();
    const bus = createBus();
    const hunks = await hunksFor(store, repo, id);
    if (!hunks.ok) throw new Error(hunks.error);
    const first = hunks.value[0];
    if (!first) throw new Error('fixture');
    await rejectHunk({ store, bus }, repo, id, { file: first.file, lines: first.lines });
    const again = await rejectHunk({ store, bus }, repo, id, { file: first.file, lines: first.lines });
    expect(again.ok).toBe(false);
    expect(again.ok ? '' : again.error).toContain('not in');
  });
});

/** How many commits the task's branch has: one more for each hunk taken back. */
const commits = (repo: string): number => Number(git(repo, ['rev-list', '--count', 'HEAD']).trim());

/** The hunk a pane holds, as it asks for it back. */
const held = async (store: Store, repo: string, id: string, at: number): Promise<{ readonly file: string; readonly lines: readonly string[] }> => {
  const hunks = await hunksFor(store, repo, id);
  const hunk = hunks.ok ? hunks.value[at] : undefined;
  if (hunk === undefined) throw new Error('fixture');
  return { file: hunk.file, lines: hunk.lines };
};

/** Three hunks on a task's branch, and the first two as a pane holds them. */
const twoHeld = async () => {
  const { repo, store, id } = await threeHunks();
  return { repo, store, id, bus: createBus(), first: await held(store, repo, id, 0), second: await held(store, repo, id, 1) };
};

/** Work put between two answers to the same task, in the line they wait in. */
const between = (repo: string, id: string, work: () => void): Promise<void> =>
  oneAtATime(`hunk:${repo}:${id}`, () => {
    work();
    return Promise.resolve();
  });

describe('answers that overlap, taken one at a time per task', () => {
  it('takes a hunk answered twice at once back once, and tells the second it has gone', async () => {
    const { repo, store, id } = await threeHunks();
    const bus = createBus();
    const first = await held(store, repo, id, 0);
    const before = commits(repo);
    const [one, two] = await Promise.all([rejectHunk({ store, bus }, repo, id, first), rejectHunk({ store, bus }, repo, id, first)]);
    expect(one.ok).toBe(true);
    expect(two.ok ? '' : two.error).toContain('not in');
    expect(commits(repo)).toBe(before + 1);
  });

  it('takes answers back in the order they came', async () => {
    const { repo, store, id, bus, first, second } = await twoHeld();
    const order: string[] = [];
    await Promise.all([rejectHunk({ store, bus }, repo, id, second).then(() => order.push('second')), rejectHunk({ store, bus }, repo, id, first).then(() => order.push('first'))]);
    expect(order).toEqual(['second', 'first']);
    expect(git(repo, ['log', '--format=%s', '-2'])).toBe('Take back one hunk in f.txt\nTake back one hunk in f.txt\n');
    const text = git(repo, ['show', 'HEAD:f.txt']);
    expect([text.includes('line 5\n'), text.includes('line 20\n'), text.includes('changed 35\n')]).toEqual([true, true, true]);
  });

  it('refuses an answer whose task lost its checkout while it waited, and touches nothing', async () => {
    const { repo, store, id, bus, first, second } = await twoHeld();
    const taken = rejectHunk({ store, bus }, repo, id, first);
    // As a reclaim clears it (`results.ts`): the store keeps a column it is handed null for.
    const dropped = between(repo, id, () => store.updateTask(id, { worktree: '' }));
    const stale = rejectHunk({ store, bus }, repo, id, second);
    expect((await taken).ok).toBe(true);
    await dropped;
    const after = commits(repo);
    const refused = await stale;
    expect(refused.ok ? '' : refused.error).toContain('has no checkout');
    expect(commits(repo)).toBe(after);
    expect(git(repo, ['show', 'HEAD:f.txt'])).toContain('changed 20\n');
  });

  it('refuses an answer whose hunk changed while it waited, and leaves the new one and the other task as they are', async () => {
    const { repo, store, id } = await threeHunks();
    const other = await threeHunks();
    const bus = createBus();
    const second = await held(store, repo, id, 1);
    const changed = between(repo, id, () => {
      writeFileSync(join(repo, 'f.txt'), `${body([5, 35]).replace('line 20', 'changed again 20')}\n`);
      git(repo, ['commit', '-qam', 'the work moved on']);
    });
    const stale = rejectHunk({ store, bus }, repo, id, second);
    const elsewhere = rejectHunk({ store: other.store, bus }, other.repo, other.id, second);
    await changed;
    const refused = await stale;
    expect(refused.ok ? '' : refused.error).toContain('not in');
    expect(git(repo, ['show', 'HEAD:f.txt'])).toContain('changed again 20\n');
    expect(git(repo, ['status', '--porcelain'])).toBe('');
    // The same hunk is the other task's to answer: it is taken back there, once, and only there.
    expect((await elsewhere).ok).toBe(true);
    expect(git(other.repo, ['show', 'HEAD:f.txt'])).toContain('line 20\n');
  });
});

// §1.51: a take-back is applied and committed in the task's checkout, whose `.git` the worker can point at a repo of
// its own — and that repo's fsmonitor and hooks then ran as the user, on the developer's own key.
describe('taking a hunk back from a checkout the worker bent', () => {
  it('runs nothing its .git names, and does not take the hunk back through it', async () => {
    const { repo, store, path, id } = await readyTask();
    const hunks = await hunksFor(store, repo, id);
    const [hunk] = hunks.ok ? hunks.value : [];
    if (hunk === undefined) throw new Error('fixture');
    const { bend, fired } = await decoyGit();
    bend(path);
    expect(await uncommittedIn(path)).toEqual([]);
    const taken = await rejectHunk({ store, bus: createBus() }, repo, id, { file: hunk.file, lines: hunk.lines });
    expect(taken.ok).toBe(false);
    expect(fired()).toBe(false);
  });
});

describe('merging finished work whose branch or request moved after it was verified', () => {
  const landed = (repo: string): readonly string[] => git(repo, ['ls-tree', '--name-only', 'HEAD']).trim().split('\n');

  it('lands a later commit with the hunk you took back out of it: the merged tree is what the merge checks', async () => {
    const r = await readyTask();
    const bus = createBus();
    commitMore(r.path);
    const shown = await hunksFor(r.store, r.repo, r.id, 'MORE.md');
    const more = shown.ok ? shown.value[0] : undefined;
    if (more === undefined) throw new Error('fixture');
    expect((await rejectHunk({ store: r.store, bus }, r.repo, r.id, { file: more.file, lines: more.lines })).ok).toBe(true);
    const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
    expect(merged.ok ? '' : merged.error).toBe('');
    expect([board(r.store, r.id)?.state, landed(r.repo).includes('WORK.md'), landed(r.repo).includes('MORE.md')]).toEqual(['merged', true, false]);
  });

  it('lands work the user steered after it finished, on their word, and says its checks ran before that; an automatic merge waits', async () => {
    const r = await readyTask();
    expect(r.store.writeRowEvent({ kind: 'task', id: r.id, patch: {} }, { type: 'task.told', taskId: r.id, text: 'also cover the empty case', repo: r.repo, at: Date.now() }, () => undefined).ok).toBe(true);
    const auto = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id, { auto: true });
    expect(auto.ok ? '' : auto.error).toBe(`task #${r.id} did not merge: its request changed after its completion evidence was recorded; nothing landed — /resume ${r.id} has it verified again, then /merge ${r.id}`);
    const merged = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
    expect(merged.ok ? merged.value : merged.error).toContain(`taken on your word: #${r.id} was asked for more after its checks ran`);
    expect([board(r.store, r.id)?.state, landed(r.repo).includes('WORK.md')]).toEqual(['merged', true]);
  });
});

describe('a commit the branch does not take', () => {
  it('says where the commit is when the branch cannot take it, never that it is on the branch', async () => {
    const { repo, store, id } = await threeHunks();
    git(repo, ['checkout', '-q', '--detach']);
    const first = await held(store, repo, id, 0);
    lockedBranch(repo, 'main');
    const took = await rejectHunk({ store, bus: createBus() }, repo, id, first);
    expect(took.ok ? '' : took.error).toMatch(/^took f\.txt:\d+ back in a commit, but main did not take the checkout's last commit \([0-9a-f]+, in /u);
    expect(git(repo, ['rev-parse', 'main'])).not.toBe(git(repo, ['rev-parse', 'HEAD']));
  });
});
