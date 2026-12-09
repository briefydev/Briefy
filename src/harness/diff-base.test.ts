import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { commitAll, fixtureRepo, tempDir } from '../workers/fixture.js';
import { taskDiffBase } from './checks.js';
import { diffBase } from './diff-base.js';
import { changedIn } from './verify.js';
import { rangeOf } from './results.js';

const git = (cwd: string, ...args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD');

/** A repo on its landing branch, and a task branch cut from it with `files` committed — checked out, as a task's checkout is. */
const taskOn = async (files: readonly string[]): Promise<{ readonly cwd: string; readonly landing: string; readonly fork: string }> => {
  const cwd = await fixtureRepo({ 'README.md': 'x\n' }, 'diff-base');
  const landing = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  const fork = head(cwd);
  git(cwd, 'checkout', '-qb', 'fix/task');
  await Promise.all(files.map((f) => writeFile(join(cwd, f), `${f}\n`)));
  commitAll(cwd, 'the task');
  return { cwd, landing, fork };
};

/** The files of the diff its hunks are made from (`branch-diff.ts`), as git writes it: no list filtered after. */
/** `taskOn`, and the repo's own checkout back on its landing branch, as the owner's stands while a task works beside it. */
const backOnLanding = async (files: readonly string[]): ReturnType<typeof taskOn> => {
  const t = await taskOn(files);
  git(t.cwd, 'checkout', '-q', t.landing);
  return t;
};
const diffed = (cwd: string, range: string): readonly string[] => git(cwd, 'diff', '--name-only', range).split('\n').filter((l) => l !== '');
const rowOf = (cwd: string, fork: string) => ({ id: '1', state: 'running', brief: '', summary: '', worktree: null, branch: 'fix/task', report: null, base: fork, repo: cwd, landed: null, kind: 'task' as const, landsOn: null });

// 2026-10-15: #202 resumed, its lease said the base was its own HEAD, and the verifier refused it twice as "nothing was
// committed" with one commit of two files on fix/what-still-stands.
describe('where a task’s diff starts', () => {
  it('gives a task resumed on a branch with commits those commits, not the empty diff from its lease', async () => {
    const { cwd, landing, fork } = await taskOn(['a.ts', 'b.ts']);
    const lease = { worktree: { path: cwd, base: head(cwd) } };
    expect(await changedIn(cwd, `${lease.worktree.base}..HEAD`)).toEqual([]);
    const base = await taskDiffBase(lease, { landsOn: landing, base: fork });
    expect(base).toEqual(ok(fork));
    expect(await changedIn(cwd, `${fork}..HEAD`)).toEqual(['a.ts', 'b.ts']);
  });

  // #203's false warning, "report omits front-state.ts, spend.ts": main's files, brought in by a merge of main.
  it('reads only a task’s own files after it merged main in', async () => {
    const { cwd, landing, fork } = await backOnLanding(['mine.ts']);
    await Promise.all(['front-state.ts', 'spend.ts'].map((f) => writeFile(join(cwd, f), `${f}\n`)));
    commitAll(cwd, 'main moves on');
    git(cwd, 'checkout', '-q', 'fix/task');
    git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', landing);
    const base = await taskDiffBase({ worktree: { path: cwd, base: head(cwd) } }, { landsOn: landing, base: fork });
    const tip = git(cwd, 'rev-parse', landing);
    expect(base).toEqual(ok(tip));
    expect(await changedIn(cwd, `${tip}..HEAD`)).toEqual(['mine.ts']);
    // #1218, 2026-10-23: and the diff a person reads — the pane's hunks, a review — read through its reader (`rangeOf`)
    // on a row that kept no landing branch, as 1,259 older rows do: it started at the row's base, main read as its own.
    git(cwd, 'checkout', '-q', landing);
    expect(diffed(cwd, await rangeOf(cwd, rowOf(cwd, fork)))).toEqual(['mine.ts']);
  });

  it('falls back to the row’s base, then the lease’s, where the landing branch gives none', async () => {
    const { cwd, fork } = await taskOn(['a.ts']);
    const leaseBase = head(cwd);
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'gone', rowBase: fork, leaseBase })).toEqual(ok(fork));
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: '', rowBase: fork, leaseBase })).toEqual(ok(fork));
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'gone', rowBase: '', leaseBase })).toEqual(ok(leaseBase));
    expect(await taskDiffBase({ worktree: { path: cwd, base: leaseBase } }, undefined)).toEqual(ok(leaseBase));
    expect(await taskDiffBase({ worktree: { path: cwd, base: leaseBase } }, { landsOn: null, base: null })).toEqual(ok(leaseBase));
    // A landing branch with no history in common is git saying no, and falls through to the row's base.
    git(cwd, 'checkout', '-q', '--orphan', 'unrelated');
    commitAll(cwd, 'no shared history');
    const stranger = head(cwd);
    git(cwd, 'checkout', '-q', 'fix/task');
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'unrelated', rowBase: fork, leaseBase })).toEqual(ok(fork));
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'gone', rowBase: stranger, leaseBase })).toEqual(ok(leaseBase));
  });

  // five-repos: a reused row id kept another repo's base, a commit this checkout does not have, and the verifier refused.
  it('refuses a row base the head does not descend from, or this repo does not have', async () => {
    const { cwd } = await taskOn(['a.ts']);
    const other = await taskOn(['b.ts']);
    const leaseBase = head(cwd);
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'gone', rowBase: head(other.cwd), leaseBase })).toEqual(ok(leaseBase));
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: 'gone', rowBase: '--all', leaseBase })).toEqual(ok(leaseBase));
  });
});

