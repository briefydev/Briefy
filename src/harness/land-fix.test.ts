// Task row 102, two filmed demos: Codex's work was "taken into your branch" and never landed, and `/merge g3` stopped on a
// conflict the chat then settled by hand. A merge into your branch that conflicts names every path and gets its fix; the
// fix landing — a squash, as a task lands — lands what it carried; and work already in your landing branch is merged,
// never offered again — and nothing else is: not a merge taken back, not a branch you cut to try it, not running work.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { createBus } from '../core/events.js';
import type { StopBy } from '../core/undo.js';
import { tempDir } from '../workers/fixture.js';
import { conflictsAhead, createLandFix, type LandFixDeps } from './land-fix.js';
import { conflictsIn, mergePreview } from '../workers/merge-preview.js';
import { reclaimSpent } from './reclaim.js';
import { mergeTask, reportOf, revertMerge, withBranch } from './results.js';
import { board, branchOf, filedTask, git, readyTask, type Ready } from './task-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { daemonGit } from '../workers/daemon-git.js';
import { sweptOnto, whileMerging, workOf } from './landed.js';
import { BY_CONTENT } from '../workers/branch-history.js';
import { freshStore, keepingIn, recording } from './fixture.js';
import { redAgain } from '../core/words.js';
import type { CarriedReview } from './merge-wait.js';

/** Your branch moves on with a commit of its own. */
const yoursMoved = (r: Ready): void => {
  writeFileSync(join(r.repo, 'b.txt'), 'more of yours\n');
  git(r.repo, ['add', 'b.txt']);
  git(r.repo, ['commit', '-q', '-m', 'your branch moved']);
};
/** A row no review holds. */
const noReviews = (): Promise<readonly CarriedReview[]> => Promise.resolve([]);
import { fakeDone } from './completion-fixture.js';
import { approvedGoalDone, existingGoalDone } from './accepted-goal-fixture.js';

// Every git the daemon runs is a call on this spy, that still runs it: what the sweep spends is counted, never timed.
vi.mock('../workers/daemon-git.js', { spy: true });
const gitRan = (): readonly (readonly string[])[] => vi.mocked(daemonGit).mock.calls.map((c) => c[1]);
afterEach(() => { vi.mocked(daemonGit).mockRestore(); });

/** A finished task that changed `a.txt` and wrote `WORK.md`, after your branch changed `a.txt` and wrote `WORK.md` too. */
const clashing = async (): Promise<Ready> => {
  const r = await readyTask({ before: (repo) => {
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-m', 'a']);
  } });
  writeFileSync(join(r.path, 'a.txt'), 'the task\n');
  git(r.path, ['commit', '-q', '-am', 'the task changes a']);
  writeFileSync(join(r.repo, 'a.txt'), 'yours\n');
  writeFileSync(join(r.repo, 'WORK.md'), 'yours too\n');
  git(r.repo, ['add', '-A']);
  git(r.repo, ['commit', '-q', '-m', 'your branch landed first']);
  return r;
};

/** The fixer on a bus of its own, and every task it started with the ref it started from. */
const fixing = (r: Ready, bus = createBus(), kill: LandFixDeps['tasks']['kill'] = () => err('nothing to stop')): { readonly bus: ReturnType<typeof createBus>; readonly started: { readonly id: string; readonly from: string | undefined }[]; readonly stop: () => void } => {
  const started: { readonly id: string; readonly from: string | undefined }[] = [];
  const { stop } = createLandFix({ store: r.store, bus, repo: r.repo, tasks: { start: (id, _line, _mode, o) => started.push({ id, from: o?.from }), join: () => ok(''), kill } });
  return { bus, started, stop };
};

const tipOf = (r: Ready, ref: string): string => git(r.repo, ['rev-parse', ref]).trim();
const refusal = async (r: Ready, bus: ReturnType<typeof createBus>): Promise<string> => {
  const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
  return merged.ok ? `merged: ${merged.value}` : merged.error;
};

/** The task's row comes to say `state`. */
const comesTo = (r: Ready, state: string): Promise<void> =>
  vi.waitFor(() => {
    expect(board(r.store, r.id)?.state).toBe(state);
  });

/** A finished task with the fixer listening, its branch merged by hand into your branch where `merged` names how. */
const handled = async (merged?: string): Promise<{ readonly r: Ready; readonly bus: ReturnType<typeof createBus> }> => {
  const r = await readyTask();
  const { bus } = fixing(r);
  if (merged !== undefined) git(r.repo, ['merge', '-q', '--no-ff', '-m', merged, branchOf(r)]);
  return { r, bus };
};

/** `file` written with `text` in `dir`, and committed there as `message`. */
const committed = (dir: string, [file, text]: readonly [string, string], message: string): void => {
  writeFileSync(join(dir, file), text);
  git(dir, ['add', file]);
  git(dir, ['commit', '-q', '-m', message]);
};
const YOURS = ['yours.txt', 'yours\n'] as const, OLD = ['OLD.md', 'old\n'] as const;

/** The sweep run over `r`, which leaves its row as it was and says no merge; the bus it ran on, recorded. */
const sweptAlone = async (r: Ready, state = 'done'): Promise<ReturnType<typeof recording>> => {
  const heard = recording(r.store);
  expect((await sweptOnto({ store: r.store, bus: heard.bus, repo: r.repo }, '')).ok).toBe(true);
  expect([board(r.store, r.id)?.state, heard.seen.filter((e) => e.type === 'task.merged')]).toEqual([state, []]);
  return heard;
};

/** A finished task cherry-picked by hand onto your branch after it moved: the work is there under commits of main's own. */
const pickedOntoMain = async (): Promise<Ready> => {
  const r = await readyTask();
  committed(r.repo, YOURS, 'your branch moved');
  git(r.repo, ['cherry-pick', branchOf(r)]);
  return r;
};

/** A finished task of two commits with a file of the base deleted, its net change squashed by hand onto your branch after
 *  that moved; `first` is what the task's checkout does before the squash, `then` what your branch does after. */
