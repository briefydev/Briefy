// The base as GitHub has it: a PR's "before" is read against `origin/<base>`, and after a merge on GitHub the user's
// own branch follows — fast-forward where it can, a merge only where full-auto may make one.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NO_RULES, tempRepo } from '../workers/fixture.js';
import { bareOrigin, git } from './task-fixture.js';
import { freshness, remoteBase, syncBase } from './base-sync.js';
import { createBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { goalBase } from './goal-base.js';
import { openGoalBranch } from './goal-stack.js';
import { freshStore } from './fixture.js';
import { err, ok } from '../core/result.js';
import * as results from './results.js';
import type { Profile } from './modes.js';

/** The user's checkout on `main`, pushed to a bare origin, and a second clone that moves origin on — GitHub merging. */
const published = async (): Promise<{ readonly repo: string; readonly other: string }> => {
  const repo = await tempRepo();
  bareOrigin(repo);
  git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  git(repo, ['branch', '-q', '-M', 'main']);
  const other = mkdtempSync(join(tmpdir(), 'briefy-merged-'));
  git(other, ['clone', '-q', git(repo, ['remote', 'get-url', 'origin']).trim(), '.']);
  writeFileSync(join(other, 'merged.txt'), 'from a PR\n');
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', 'PR #1']);
  git(other, ['push', '-q', 'origin', 'HEAD:main']);
  return { repo, other };
};

const head = (dir: string, ref: string): string => git(dir, ['rev-parse', ref]).trim();

describe('the base, as GitHub has it', () => {
  it('reads a PR’s base as origin/<base> once fetched', async () => {
    const { repo, other } = await published();
    expect(await remoteBase(repo, 'main')).toBe('origin/main');
    expect(head(repo, 'origin/main')).toBe(head(other, 'HEAD'));
  });

  it('fast-forwards the user’s main after a merge on GitHub', async () => {
    const { repo, other } = await published();
    expect(await syncBase(repo, 'main', { mayMerge: false })).toBe('');
    expect(head(repo, 'main')).toBe(head(other, 'HEAD'));
  });

  it('a main with commits of its own takes origin in by a merge on full-auto, and only says so on any other dial', async () => {
    const { repo, other } = await published();
    writeFileSync(join(repo, 'declared.txt'), 'a commit of this checkout only\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'Declare the checks tasks here are held to']);
    const own = head(repo, 'main');
    expect(await syncBase(repo, 'main', { mayMerge: false })).toContain('git pull');
    expect(head(repo, 'main')).toBe(own);
    expect(await syncBase(repo, 'main', { mayMerge: true })).toBe('');
    expect(git(repo, ['merge-base', '--is-ancestor', head(other, 'HEAD'), 'main']).trim()).toBe('');
  });

  it('aborts its own merge of origin that conflicts, and main stays on its own commit', async () => {
    const { repo } = await published();
    writeFileSync(join(repo, 'merged.txt'), 'mine\n');
    git(repo, ['add', 'merged.txt']);
    git(repo, ['commit', '-q', '-m', 'the same file, other text']);
    const own = head(repo, 'main');
    expect(await syncBase(repo, 'main', { mayMerge: true })).toContain('it was aborted, so nothing was changed');
    expect([head(repo, 'main'), readFileSync(join(repo, 'merged.txt'), 'utf8'), existsSync(join(repo, '.git', 'MERGE_HEAD'))]).toEqual([own, 'mine\n', false]);
  });

  // A merge the user was resolving by hand was aborted with Briefy's own, its resolution thrown away.
  it('keeps a merge of the user’s own that stands half resolved, and says so', async () => {
    const { repo } = await published();
    const resolving = (text: string): void => { writeFileSync(join(repo, 'f'), text); git(repo, ['add', 'f']); };
    resolving('base\n');
    git(repo, ['commit', '-q', '-m', 'base']);
    git(repo, ['checkout', '-q', '-b', 'side']);
    resolving('side\n');
    git(repo, ['commit', '-q', '-m', 'side']);
    git(repo, ['checkout', '-q', 'main']);
    resolving('mine\n');
    git(repo, ['commit', '-q', '-m', 'mine']);
    expect(() => git(repo, ['merge', '-q', 'side'])).toThrow();
    resolving('resolved\n');
    const merging = head(repo, 'MERGE_HEAD');
    const said = await syncBase(repo, 'main', { mayMerge: true });
    expect([said.includes(`a merge is in progress in ${repo}`), said.includes('it stood before this step, so it was not aborted')]).toEqual([true, true]);
    expect([readFileSync(join(repo, 'f'), 'utf8'), git(repo, ['show', ':f']), head(repo, 'MERGE_HEAD')]).toEqual(['resolved\n', 'resolved\n', merging]);
  });
});

/** `published`, with the user's `main` tracking `origin/main` as a clone's does. */
const tracking = async (): Promise<{ readonly repo: string; readonly other: string }> => {
  const p = await published();
  git(p.repo, ['branch', '-q', '-u', 'origin/main']);
  return p;
};

/** A commit of the user's own, never pushed. */
const commitMine = (repo: string): void => {
  writeFileSync(join(repo, 'mine.txt'), 'mine\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'mine']);
};

/** A goal's cut, asked or decided: the commit it starts at, the cards raised, and what the digest was told. */
const cut = async (repo: string, dial: Profile, answer = '', line: string | null = 'Ship retry handling'): Promise<{ readonly from: string | undefined; readonly asked: readonly string[]; readonly said: readonly string[]; readonly consequences: readonly Readonly<Record<string, string>>[] }> => {
  const bus = createBus();
  const said: string[] = [];
  bus.subscribe((e) => { if (e.type === 'supervisor.decided') said.push(e.what); });
  const asked: string[] = [];
  const consequences: Readonly<Record<string, string>>[] = [];
  const asker = { ...createAsker(bus), ask: (text: string, options: readonly string[], extra?: Parameters<ReturnType<typeof createAsker>['ask']>[2]): Promise<string> => {
    asked.push(`${text} [${options.join(' | ')}]`);
    if (extra?.consequences !== undefined) consequences.push(extra.consequences);
    return Promise.resolve(answer);
  } };
  const store = freshStore();
  const goal = line === null ? null : store.addGoal(line);
  if (goal !== null && !goal.ok) throw goal.error;
  const from = await goalBase({ store, bus, asker, repo, dial: () => dial }, goal === null ? 'g404' : goal.value);
  return { from, asked, said, consequences };
};

const workNames = [
  { line: 'Ship retry handling. Keep all retries bounded.', shown: '“Ship retry handling”' },
  // No words to show: the work goes by its id.
  { line: null, shown: '“g404”' },
] as const;

describe('a goal cut from what origin has (plan step 2)', () => {
  it('reads the checkout against its upstream, fetched first — behind, ahead of it, and where it is — and nothing with none', async () => {
    const { repo, other } = await tracking();
    expect(await freshness(repo)).toEqual({ branch: 'main', upstream: 'origin/main', at: head(other, 'HEAD'), ahead: 0, behind: 1 });
    commitMine(repo);
    expect(await freshness(repo)).toMatchObject({ ahead: 1, behind: 1 });
    git(repo, ['branch', '-q', '--unset-upstream']);
    expect(await freshness(repo)).toBeNull();
  });

  it.each(workNames)('names $shown when asking where to cut its branch, and cuts where you answer', async ({ line, shown }) => {
    const { repo, other } = await tracking();
    const fresh = await cut(repo, 'auto-edits', 'origin/main', line);
    expect(fresh.asked).toEqual([`main is 1 commit behind origin/main. Cut the branch for ${shown} from: [origin/main | main as it is]`]);
    expect(fresh.consequences).toEqual([{
      'origin/main': `${shown} starts where origin/main is; the 1 commit main lacks land with it`,
      'main as it is': `${shown} starts from your main, without the 1 commit on origin/main`,
    }]);
    expect(fresh.from).toBe(head(other, 'HEAD'));
    expect((await cut(repo, 'auto-edits', 'main as it is', line)).from).toBeUndefined();
    commitMine(repo);
    const diverged = await cut(repo, 'auto-edits', 'main as it is', line);
    expect(diverged.from).toBeUndefined();
    expect(diverged.asked).toEqual([`main is 1 commit behind origin/main, and has 1 commit of its own. Cut the branch for ${shown} from: [origin/main | main as it is]`]);
    expect(diverged.consequences).toEqual([{
      'origin/main': `${shown} starts where origin/main is, without your 1 commit`,
      'main as it is': `${shown} starts from your main, without the 1 commit on origin/main`,
    }]);
  });

  it.each(workNames)('on full-auto names $shown and cuts from origin unless you have commits of your own', async ({ line, shown }) => {
    const { repo, other } = await tracking();
    const behind = await cut(repo, 'full-auto', '', line);
    expect([behind.from, behind.asked, behind.said]).toEqual([head(other, 'HEAD'), [], [`cut the branch for ${shown} from origin/main — your main is 1 commit behind it`]]);
    commitMine(repo);
    const diverged = await cut(repo, 'full-auto', '', line);
    expect([diverged.from, diverged.asked, diverged.said]).toEqual([undefined, [], [`cut the branch for ${shown} from your main, 1 commit behind origin/main — \`git pull\` brings them in`]]);
  });

  it('cuts the goal’s branch at origin’s commit, with origin’s files, tracking nothing', async () => {
    const { repo, other } = await tracking();
    const bus = createBus();
    const store = freshStore();
    const opened = await openGoalBranch({ store, repo, rules: NO_RULES, fresh: { bus, asker: createAsker(bus), dial: () => 'full-auto', goalId: '7' } }, 'greet in two languages');
    if (!opened.ok) throw opened.error;
    expect(opened.value.base).toBe(head(other, 'HEAD'));
    expect(existsSync(join(opened.value.path, 'merged.txt'))).toBe(true);
    expect(() => git(repo, ['rev-parse', '--abbrev-ref', `${opened.value.branch}@{upstream}`])).toThrow();
  });

  it.each(workNames)('names $shown when nobody answers, and asks nothing of a checkout level with origin', async ({ line, shown }) => {
    const { repo, other } = await tracking();
    const unanswered = await cut(repo, 'auto-edits', 'parked', line);
    expect([unanswered.from, unanswered.said]).toEqual([head(other, 'HEAD'), [`cut the branch for ${shown} from origin/main — your main is 1 commit behind it — nobody answered the card`]]);
    git(repo, ['merge', '-q', '--ff-only', 'origin/main']);
    expect(await cut(repo, 'auto-edits', 'origin/main', line)).toEqual({ from: undefined, asked: [], said: [], consequences: [] });
  });
});


describe('local base sync permission at each mutation', () => {
  it.each(['branch read', 'failed fast-forward', 'another checkout'] as const)('holds when permission changes after %s', async (point) => {
    const { repo } = await published();
    if (point === 'failed fast-forward') commitMine(repo);
    if (point === 'another checkout') git(repo, ['checkout', '-q', '-b', 'own-work']);
    const before = head(repo, 'main'), run = results.git;
    let held = false;
    const write = vi.spyOn(results, 'git').mockImplementation(async (cwd, args) => {
      const result = await run(cwd, args);
      const reached = point === 'failed fast-forward' ? args.includes('--ff-only') : args[0] === 'symbolic-ref';
      if (reached) held = true;
      return result;
    });
    try {
      expect(await syncBase(repo, 'main', { mayMerge: true, guard: () => held ? err('current authorization changed') : ok(undefined) })).toContain('local sync held: current authorization changed');
      expect(head(repo, 'main')).toBe(before);
      const unchecked = write.mock.calls.filter(([, args]) => args.includes('--no-edit') || args.includes('main:main') || args.includes('--abort'));
      expect(unchecked).toHaveLength(0);
      expect(write.mock.calls.filter(([, args]) => args.includes('--ff-only'))).toHaveLength(Number(point === 'failed fast-forward'));
    } finally { write.mockRestore(); }
  });
});
