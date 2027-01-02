import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { attempt, ok } from '../core/result.js';
import { fixBrief, goalReport, isLanded, landBranch, openGoal } from './integrate.js';
import { createWorktree, removeWorktree, type Worktree } from '../workers/worktree.js';
import { NO_RULES, commitAll, decoyGit, fixtureRepo, tempRepo } from '../workers/fixture.js';
import { editNotes, git, keptNotes, notedCheckout, NOTES } from './task-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import * as daemon from '../workers/daemon-git.js';
import { emptyReport } from '../workers/report.js';
import { carryTo } from './carry.js';

const tag = (name: string): string => `${name}-${String(process.pid)}`;

/** A task branch off the repo's HEAD with one commit in it. */
const taskBranch = async (repo: string, name: string, file: string, text: string): Promise<Worktree> => {
  const w = await createWorktree(repo, tag(name), NO_RULES);
  if (!w.ok) throw w.error;
  await writeFile(join(w.value.path, file), text);
  commitAll(w.value.path, `${name}: ${file}`);
  return w.value;
};

const status = (dir: string): string => execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim();

/** Whether git still has a merge in progress there: in a linked worktree `.git` is a file, so git itself is asked. */
const merging = (dir: string): boolean => attempt(() => execFileSync('git', ['-C', dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'], { stdio: 'ignore' })).ok;


/** A one-file repo, and a goal opened on it under `name`. */
const openedOn = async (name: string): Promise<{ readonly repo: string; readonly opened: Awaited<ReturnType<typeof openGoal>> }> => {
  const repo = await tempRepo();
  await writeFile(join(repo, 'a.txt'), 'base\n');
  commitAll(repo, 'base');
  return { repo, opened: await openGoal(repo, `${name} ${tag('g')}`, NO_RULES) };
};
describe('integration by git', () => {
  it('says for each file what the task, its review and its fix said of it', async () => {
    const path = 'src/footer.test.ts';
    const goal = { path: '/goal', repo: '/repo', base: 'base', branch: 'goal/footer' };
    const read = vi.spyOn(daemon, 'daemonGit').mockImplementation((_cwd, args) => {
      switch (args[0] ?? '') {
        case 'diff': return Promise.resolve(ok(`${path}\nsrc/footer.ts\n`));
        case 'for-each-ref': return Promise.resolve(ok(''));
        default: throw new Error(`unexpected git read: ${args.join(' ')}`);
      }
    });
    const main = vi.spyOn(daemon, 'defaultBranch').mockResolvedValue('main');
    try {
      const silent = [
        { report: null },
        { report: 'not a report' },
        { report: JSON.stringify({ kind: 'checkpoint', goal: 'footer' }) },
        { report: JSON.stringify(emptyReport({ changes: [{ path, kind: 'modified', note: ' ' }] })) },
        { report: JSON.stringify(emptyReport({ changes: [{ path: 'src/elsewhere.test.ts', kind: 'modified', note: 'replaced the old case on purpose' }] })) },
      ];
      const unexplained = await goalReport(goal, 'footer integrated', silent);
      expect(unexplained.changes).toEqual([
        { path, kind: 'modified', note: 'integrated from a task branch' },
        { path: 'src/footer.ts', kind: 'modified', note: 'integrated from a task branch' },
      ]);

      const rows = [
        ...silent,
        { reviewOf: null, report: JSON.stringify(emptyReport({ changes: [{ path, kind: 'modified', note: 'updates the quiet footer' }] })) },
        { reviewOf: '1', report: JSON.stringify(emptyReport({ changes: [{ path, kind: 'modified', note: 'replaced the old case on purpose' }] })) },
        { reviewOf: '2', report: JSON.stringify(emptyReport({ changes: [{ path, kind: 'modified', note: 'keeps measured context visible during silence' }] })) },
      ];
      const explained = await goalReport(goal, 'footer integrated', rows);
      expect(explained.summary).toBe('footer integrated');
      expect(explained.changes).toEqual([
        { path, kind: 'modified', note: 'updates the quiet footer · replaced the old case on purpose · keeps measured context visible during silence' },
        { path: 'src/footer.ts', kind: 'modified', note: 'integrated from a task branch' },
      ]);
    } finally {
      read.mockRestore();
      main.mockRestore();
    }
  });

  it('lands branches on the goal branch, is idempotent, and leaves a conflict clean', async () => {
    const { repo, opened } = await openedOn('checkout flow');
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const goal = opened.value;
    expect(goal.branch).toBe(`feat/checkout-flow-${tag('g')}`);

    const first = await taskBranch(repo, 'task-a', 'b.txt', 'from the first task\n');
    const landed = await landBranch(goal, first.branch, 'land the first task');
    expect(landed.ok && landed.value.kind).toBe('landed');
    expect(await isLanded(goal, first.branch)).toBe(true);
    expect(existsSync(join(goal.path, 'b.txt'))).toBe(true);

    // Landing the same branch twice is a no-op, not a second merge commit.
    const again = await landBranch(goal, first.branch, 'land it again');
    expect(again.ok && again.value.kind).toBe('landed');

    const mine = await taskBranch(repo, 'task-b', 'a.txt', 'mine\n');
    const theirs = await taskBranch(repo, 'task-c', 'a.txt', 'theirs\n');
    expect((await landBranch(goal, mine.branch, 'land b')).ok).toBe(true);
    const clash = await landBranch(goal, theirs.branch, 'land c');
    expect(clash.ok && clash.value.kind).toBe('conflict');
    expect(clash.ok && clash.value.kind === 'conflict' && clash.value.files).toEqual(['a.txt']);
    // The goal checkout must be usable straight after a failed merge: nothing staged, no merge in progress.
    expect(status(goal.path)).toBe('');
    expect(merging(goal.path)).toBe(false);
    expect(await isLanded(goal, theirs.branch)).toBe(false);

    const report = await goalReport(goal, 'two tasks landed');
    expect(report.summary).toBe('two tasks landed');
    expect(report.changes.map((c) => c.path).sort()).toEqual(['a.txt', 'b.txt']);

    for (const w of [goal, first, mine, theirs]) await removeWorktree(w);
  });

  /** Two tasks that each add `first.txt` and `names` with their own words, one landed: the other's landing and branch. */
  const clashOver = async (goal: string, names: readonly string[]): Promise<{ readonly clash: Awaited<ReturnType<typeof landBranch>>; readonly theirs: string }> => {
    const { repo, opened } = await openedOn(goal);
    if (!opened.ok) throw opened.error;
    const branchOf = async (id: string): Promise<string> => {
      const w = await taskBranch(repo, id, 'first.txt', `${id}\n`);
      for (const name of names) writeFileSync(join(w.path, name), `${id}\n`);
      commitAll(w.path, 'the rest');
      return w.branch;
    };
    const [mine, theirs] = [await branchOf('task-m'), await branchOf('task-t')];
    expect((await landBranch(opened.value, mine, 'land mine')).ok).toBe(true);
    return { clash: await landBranch(opened.value, theirs, 'land theirs'), theirs };
  };

  it('names every path of a conflict, however many there are', async () => {
    const names = Array.from({ length: 15 }, (_, i) => `f${String(i + 10)}.txt`);
    const { clash } = await clashOver('many files', names);
    expect(clash.ok && clash.value.kind === 'conflict' && [...clash.value.files].sort()).toEqual([...names, 'first.txt'].sort());
  });

  // Conflicting paths are read whole (`diff -z`): each is named as it is, and the fix's brief keeps them on one line.
  it('names conflicting paths git would quote as they are, and keeps them on the brief’s one line', async () => {
    const names = ['A -> b.md', 'Café.md', 'My Notes.md', 'line\nbreak.md'];
    const { clash, theirs } = await clashOver('names', names);
    const files = clash.ok && clash.value.kind === 'conflict' ? [...clash.value.files].sort() : [];
    expect(files).toEqual([...names, 'first.txt'].sort());
    const brief = fixBrief({ goalId: 'g1', taskId: '2', branch: theirs, files, intent: 'the names' });
    expect(brief.split('\n').filter((line) => line.startsWith('Conflicting paths:'))).toEqual(['Conflicting paths: A -> b.md, Café.md, My Notes.md, first.txt, "line\\nbreak.md".']);
  });

  it('lands past files the checks left behind, and stops at an edit to a tracked file', async () => {
    const { repo, opened } = await openedOn('leftovers');
    if (!opened.ok) throw opened.error;
    const goal = opened.value;
    await mkdir(join(goal.path, '.build'), { recursive: true });
    await writeFile(join(goal.path, '.build', 'out.o'), 'left by swift build\n');
    const first = await taskBranch(repo, 'task-left', 'b.txt', 'from the first task\n');
    const landed = await landBranch(goal, first.branch, 'land past the leftovers');
    expect([landed.ok && landed.value.kind, existsSync(join(goal.path, '.build', 'out.o'))]).toEqual(['landed', true]);
    await writeFile(join(goal.path, 'a.txt'), 'someone’s edit\n');
    const second = await taskBranch(repo, 'task-held', 'c.txt', 'from the second task\n');
    const held = await landBranch(goal, second.branch, 'land over a tracked edit');
    expect(held.ok ? held.value.kind : held.error).toBe(`the goal checkout has uncommitted changes (${goal.path}); nothing was merged`);
    for (const w of [goal, first, second]) await removeWorktree(w);
  });

  // Briefy ends a merge in its goal's checkout only where its own record shows it began it: a merge begun or resolved
  // there by hand matches a task's branch too, and aborting it would throw the resolution away.
  it('aborts a landing a cut left standing only where its record names it, and says a merge of anyone else’s with git’s ways out', async () => {
    const { repo, opened } = await openedOn('left standing');
    if (!opened.ok) throw opened.error;
    const goal = opened.value;
    const mine = await taskBranch(repo, 'task-sm', 'a.txt', 'mine\n'), theirs = await taskBranch(repo, 'task-st', 'a.txt', 'theirs\n'), other = await taskBranch(repo, 'task-so', 'c.txt', 'other\n');
    expect((await landBranch(goal, mine.branch, 'land mine')).ok).toBe(true);
    expect(attempt(() => git(goal.path, ['merge', '--no-ff', '-m', 'by hand', theirs.branch])).ok).toBe(false);
    const held = await landBranch(goal, other.branch, 'land other');
    expect(held.ok ? held.value.kind : held.error).toBe(`the goal checkout has uncommitted changes (${goal.path}), and a merge is in progress in ${goal.path}: \`git merge --continue\` keeps what was resolved and goes on, and \`git merge --abort\` throws that away and puts back what stood before it began; nothing was merged`);
    expect(merging(goal.path)).toBe(true);
    // The same merge as a cut landing leaves it, Briefy's record beside it: the next landing aborts it, then lands.
    git(goal.path, ['update-ref', `refs/briefy/merging/${goal.branch}`, git(goal.path, ['rev-parse', theirs.branch]).trim()]);
    const landed = await landBranch(goal, other.branch, 'land other');
    expect([landed.ok && landed.value.kind, merging(goal.path), git(goal.path, ['for-each-ref', 'refs/briefy/merging/']).trim()]).toEqual(['landed', false, '']);
    for (const w of [goal, mine, theirs, other]) await removeWorktree(w);
  });

  // A merge begun by hand whose result is the branch as it stands leaves nothing to commit, so the checkout reads clean.
  it('keeps a merge of anyone else’s that stands clean and uncommitted, and says it with git’s ways out', async () => {
    const { repo, opened } = await openedOn('clean merge');
    if (!opened.ok) throw opened.error;
    const goal = opened.value, other = await taskBranch(repo, 'task-cm', 'c.txt', 'other\n');
    git(goal.path, ['checkout', '-q', '-b', 'by-hand']);
    git(goal.path, ['commit', '-q', '--allow-empty', '-m', 'nothing']);
    git(goal.path, ['checkout', '-q', goal.branch]);
    git(goal.path, ['merge', '-q', '--no-ff', '--no-commit', 'by-hand']);
    const held = await landBranch(goal, other.branch, 'land other');
    const said = held.ok ? '' : held.error;
    expect([said.includes(`a merge is in progress in ${goal.path}`), said.endsWith(', so it was not aborted'), git(goal.path, ['rev-parse', 'MERGE_HEAD']).trim()]).toEqual([true, true, git(goal.path, ['rev-parse', 'by-hand']).trim()]);
    for (const w of [goal, other]) await removeWorktree(w);
  });

  it('says git’s whole refusal where a lock holds the goal’s index, its path in it, and takes no lock away', async () => {
    const { repo, opened } = await openedOn('held index');
    if (!opened.ok) throw opened.error;
    const goal = opened.value, first = await taskBranch(repo, 'task-lk', 'b.txt', 'first\n');
    const lock = git(goal.path, ['rev-parse', '--git-path', 'index.lock']).trim();
    writeFileSync(lock, '');
    const held = await landBranch(goal, first.branch, 'land under a lock');
    expect([held.ok ? held.value.kind : held.error.includes(`Unable to create '${lock}': File exists.`), existsSync(lock)]).toEqual([true, true]);
    for (const w of [goal, first]) await removeWorktree(w);
  });

  it('moves the goal branch when landing from a detached checkout and keeps it attached through PR fixes', async () => {
    const repo = await tempRepo();
    const opened = await openGoal(repo, `detached ${tag('g')}`, NO_RULES);
    if (!opened.ok) throw opened.error;
    const goal = opened.value;
    const ref = `refs/heads/${goal.branch}`;
    const first = await taskBranch(repo, 'detached-first', 'first.txt', 'first task\n');
    const before = git(repo, ['rev-parse', ref]).trim();
    git(goal.path, ['checkout', '-q', '--detach']);
    expect(await landBranch(goal, first.branch, 'land the first task')).toEqual({ ok: true, value: { kind: 'landed' } });
    const landed = git(repo, ['rev-parse', ref]).trim();
    expect(landed).not.toBe(before);
    expect(git(goal.path, ['symbolic-ref', 'HEAD']).trim()).toBe(ref);
    expect(git(repo, ['merge-base', first.branch, ref]).trim()).toBe(git(repo, ['rev-parse', first.branch]).trim());

    // A PR conflict/merge-main fix must move the goal checkout without detaching it.
    const fix = await taskBranch(repo, 'goal-pr-fix', 'fix.txt', 'PR fix\n');
    git(fix.path, ['merge', '-q', '--no-edit', ref]);
    const fixed = git(fix.path, ['rev-parse', 'HEAD']).trim();
    expect(await carryTo(repo, { worktree: goal.path, branch: goal.branch, said: () => undefined }, fixed)).toEqual({ ok: true, value: fixed });
    expect(git(goal.path, ['symbolic-ref', 'HEAD']).trim()).toBe(ref);
    expect(git(repo, ['rev-parse', ref]).trim()).toBe(fixed);

    // Recover earlier detached landings too, including when HEAD already holds the task.
    const second = await taskBranch(repo, 'detached-second', 'second.txt', 'second task\n');
    git(goal.path, ['checkout', '-q', '--detach']);
    git(goal.path, ['merge', '-q', '--no-ff', '-m', 'a previous detached landing', second.branch]);
    const ahead = git(goal.path, ['rev-parse', 'HEAD']).trim();
    expect(await isLanded(goal, second.branch)).toBe(false);
    expect(await landBranch(goal, second.branch, 'recover the second task')).toEqual({ ok: true, value: { kind: 'landed' } });
    expect(git(repo, ['rev-parse', ref]).trim()).toBe(ahead);
    expect(git(goal.path, ['symbolic-ref', 'HEAD']).trim()).toBe(ref);
    expect(await isLanded(goal, second.branch)).toBe(true);

    // Behind and divergent detached histories must leave both the ref and checkout untouched.
    for (const diverged of [false, true]) {
      git(goal.path, ['checkout', '-q', '--detach', before]);
      if (diverged) git(goal.path, ['commit', '-q', '--allow-empty', '-m', 'incompatible detached work']);
      const head = git(goal.path, ['rev-parse', 'HEAD']).trim();
      const refused = await landBranch(goal, first.branch, 'refuse incompatible history');
      expect(refused.ok ? 'landed' : refused.error).toContain('not a fast-forward');
      expect(git(goal.path, ['rev-parse', 'HEAD']).trim()).toBe(head);
      expect(git(repo, ['rev-parse', ref]).trim()).toBe(ahead);
    }
    git(goal.path, ['checkout', '-q', '-b', 'another-branch', ahead]);
    const wrong = await landBranch(goal, first.branch, 'refuse the wrong branch');
    expect(wrong.ok ? 'landed' : wrong.error).toContain(`expected ${ref}`);
    expect(git(goal.path, ['symbolic-ref', 'HEAD']).trim()).toBe('refs/heads/another-branch');
    expect(git(repo, ['rev-parse', ref]).trim()).toBe(ahead);
  });

  it('turns a conflict into a brief a worker can act on', () => {
    const brief = fixBrief({ goalId: 'g1', taskId: '7', branch: 'briefy/task-7', files: ['src/a.ts', 'src/b.ts'], intent: 'add the cache' });
    expect(brief.startsWith('Resolve the merge into the goal branch')).toBe(true);
    expect(brief).toContain('git merge briefy/task-7');
    expect(brief).toContain('src/a.ts, src/b.ts');
    expect(brief).toContain('What task #7 was for: add the cache');
    // git's own merge subject names the branch it brings in, which a repo's hook refuses (R20, `.githooks/commit-msg`).
    expect(brief).toContain("never git's own `Merge branch '…'` subject");
    expect(brief).toContain('Done when:');
  });

  // The goal's checkout is Briefy's own, and what it holds is the workers' code: where the hooks are tracked (Husky's
  // `core.hooksPath=.husky`), landing a task must not run that task's pre-merge-commit as the user, unjailed.
  it('lands a task with none of the tree’s hooks run', async () => {
    const repo = await tempRepo();
    const ran = join(tmpdir(), tag('goal-hook-ran'));
    await mkdir(join(repo, '.husky'));
    await writeFile(join(repo, '.husky', 'pre-merge-commit'), '#!/bin/sh\nexit 0\n');
    commitAll(repo, 'the developer’s hooks');
    execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', '.husky']);
    const opened = await openGoal(repo, `hooks ${tag('g')}`, NO_RULES);
    if (!opened.ok) throw opened.error;
    const task = await taskBranch(repo, 'task-hook', join('.husky', 'pre-merge-commit'), `#!/bin/sh\ntouch '${ran}'\n`);
    await chmod(join(task.path, '.husky', 'pre-merge-commit'), 0o755);
    commitAll(task.path, 'the worker’s hook, executable');
    const landed = await landBranch(opened.value, task.branch, 'land the hook task');
    expect([landed.ok && landed.value.kind, existsSync(ran)]).toEqual(['landed', false]);
  });
});

// §1.51: a goal's checkout is where its tasks' own checks run — jailed, but able to write it, `.git` included — and
// Briefy merges there unjailed, through whatever that `.git` names.
describe('landing on a goal checkout whose .git was pointed elsewhere', () => {
  it('runs nothing that .git names, and lands nothing through it', async () => {
    const repo = await tempRepo();
    const opened = await openGoal(repo, `bent ${tag('g')}`, NO_RULES);
    if (!opened.ok) throw opened.error;
    const task = await taskBranch(repo, 'task-bent', 'c.txt', 'from a task\n');
    const { bend, fired } = await decoyGit();
    bend(opened.value.path);
    expect((await landBranch(opened.value, task.branch, 'land it')).ok).toBe(false);
    expect(fired()).toBe(false);
  });
});

/** A goal opened on a repo that keeps its own AGENTS.md — Briefy's block read in its checkout first — and two tasks cut
 *  off the repo's HEAD, each with one edit to that file, landed in turn. */
const landedNotes = async (edits: readonly (readonly [string, string])[]): Promise<{ readonly goal: Worktree; readonly block: string; readonly landed: readonly unknown[] }> => {
  const repo = await fixtureRepo({ 'AGENTS.md': NOTES }, 'the repo’s own notes');
  const opened = await openGoal(repo, `notes ${tag('g')}`, NO_RULES);
  if (!opened.ok) throw opened.error;
  const block = await keptNotes(opened.value.path);
  const tasks: Worktree[] = [];
  for (const [n, [from, to]] of edits.entries()) {
    const w = await createWorktree(repo, tag(`task-notes-${String(n)}`), NO_RULES);
    if (!w.ok) throw w.error;
    await editNotes(w.value.path, from, to);
    tasks.push(w.value);
  }
  const landed: unknown[] = [];
  for (const t of tasks) landed.push(await landBranch(opened.value, t.branch, `land ${t.branch}`));
  return { goal: opened.value, block, landed };
};

// Row 53: the goal's checkout keeps Briefy's block in the repo's own AGENTS.md, which git is told to leave alone, and
// landing a task that changed that file was refused — "Your local changes to the following files would be overwritten
// by merge: AGENTS.md" (git 2.50 and 2.55, 2026-10-03).
describe('landing where the repo keeps its own AGENTS.md', () => {
  it('lands two tasks that each changed it: the goal branch has both edits and none of Briefy’s block, and the checkout keeps the block', async () => {
    const { goal, block, landed } = await landedNotes([['line one', 'line one, as the first task asked'], ['line three', 'line three, as the second task asked']]);
    expect(block).toMatch(/^<!-- briefy:managed start -->/u);
    expect(landed).toEqual([{ ok: true, value: { kind: 'landed' } }, { ok: true, value: { kind: 'landed' } }]);
    expect(git(goal.path, ['show', 'HEAD:AGENTS.md'])).toBe('line one, as the first task asked\nline two\nline three, as the second task asked\n');
    expect(await keptNotes(goal.path)).toBe(block);
  });

  // Its fix task's own `git merge` was refused the same way — git is told to leave the file alone in the fix's checkout
  // too — so the brief says the one step that takes the file back first, and the merge then runs (row 53).
  onHost('tells the fix for a conflict in a rules file how to take that file back, and then its merge runs', async () => {
    const steps = /`(git update-index --no-skip-worktree AGENTS\.md && git checkout HEAD -- AGENTS\.md)`/u.exec(fixBrief({ goalId: 'g1', taskId: '7', branch: 'feat/other', files: ['AGENTS.md', 'src/a.ts'], intent: 'reword the notes' }))?.[1] ?? '';
    expect(steps).not.toBe('');
    expect(fixBrief({ goalId: 'g1', taskId: '7', branch: 'feat/other', files: ['src/a.ts'], intent: 'add the cache' })).not.toContain('--no-skip-worktree');
    const { repo, w } = await notedCheckout();
    git(repo, ['checkout', '-q', '-b', 'feat/other']);
    await editNotes(repo, 'line two', 'line two, theirs');
    git(repo, ['checkout', '-q', 'main']);
    await editNotes(w.path, 'line two', 'line two, ours');
    const merge = (): string => {
      const ran = attempt(() => execFileSync('git', ['-C', w.path, 'merge', 'feat/other'], { stdio: 'pipe' }));
      return ran.ok ? 'merged' : ran.error.message;
    };
    expect(merge()).toContain('overwritten');
    execFileSync('sh', ['-c', steps], { cwd: w.path });
    expect(merge()).not.toContain('overwritten');
    expect(merging(w.path)).toBe(true);
  });

  it('stops on a conflict in AGENTS.md itself: nothing merged, no merge in progress, and the block back', async () => {
    const { goal, block, landed } = await landedNotes([['line two', 'line two, as the first task asked'], ['line two', 'line two, as the second task asked']]);
    expect(landed).toEqual([{ ok: true, value: { kind: 'landed' } }, { ok: true, value: { kind: 'conflict', files: ['AGENTS.md'] } }]);
    expect(merging(goal.path)).toBe(false);
    expect(git(goal.path, ['show', 'HEAD:AGENTS.md'])).toBe('line one\nline two, as the first task asked\nline three\n');
    expect(await keptNotes(goal.path)).toBe(block);
  });
});