const squashedOntoMain = async (then: (repo: string) => void = () => undefined, first: (dir: string) => void = () => undefined): Promise<Ready> => {
  const r = await readyTask({ before: (repo) => { committed(repo, OLD, 'old'); } });
  git(r.path, ['rm', '-q', 'OLD.md']);
  committed(r.path, ['with space.md', 'more\n'], 'more, and old gone');
  committed(r.repo, YOURS, 'your branch moved');
  first(r.path);
  git(r.repo, ['merge', '-q', '--squash', branchOf(r)]);
  git(r.repo, ['commit', '-q', '-m', 'squashed by hand']);
  then(r.repo);
  return r;
};

/** Merged by the sweep, its merged line's note saying the work is there by content. */
const mergedByContent = async (r: Ready): Promise<void> => {
  const { bus, seen } = recording(r.store);
  await sweptMerged(r, bus);
  expect(seen.flatMap((e) => (e.type === 'task.merged' ? [e.note] : []))).toEqual([BY_CONTENT]);
};

/** What a turn ending tells the sweep. */
const turnDone = { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0 } as const;

/** Start on legal states, with empty work still at its base; merged goals are never reopened for a fixture. */
const finishedWork = (store: ReturnType<typeof freshStore>, { kind, name, state, tip, base }: { readonly kind: 'task' | 'goal'; readonly name: string; readonly state: string; readonly tip: string; readonly base: string }): { readonly branch: string; readonly tip: string } => {
  const filed = kind === 'task' ? store.addTask(name, 'implement') : store.addGoal(name);
  if (!filed.ok) throw filed.error;
  const branch = `${kind}/${name}`;
  const empty = name.endsWith('-empty');
  const patch = { state, branch, base: empty ? 'work-tip' : base };
  if (kind === 'task') expect((state === 'done' ? fakeDone(store, filed.value, patch) : store.updateTask(filed.value, patch)).ok).toBe(true);
  else {
    expect(store.updateGoal(filed.value, { ...patch, state: 'running' }).ok).toBe(true);
    if (state === 'done') approvedGoalDone({ store, bus: createBus() }, filed.value, '');
    else expect(store.updateGoal(filed.value, patch).ok).toBe(true);
  }
  return { branch, tip: empty ? 'work-tip' : tip };
};

/** The sweep marks this task merged. */
const sweptMerged = async (r: Ready, bus: ReturnType<typeof createBus>): Promise<void> => {
  const landed = await sweptOnto({ store: r.store, bus, repo: r.repo }, '');
  expect([landed.ok, board(r.store, r.id)?.state]).toEqual([true, 'merged']);
};

/** The conflict met, and its fix done as a worker does it: cut from the task's tip, your branch brought in, both kept. */
const fixDone = async (r: Ready, bus: ReturnType<typeof createBus>): Promise<void> => {
  await refusal(r, bus);
  const wt = join(await tempDir(), 'fix');
  git(r.repo, ['worktree', 'add', '-q', '-b', 'fix/bring-main-in', wt, tipOf(r, branchOf(r))]);
  git(wt, ['merge', '-q', '-X', 'ours', '-m', 'bring main in, both kept', 'main']);
  expect(fakeDone(r.store, '2', { branch: 'fix/bring-main-in', worktree: wt, summary: 'kept both', repo: r.repo }).ok).toBe(true);
};

/** The conflict settled by hand on the work's own branch, so the work itself merges. */
const settledByHand = (r: Ready): void => { git(r.path, ['merge', '-q', '-X', 'ours', '-m', 'settled by hand', 'main']); };

/** A turn ends, and everything it queued behind the repo's lock is over. */
const afterTurn = async (r: Ready, bus: ReturnType<typeof createBus>): Promise<void> => {
  bus.emit(turnDone);
  await oneAtATime(r.repo, () => Promise.resolve());
};

/** The conflict met and its fix done, on a bus whose events are kept. */
const withFix = async (): Promise<{ readonly r: Ready } & ReturnType<typeof recording> & Pick<ReturnType<typeof fixing>, 'started' | 'stop'>> => {
  const r = await clashing();
  const { bus, seen } = recording(r.store);
  const { started, stop } = fixing(r, bus);
  await fixDone(r, bus);
  return { r, bus, seen, started, stop };
};

/** Where the fix stands once a turn has ended. */
const fixAfterTurn = async (r: Ready, bus: ReturnType<typeof createBus>): Promise<string | undefined> => {
  await afterTurn(r, bus);
  return board(r.store, '2')?.state;
};

/** `branch` merged into yours outside Briefy, and two turns ended after it. */
const mergedOutside = async (r: Ready, bus: ReturnType<typeof createBus>, branch: string): Promise<void> => {
  git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged outside Briefy', branch]);
  await afterTurn(r, bus);
  await afterTurn(r, bus);
};

/** Your branch moves on over the same line. */
const yoursMovesOn = (r: Ready): void => {
  writeFileSync(join(r.repo, 'a.txt'), 'yours, once more\n');
  git(r.repo, ['commit', '-q', '-am', 'your branch moved']);
};

const LANDED_WITHOUT = 'stopped by Briefy: its work landed without it: task #1 is merged, so nothing is left to bring in';