// The review of #212: a git that failed fell to the row's base, then the lease's, and the verifier read the diff from
// a commit nobody chose. Only git saying no falls through; a failure is the caller's to refuse, in git's own words.
describe('where git cannot say where a task’s diff starts', () => {
  it('refuses with git’s own words, never the lease’s base, where git failed', async () => {
    const cwd = await tempDir();
    const r = await diffBase({ cwd, head: 'HEAD', landsOn: 'main', rowBase: 'abc123', leaseBase: 'abc123' });
    expect(r.ok ? r.value : r.error).toMatch(/^no diff base: .*not a git repository/s);
  });

  it('refuses a head git would read as an option, and a task with nothing to read its diff from', async () => {
    const { cwd, landing, fork } = await taskOn(['a.ts']);
    expect(await diffBase({ cwd, head: '--all', landsOn: landing, rowBase: fork, leaseBase: fork })).toEqual({ ok: false, error: 'no diff base: "--all" is not a head git can read' });
    expect(await diffBase({ cwd, head: 'HEAD', landsOn: '', leaseBase: '' })).toEqual({ ok: false, error: 'no diff base: no landing branch, row base or lease base to read it from' });
  });
});

// The diff a person reads keeps its row's base where nothing newer of its landing branch came in (`laterFork`).
describe('where the diff a person reads starts', () => {
  it('keeps the row’s base for work that landed whole, and for a goal’s task cut from its goal’s branch', async () => {
    const { cwd, landing, fork } = await backOnLanding(['mine.ts']);
    git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', 'fix/task');
    expect(diffed(cwd, await rangeOf(cwd, rowOf(cwd, fork)))).toEqual(['mine.ts']);
    git(cwd, 'checkout', '-qb', 'goal/g1', fork);
    await writeFile(join(cwd, 'goal.ts'), 'goal\n');
    commitAll(cwd, 'the goal’s first task');
    const goalTip = head(cwd);
    git(cwd, 'branch', '-qf', 'fix/task', goalTip);
    git(cwd, 'checkout', '-q', 'fix/task');
    await writeFile(join(cwd, 'second.ts'), 'second\n');
    commitAll(cwd, 'the goal’s second task');
    git(cwd, 'checkout', '-q', landing);
    expect(diffed(cwd, await rangeOf(cwd, rowOf(cwd, goalTip)))).toEqual(['second.ts']);
  });
});