describe('a conflict’s fix whose work landed without it', () => {
  it('ends where it finished, its branch and report kept, and a later conflict of the same work gets a new fix', async () => {
    const { r, bus, seen, started } = await withFix();
    r.store.updateTask('2', { report: 'what the fix did' });
    settledByHand(r);
    expect(await refusal(r, bus)).toMatch(/^merged: /u);
    await afterTurn(r, bus);
    const why = `${LANDED_WITHOUT}; its branch fix/bring-main-in is kept`;
    expect(board(r.store, '2')).toMatchObject({ state: 'failed', summary: why, stopReason: why });
    expect(seen.filter((e) => e.type === 'task.failed')).toMatchObject([{ taskId: '2', message: why }]);
    expect([tipOf(r, 'fix/bring-main-in') !== '', reportOf(r.store, '2')]).toEqual([true, ok('what the fix did')]);
    // Its merge is no longer offered, and asking for it lands nothing.
    expect(await mergeTask({ store: r.store, bus }, r.repo, '2')).toEqual(err('task #2 is failed; only finished work merges (its report was verified)'));
    // The checkouts swept, as after every merge: the branch is still what the fix is read through.
    await reclaimSpent(r.store, r.repo);
    expect(await withBranch(r.store, '2', (row) => Promise.resolve(ok(row.branch)))).toEqual(ok('fix/bring-main-in'));
    expect(tipOf(r, 'fix/bring-main-in')).not.toBe('');
    expect(await revertMerge({ store: r.store, bus }, r.repo, r.id)).toMatchObject({ ok: true });
    yoursMovesOn(r);
    expect(await refusal(r, bus)).toContain('task #3 brings main into it');
    expect(started.map((s) => s.id)).toEqual(['2', '3']);
  });

  it('is stopped once through the stop path where it is still at work, and names no fix for a new conflict while it stops', async () => {
    const r = await clashing();
    const bus = createBus();
    const stops: (readonly [string, StopBy, string])[] = [];
    fixing(r, bus, (id, by, door = '') => { stops.push([id, by, door]); r.store.updateTask(id, { stopReason: door, stopBy: by, stopRevision: 1 }); return ok('asked to stop'); });
    await refusal(r, bus);
    r.store.updateTask('2', { state: 'running' });
    settledByHand(r);
    await mergedOutside(r, bus, branchOf(r));
    expect([board(r.store, r.id)?.state, stops]).toEqual(['merged', [['2', 'briefy', LANDED_WITHOUT]]]);
    expect(fakeDone(r.store, r.id, {}).ok).toBe(true);
    yoursMovesOn(r);
    writeFileSync(join(r.path, 'a.txt'), 'the task, once more\n');
    git(r.path, ['commit', '-q', '-am', 'the task goes on']);
    expect(await refusal(r, bus)).toContain('task #3 brings main into it');
  });

  it('ends at the next start where the merge was said while nothing listened, and one you resumed after that goes on', async () => {
    const { r, stop } = await withFix();
    stop();
    settledByHand(r);
    expect(await refusal(r, createBus())).toMatch(/^merged: /u);
    expect(board(r.store, '2')?.state).toBe('done');
    const { bus } = fixing(r);
    await oneAtATime(r.repo, () => Promise.resolve());
    expect(board(r.store, '2')?.state).toBe('failed');
    const row = board(r.store, '2');
    r.store.updateTask('2', { state: 'queued', stopReason: '', stopRevision: (row?.stopRevision ?? 0) + 1 });
    expect(fakeDone(r.store, '2', {}).ok).toBe(true);
    expect(await fixAfterTurn(r, bus)).toBe('done');
  });

  it('is left alone while it is merging, in the merge queue, or on an open or a stopped pull request itself, and ends once it is none of them', async () => {
    const { r, bus } = await withFix();
    const stays = async (how: string): Promise<void> => { expect(await fixAfterTurn(r, bus), how).toBe('done'); };
    const pr = (patch: Parameters<Ready['store']['keepPr']>[1]): void => { expect(r.store.keepPr('2', patch).ok).toBe(true); };
    settledByHand(r);
    await whileMerging('2', async () => {
      expect(await refusal(r, bus)).toMatch(/^merged: /u);
      await stays('merging');
      r.store.updateTask('2', { landed: 'queued-commit' });
    });
    await stays('in the merge queue');
    pr({ repo: r.repo, number: 7, url: 'https://example.test/7', base: 'main', branch: 'fix/bring-main-in', pushed: 'head', state: 'open' });
    r.store.updateTask('2', { landed: '' });
    await stays('on an open pull request');
    pr({ state: 'stopped' });
    await stays('on a stopped pull request');
    pr({ state: 'closed' });
    expect(await fixAfterTurn(r, bus)).toBe('failed');
  });

  it('is merged, never ended, where you merged the fix by hand: its work is found in your branch with it', async () => {
    const { r, bus, seen } = await withFix();
    await mergedOutside(r, bus, 'fix/bring-main-in');
    expect([board(r.store, r.id)?.state, board(r.store, '2')?.state, seen.filter((e) => e.type === 'task.failed')]).toEqual(['merged', 'merged', []]);
  });

  it('is left as it is where its work was dropped: its branch carries that work', async () => {
    const { r, bus } = await withFix();
    r.store.updateTask(r.id, { state: 'failed', dismissedAt: 1 });
    expect(await fixAfterTurn(r, bus)).toBe('done');
  });
});

describe('a merge into your branch that conflicts', () => {
  it('names every path that conflicts, from git, touching no checkout', async () => {
    const r = await clashing();
    const head = git(r.repo, ['rev-parse', 'HEAD']);
    expect([...(await conflictsIn(r.repo, 'main', branchOf(r)))].sort()).toEqual(['WORK.md', 'a.txt']);
    expect([git(r.repo, ['rev-parse', 'HEAD']), git(r.repo, ['status', '--porcelain'])]).toEqual([head, '']);
  });

  // The merge card says it before anyone merges, in the refusal's words, and names what `/merge` would then do.
  it('is said on the card before the merge, and git is read again only once a tip moves', async () => {
    const r = await clashing();
    const preview = mergePreview(), merges = (): number => gitRan().filter((a) => a.includes('merge-tree')).length;
    expect(await conflictsAhead(r.store, r.repo, r.id, { preview, reviews: noReviews })).toBe(`it conflicts with main in WORK.md, a.txt · /merge ${r.id} files a task that brings main into it and keeps both sides`);
    await conflictsAhead(r.store, r.repo, r.id, { preview, reviews: noReviews });
    expect(merges()).toBe(1);
    yoursMoved(r);
    await conflictsAhead(r.store, r.repo, r.id, { preview, reviews: noReviews });
    expect(merges()).toBe(2);
  });

  it('is not said for a goal’s task, which lands with its goal, nor through the merge queue, whose tip is origin’s', async () => {
    const goal = await clashing();
    goal.store.updateTask(goal.id, { goalId: 'g1' });
    const queued = await clashing();
    git(queued.repo, ['config', 'briefy.queue', 'on']);
    expect([await conflictsAhead(goal.store, goal.repo, goal.id, { preview: mergePreview(), reviews: noReviews }), await conflictsAhead(queued.store, queued.repo, queued.id, { preview: mergePreview(), reviews: noReviews })]).toEqual(['', '']);
  });

  // Where the last try was red on these same two commits, that is the gate's own answer, said with its checks, and no
  // conflict is tried under it. Once a tip moves, it says nothing of commits it never ran on.
  it('says the last red try while both tips stand, and nothing of it once one moves', async () => {
    const r = await clashing(), reads = { preview: mergePreview(), reviews: noReviews };
    const tips = { tip: git(r.repo, ['rev-parse', 'main']).trim(), from: git(r.repo, ['rev-parse', branchOf(r)]).trim() };
    keepingIn(r.store).forRepo(r.repo).emit({ type: 'merge.red', taskId: r.id, into: 'main', checks: ['test', 'lint'], ...tips });
    expect(await conflictsAhead(r.store, r.repo, r.id, reads)).toBe(redAgain(r.id, ['test', 'lint']));
    expect(gitRan().filter((a) => a.includes('merge-tree'))).toHaveLength(0);
    yoursMoved(r);
    expect(await conflictsAhead(r.store, r.repo, r.id, reads)).toContain('it conflicts with main in WORK.md, a.txt');
  });

  // A red kept without tips is of no commits that stand. The row's own watch excerpt is not the merge's gate: it may be
  // from a run before the last, or from tests still being written, so it says nothing of what `/merge` meets.
  it('reads a red kept without its tips as of no commits that stand, and never the row’s own watch excerpt', async () => {
    const [old, own] = [await clashing(), await clashing()];
    keepingIn(old.store).forRepo(old.repo).emit({ type: 'merge.red', taskId: old.id, into: 'main', checks: ['test'] });
    own.store.updateTask(own.id, { checks: 'test ✗', excerpt: 'FAIL adds' });
    const said = await Promise.all([old, own].map((r) => conflictsAhead(r.store, r.repo, r.id, { preview: mergePreview() })));
    expect(said.map((line) => line.startsWith('it conflicts with main'))).toEqual([true, true]);
  });

  // In `/merge`'s order: a hold, then the reviews it asks about, then the merged tree. The card draws its review itself,
  // so it asks none and says the conflict.
  it('names the review /merge would ask about before the conflict, a hold before both, and none on the card', async () => {
    const r = await clashing();
    const standing = [{ id: r.id, label: `task #${r.id}`, reads: `/review ${r.id} again buys another`, findings: [], unread: true }];
    const said = (): Promise<string> => conflictsAhead(r.store, r.repo, r.id, { preview: mergePreview(), reviews: () => Promise.resolve(standing) });
    expect(await said()).toContain(`/review ${r.id} again buys another, and \`/merge\` typed yourself offers to land it anyway`);
    expect(await conflictsAhead(r.store, r.repo, r.id, { preview: mergePreview() })).toContain('it conflicts with main in WORK.md, a.txt');
    r.store.updateTask(r.id, { state: 'running' });
    expect(await said()).toBe(`task #${r.id} is running; only finished work merges (its report was verified)`);
  });

  it('gets its fix — cut from the work’s tip, bringing yours in — and a fix spent on the same tip of yours leaves it yours', async () => {
    const r = await clashing();
    const { bus, started } = fixing(r);
    const said = await refusal(r, bus);
    expect(said).toMatch(/^task #1 did not merge — it conflicts with main in (WORK\.md, a\.txt|a\.txt, WORK\.md) · task #2 brings main into it and keeps both sides — \/merge 2 lands both once it is checked and reviewed$/u);
    const fix = board(r.store, '2');
    const tip = tipOf(r, branchOf(r));
    expect([fix?.brief.startsWith(`Bring your branch into this work (task #1): \`git merge main\` (at ${tipOf(r, 'main').slice(0, 12)})`), fix?.dependsOn, fix?.base, started]).toEqual([true, '["1"]', tip, [{ id: '2', from: tip }]]);
    // What it brings in is kept beside the row: the brief's own copy is for its worker, and no reader's.
    const origin = fix?.origin;
    expect({ ...origin, facts: { ...origin?.facts, files: [...origin?.facts?.files ?? []].sort() } }).toEqual({ kind: 'land', ref: '1', facts: { tip: tipOf(r, 'main'), files: ['WORK.md', 'a.txt'] } });
    r.store.updateTask('2', { brief: 'other words' });
    // Asked again while it is on its way, the same fix answers.
    expect([await refusal(r, bus), started.length]).toEqual([said, 1]);
    // Spent on this tip of yours, it is not filed again: the conflict is yours, and nothing names the fix.
    r.store.updateTask('2', { state: 'failed' });
    expect([(await refusal(r, bus)).split(' · ')[1], started.length]).toEqual([`it is yours: \`git merge ${branchOf(r)}\` in your checkout and keep both sides — /diff 1 reads it`, 1]);
    expect(board(r.store, r.id)?.state).toBe('done');
  });

  // …and a review of a fix, which quotes the fix's brief and so its marker, is no fix of its own: g162's two reviews of
  // its one fix counted, the limit read three, and its next conflict was "yours: git merge" (2026-10-28 02:06).
  it('gets a new fix where the last was spent and your branch has moved since — three at most, reviews of them aside', async () => {
    const r = await clashing();
    const { bus, started } = fixing(r);
    for (const turn of [1, 2, 3, 4]) {
      await refusal(r, bus);
      const fix = started.at(-1)?.id ?? '';
      r.store.updateTask(fix, { state: 'failed' });
      r.store.addTask(`Review the change task #${fix} made on this branch: ${board(r.store, fix)?.brief ?? ''}`, 'review');
      writeFileSync(join(r.repo, 'a.txt'), `yours, again ${String(turn)}\n`);
      git(r.repo, ['commit', '-q', '-am', `your branch moved ${String(turn)}`]);
    }
    expect(started.map((s) => s.id)).toEqual(['2', '4', '6']);
  });

  it('takes no row for a fix by its words: a line somebody typed with a spent fix’s whole brief leaves the fix to file', async () => {
    const r = await clashing();
    const { bus, started } = fixing(r);
    await refusal(r, bus);
    const brief = board(r.store, '2')?.brief ?? '';
    // The fix itself is taken off the board, and its words come back as a person's own line, spent on this tip.
    expect(r.store.deleteTask('2').ok).toBe(true);
    const typed = r.store.addTaskFrom({ kind: 'typed', ref: 't1' }, brief, 'implement');
    if (!typed.ok) throw typed.error;
    r.store.updateTask(typed.value, { state: 'failed', dependsOn: '["1"]' });
    expect([(await refusal(r, bus)).split(' · ')[1]?.startsWith('task #4 brings main into it'), started.map((s) => s.id), board(r.store, '4')?.origin?.kind]).toEqual([true, ['2', '4'], 'land']);
  });

  it('lands with its fix, which squashes as a task does: the work it was cut from is merged, if it has not moved since', async () => {
    const { r, bus, seen } = await withFix();
    const landed = await mergeTask({ store: r.store, bus }, r.repo, '2');
    expect(landed.ok, landed.ok ? '' : landed.error).toBe(true);
    expect(git(r.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(2);
    await comesTo(r, 'merged');
    await afterTurn(r, bus);
    expect([board(r.store, '2')?.state, seen.filter((e) => e.type === 'task.failed')]).toEqual(['merged', []]);
  });

  it('is yours where the repo lands work by rebase: a fix that merges your branch in cannot be rebased on it', async () => {
    const r = await clashing();
    writeFileSync(join(r.repo, '.briefy.json'), '{"checks":[],"merge":"rebase"}\n');
    git(r.repo, ['commit', '-q', '-am', 'this repo rebases']);
    const { bus, started } = fixing(r);
    expect([(await refusal(r, bus)).split(' · ')[1], started]).toEqual([`this repo lands work by rebase, so it is yours: \`git rebase main\` on ${branchOf(r)}, then /merge 1`, []]);
  });
});

describe('work already in your landing branch', () => {
  it.each(['command', 'sweep'] as const)('reports an outside merge save refusal and permits a retry through the %s', async (path) => {
    const r = await readyTask();
    const { bus, seen } = recording(r.store);
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged by hand', branchOf(r)]);
    const write = r.store.writeRowEvent.bind(r.store);
    const save = vi.spyOn(r.store, 'writeRowEvent').mockImplementation((row, event, publish) => row.patch.state === 'merged' ? err(new Error('disk full')) : write(row, event, publish));
    const sweep = (): ReturnType<typeof sweptOnto> => sweptOnto({ store: r.store, bus, repo: r.repo }, '');
    try {
      const failed = path === 'command' ? await mergeTask({ store: r.store, bus }, r.repo, r.id) : await sweep();
      expect(failed.ok).toBe(false);
      expect(failed.ok ? '' : String(failed.error)).toContain('landed in git, but its merged state could not be saved: disk full');
      expect(board(r.store, r.id)).toMatchObject({ state: 'done', worktree: r.path });
      expect(existsSync(r.path)).toBe(true);
      expect(seen.filter((e) => e.type === 'task.merged')).toEqual([]);
      save.mockRestore();
      expect((await sweep()).ok).toBe(true);
      expect(board(r.store, r.id)?.state).toBe('merged');
      expect(seen.filter((e) => e.type === 'task.merged')).toHaveLength(1);
    } finally { save.mockRestore(); r.store.close(); }
  });

  // #4116 and #4129 (11 November): finished, their branches gone, they were marked merged when newer tasks took their
  // names, cut at main's tip. Their own commits were in nobody's history.
  it('is left as it is where a newer task has its old branch’s name, and merged where the branch still holds its own commit', async () => {
    const r = await readyTask();
    const branch = branchOf(r), own = tipOf(r, branch);
    git(r.repo, ['worktree', 'remove', '--force', r.path]);
    git(r.repo, ['branch', '-q', '-D', branch]);
    committed(r.repo, ['later.txt', 'another task\n'], 'another task, landed');
    git(r.repo, ['branch', branch, 'main']);
    await sweptAlone(r);
    // Rebased since it finished, by a landing whose save was lost or by hand: the same patch, under a new name.
    git(r.repo, ['branch', '-q', '-f', branch, own]);
    git(r.repo, ['checkout', '-q', branch]);
    git(r.repo, ['rebase', '-q', 'main']);
    expect(tipOf(r, branch)).not.toBe(own);
    git(r.repo, ['checkout', '-q', 'main']);
    git(r.repo, ['merge', '-q', '--ff-only', branch]);
    await sweptMerged(r, recording(r.store).bus);
  });

  it('is merged where its commit landed by hand with its lines changed, as a rebase over the lines around it changes them', async () => {
    const r = await readyTask(), branch = branchOf(r), own = tipOf(r, branch);
    writeFileSync(join(r.path, 'WORK.md'), 'settled by hand\n');
    git(r.path, ['commit', '-q', '--amend', '--no-edit', '-a']);
    expect(tipOf(r, branch)).not.toBe(own);
    git(r.repo, ['merge', '-q', '--ff-only', branch]);
    expect(git(r.repo, ['cherry', branch, own, 'main~1'])).toContain(`+ ${own}`);
    await sweptMerged(r, recording(r.store).bus);
  });

  it.each(['paused', 'failed'] as const)('is merged once in your branch though its row says %s, by the merged event, and left as it was while it is not', async (state) => {
    const r = await readyTask();
    // A task pauses only from a run (the store's own order of states).
    expect([...(state === 'paused' ? ['queued' as const] : []), state].every((s) => r.store.updateTask(r.id, { state: s }).ok)).toBe(true);
    const { bus, seen } = await sweptAlone(r, state);
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged by the chat', branchOf(r)]);
    await sweptMerged(r, bus);
    expect(seen.filter((e) => e.type === 'task.merged')).toMatchObject([{ taskId: r.id, branch: branchOf(r), into: 'main' }]);
  });

  // No check runs on a merge made outside Briefy, by hand or by the chat's own git: the red its newest verdict holds is its note.
  // A task with a pull request has none: GitHub's own checks decided that merge.
  it.each([
    { passed: false, pr: false, note: ['accepted over red checks: test'] },
    { passed: true, pr: false, note: [undefined] },
    { passed: false, pr: true, note: [undefined] },
  ])('says what its newest verdict holds on a merge made outside Briefy (passed $passed, pull request $pr)', async ({ passed, pr, note }) => {
    const r = await readyTask();
    if (pr) r.store.keepPr(r.id, { repo: r.repo, number: 7, branch: branchOf(r), base: 'main', pushed: 'head' });
    const { bus, seen } = recording(r.store);
    keepingIn(r.store).emit({ type: 'task.verified', taskId: r.id, passed, checks: [{ name: 'test', ok: passed, evidence: passed ? 'passed' : '1 failed', rule: '' }] });
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged by hand past its red', branchOf(r)]);
    await sweptMerged(r, bus);
    const notes = seen.flatMap((e) => (e.type === 'task.merged' ? [e.note] : []));
    expect(notes).toEqual(note);
  });

  it('is merged when it is asked to merge, never refused as "nothing to merge" and offered again', async () => {
    const r = await readyTask();
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged by hand', branchOf(r)]);
    expect(await refusal(r, createBus())).toBe('merged: task #1 is already in main: it landed outside Briefy, so it is marked merged now');
    expect(board(r.store, r.id)?.state).toBe('merged');
  });

  // S101: a task cherry-picked onto main by hand has new SHAs there, never its own, and was offered again for good.
  it('is merged where its commits were cherry-picked onto your branch, and not once that pick was taken back', async () => {
    const picked = await pickedOntoMain();
    expect(await refusal(picked, createBus())).toBe('merged: task #1 is already in main: it landed outside Briefy, so it is marked merged now');
    expect(board(picked.store, picked.id)?.state).toBe('merged');
    const back = await pickedOntoMain();
    git(back.repo, ['revert', '--no-edit', 'HEAD']);
    // Taken back, the work is not in the tree: it is merged as any work is, its file landing again.
    expect(await refusal(back, createBus())).toBe(`merged: merged task #1 (${branchOf(back)}) into main — 1 file landed: WORK.md`);
  });

  // A squash has no commit of the work's under any name: the work's every path reading in your branch as on its own is the fact.
  it('is merged, saying so, where your branch holds its every path as its squash left them, a file it deleted gone too', async () => {
    await mergedByContent(await squashedOntoMain());
  });

  it.each([
    { what: 'one of its paths changed since', then: (repo: string) => { committed(repo, ['with space.md', 'yours now\n'], 'changed'); } },
    { what: 'a file it deleted back', then: (repo: string) => { committed(repo, OLD, 'back'); } },
    { what: 'the squash taken back', then: (repo: string) => { git(repo, ['revert', '--no-edit', 'HEAD']); } },
  ])('is left as it is where its squash is not all there: $what', async ({ then }) => {
    await sweptAlone(await squashedOntoMain(then));
  });

  // Own commits that came to nothing: with your branch taken in, all the net change left is yours.
  it.each([
    { what: 'nothing', then: () => undefined },
    { what: 'nothing, your branch taken in', then: (dir: string) => { git(dir, ['merge', '-q', '--no-edit', 'main']); } },
  ])('is never merged by content where its own net change is $what', async ({ then }) => {
    const r = await readyTask();
    git(r.path, ['rm', '-q', 'WORK.md']);
    git(r.path, ['commit', '-q', '-m', 'took it back']);
    committed(r.repo, YOURS, 'your branch moved');
    then(r.path);
    await sweptAlone(r);
  });

  // Content counts only where the branch's own commits made some of it: one that only took your branch in brought nothing.
  it.each(['a merge commit', 'a squash'])('never marks merged a failed conflict fix whose branch only took main in, its work landed by %s', async (by) => {
    const r = await clashing();
    committed(r.repo, ['OTHER.md', 'yours\n'], 'your branch moved elsewhere too');
    await fixDone(r, fixing(r).bus);
    expect(r.store.updateTask('2', { state: 'failed' }).ok).toBe(true);
    settledByHand(r);
    git(r.repo, by === 'a squash' ? ['merge', '-q', '--squash', branchOf(r)] : ['merge', '-q', '--no-ff', '-m', 'merged by hand', branchOf(r)]);
    if (by === 'a squash') git(r.repo, ['commit', '-q', '-m', 'squashed by hand']);
    const { bus, seen } = recording(r.store), fix = board(r.store, '2')?.worktree ?? '';
    expect((await sweptOnto({ store: r.store, bus, repo: r.repo }, '')).ok).toBe(true);
    expect([board(r.store, '2')?.state, seen.filter((e) => e.type === 'task.merged' && e.taskId === '2'), fix !== '' && existsSync(fix)]).toEqual(['failed', [], true]);
  });

  it('is merged, saying so, where its own work and your branch taken in were squashed by hand', async () => {
    await mergedByContent(await squashedOntoMain(undefined, (dir) => { git(dir, ['merge', '-q', '--no-edit', 'main']); }));
  });

  onHost('is merged after the turn that landed it — the chat’s shell, your own terminal', async () => {
    const { r, bus } = await handled('merged by the chat');
    bus.emit(turnDone);
    await comesTo(r, 'merged');
  });

  // The review of row 102: each of these read as landed, and was not.
  it('is not a merge that was taken back, by Briefy’s own re-gate or by hand', async () => {
    const { r, bus } = await handled('merged');
    git(r.repo, ['revert', '--no-edit', '-m', '1', 'HEAD']);
    bus.emit(turnDone);
    expect(await refusal(r, bus)).toContain('nothing to merge');
    expect(board(r.store, r.id)?.state).toBe('done');
  });

  it('is not a branch you cut from the work to try it, and never work a worker is still on', async () => {
    const { r, bus } = await handled();
    git(r.repo, ['switch', '-q', '-c', 'try', tipOf(r, branchOf(r))]);
    bus.emit(turnDone);
    expect(await refusal(r, bus)).toContain('nothing to merge');
    git(r.repo, ['switch', '-q', 'main']);
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'merged by hand', branchOf(r)]);
    r.store.updateTask(r.id, { state: 'running' });
    expect(await refusal(r, bus)).toBe('task #1 is running; only finished work merges (its report was verified)');
    expect(board(r.store, r.id)?.state).toBe('running');
  });

  // #1606/#1607 failed with no commits: empty history is no landing. Wave 5: work in your branch is merged whatever its row
  // ended as — failed work the chat merged by hand stayed unmerged for good.
  it.each(['sweep', 'fix'] as const)('marks finished or failed work with commits of its own, for tasks and goals via %s', async (way) => {
    const store = freshStore();
    onTestFinished(() => { store.close(); });
    const bus = createBus();
    const refs = new Map([['main', 'main-tip']]);
    const fileRows = (): void => {
      for (const kind of ['task', 'goal'] as const) {
        for (const [name, state, tip, base] of [
          ['failed-empty', 'failed', 'base', 'base'],
          ['done-empty', 'done', 'base', 'base'],
          ['failed-behind', 'failed', 'base', 'main-tip'],
          ['done-behind', 'done', 'base', 'main-tip'],
          ['failed-work', 'failed', 'work-tip', 'base'],
          ['done-work', 'done', 'work-tip', 'base'],
        ] as const) {
          const work = finishedWork(store, { kind, name, state, tip, base });
          refs.set(work.branch, work.tip);
        }
      }
    };
    fileRows();
    const merged: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'task.merged' || e.type === 'goal.merged') merged.push(e.branch);
    });
    const tasks = store.tasks();
    const goals = store.goals();
    if (!tasks.ok) throw tasks.error;
    if (!goals.ok) throw goals.error;
    const rows = [...tasks.value, ...goals.value].map((row) => ({ ...row }));
    const history = (args: readonly string[]): string => {
      if (args[1] !== '--max-count=1') return args[1] === '--parents' ? 'main-tip base work-tip' : args[1] === 'base..work-tip' ? 'work-tip' : '';
      const [base, branch] = (args[3] ?? '').split('..');
      const tip = refs.get(branch ?? '') ?? branch;
      return base === 'base' && tip === 'work-tip' ? 'work-tip' : '';
    };
    await vi.mocked(daemonGit).withImplementation((_repo, args) => {
      if (args[0] === 'symbolic-ref') return Promise.resolve(ok('main'));
      if (args[0] === 'rev-parse') {
        const tip = refs.get(args[1] ?? '');
        return Promise.resolve(tip === undefined ? err(new Error('unknown ref')) : ok(tip));
      }
      if (args[0] === 'rev-list') return Promise.resolve(ok(history(args)));
      // The work's own commit is past its base, and below its branch.
      if (args[0] === 'merge-base' && args[3] === 'base') return Promise.resolve(err(new Error('not an ancestor')));
      if (args[0] === 'merge-base' || args[0] === 'log') return Promise.resolve(ok(''));
      return Promise.resolve(err(new Error(`unexpected git: ${args.join(' ')}`)));
    }, async () => {
      if (way === 'sweep') {
        expect(await sweptOnto({ store, bus, repo: 'stand-in-repo' }, '')).toEqual(ok('main@main-tip'));
        return;
      }
      // Each path starts from fresh rows; merged goals cannot be silently reset to done for a second scenario.
      const fix = store.addTaskFrom({ kind: 'land', ref: rows[0]?.id ?? '' }, 'bring main in', 'implement');
      if (!fix.ok) throw fix.error;
      store.updateTask(fix.value, { state: 'merged', base: 'work-tip', dependsOn: JSON.stringify(rows.map((row) => row.id)) });
      const fixer = createLandFix({ store, bus, repo: 'stand-in-repo', tasks: { start: () => undefined, join: () => ok(''), kill: () => ok('') } });
      const carried = new Promise<void>((resolve) => bus.subscribe((e) => {
        if (e.type === 'goal.merged' && e.branch === 'goal/done-work') resolve();
      }));
      vi.mocked(daemonGit).mockClear();
      bus.emit({ type: 'task.merged', taskId: fix.value, branch: 'fix/bring-main-in', files: [], auto: false, sha: 'squashed-fix', into: 'main' });
      await carried;
      fixer.stop();
      // The task carried keeps as final what its fix landed: the fix's tip, read once for it (`kept-saved.ts saveFinal`).
      const checked = (ranges: readonly string[]): string[][] => ranges.map((range) => ['rev-list', '--max-count=1', '--topo-order', range]);
      const before = (kind: string): string[] => ['work-tip..X/failed-empty', 'work-tip..X/done-empty', 'main-tip..X/failed-behind', 'main-tip..X/done-behind'].map((range) => range.replace('X', kind));
      const final = ['rev-parse', 'fix/bring-main-in'];
      expect(gitRan()).toEqual([...checked([...before('task'), 'base..task/failed-work']), final, ...checked(['base..task/done-work']), final, ...checked([...before('goal'), 'base..goal/failed-work', 'base..goal/done-work'])]);
    });
    for (const read of [store.tasks(), store.goals()]) {
      expect(read.ok ? read.value.filter((row) => row.branch !== null).map((row) => row.state) : read.error.message).toEqual(['failed', 'done', 'failed', 'done', 'merged', 'merged']);
    }
    expect(merged).toEqual([...(way === 'fix' ? ['fix/bring-main-in'] : []), 'task/failed-work', 'task/done-work', 'goal/failed-work', 'goal/done-work']);
  });
});

// The sweep after each turn read the whole task table once per finished task, and ran git on every finished row whenever
// any landing branch moved: at 2,000 tasks each in five repos it was two thirds of the daemon's CPU (E171).
describe('the sweep after a turn, over a store of many finished tasks', () => {
  it.each([
    { path: 'sweep', fault: 'git' }, { path: 'local', fault: 'git' },
    { path: 'sweep', fault: 'receipt' }, { path: 'local', fault: 'receipt' },
  ])('retries a $path goal landing after a $fault failure without partial rows or child merge events', async ({ path, fault }) => {
    const r = await readyTask();
    const child = board(r.store, r.id);
    const added = r.store.addGoal('carry the finished task');
    if (!added.ok || child === undefined) throw new Error('missing work');
    const id = added.value;
    const branch = 'goal/carried';
    git(r.repo, ['branch', branch, branchOf(r)]);
    r.store.updateTask(r.id, { goalId: id });
    expect(r.store.updateGoal(id, { state: 'running', branch, worktree: r.path, base: child.base, repo: r.repo }).ok).toBe(true);
    await existingGoalDone({ store: r.store, bus: createBus() }, id, 'finished');
    if (path === 'sweep') git(r.repo, ['merge', '-q', '--no-ff', '-m', 'by hand', branch]);
    const bus = createBus();
    const events: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.merged' || e.type === 'goal.merged') events.push(e.type); });
    const write = r.store.writeRowEvent.bind(r.store);
    const receipt = vi.spyOn(r.store, 'writeRowEvent').mockImplementation((row, ...rest) =>
      fault === 'receipt' && row.kind === 'goal' && row.patch.state === 'merged' ? err(new Error('receipt interrupted')) : write(row, ...rest));
    const { daemonGit: realGit } = await vi.importActual<typeof import('../workers/daemon-git.js')>('../workers/daemon-git.js');
    const deps = { store: r.store, bus, repo: r.repo };
    try {
      await vi.mocked(daemonGit).withImplementation((cwd, args, options) =>
        fault === 'git' && args[0] === 'rev-list' && args[2] === `${branch}..${child.branch ?? ''}`
          ? Promise.resolve(err(new Error('git interrupted'))) : realGit(cwd, args, options), async () => {
        if (path === 'sweep') expect(await sweptOnto(deps, '')).toMatchObject({ ok: false });
        else expect((await mergeTask(deps, r.repo, id)).ok).toBe(false);
      });
      expect(r.store.goal(id)).toMatchObject({ value: { state: 'done' } });
      expect(board(r.store, r.id)?.state).toBe('done');
      expect(events).toEqual([]);
      receipt.mockRestore();
      const resumed = await sweptOnto(deps, '');
      expect(resumed.ok).toBe(true);
      expect(r.store.goal(id)).toMatchObject({ value: { state: 'merged' } });
      expect(board(r.store, r.id)?.state).toBe('merged');
      expect(events).toEqual(['goal.merged']);
      const durable = r.store.recent(['task.merged', 'goal.merged'], 10);
      expect(durable.ok ? durable.value.map((e) => e.type) : []).toEqual(events);
      expect(await sweptOnto(deps, resumed.ok ? resumed.value : '')).toEqual(resumed);
      expect(events).toEqual(['goal.merged']);
    } finally { receipt.mockRestore(); r.store.close(); }
  });

  const GHOSTS = 100;
  /** A finished task you merged into your branch by hand. */
  const mergedByHand = async (): Promise<Ready> => {
    const r = await readyTask();
    git(r.repo, ['merge', '-q', '--no-ff', '-m', 'by hand', branchOf(r)]);
    return r;
  };

  it('reads the table once, and runs git only for the rows on a branch that moved', async () => {
    const r = await readyTask();
    // Finished tasks on a branch of their own that nothing moves: none of them can have landed when your branch moves.
    const base = tipOf(r, 'main');
    // …and as many already merged onto your branch, which is the one that moves: none of them is read against git again.
    const filedAs = (name: string, patch: { readonly state: string; readonly landsOn: string }): string => {
      const filed = r.store.addTask(name, 'implement');
      if (!filed.ok) throw new Error('no task');
      const metadata = { ...patch, branch: `feat/${name.replace(' ', '-')}`, base, repo: r.repo };
      expect((patch.state === 'done' ? fakeDone(r.store, filed.value, metadata) : r.store.updateTask(filed.value, metadata)).ok).toBe(true);
      return filed.value;
    };
    const file = (from: number, to: number): void => {
      for (let i = from; i < to; i += 1) {
        filedAs(`ghost ${String(i)}`, { state: 'done', landsOn: 'elsewhere' });
        filedAs(`merged ${String(i)}`, { state: 'merged', landsOn: 'main' });
      }
    };
    file(0, 2);
    const reads = { tasks: 0, task: 0 };
    const counted = { ...r.store, tasks: () => { reads.tasks += 1; return r.store.tasks(); }, task: (id: string) => { reads.task += 1; return r.store.task(id); } };
    const deps = { store: counted, bus: createBus(), repo: r.repo };
    // The first sweep reads every finished row against its branch; the next one moves only your branch.
    const first = await sweptOnto(deps, '');
    if (!first.ok) throw first.error;
    const seen = first.value;
    file(2, GHOSTS);
    reads.tasks = 0;
    reads.task = 0;
    vi.mocked(daemonGit).mockClear();
    // Two finished rows that your branch can have landed — the fixture's own and one with no branch to read: each is read by
    // its key once, and the second costs git once. The others, two for each ghost, cost none.
    filedAs('relevant one', { state: 'done', landsOn: 'main' });
    git(r.repo, ['commit', '-q', '--allow-empty', '-m', 'your branch moved']);
    await sweptOnto(deps, seen);
    const on = (name: string): number => gitRan().filter((a) => a.some((x) => x.includes(name))).length;
    expect({ tableReads: reads.tasks, rowReads: reads.task, onGhosts: on('feat/ghost-'), onMerged: on('feat/merged-'), onRelevant: on('feat/relevant-one') }).toEqual({ tableReads: 1, rowReads: 2, onGhosts: 0, onMerged: 0, onRelevant: 1 });
    expect(gitRan().length).toBeLessThan(25);
  });

  it('does not read a row against git that a merge marked while the sweep was on the rows ahead of it', async () => {
    const r = await mergedByHand();
    const base = tipOf(r, 'HEAD~1');
    const filed = r.store.addTask('late one', 'implement');
    if (!filed.ok) throw new Error('no task');
    expect(fakeDone(r.store, filed.value, { branch: 'feat/late-one', base, repo: r.repo, landsOn: 'main' }).ok).toBe(true);
    const bus = createBus();
    // Your own task lands first; a merge of Briefy's takes the later row the moment it does.
    bus.subscribe((e) => {
      if (e.type === 'task.merged' && e.taskId === r.id) r.store.updateTask(filed.value, { state: 'merged' });
    });
    vi.mocked(daemonGit).mockClear();
    await sweptOnto({ store: r.store, bus, repo: r.repo }, '');
    expect([board(r.store, r.id)?.state, board(r.store, filed.value)?.state, gitRan().filter((a) => a.some((x) => x.includes('feat/late-one'))).length]).toEqual(['merged', 'merged', 0]);
  });

  // The review of #852: the row read by its key turned a store that could not read it into a row that is not there, and
  // the sweep went on past it with nothing said.
  it('returns the error of a row it cannot read, and neither skips nor marks that row', async () => {
    const r = await mergedByHand();
    const failing = { ...r.store, task: () => ({ ok: false as const, error: new Error('database is locked') }) };
    const swept = await sweptOnto({ store: failing, bus: createBus(), repo: r.repo }, '');
    expect([swept.ok ? swept.value : swept.error.message, board(r.store, r.id)?.state]).toEqual(['database is locked', 'done']);
  });

  it('reads one row by its id for one lookup, never the table', () => {
    const r = { ...filedTask('one'), repo: '' };
    expect(fakeDone(r.store, r.id, { branch: 'feat/one', base: 'abc' }).ok).toBe(true);
    const reads = { tasks: 0 };
    const counted = { ...r.store, tasks: () => { reads.tasks += 1; return r.store.tasks(); } };
    expect([workOf(counted, r.id)?.branch, workOf(counted, 'nope'), reads.tasks]).toEqual(['feat/one', null, 0]);
  });
});
