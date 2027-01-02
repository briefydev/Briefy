// Were a task's checkout reached only by a typed `/drop`, a merged task would keep its worktree forever: 1,481
// directories for 22 tasks were counted on one machine. The gate is the filesystem, not an event: the directory is
// gone, and the branch that carries the work is not.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync, readlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import type { TaskControls } from '../tools/types.js';
import { WORKER } from '../core/budgets.js';
import { oneAtATime } from '../core/serialize.js';
import { mergeTask, revertMerge } from './results.js';
import { dropTask } from './drop-work.js';
import type { Gh } from './gh.js';
import { prTask } from './pr-open.js';
import { diffOf, hunksAnswer } from './branch-diff.js';
import { createGiveBacks, givenBack, landings, reclaimOnMerge, reclaimSpent } from './reclaim.js';
// The repo, the store and the finished task are the product's own shape, so one fixture builds them and both
// files that act on a finished task read it (R7, and jscpd is a gate).
import { bareOrigin, board, branchOf, commitMore, git, readyTask, type Ready } from './task-fixture.js';
import { lockedBranch } from '../workers/head-fixture.js';
import { DECLARATION } from './checks.js';
import { approvedGoal, bootPlanned, stoppableWorker } from '../evals/scripted.js';
import { adapterOf, toolEvent } from '../evals/kit.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { commitFiles, NO_RULES, tempRepo, workedCheckout } from '../workers/fixture.js';
import { emptyReport } from '../workers/report.js';
import { removeWorktree, worktreeRoot, type Worktree } from '../workers/worktree.js';
import { copyIncluded } from '../workers/worktree-include.js';
import { slotFrom } from '../workers/slots.js';
import { daemonGit } from '../workers/daemon-git.js';
import { pinOf } from '../workers/git-pins.js';
import type { Said } from '../workers/ignored-aside.js';
import { paths, toolHome } from '../core/paths.js';
import { createAsker, type Asker } from './ask.js';
import { CUT_OFF } from '../core/cut-off.js';
import * as results from './results.js';
import { KILLED_BY_YOU } from '../core/words.js';
import { excludeOwnFiles, PLUGIN, PLUGIN_LINE, PLUGINS } from '../workers/own-files.js';
import * as rulesFiles from '../workers/rules-files.js';
import { err } from '../core/result.js';
import * as scratchFiles from '../workers/scratch.js';
import { bootHarness, noTasks, recording } from './fixture.js';
import { fakeDone } from './completion-fixture.js';

it('retains resumable goal scratch through pauses and failures, and removes it on an actual drop', () => {
  const h = bootHarness();
  const drop = vi.spyOn(scratchFiles, 'dropGoalFiles').mockResolvedValue();
  const listening = landings({ ...h, repo: '', tasks: noTasks });
  try {
    for (const state of ['awaiting', 'failed'] as const) h.bus.emit({ type: 'goal.dropped', goalId: 'g1', state, reason: 'can resume' });
    expect(drop).not.toHaveBeenCalled();
    h.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'removed by you' });
    expect(drop).toHaveBeenCalledExactlyOnceWith('g1');
  } finally { listening.stop(); drop.mockRestore(); h.store.close(); }
});

/** A ready task, landed: what every case that is about what happens *after* a merge starts from. `first` works on it before. */
const mergedTask = async (first?: (r: Ready) => void): Promise<Ready> => {
  const r = await readyTask();
  first?.(r);
  expect((await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id)).ok).toBe(true);
  return r;
};

/** A ready task merged outside `/merge` — before the sweep existed, or on GitHub: the row says merged, and the
 *  checkout is still on disk. */
const landedElsewhere = (r: Ready): void => {
  git(r.repo, ['merge', '--no-ff', '-q', '-m', 'merge', `feat/task-${r.id}`]);
  r.store.updateTask(r.id, { state: 'merged' });
};

/** What a sweep answers: nothing done, and one checkout given back. */
const NONE = { swept: 0, kept: 0, checkouts: [] };
const ONE = { swept: 1, kept: 0, checkouts: [] };

/** The moment a goal given up today is `reclaimAfterDays` old (P15). */
const afterTheWait = (): number => Date.now() + WORKER.reclaimAfterDays * 86_400_000;

/** Resuming a finished row queues it before the next run can pause. */
const pausedAgain = (r: Ready): void => {
  for (const state of ['queued', 'running', 'paused']) expect(r.store.updateTask(r.id, { state }).ok).toBe(true);
};

/** The ready task, put under a goal that was given up or landed — with whatever its own row says besides. */
const underGoal = (r: Ready, state: 'dropped' | 'merged', task: { readonly state?: string } = {}): void => {
  const goal = r.store.addGoal(`a goal that was ${state}`);
  if (!goal.ok) throw new Error('no goal');
  // The task is the goal's before the goal ends, as it runs: the other way round, a clock that ticked between the two
  // read the task as moved after its goal landed, and kept it (red 1 run in 4, 2026-09-26).
  r.store.updateTask(r.id, { goalId: goal.value, ...task });
  r.store.updateGoal(goal.value, { state, repo: r.repo });
};
const underDroppedGoal = (r: Ready, task: { readonly state?: string } = {}): void => {
  underGoal(r, 'dropped', task);
};

/** A pool that wants no spare, and the checkouts it was offered all the same (`pool.ts recycle`). */
const noSpare = (): { readonly offered: string[]; readonly recycle: (w: Worktree) => Promise<boolean> } => {
  const offered: string[] = [];
  return { offered, recycle: (w) => { offered.push(w.path); return Promise.resolve(false); } };
};

/** Swept now: its one checkout given back. */
const sweptNow = async (r: Ready): Promise<void> => {
  expect(await reclaimSpent(r.store, r.repo)).toEqual(ONE);
  expect(existsSync(r.path)).toBe(false);
};

/** Swept once the wait is over, and nothing was taken. */
const keptAfterTheWait = async (r: Ready): Promise<void> => {
  expect(await reclaimSpent(r.store, r.repo, afterTheWait())).toEqual(NONE);
  expect(existsSync(r.path)).toBe(true);
};

/** The shape the history took: one line per commit, `<parents> <subject>`, newest first. */
const shape = (repo: string): readonly string[] => git(repo, ['log', '-3', '--format=%p|%s']).split('\n').filter((l) => l !== '');

/** How long git work may take on a slow machine. */
const WAIT = { timeout: 15_000 } as const;

describe('how a branch lands is the repo\u2019s own choice', () => {
  it('lands a task as the declaration says instead of a squash, when there is one', async () => {
    // A repo that asked for `merge`: two parents, the task's own commit kept underneath.
    const second = await readyTask();
    writeFileSync(join(second.repo, DECLARATION), `${JSON.stringify({ checks: [], merge: 'merge' })}\n`);
    git(second.repo, ['add', '-A']);
    git(second.repo, ['commit', '-qm', 'declare how work lands here']);
    expect((await mergeTask({ store: second.store, bus: createBus() }, second.repo, second.id)).ok).toBe(true);
    expect(shape(second.repo)[0]?.split('|')[0]?.trim().split(' ')).toHaveLength(2);
  });

  it('lands the same way where nobody is looking', async () => {
    // The two halves of `/merge` meet here: the card clears a dirty tree (pass 4 §1) and the strategy lands it
    // (§5). A disposition merge raises no card — there is nobody to answer one — but a clean tree needs no
    // clearing, so it must reach the landing all the same and land it the way the repo asked.
    const { repo, store, id } = await readyTask();
    expect((await mergeTask({ store, bus: createBus() }, repo, id, { auto: true })).ok).toBe(true);
    expect(shape(repo)[0]?.split('|')[0]?.trim().split(' ')).toHaveLength(1);
    expect(board(store, id)?.state).toBe('merged');
  });

  // With the jail off the workers ran unconfined: the merge nobody typed is held in those words and nothing moves,
  // and the same merge typed lands as ever.
  it('holds the unattended merge while the jail is off, and lands the one typed', async () => {
    const { repo, store, id } = await readyTask();
    const [history, state] = [shape(repo), board(store, id)?.state];
    vi.stubEnv('BRIEFY_JAIL', 'off');
    try {
      const held = await mergeTask({ store, bus: createBus() }, repo, id, { auto: true });
      expect(held.ok ? '' : held.error).toContain('the jail is off (BRIEFY_JAIL=off)');
      expect([shape(repo), board(store, id)?.state]).toEqual([history, state]);
      const typed = await mergeTask({ store, bus: createBus() }, repo, id);
      expect([typed.ok, board(store, id)?.state]).toEqual([true, 'merged']);
    } finally { vi.unstubAllEnvs(); }
  });
});

// The first-run walk, 2026-11-28: two pieces of work left sixteen branches in `git branch` — seven of them
// `chore/are-reviewing-change…`, for reviews that had committed nothing, and a merged goal's own with each of its tasks'.
describe('a branch nothing can advance again leaves your branch list', () => {
  /** A finished task's repo, with a branch cut at HEAD for each row filed here and those rows as the store holds them. */
  const withBranches = async () => {
    const r = await readyTask();
    const { repo, store } = r;
    const filed = (mode: string, branch: string, patch: Parameters<typeof store.updateTask>[1]): string => {
      const row = store.addTask(`work on ${branch}`, mode);
      if (!row.ok) throw row.error;
      git(repo, ['branch', branch]);
      const done = patch.state === 'done' ? fakeDone(store, row.value, { branch, repo, worktree: '' }) : store.updateTask(row.value, { branch, repo, worktree: '', ...patch });
      if (!done.ok) throw done.error;
      return row.value;
    };
    const goal = store.addGoal('a goal that merged');
    if (!goal.ok) throw goal.error;
    git(repo, ['branch', 'feat/the-goal']);
    expect(store.updateGoal(goal.value, { branch: 'feat/the-goal', repo, worktree: '', state: 'merged' }).ok).toBe(true);
    return { ...r, goal: goal.value, review: filed('review', 'chore/review-of-it', { state: 'done' }), plan: filed('investigate', 'chore/plan-of-it', { state: 'failed' }), part: filed('implement', 'feat/a-part', { state: 'merged' }), stopped: filed('implement', 'feat/stopped-work', { state: 'failed' }), lands: filed('implement', 'feat/lands-here', { state: 'merged', landsOn: 'feat/kept-target' }) };
  };
  const listed = (repo: string): readonly string[] => git(repo, ['branch', '--format=%(refname:short)']).split('\n').filter((b) => b !== '').toSorted();

  it('takes a finished review’s, a plan’s, a merged task’s and a merged goal’s branch out, each tip kept in Briefy’s ref', async () => {
    const w = await withBranches();
    git(w.repo, ['branch', 'feat/kept-target']);
    const tip = git(w.repo, ['rev-parse', 'feat/the-goal']);
    await reclaimSpent(w.store, w.repo);
    // What stays: your own branch, the first task's (finished, not merged: its work is still yours to land), work that
    // was stopped unmerged, and a branch other work lands on.
    expect(listed(w.repo)).toEqual(['feat/kept-target', 'feat/stopped-work', `feat/task-${w.id}`, 'main'].toSorted());
    expect(git(w.repo, ['rev-parse', `refs/briefy/goals/${w.goal}`])).toBe(tip);
    for (const id of [w.review, w.plan, w.part, w.lands]) expect(git(w.repo, ['rev-parse', `refs/briefy/tasks/${id}`])).toBe(tip);
    // Read through Briefy's ref, named by the branch it was.
    const diff = await diffOf(w.store, w.repo, w.goal);
    expect(diff.ok && diff.value).toContain('branch feat/the-goal');
    w.store.close();
  });

  // Live drive, 2026-12-11: a task stopped 12 s in left `feat/delete-all-bills` behind for good, though it held nothing.
  it('takes a stopped task’s branch out where it holds nothing of its own, and leaves one with work of its own', async () => {
    const w = await withBranches();
    const stopped = (branch: string): string => {
      const row = w.store.addTask(`stopped on ${branch}`, 'implement');
      if (!row.ok) throw row.error;
      git(w.repo, ['branch', branch]);
      expect(w.store.updateTask(row.value, { branch, repo: w.repo, worktree: '', state: 'failed', landsOn: 'main' }).ok).toBe(true);
      return row.value;
    };
    const empty = stopped('feat/delete-all-bills');
    stopped('feat/stopped-with-work');
    git(w.repo, ['update-ref', 'refs/heads/feat/stopped-with-work', git(w.repo, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work of its own']).trim()]);
    await reclaimSpent(w.store, w.repo);
    expect(listed(w.repo).filter((b) => b.startsWith('feat/stopped-with') || b === 'feat/delete-all-bills')).toEqual(['feat/stopped-with-work']);
    expect(git(w.repo, ['rev-parse', `refs/briefy/tasks/${empty}`])).toBe(git(w.repo, ['rev-parse', 'main']));
    w.store.close();
  });

  it('leaves a branch a row still at work names, though a spent row names it too', async () => {
    const w = await withBranches();
    const busy = w.store.addTask('still at work on the goal’s branch', 'implement');
    if (!busy.ok) throw busy.error;
    w.store.updateTask(busy.value, { branch: 'feat/the-goal', repo: w.repo, state: 'running' });
    await reclaimSpent(w.store, w.repo);
    expect(listed(w.repo)).toContain('feat/the-goal');
    w.store.close();
  });
});

describe('a merged task gives its checkout back', () => {
  it('keeps a room checkout and reports the save refusal when the room resumes during its merge', async () => {
    const { repo, store, path, id } = await readyTask();
    const { bus, seen } = recording(store);
    const transaction = store.transaction.bind(store);
    const save = vi.spyOn(store, 'transaction').mockImplementation((work) => {
      // The user's input commits before reconciliation takes its synchronous transaction.
      expect(store.updateTask(id, { state: 'running', room: 'resumed-room' }).ok).toBe(true);
      return transaction(work);
    });
    onTestFinished(() => { save.mockRestore(); store.close(); });
    expect(await mergeTask({ store, bus }, repo, id)).toEqual(err(`task #${id} landed in git, but its merged state could not be saved: invalid task source state: running -> merged`));
    expect(git(repo, ['show', 'HEAD:WORK.md'])).toBe('the worker wrote this\n');
    expect(board(store, id)).toMatchObject({ state: 'running', room: 'resumed-room', worktree: path });
    expect(existsSync(path)).toBe(true);
    expect(git(repo, ['show-ref', '--verify', `refs/heads/feat/task-${id}`])).toContain(` refs/heads/feat/task-${id}`);
    expect(git(repo, ['for-each-ref', 'refs/briefy/tasks/'])).toBe('');
    expect(seen.filter((e) => e.type === 'task.merged')).toEqual([]);
    expect(seen.some((e) => e.type === 'task.alert' && e.detail.includes('could not save work state'))).toBe(true);
  });

  it('squashes by default, and removes the worktree and its branch from your list — the tip kept where Briefy reads it', async () => {
    const { repo, store, path, id } = await readyTask();
    expect(existsSync(path)).toBe(true);
    const tip = git(repo, ['rev-parse', `feat/task-${id}`]);
    const merged = await mergeTask({ store, bus: createBus() }, repo, id);
    // The work landed in your branch; its own branch leaves `git branch` (task row 107), its tip kept in Briefy's ref.
    expect({ listed: git(repo, ['branch', '--list', 'feat/*']), kept: git(repo, ['rev-parse', `refs/briefy/tasks/${id}`]) }).toEqual({ listed: '', kept: tip });
    expect({ merged: merged.ok, there: existsSync(path), worktree: board(store, id)?.worktree }).toEqual({ merged: true, there: false, worktree: '' });
    // One commit, one parent: what GitHub defaults to, and what one task is on the developer's branch.
    const [landed = ''] = shape(repo);
    expect(landed.split('|')[0]?.trim().split(' ')).toHaveLength(1);
    expect(git(repo, ['log', '-1', '--format=%B'])).toContain('Briefy-Task: 1');
    expect(git(repo, ['diff', '--name-only', 'HEAD~1', 'HEAD'])).toContain('WORK.md');
  });

  it('gives a checkout back once where a merge and the sweep it starts both ask, and never reads it half removed', async () => {
    const r = await readyTask();
    landedElsewhere(r);
    const row = { id: r.id, kind: 'task' as const, worktree: r.path, branch: `feat/task-${r.id}` };
    expect(await Promise.all([results.reclaim(r.store, r.repo, row, { bus: undefined }), reclaimSpent(r.store, r.repo), results.reclaim(r.store, r.repo, row, { bus: undefined })])).toEqual(['gone', ONE, 'gone']);
    expect(existsSync(r.path)).toBe(false);
  });

  it('sweeps at boot the checkouts a merge could not reclaim', async () => {
    const ready = await readyTask();
    const { repo, store, path } = ready;
    // What every machine that merged before this landed looks like: the row says merged, the directory is still there.
    landedElsewhere(ready);
    expect(existsSync(path)).toBe(true);
    await sweptNow(ready);
    // Nothing left to do on the second boot.
    expect(await reclaimSpent(store, repo)).toEqual(NONE);
  });

  it('sweeps a merged room task’s clean checkout', async () => {
    const ready = await readyTask();
    landedElsewhere(ready);
    ready.store.updateTask(ready.id, { room: 'merged-session' });
    await sweptNow(ready);
    expect(board(ready.store, ready.id)?.worktree).toBe('');
  });

  it('leaves /diff, /pr and the undo working after the checkout is gone, and the undo takes back the decisions the task made', async () => {
    // The first cut of A14 broke all three: they routed through a guard that demanded a worktree, so the moment
    // the work actually landed they answered "has no work yet" — and revertMerge only runs on a merged task, so
    // it had become unreachable in every case it exists for (R20 review).
    const { repo, store, id } = await mergedTask((r) => {
      expect(r.store.insertMemory({ text: 'unknown codes are skipped', kind: 'decision', source: `task:${r.id}`, provenance: 'worker', why: 'it ran 3 times' }).ok).toBe(true);
    });
    const diff = await diffOf(store, repo, id);
    expect(diff.ok).toBe(true);
    // Read through Briefy's ref, and named by the branch it was.
    expect(diff.ok && diff.value).toContain(`branch feat/task-${id}`);
    const undone = await revertMerge({ store, bus: createBus() }, repo, id);
    expect(undone.ok).toBe(true);
    expect(undone.ok ? undone.value : '').toContain('took back 1 decision it made');
    const left = store.byKind('decision');
    expect(left.ok ? left.value.map((m) => m.text) : ['?']).toEqual([]);
    expect(board(store, id)?.state).toBe('done');
    // Mergeable again: the branch is back, and Briefy's ref for it gone.
    expect(git(repo, ['branch', '--list', 'feat/*'])).toContain(`feat/task-${id}`);
    expect(git(repo, ['for-each-ref', 'refs/briefy/tasks/'])).toBe('');
  });

  it.each(['historical proof', 'changed request', 'damaged receipt'])('refuses undo before changing git when completion has %s', async (refusal) => {
    const { repo, store, id } = await mergedTask();
    const bus = createBus((event) => store.nextSeq(event)).forRepo(repo), seen: Stamped[] = [];
    bus.subscribe((event) => seen.push(event));
    if (refusal === 'historical proof') {
      const read = store.events.bind(store);
      const history = vi.spyOn(store, 'events').mockImplementation((...args) => {
        const saved = read(...args);
        return saved.ok ? ok(saved.value.map((e) => e.type === 'task.done' ? { ...e, completion: undefined } : e)) : saved;
      });
      onTestFinished(() => { history.mockRestore(); });
    } else if (refusal === 'changed request') {
      bus.emit({ type: 'task.told', taskId: id, text: 'feedback after landing' });
    } else {
      const history = store.events(id, 1, ['task.done']);
      const event = history.ok ? history.value[0] : undefined;
      if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('missing fixture proof');
      const receipt = store.findReceipt(event.completion.receipt);
      if (!receipt.ok || receipt.value === null) throw new Error('missing fixture receipt');
      expect(store.keepReceipt({ ...receipt.value, body: '{}' }).ok).toBe(true);
    }
    const head = git(repo, ['rev-parse', 'HEAD']), before = store.task(id), facts = store.byKind('project', repo);
    try {
      const result = await revertMerge({ store, bus }, repo, id);
      expect(result.ok).toBe(false);
      expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
      expect(readFileSync(join(repo, 'WORK.md'), 'utf8')).toBe('the worker wrote this\n');
      expect(store.task(id)).toEqual(before);
      expect(store.byKind('project', repo)).toEqual(facts);
      expect(seen.filter((e) => e.type === 'task.reverted')).toEqual([]);
    } finally { store.close(); }
  });

  it('reports a committed revert whose row save was refused instead of claiming undo succeeded', async () => {
    const { repo, store, id } = await mergedTask();
    const bus = createBus();
    const seen: Stamped[] = [];
    bus.subscribe((e) => seen.push(e));
    const before = board(store, id);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const save = vi.spyOn(store, 'writeRowEvent').mockReturnValue(err(new Error('row changed')));
    try {
      const undone = await revertMerge({ store, bus }, repo, id);
      expect(undone).toEqual(err(`the revert commit was made, but could not save the undone state of task #${id}: row changed`));
      expect(git(repo, ['rev-parse', 'HEAD'])).not.toBe(head);
      expect(git(repo, ['log', '-1', '--format=%B'])).toContain('This reverts commit');
      expect(board(store, id)).toEqual(before);
      expect(git(repo, ['branch', '--list', 'feat/*'])).toBe('');
      expect(seen.some((e) => e.type === 'task.reverted')).toBe(false);
      expect(seen.some((e) => e.type === 'task.alert' && e.detail.includes('row changed'))).toBe(true);
    } finally { save.mockRestore(); store.close(); }
  });

  it('gives back a dropped goal’s finished task at once, and the branch names the tip the worker left', async () => {
    // P15: a goal's tasks never merge on their own, so nothing gave their checkouts back. A worker's HEAD is
    // detached (1.40), so its last commit is on no branch until the reclaim advances one onto it.
    const { repo, store, path, id } = await readyTask();
    git(path, ['checkout', '-q', '--detach']);
    writeFileSync(join(path, 'LAST.md'), 'the last thing the worker did\n');
    git(path, ['add', '-A']);
    git(path, ['commit', '-q', '-m', 'last']);
    const tip = git(path, ['rev-parse', 'HEAD']).trim();
    underDroppedGoal({ repo, store, path, id });

    // Dropped this minute, the task ended: gone at once (2026-10-20 — it waited a week, and the disk filled), and the
    // branch — the only record left — names the worker's tip.
    await sweptNow({ repo, store, path, id });
    expect(git(repo, ['rev-parse', `feat/task-${id}`]).trim()).toBe(tip);
    expect(board(store, id)?.worktree).toBe('');
  });

  it('keeps the checkout of a spent goal’s task that was taken up again', async () => {
    // R20 review: `/resume` takes any task, and resuming one leaves its goal's row where it was — so the goal's
    // age alone would have removed the checkout of a task somebody is working in again.
    const ready = await readyTask();
    pausedAgain(ready);
    underDroppedGoal(ready, { state: 'paused' });
    // The runner holds its run: the goal's age says nothing about the task (`reclaimSpent`'s `running`).
    expect(await reclaimSpent(ready.store, ready.repo, afterTheWait(), { running: (id) => id === ready.id })).toEqual(NONE);
    expect(existsSync(ready.path)).toBe(true);
  });

  it('gives back a merged goal’s tasks’ checkouts at once — the goal’s branch holds their work', async () => {
    // 2026-09-26: a merged goal waited the week a dropped one does, and a day of proof runs kept every checkout
    // with its installed packages — 23 GB, and a full disk.
    const ready = await readyTask();
    underGoal(ready, 'merged');
    await sweptNow(ready);
  });

  it('sweeps again each time a merge is said on the bus — GitHub’s included', async () => {
    const ready = await readyTask();
    const { repo, store, path, id } = ready;
    const bus = createBus();
    const giveBack = reclaimOnMerge(store, bus, repo);
    // The attach sweep, queued first, has found nothing to give back.
    expect(await reclaimSpent(store, repo)).toEqual(NONE);
    // What a merge on GitHub leaves (`pr-watch.ts landed`): the row merged, the checkout still on disk.
    landedElsewhere(ready);
    bus.emit({ type: 'task.merged', taskId: id, branch: `feat/task-${id}`, files: [], auto: true });
    await vi.waitFor(() => {
      expect(existsSync(path)).toBe(false);
    }, WAIT);
    giveBack.stop();
  });

  it('gives back a finished fix of a merged task — its commits went out with that task', async () => {
    // Proof run 17: four fixes pushed to PRs that then merged kept their checkouts, never merged themselves.
    const ready = await readyTask();
    const fixed = ready.store.addTask('the task the fix was for', 'implement');
    if (!fixed.ok) throw fixed.error;
    ready.store.updateTask(fixed.value, { state: 'merged' });
    ready.store.updateTask(ready.id, { reviewOf: fixed.value });
    await sweptNow(ready);
  });

  // A task of its own must not keep its checkout, and whatever its worker built in it, for good or even for a week: 187
  // checkouts have filled a disk. `/diff` reads its branch, a merge lands its branch (a rebase replays in a throwaway
  // of it), and `/resume` cuts a checkout from it — so the sweep gives back what is on disk now.
  it('gives back a finished task of its own at once, and keeps its branch', async () => {
    const { store, repo, path, id } = await readyTask();
    expect(await reclaimSpent(store, repo)).toEqual(ONE);
    expect([existsSync(path), board(store, id)?.worktree]).toEqual([false, '']);
    expect(git(repo, ['rev-parse', '--verify', '--quiet', `feat/task-${id}`]).trim()).not.toBe('');
  });

  it('keeps, however long ago, a room — a done one comes back in its checkout — and a task the runner holds', async () => {
    const room = await readyTask();
    room.store.updateTask(room.id, { room: 'a-session' });
    await keptAfterTheWait(room);
    const paused = await readyTask();
    pausedAgain(paused);
    expect(await reclaimSpent(paused.store, paused.repo, afterTheWait(), { running: (id) => id === paused.id })).toEqual(NONE);
    expect(existsSync(paused.path)).toBe(true);
  });

  // 2026-11-11: 28 paused tasks, 2 to 12 days old, were most of 26 GB — a paused task kept its checkout for ever.
  it('gives back a paused task’s checkout once it waited the week untouched: its branch stays', async () => {
    const paused = await readyTask();
    pausedAgain(paused);
    // Paused today: it is where the user left it.
    expect(await reclaimSpent(paused.store, paused.repo)).toEqual(NONE);
    expect(existsSync(paused.path)).toBe(true);
    expect(await reclaimSpent(paused.store, paused.repo, afterTheWait())).toEqual(ONE);
    expect([existsSync(paused.path), board(paused.store, paused.id)?.worktree, board(paused.store, paused.id)?.state]).toEqual([false, '', 'paused']);
    expect(git(paused.repo, ['rev-parse', '--verify', '--quiet', `feat/task-${paused.id}`]).trim()).not.toBe('');
  });

  it('keeps a paused task’s checkout that holds work nobody committed, however long it waited', async () => {
    const paused = await readyTask();
    pausedAgain(paused);
    writeFileSync(join(paused.path, 'UNSAVED.md'), 'typed and never committed\n');
    expect(await reclaimSpent(paused.store, paused.repo, afterTheWait())).toEqual({ swept: 0, kept: 1, checkouts: [{ id: paused.id, kind: 'task', path: paused.path }] });
    expect(existsSync(join(paused.path, 'UNSAVED.md'))).toBe(true);
  });

  it('keeps a finished task of its own whose checkout holds work nobody committed, as it ends and on the sweep', async () => {
    const ready = await readyTask();
    writeFileSync(join(ready.path, 'UNSAVED.md'), 'typed and never committed\n');
    const pool = noSpare();
    expect(await givenBack(ready.store, ready.repo, { ...pool, bus: createBus() }, ready.id)).toBe('kept');
    expect(await reclaimSpent(ready.store, ready.repo, afterTheWait())).toEqual({ swept: 0, kept: 1, checkouts: [{ id: ready.id, kind: 'task', path: ready.path }] });
    // Never offered as a slot either: a slot is cleaned of every untracked file.
    expect({ there: existsSync(join(ready.path, 'UNSAVED.md')), offered: pool.offered }).toEqual({ there: true, offered: [] });
  });
});

// After weeks of work 187 checkouts filled one disk — 67 of reviews and investigations, which commit nothing, and 58
// finished tasks, each waiting a week. A task's checkout is given back as the task ends (`givenBack`).
describe('a task’s checkout is given back the moment it ends', () => {
  it('leaves no checkout when a review or a done task ends and no spare is wanted, and keeps the branch', async () => {
    const review = await readyTask();
    review.store.updateTask(review.id, { mode: 'review' });
    const done = await readyTask();
    const pool = noSpare();
    const back = [await givenBack(review.store, review.repo, { ...pool, bus: createBus() }, review.id), await givenBack(done.store, done.repo, { ...pool, bus: createBus() }, done.id)];
    expect({ back, offered: pool.offered, there: [existsSync(review.path), existsSync(done.path)], rows: [board(review.store, review.id)?.worktree, board(done.store, done.id)?.worktree] })
      .toEqual({ back: ['gone', 'gone'], offered: [review.path, done.path], there: [false, false], rows: ['', ''] });
    expect(git(done.repo, ['rev-parse', '--verify', '--quiet', `feat/task-${done.id}`]).trim()).not.toBe('');
  });

  it('keeps what a done task’s Maven builds installed until the task has landed', async () => {
    const done = await readyTask();
    const installs = (worktree: string | null): string => join(toolHome(), 'maven', 'installed', scratchFiles.installsOf({ id: done.id, goalId: null, worktree }), 'module');
    mkdirSync(installs(done.path), { recursive: true });
    expect(await givenBack(done.store, done.repo, { ...noSpare(), bus: createBus() }, done.id)).toBe('gone');
    await reclaimSpent(done.store, done.repo);
    expect(existsSync(installs(board(done.store, done.id)?.worktree ?? null))).toBe(true);
    const merged = await mergeTask({ store: done.store, bus: createBus() }, done.repo, done.id);
    expect(merged.ok).toBe(true);
    await reclaimSpent(done.store, done.repo);
    expect(existsSync(installs(null))).toBe(false);
  });

  // Review of #933: `reclaim` cleared the row only below a recycle no test took, so a row left on the moved path passed.
  it('hands a done task’s checkout to a pool that wants a spare, and removes nothing the slot now is', async () => {
    const done = await readyTask();
    const offered: string[] = [];
    const takes = { recycle: (w: Worktree): Promise<boolean> => { offered.push(w.path); return Promise.resolve(true); } };
    expect(await givenBack(done.store, done.repo, { ...takes, bus: createBus() }, done.id)).toBe('gone');
    expect({ offered, row: board(done.store, done.id)?.worktree, there: existsSync(done.path) }).toEqual({ offered: [done.path], row: '', there: true });
  });

  // Review of #933: a `/resume` says `running` only once it holds a checkout, and its checkout is the one the task
  // left (`pool.ts checkoutFor`) — a give-back reading the row alone moved it away under the resumed worker.
  it('leaves the checkout to a /resume that started first, and holds back one that starts while it is given back', async () => {
    const { store, repo, path, id } = await readyTask();
    let going = true;
    let resumed: Promise<boolean> | undefined;
    const pool = { recycle: (): Promise<boolean> => { resumed = backs.settled(id).then(() => existsSync(path)); return Promise.resolve(false); } };
    const failed: unknown[] = [];
    const backs = createGiveBacks({ store, repo, pool, bus: createBus(), going: () => going, failed: (_, e) => failed.push(e) });
    // Each give-back is awaited only after what runs beside it is checked: the order and the hold are what this proves.
    const first = backs.ended(id);
    // One give-back at a time per repo, in the order asked: one asked after it answers once it has been through.
    expect(await givenBack(store, repo, { ...pool, bus: createBus() }, 'no such task')).toBeNull();
    await first;
    expect({ there: existsSync(path), row: board(store, id)?.worktree, resumed }).toEqual({ there: true, row: path, resumed: undefined });
    going = false;
    const second = backs.ended(id);
    await vi.waitFor(() => { expect(resumed).not.toBeUndefined(); }, WAIT);
    await second;
    // The run that asked while the checkout was being given back starts only once it is gone: it cuts its own.
    expect({ there: await resumed, row: board(store, id)?.worktree, failed }).toEqual({ there: false, row: '', failed: [] });
  });

  it('leaves a task still at work where it is', async () => {
    const paused = await readyTask();
    pausedAgain(paused);
    const pool = noSpare();
    expect(await givenBack(paused.store, paused.repo, { ...pool, bus: createBus() }, paused.id)).toBeNull();
    expect({ there: existsSync(paused.path), offered: pool.offered }).toEqual({ there: true, offered: [] });
  });

  it('runs a /resume after its checkout was given back, in a checkout of its branch at the tip it left', async () => {
    const repo = await tempRepo();
    const ran: { readonly cwd: string; readonly work: boolean }[] = [];
    const worker = adapterOf((o) => async function* send() {
      ran.push({ cwd: o.cwd, work: existsSync(join(o.cwd, 'WORK.md')) });
      if (ran.length === 1) await commitFiles(o.cwd, { 'WORK.md': 'the worker wrote this\n' }, 'work');
      yield toolEvent('Write', { file_path: 'WORK.md' });
      yield { type: 'output', output: emptyReport({ summary: 'wrote WORK.md', changes: [{ path: 'WORK.md', kind: 'added', note: '' }] }) };
    });
    const b = await bootPlanned(repo, [worker]);
    if (b.runner === null) throw new Error('this boot has no runner');
    await b.runner.run('1', 'write WORK.md', 'implement');
    // The run ended: its checkout is gone, its row points at none, and its branch holds the work.
    await vi.waitFor(() => {
      expect(board(b.store, '1')?.worktree).toBe('');
    }, WAIT);
    const branch = board(b.store, '1')?.branch ?? '';
    expect({ there: existsSync(ran[0]?.cwd ?? ''), work: git(repo, ['show', `${branch}:WORK.md`]) }).toEqual({ there: false, work: 'the worker wrote this\n' });
    const resumed = await b.runner.resume('1');
    await b.stop();
    expect({ resumed: resumed.ok || resumed.error, work: ran.map((r) => r.work) }).toEqual({ resumed: true, work: [false, true] });
  }, 60_000);
});

/** The 2026-09-05 break-it pass, four rows of one shape: the results loop said a merge, a drop or a push had
 *  gone a way it had not. Every one of them is git exiting 0, or git's own text, read as something else — so
 *  each of these drives the real command against a real repo rather than seeding a row. */
describe('/merge, /drop and /pr say what git actually did', () => {
  it('refuses a merge that would land nothing, and leaves the work on the board', async () => {
    const { repo, store, path, id } = await readyTask();
    // Merged by hand and then reverted: the branch is an ancestor of HEAD, so `git merge --no-ff` exits 0 with
    // "Already up to date." and makes no commit — while WORK.md is in no tree, before or after.
    git(repo, ['merge', '--ff-only', `feat/task-${id}`]);
    git(repo, ['revert', '--no-edit', 'HEAD']);
    const bus = createBus();
    const seen: string[] = [];
    bus.subscribe((e) => seen.push(e.type));
    const merged = await mergeTask({ store, bus }, repo, id);
    expect(merged.ok).toBe(false);
    expect(merged.ok ? '' : merged.error).toContain('nothing to merge');
    // Nothing announced, nothing taken away: the task is still there to take (R29 — the event rode the lie).
    expect(seen).not.toContain('task.merged');
    expect(existsSync(path)).toBe(true);
    expect(board(store, id)?.state).toBe('done');
  });

  it('names the branch it merged into, and refuses when there is no branch to name', async () => {
    const { repo, store, id } = await readyTask();
    const onto = git(repo, ['symbolic-ref', '--short', 'HEAD']).trim();
    git(repo, ['checkout', '-q', '--detach', 'HEAD']);
    const nowhere = await mergeTask({ store, bus: createBus() }, repo, id);
    expect(nowhere.ok).toBe(false);
    expect(nowhere.ok ? '' : nowhere.error).toContain('on no branch');
    git(repo, ['checkout', '-q', onto]);
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(git(repo, ['log', '-1', '--format=%B'])).toContain(`Briefy-Task: ${id}`);
  });

  it('still merges a task whose checkout was given back — the branch is the work', async () => {
    const { repo, store, path, id } = await readyTask();
    expect(await results.reclaim(store, repo, { id, kind: 'task', worktree: path, branch: `feat/task-${id}` }, { bus: createBus() })).toBe('gone');
    expect(existsSync(path)).toBe(false);
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(existsSync(join(repo, 'WORK.md'))).toBe(true);
  });

  // Play-test, 2026-09-30: a wrong-base worker's decisions outlived the work they were about.
  it('forgets the decisions a dropped task taught, and keeps its lessons and everyone else’s', async () => {
    const { store, id } = await readyTask();
    const keep = (text: string, kind: 'decision' | 'project', source: string): void => {
      store.insertMemory({ text, kind, source, provenance: 'worker', why: 'it ran 3 times' });
    };
    keep('unknown codes are skipped', 'decision', `task:${id}`);
    keep('tmpdir is a symlink on macOS', 'project', `task:${id}`);
    keep('fixed coupons stack', 'decision', 'task:99');
    const dropped = await dropTask({ store, bus: createBus() }, id);
    expect(dropped.ok ? dropped.value : '').toContain('forgot the decision it taught');
    const left = (kind: 'decision' | 'project'): readonly string[] => { const r = store.byKind(kind); return r.ok ? r.value.map((m) => m.text) : []; };
    expect(left('decision')).toEqual(['fixed coupons stack']);
    expect(left('project')).toEqual(['tmpdir is a symlink on macOS']);
  });

  it('drops a checkout that is already gone from disk, and stops pointing at it', async () => {
    const { store, path, id } = await readyTask();
    await rm(path, { recursive: true, force: true });
    const dropped = await dropTask({ store, bus: createBus() }, id);
    expect(dropped.ok).toBe(true);
    expect(dropped.ok ? dropped.value : '').not.toContain('fatal');
    expect(board(store, id)?.worktree).toBe('');
  });

  it('keeps a checkout whose branch cannot take its last commit, and gives that reason, not advice to remove it by hand', async () => {
    const r = await readyTask();
    commitMore(r.path);
    lockedBranch(r.path, branchOf(r));
    const dropped = await dropTask({ store: r.store, bus: createBus() }, r.id);
    expect(dropped.ok ? '' : dropped.error).toContain(`kept the checkout of task #${r.id} — ${branchOf(r)} did not take the checkout's last commit (`);
    expect([dropped.ok ? '' : dropped.error.includes('remove it yourself'), existsSync(r.path)]).toEqual([false, true]);
  });

  it('gives the reason a push failed, not the tail of the advice under it', async () => {
    const { repo, store, id } = await readyTask();
    const pushed = await prTask({ store, bus: createBus() }, repo, id);
    expect(pushed.ok).toBe(false);
    expect(pushed.ok ? '' : pushed.error).toContain('this repo has no remote named origin; nothing was pushed');
    expect(store.prOf(id)).toEqual(ok(null));
  });
});

// A kept rule is text the workers and the chat are told; Briefy's own merge reads none of its words.
describe('a kept rule on Briefy’s own merge', () => {
  it('holds nothing: a typed /merge under “never merge to main” lands', async () => {
    const { repo, store, id } = await readyTask();
    store.insertMemory({ kind: 'rule', text: 'never merge to main', source: 'test' });
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(board(store, id)?.state).toBe('merged');
  });
});

describe('a checkout holding work nobody committed is never reclaimed (R20 pass 7, B3)', () => {
  const UNCOMMITTED = 'UNCOMMITTED.md';

  /** Two dirty finished tasks on one card, with answers persisted as they are in the daemon. */
  const dirtyPair = async () => {
    const ready = await readyTask();
    const added = ready.store.addTask('another finished checkout', 'implement');
    if (!added.ok) throw added.error;
    const { w } = await workedCheckout(`feat/task-${added.value}`, { repo: ready.repo });
    expect(fakeDone(ready.store, added.value, { worktree: w.path, branch: w.branch, repo: ready.repo }).ok).toBe(true);
    for (const path of [ready.path, w.path]) writeFileSync(join(path, UNCOMMITTED), 'uncommitted work\n');
    const bus = createBus(() => ready.store.nextSeq());
    const alerts: Extract<Stamped, { type: 'task.alert' }>[] = [];
    bus.subscribe((e) => {
      ready.store.appendEvent(e);
      if (e.type === 'task.alert') alerts.push(e);
    });
    const asker = createAsker(bus);
    let back: ReturnType<typeof reclaimOnMerge> | undefined;
    onTestFinished(() => {
      back?.stop();
      asker.denyAll();
      vi.restoreAllMocks();
    });
    const attach = (): void => {
      back?.stop();
      back = reclaimOnMerge(ready.store, bus, ready.repo, { asker });
    };
    const nextCard = async () => {
      await vi.waitFor(() => { expect(asker.pending()).toHaveLength(1); }, WAIT);
      const card = asker.pending()[0];
      if (card === undefined) throw new Error('no cleanup card');
      return card;
    };
    return { ...ready, other: { id: added.value, path: w.path }, asker, alerts, attach, nextCard };
  };

  const LONG = 'abcdefghij'.repeat(8), SHOWN = 'abcdefghijabcdefghijabcdefghijabcdefghijabcd…';
  const BRIEF = ` \tShort\t  ${LONG}\nConstraint: ${'keep this out of the card '.repeat(10)}\nEvidence: ${'also private to the brief '.repeat(10)}`;
  /** The card's line on this row, with nothing of the brief's later lines anywhere on the card. */
  const labelOn = (text: string, row: string): string | undefined => {
    expect(text).not.toContain('Constraint:');
    expect(text).not.toContain('Evidence:');
    return text.split('\n').find((line) => line.startsWith(`${row}:`));
  };

  it('shows only a short label for a finished task, its name where it has one and else the start of its brief, and what its landing branch holds of each named path', async () => {
    const r = await dirtyPair();
    r.store.updateTask(r.id, { name: '', brief: BRIEF });
    r.store.updateTask(r.other.id, { name: `  Named\n\t ${LONG}`, brief: BRIEF, landsOn: 'main' });
    r.attach();
    const { text } = await r.nextCard();
    expect(labelOn(text, `task #${r.id} (done)`)).toBe(`task #${r.id} (done): Short ${SHOWN} — 1 file uncommitted: ${UNCOMMITTED} (${r.path})`);
    expect(labelOn(text, `task #${r.other.id} (done)`)).toBe(`task #${r.other.id} (done): Named ${SHOWN} — 1 file uncommitted: ${UNCOMMITTED} (${r.other.path}); ${UNCOMMITTED} is not on main`);
  });

  /** The cleanup card, once up, and its line on `row`. */
  const cardLineOf = async (r: Awaited<ReturnType<typeof dirtyPair>>, row: string): Promise<string | undefined> => {
    r.attach();
    return labelOn((await r.nextCard()).text, row);
  };

  // Held files are read whole (`status -z`): a name git would quote is named as it is, and its landed copy is found.
  it('names held files whose names git quotes as they are, and finds their copies on the landing branch', async () => {
    const r = await dirtyPair(), names = ['A -> b.md', 'Café.md', 'My Notes.md'];
    for (const name of names) writeFileSync(join(r.repo, name), 'kept on main\n');
    git(r.repo, ['add', '--', ...names]);
    git(r.repo, ['commit', '-q', '-m', 'the same files on main']);
    for (const name of names) writeFileSync(join(r.path, name), 'kept on main\n');
    r.store.updateTask(r.id, { name: 'Names', landsOn: 'main' });
    const sha = git(r.repo, ['log', '-1', '--format=%h']).trim(), same = (name: string): string => `${name} is on main, last changed there in ${sha}, and this checkout's copy is the same`;
    const row = `task #${r.id} (done)`;
    expect(await cardLineOf(r, row)).toBe(`${row}: Names — 4 files uncommitted: A -> b.md, Café.md, My Notes.md and 1 more (${r.path}); ${names.map(same).join('; ')}`);
  });

  it('shows only a short label for a finished goal', async () => {
    const r = await dirtyPair();
    const goal = r.store.addGoal(BRIEF);
    if (!goal.ok) throw goal.error;
    r.store.updateTask(r.id, { worktree: '' });
    r.store.updateGoal(goal.value, { state: 'merged', repo: r.repo, worktree: r.path, branch: `feat/task-${r.id}` });
    r.attach();
    const { text } = await r.nextCard();
    expect(labelOn(text, `goal ${goal.value} (merged)`)).toBe(`goal ${goal.value} (merged): Short ${SHOWN} — 1 file uncommitted: ${UNCOMMITTED} (${r.path})`);
  });

  it('says how each task ended: one you stopped is never called finished', async () => {
    const r = await dirtyPair();
    r.store.updateTask(r.id, { state: 'failed', summary: `${KILLED_BY_YOU}: stopped with /kill`, name: 'first' });
    r.store.updateTask(r.other.id, { state: 'failed', summary: 'its worker exited with code 1', name: 'second' });
    r.attach();
    const { text } = await r.nextCard();
    expect(text.split('\n')).toEqual([
      'Uncommitted files in 2 checkouts:',
      `task #${r.id} (stopped): first — 1 file uncommitted: ${UNCOMMITTED} (${r.path})`,
      `task #${r.other.id} (failed): second — 1 file uncommitted: ${UNCOMMITTED} (${r.other.path})`,
      'Keep or delete these checkouts?',
    ]);
  });

  it('shows the readable checkout when another checkout cannot be read', async () => {
    const r = await dirtyPair();
    const read = rulesFiles.rulesEditedIn;
    vi.spyOn(rulesFiles, 'rulesEditedIn').mockImplementation((path) =>
      path === r.path ? Promise.reject(new Error('checkout unreadable')) : read(path));
    r.attach();
    const readable = await r.nextCard();
    expect(readable.text).toContain('1 checkout');
    expect(readable.text).toContain(`task #${r.other.id} (done):`);
    expect(readable.text).not.toContain(`task #${r.id} `);
    expect(readable.questionId).toBe(`reclaim:${encodeURIComponent(r.repo)}:${r.other.id}`);
    expect(r.alerts.map((e) => [e.taskId, e.detail])).toEqual([[r.id, 'checkout cleanup failed: checkout unreadable']]);
  });

  it('deletes the other checkouts after a removal fails and offers the failed checkout again', async () => {
    const r = await dirtyPair();
    const reclaim = results.reclaim;
    const fault = vi.spyOn(results, 'reclaim').mockImplementation((store, repo, row, recycle) =>
      row.id === r.id && row.uncommitted === 'discard' ? Promise.resolve('refused') : reclaim(store, repo, row, recycle));
    r.attach();
    const card = await r.nextCard();
    expect(card.text).toContain('2 checkouts');
    expect(r.asker.answer(card.questionId, 'delete')).toBe(true);
    await vi.waitFor(() => { expect(board(r.store, r.other.id)?.worktree).toBe(''); }, WAIT);
    expect(existsSync(r.other.path)).toBe(false);
    expect(board(r.store, r.id)?.worktree).toBe(r.path);
    expect(readFileSync(join(r.path, UNCOMMITTED), 'utf8')).toBe('uncommitted work\n');
    expect(r.alerts.map((e) => e.detail).join('\n')).toContain(`could not remove checkout ${r.id} at ${r.path}`);
    fault.mockRestore();
    r.attach();
    const retry = await r.nextCard();
    expect(retry.text).toContain('1 checkout');
    expect(retry.questionId).toBe(`reclaim:${encodeURIComponent(r.repo)}:${r.id}`);
  });

  it('keeps a checkout whose task is resumed while its agreed removal waits', async () => {
    const r = await dirtyPair(), held = Promise.withResolvers<undefined>();
    r.attach();
    const card = await r.nextCard(), removal = vi.spyOn(results, 'reclaim'), turn = oneAtATime(r.path, () => held.promise);
    expect(r.asker.answer(card.questionId, 'delete')).toBe(true);
    await vi.waitFor(() => { expect(removal.mock.calls.map(([, , row]) => row.id)).toContain(r.id); }, WAIT);
    r.store.updateTask(r.id, { state: 'running' });
    held.resolve(undefined);
    await turn;
    await vi.waitFor(() => { expect(board(r.store, r.other.id)?.worktree).toBe(''); }, WAIT);
    expect(readFileSync(join(r.path, UNCOMMITTED), 'utf8')).toBe('uncommitted work\n');
    expect([board(r.store, r.id)?.worktree, r.alerts]).toEqual([r.path, []]);
  });

  /** A worker that writes a file, commits nothing, and waits to be stopped — what a task `/kill g1` stops mid-leg
   *  leaves in its checkout, and what the kill tells the user stays. */
  const leavesWork = (): WorkerAdapter =>
    stoppableWorker(async function* send(stopped, o) {
      writeFileSync(join(o.cwd, UNCOMMITTED), 'two hours of a worker, never committed\n');
      yield toolEvent('Write', { file_path: UNCOMMITTED });
      await stopped;
    });

  it('keeps a killed goal’s task checkout and its uncommitted file past the wait, and counts it', async () => {
    const b = await bootPlanned(await tempRepo(), [leavesWork()]);
    const goalId = approvedGoal(b, 'write the file', { tasks: [{ line: 'write the file', mode: 'implement', depends_on: [] }] });
    const task = (): ReturnType<typeof board> => {
      const rows = b.store.tasks();
      return rows.ok ? rows.value.find((r) => r.goalId === goalId) : undefined;
    };
    await vi.waitFor(() => {
      expect(existsSync(join(task()?.worktree ?? '/nowhere', UNCOMMITTED))).toBe(true);
    }, WAIT);
    expect(b.tasks.kill(goalId, 'user').ok).toBe(true);
    await vi.waitFor(() => {
      expect(task()?.summary).toContain('killed by you');
    }, WAIT);
    // The goal's stop is one step of the user's: each task's stop says it was the goal's, so ^Z never restarts one alone.
    expect([task()?.stopBy, b.store.events(task()?.id ?? '', 5, ['task.failed'])]).toMatchObject(['goal', { ok: true, value: [{ stop: { by: 'goal' } }] }]);
    const checkout = task()?.worktree ?? '';

    // Seven days on, the sweep reaches the goal and every task of it: the goal's own clean checkout goes, and the
    // killed task's stays, still on its row, with the file in it.
    const swept = await reclaimSpent(b.store, b.repo, afterTheWait());
    expect(existsSync(join(checkout, UNCOMMITTED))).toBe(true);
    expect(task()?.worktree).toBe(checkout);
    expect(swept).toEqual({ swept: 1, kept: 1, checkouts: [{ id: task()?.id, kind: 'task', path: checkout }] });
    await b.stop();
  });

  it('keeps a merged task’s checkout that still holds an uncommitted file, on the merge and on every sweep after', async () => {
    const { repo, store, path, id } = await readyTask();
    writeFileSync(join(path, UNCOMMITTED), 'left behind after the commit\n');
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(existsSync(join(path, UNCOMMITTED))).toBe(true);
    expect(await reclaimSpent(store, repo)).toEqual({ swept: 0, kept: 1, checkouts: [{ id, kind: 'task', path }] });
    expect(existsSync(join(path, UNCOMMITTED))).toBe(true);
    expect(board(store, id)?.worktree).toBe(path);
  });

  it('asks once about dirty finished checkouts, remembers keep across restart, and deletes only the newly listed checkout', async () => {
    const { repo, store, path, id } = await readyTask();
    writeFileSync(join(path, UNCOMMITTED), 'keep this work\n');
    const cards: Extract<Stamped, { type: 'question.asked' }>[] = [];
    const cardAt = (index: number): (typeof cards)[number] => {
      const card = cards[index];
      if (card === undefined) throw new Error(`no card at ${String(index)}`);
      return card;
    };
    const alerts: string[] = [];
    const addDirty = async (line: string, kind: 'implement' | 'review' = 'implement'): Promise<{ readonly id: string; readonly path: string; readonly branch: string; readonly tip: string }> => {
      const filed = store.addTask(line, kind);
      if (!filed.ok) throw filed.error;
      const branch = `feat/task-${filed.value}`;
      const { w } = await workedCheckout(branch, { repo });
      writeFileSync(join(w.path, 'LAST.md'), 'last committed work\n');
      git(w.path, ['add', 'LAST.md']);
      git(w.path, ['commit', '-qm', 'last commit']);
      const tip = git(w.path, ['rev-parse', 'HEAD']).trim();
      if (kind === 'review') git(w.path, ['checkout', '-q', '--detach']);
      writeFileSync(join(w.path, 'NEW.md'), 'discard this work\n');
      expect(fakeDone(store, filed.value, { worktree: w.path, branch: kind === 'review' ? null : branch, repo }).ok).toBe(true);
      return { id: filed.value, path: w.path, branch, tip };
    };
    const attach = (): { readonly asker: ReturnType<typeof createAsker>; readonly stop: () => void; readonly merge: () => void } => {
      const bus = createBus(() => store.nextSeq());
      bus.subscribe((e) => {
        const recorded = store.appendEvent(e);
        if (!recorded.ok) alerts.push(`event recording failed: ${recorded.error.message}`);
        if (e.type === 'question.asked') cards.push(e);
        if (e.type === 'task.alert' && e.kind === 'reclaim') alerts.push(e.detail);
      });
      const asker = createAsker(bus);
      const back = reclaimOnMerge(store, bus, repo, { asker });
      return { asker, stop: back.stop, merge: () => { bus.emit({ type: 'task.merged', taskId: id, branch: `feat/task-${id}`, files: [], auto: true }); } };
    };
    let live = attach();
    const waitForCards = async (count: number): Promise<void> => {
      // The merge scan queues real Git reads; wait for that sweep before observing its asynchronous card.
      await reclaimSpent(store, repo);
      await vi.waitFor(() => { expect(alerts).toEqual([]); expect(cards).toHaveLength(count); }, WAIT);
    };
    const closeUnanswered = async (): Promise<void> => {
      expect(live.asker.denyAll()).toBe(1);
      await reclaimSpent(store, repo);
      expect(alerts).toEqual([]);
      expect(board(store, id)?.worktree).toBe(path);
    };
    try {
      await waitForCards(1);
      const first = cardAt(0);
      expect(first.text).toContain(`task #${id}`);
      expect(first.text).toContain('add a file');
      expect(first.text).toContain(UNCOMMITTED);
      expect(first.text).toContain('1 file');
      expect(first.text).toContain('1 checkout');
      expect(first.options).toEqual(['keep', 'delete']);
      expect(first.consequences?.['delete']).toContain('branch');
      expect(first.consequences?.['delete']).toContain('uncommitted');
      live.merge();
      await reclaimSpent(store, repo);
      expect(cards).toHaveLength(1);
      expect(live.asker.pending()).toHaveLength(1);
      await closeUnanswered();
      live.merge();
      await waitForCards(2);
      expect(cardAt(1).questionId).toBe(first.questionId);
      await closeUnanswered();
      live.stop();
      live = attach();
      await waitForCards(3);
      expect(cardAt(2).questionId).toBe(first.questionId);
      expect(live.asker.answer(cardAt(2).questionId, 'keep')).toBe(true);
      live.merge();
      await reclaimSpent(store, repo);
      expect({ worktree: board(store, id)?.worktree, file: readFileSync(join(path, UNCOMMITTED), 'utf8') }).toEqual({ worktree: path, file: 'keep this work\n' });
      live.stop();
      live = attach();
      await reclaimSpent(store, repo);
      expect(cards).toHaveLength(3);
      expect(live.asker.pending()).toHaveLength(0);
      for (const patch of [{ state: 'running' }, { state: 'paused' }, { state: 'queued' }]) {
        store.updateTask(id, patch);
        expect(await reclaimSpent(store, repo)).toEqual(NONE);
      }
      // Merged rooms participate in the sweep again, but their uncommitted work stays and is never on a card.
      store.updateTask(id, { state: 'merged', room: 'session' });
      expect(await reclaimSpent(store, repo)).toEqual({ swept: 0, kept: 1, checkouts: [{ id, kind: 'task', path }] });
      expect(fakeDone(store, id, { room: '' }).ok).toBe(true);
      const review = await addDirty('a review with uncommitted scratch', 'review');
      const fresh = await addDirty('a newly finished task');
      const resumed = await addDirty('resumes before the answer');
      live.merge();
      await waitForCards(4);
      const last = cardAt(3);
      expect(last.text).toContain('3 checkouts');
      expect(last.text).toContain(`task #${review.id}`);
      expect(last.text).toContain('a review with uncommitted scratch');
      expect(last.text).toContain(`task #${fresh.id}`);
      expect(last.text).toContain('a newly finished task');
      expect(last.text).toContain('NEW.md');
      expect(last.text).not.toContain(UNCOMMITTED);
      for (const state of ['queued', 'running', 'paused']) expect(store.updateTask(resumed.id, { state }).ok).toBe(true);
      expect(live.asker.answer(last.questionId, 'delete')).toBe(true);
      await vi.waitFor(() => { expect(alerts).toEqual([]); expect(board(store, fresh.id)?.worktree).toBe(''); }, WAIT);
      expect(existsSync(fresh.path)).toBe(false);
      expect(git(repo, ['rev-parse', fresh.branch]).trim()).toBe(fresh.tip);
      expect(board(store, review.id)?.branch).toBeNull();
      expect(board(store, review.id)?.worktree).toBe('');
      expect(existsSync(review.path)).toBe(false);
      expect(board(store, resumed.id)?.worktree).toBe(resumed.path);
      expect(readFileSync(join(resumed.path, 'NEW.md'), 'utf8')).toBe('discard this work\n');
      expect(existsSync(join(path, UNCOMMITTED))).toBe(true);
      live.merge();
      await reclaimSpent(store, repo);
      expect(cards).toHaveLength(4);
      expect(alerts).toEqual([]);
      const invalid = await addDirty('refuse an unsupported answer');
      live.merge();
      await waitForCards(5);
      expect(live.asker.answer(cardAt(4).questionId, 'erase')).toBe(true);
      await vi.waitFor(() => { expect(alerts).toEqual(['checkout cleanup failed: unsupported checkout answer: erase; nothing deleted']); }, WAIT);
      expect(board(store, invalid.id)?.worktree).toBe(invalid.path);
      expect(readFileSync(join(invalid.path, 'NEW.md'), 'utf8')).toBe('discard this work\n');
    } finally {
      live.stop();
    }
  });

  /** A repo as the R20 review found them: `node_modules/` ignored with the slash, which means a directory, so the
   *  link Briefy makes in a checkout is untracked; and an AGENTS.md of the team's own, tracked, which Briefy writes
   *  its rules into. git counts the link as uncommitted, and is told to leave the rules file alone (row 52); neither
   *  is the worker's. */
  const withBriefysOwnFiles = (repo: string): void => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(repo, 'AGENTS.md'), 'the team wrote this\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'the team files']);
    mkdirSync(join(repo, 'node_modules', 'left-pad'), { recursive: true });
  };

  it('gives back a checkout whose only changes are Briefy’s own — the linked node_modules and a rules file it rewrote', async () => {
    const { repo, store, path, id } = await readyTask({ before: withBriefysOwnFiles });
    const seen = git(path, ['status', '--porcelain']);
    // A folder of package links since 2026-10-13 (`deps.ts linkInto`): `node_modules/` ignores it, as the link it was did not.
    expect(seen).not.toContain('node_modules');
    expect(readlinkSync(join(path, 'node_modules', 'left-pad'))).toBe(join(repo, 'node_modules', 'left-pad'));
    expect(seen).not.toContain('AGENTS.md');
    expect(readFileSync(join(path, 'AGENTS.md'), 'utf8')).toContain('the team wrote this');
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(board(store, id)?.worktree).toBe('');
    // The link went, and never what it pointed at.
    expect(existsSync(join(repo, 'node_modules', 'left-pad'))).toBe(true);
  });

  it('gives Briefy’s files back without running a hook the worker planted in its checkout', async () => {
    // A repo on husky's shape keeps its hooks in the tree, so the checkout's own copy is the one git runs — and
    // an ignored file there is one the worker can write. The daemon is not jailed (R20 pass 7 review).
    const outside = join(await tempRepo(), 'RAN-OUTSIDE-THE-JAIL');
    const { repo, store, path, id } = await readyTask({
      before: (r) => {
        withBriefysOwnFiles(r);
        git(r, ['config', 'core.hooksPath', '.hooks']);
        writeFileSync(join(r, '.gitignore'), 'node_modules/\n.hooks/\n');
        git(r, ['commit', '-qam', 'hooks live in the tree']);
      },
    });
    mkdirSync(join(path, '.hooks'), { recursive: true });
    writeFileSync(join(path, '.hooks', 'post-checkout'), `#!/bin/sh\ntouch '${outside}'\n`, { mode: 0o755 });
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(existsSync(outside)).toBe(false);
  });

  it('keeps one that also holds the worker’s own uncommitted file, with Briefy’s files in it left as they were', async () => {
    const { repo, store, path, id } = await readyTask({ before: withBriefysOwnFiles });
    writeFileSync(join(path, UNCOMMITTED), 'not committed\n');
    const rules = readFileSync(join(path, 'AGENTS.md'), 'utf8');
    expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
    expect(existsSync(join(path, UNCOMMITTED))).toBe(true);
    expect(readlinkSync(join(path, 'node_modules', 'left-pad'))).toBe(join(repo, 'node_modules', 'left-pad'));
    expect(readFileSync(join(path, 'AGENTS.md'), 'utf8')).toBe(rules);
  });

  // R20 pass 7: a rules file is Briefy's to reset only while it holds what Briefy wrote. A worker asked to improve
  // its own rules writes there, and the give-back reset it — tracked, back to the team's; untracked, with the checkout.
  it('keeps a checkout whose rules file the worker edited, tracked or not, on the merge and on the sweep after', async () => {
    for (const [name, before] of [['AGENTS.md', withBriefysOwnFiles], ['GEMINI.md', undefined]] as const) {
      const { repo, store, path, id } = await readyTask(before === undefined ? {} : { before });
      const edited = `${readFileSync(join(path, name), 'utf8')}- a rule the worker added\n`;
      writeFileSync(join(path, name), edited);
      expect((await mergeTask({ store, bus: createBus() }, repo, id)).ok).toBe(true);
      expect(readFileSync(join(path, name), 'utf8')).toBe(edited);
      expect(await reclaimSpent(store, repo)).toEqual({ swept: 0, kept: 1, checkouts: [{ id, kind: 'task', path }] });
      expect(board(store, id)?.worktree).toBe(path);
    }
  });

  // Wave 5, "ways out": one `/drop` throws the work away everywhere it went, and says how to get the last commit back.
  it('drops a pushed task in one step: PR closed, branch gone here and on origin, checkout and scratch removed, tip kept', async () => {
    const { repo, store, path, id } = await readyTask();
    const branch = `feat/task-${id}`, origin = bareOrigin(repo), url = 'https://github.com/acme/app/pull/7', asked: string[][] = [];
    git(repo, ['push', '-q', 'origin', branch]);
    const tip = git(repo, ['rev-parse', branch]).trim(), scratch = scratchFiles.scratchOf(path).dir;
    mkdirSync(scratch, { recursive: true });
    store.keepPr(id, { repo, number: 7, url, branch, base: 'main', pushed: tip, state: 'open' });
    const gh: Gh = (_cwd, args) => { asked.push([...args]); return Promise.resolve(ok('')); };
    const dropped = await dropTask({ store, bus: createBus(), gh }, id);
    expect(dropped.ok ? dropped.value : dropped.error).toContain(`PR #7 closed · ${branch} deleted on origin · ${branch} deleted — \`git branch ${branch} refs/briefy/dropped/${id}\` brings it back`);
    expect(asked).toEqual([['pr', 'close', url]]);
    const pr = store.prOf(id);
    expect(pr.ok ? pr.value?.state : 'unread').toBe('closed');
    expect([git(origin, ['branch', '--list', branch]), git(repo, ['branch', '--list', branch])]).toEqual(['', '']);
    expect([existsSync(path), existsSync(scratch)]).toEqual([false, false]);
    expect(git(repo, ['rev-parse', `refs/briefy/dropped/${id}`]).trim()).toBe(tip);
  });

  it('drops a goal whole: every task’s branch, the goal’s own branch, and the files and installs of each', async () => {
    const r = await readyTask();
    const goal = r.store.addGoal('ship both halves'), other = r.store.addTask('the other half', 'implement');
    if (!goal.ok || !other.ok) throw new Error('no rows');
    const branches = [`feat/task-${r.id}`, 'feat/other-half', 'feat/ship-both-halves'];
    for (const b of branches.slice(1)) git(r.repo, ['branch', b, branches[0] ?? '']);
    r.store.updateTask(r.id, { goalId: goal.value });
    expect(r.store.updateTask(other.value, { goalId: goal.value, branch: 'feat/other-half', repo: r.repo, state: 'failed' }).ok).toBe(true);
    r.store.updateGoal(goal.value, { state: 'dropped', repo: r.repo, branch: 'feat/ship-both-halves' });
    const files = vi.spyOn(scratchFiles, 'dropGoalFiles').mockResolvedValue();
    try {
      const dropped = await dropTask({ store: r.store, bus: createBus() }, goal.value);
      expect(dropped.ok ? dropped.value.split('\n').length : dropped.error).toBe(branches.length);
      expect(branches.map((b) => git(r.repo, ['branch', '--list', b]))).toEqual(['', '', '']);
      expect(existsSync(r.path)).toBe(false);
      expect(files.mock.calls.map(([id]) => id)).toEqual([r.id, other.value, goal.value]);
    } finally { files.mockRestore(); }
  });

  it('stops unfinished work as /kill does, waits for it to end, then drops it', async () => {
    const { store, path, id } = await readyTask();
    for (const state of ['queued', 'running']) expect(store.updateTask(id, { state }).ok).toBe(true);
    const bus = createBus(), asked: string[] = [];
    const kill: TaskControls['kill'] = (taskId, by, door = '') => {
      asked.push(`${taskId} ${by} ${door}`);
      setImmediate(() => { store.updateTask(taskId, { state: 'failed' }); bus.emit({ type: 'task.alert', taskId, kind: 'kill', detail: 'stopped' }); });
      return ok(`task #${taskId} is asked to stop`);
    };
    const dropped = await dropTask({ store, bus, tasks: { kill } }, id);
    expect(asked).toEqual([`${id} user /drop`]);
    expect(dropped.ok ? dropped.value : dropped.error).toContain('checkout removed');
    expect(existsSync(path)).toBe(false);
  });

  it('takes a dropped task off the board with what waited on it, on its row and on the bus', async () => {
    const { store, id } = await readyTask();
    const waiter = store.addTask('what comes after', 'implement');
    if (!waiter.ok) throw waiter.error;
    expect(store.updateTask(id, { state: 'failed' }).ok).toBe(true);
    expect(store.updateTask(waiter.value, { state: 'blocked', dependsOn: JSON.stringify([id]) }).ok).toBe(true);
    const bus = createBus(), left: unknown[] = [];
    bus.subscribe((e) => { if (e.type === 'task.dismissed') left.push([e.taskId, e.by]); });
    const dropped = await dropTask({ store, bus }, id);
    expect(dropped.ok ? dropped.value : dropped.error).toContain(`left the crew with the 1 task waiting for it (#${waiter.value})`);
    expect([id, waiter.value].map((one) => (board(store, one)?.dismissedAt ?? 0) > 0)).toEqual([true, true]);
    expect(left).toEqual([[id, 'owner'], [waiter.value, undefined]]);
    // Dropped again, it has left already: nothing is said twice.
    expect((await dropTask({ store, bus }, id)).ok).toBe(true);
    expect(left).toHaveLength(2);
  });

  it('refuses a /drop of a checkout with uncommitted work, and says why', async () => {
    const { store, path, id } = await readyTask();
    writeFileSync(join(path, UNCOMMITTED), 'not committed\n');
    const dropped = await dropTask({ store, bus: createBus() }, id);
    expect(dropped.ok).toBe(false);
    expect(dropped.ok ? '' : dropped.error).toContain(`uncommitted work: ${UNCOMMITTED}`);
    expect(existsSync(join(path, UNCOMMITTED))).toBe(true);
    expect(board(store, id)?.dismissedAt).toBe(0);
  });

  /** A finished task whose checkout holds a file no commit has, and `/drop` of it with its card answered by `answer`. */
  const droppedHolding = async (answer: (path: string) => string) => {
    const r = await readyTask(), cards: string[] = [];
    writeFileSync(join(r.path, UNCOMMITTED), 'not committed\n');
    const asker = { ask: (text: string) => { cards.push(text); return Promise.resolve(answer(r.path)); } };
    return { ...r, cards, dropped: await dropTask({ store: r.store, bus: createBus(), asker }, r.id) };
  };

  it('asks before a /drop deletes files no commit has, naming them, and deletes them only on your word', async () => {
    const kept = await droppedHolding(() => 'keep');
    expect(kept.cards).toEqual([expect.stringContaining(`holds 1 file no commit has: ${UNCOMMITTED}`)]);
    expect([kept.dropped.ok, existsSync(join(kept.path, UNCOMMITTED)), board(kept.store, kept.id)?.dismissedAt]).toEqual([false, true, 0]);
    const gone = await droppedHolding(() => 'delete');
    expect(gone.dropped.ok ? gone.dropped.value : gone.dropped.error).toContain('checkout removed');
    expect([gone.cards.length, existsSync(gone.path), (board(gone.store, gone.id)?.dismissedAt ?? 0) > 0]).toEqual([1, false, true]);
  });

  it('keeps them where the phone that said delete was cut off since', async () => {
    const r = await readyTask();
    writeFileSync(join(r.path, UNCOMMITTED), 'not committed\n');
    const asker = { ask: (_text: string, _options: readonly string[], extra?: Parameters<Asker['ask']>[2]) => { extra?.answeredOff?.(() => CUT_OFF); return Promise.resolve('delete'); } };
    expect(await dropTask({ store: r.store, bus: createBus(), asker }, r.id)).toEqual(err(CUT_OFF));
    expect([existsSync(join(r.path, UNCOMMITTED)), board(r.store, r.id)?.dismissedAt]).toEqual([true, 0]);
  });

  it('keeps a checkout whose files changed while the card was up: the word was for the files it named', async () => {
    const late = await droppedHolding((path) => { writeFileSync(join(path, 'later.md'), 'since the card\n'); return 'delete'; });
    expect(late.dropped.ok ? '' : late.dropped.error).toContain('later.md');
    expect([UNCOMMITTED, 'later.md'].map((file) => existsSync(join(late.path, file)))).toEqual([true, true]);
  });

  it('names what no commit has on /diff and on a /merge with nothing to land, and offers no /drop over it', async () => {
    const { store, repo, path, id } = await readyTask();
    // Its worker committed nothing: the branch is where it was cut.
    git(path, ['reset', '-q', '--hard', 'HEAD~1']);
    const clean = await mergeTask({ store, bus: createBus() }, repo, id);
    expect(clean.ok ? '' : clean.error).toContain(`/drop ${id} throws it away`);
    writeFileSync(join(path, UNCOMMITTED), 'not committed\n');
    const left = `1 file uncommitted in its worktree, so a merge leaves it out: ${UNCOMMITTED}`;
    const shown = await diffOf(store, repo, id);
    expect(shown.ok ? shown.value : shown.error).toContain(`${left} (${path})`);
    const pane = await hunksAnswer(store, repo, { taskId: id });
    expect(pane.ok ? pane.value.uncommitted : pane.error).toEqual([UNCOMMITTED]);
    const merged = await mergeTask({ store, bus: createBus() }, repo, id);
    expect(merged.ok ? '' : merged.error).toContain(left);
    expect(merged.ok ? '' : merged.error).not.toContain('/drop');
  });
});

// `git worktree remove` deletes what git ignores without a word, and the uncommitted-work check never counts it: an
// `.env` a task was asked to write, an `out/` folder, a film went with the checkout (`workers/ignored-aside.ts`).
describe('what git ignores that a task made outlives its checkout', () => {
  const TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# a cache\n';
  /** A finished task in a repo that ignores what tasks make: your `.env` and an install there from the cut (a room's
   *  start copies the one, the cut links the other), and after the work a new `.env.local`, a film in `out/`, a link to
   *  your `.env`, a package installed into the linked `node_modules`, a virtualenv beside its lockfile, one beside none,
   *  and a tagged cache. */
  const madeIgnored = async (): Promise<Ready> => {
    const r = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, '.gitignore'), '.env*\nout/\nnode_modules/\n.venv/\nvenv/\ntarget/\nlatest\n.next/\n');
      writeFileSync(join(repo, '.worktreeinclude'), '.env\n');
      writeFileSync(join(repo, 'package-lock.json'), '{}\n');
      writeFileSync(join(repo, 'uv.lock'), 'version = 1\n');
      git(repo, ['add', '.gitignore', '.worktreeinclude', 'package-lock.json', 'uv.lock']);
      git(repo, ['commit', '-qm', 'ignore what tasks make']);
      writeFileSync(join(repo, '.env'), 'SECRET=yours\n');
      mkdirSync(join(repo, 'node_modules', 'left-pad'), { recursive: true });
      writeFileSync(join(repo, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    } });
    expect(await copyIncluded(r.repo, r.path)).toEqual({ copied: ['.env'], left: [] });
    const at = (rel: string): string => join(r.path, rel);
    for (const dir of ['out/clips', 'node_modules/new-pkg', '.venv/bin', 'venv/bin', 'target/debug']) mkdirSync(at(dir), { recursive: true });
    writeFileSync(at('.env.local'), 'MADE=by the task\n');
    writeFileSync(at('out/clips/demo.mp4'), Buffer.alloc(2048));
    symlinkSync(join(r.repo, '.env'), at('latest'));
    writeFileSync(at('node_modules/new-pkg/index.js'), 'module.exports = 2;\n');
    writeFileSync(at('.venv/bin/python'), '');
    writeFileSync(at('venv/bin/pip'), 'installed by hand');
    writeFileSync(at('target/CACHEDIR.TAG'), TAG);
    writeFileSync(at('target/debug/app'), 'built');
    return r;
  };

  /** A bus, and everything said on it. */
  const heard = (): { readonly bus: ReturnType<typeof createBus>; readonly seen: Stamped[] } => {
    const bus = createBus(), seen: Stamped[] = [];
    bus.subscribe((e) => { seen.push(e); });
    return { bus, seen };
  };

  /** The folder a line about what was kept names. */
  const folderIn = (line: string): string => line.slice(line.indexOf(' in ') + ' in '.length, line.indexOf(': '));
  /** The checkout removed as the pool discards one: whether it went, and what was said. */
  const discarded = async (r: Ready): Promise<{ readonly ok: boolean; readonly said: readonly string[] }> => {
    const said: string[] = [], w: Worktree = { path: r.path, repo: r.repo, branch: branchOf(r), base: '' };
    const gone = await removeWorktree(w, { uncommitted: 'discard', said: (line) => { said.push(line); } });
    return { ok: gone.ok, said };
  };

  /** The one note a give-back said of the task, and the folder it names. */
  const noted = (seen: readonly Stamped[], id: string): { readonly detail: string; readonly folder: string } => {
    const notes = seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kept' && e.taskId === id ? [e.detail] : []));
    expect(notes).toHaveLength(1);
    const detail = notes[0] ?? '';
    return { detail, folder: folderIn(detail) };
  };

  /** The task merged, and the one note its give-back said. */
  const mergedNote = async (r: Ready): Promise<{ readonly detail: string; readonly folder: string }> => {
    const { bus, seen } = heard();
    expect((await mergeTask({ store: r.store, bus }, r.repo, r.id)).ok).toBe(true);
    return noted(seen, r.id);
  };

  /** What the folder holds, the link read as a link, and whether it is its owner's alone. */
  const keptIn = (folder: string, repo: string): unknown => ({
    names: readdirSync(folder).toSorted(),
    film: statSync(join(folder, 'out/clips/demo.mp4')).size,
    env: readFileSync(join(folder, '.env.local'), 'utf8'),
    link: lstatSync(join(folder, 'latest')).isSymbolicLink() && readlinkSync(join(folder, 'latest')) === join(repo, '.env'),
    yours: readFileSync(join(repo, '.env'), 'utf8'),
    mode: statSync(folder).mode & 0o777,
  });
  const KEPT = { names: ['.env.local', 'latest', 'out', 'venv'], film: 2048, env: 'MADE=by the task\n', link: true, yours: 'SECRET=yours\n', mode: 0o700 };

  it('moves them aside as a merged task’s checkout goes, names them and where, and leaves what was there at the cut and what is remade', async () => {
    const r = await madeIgnored();
    const { detail, folder } = await mergedNote(r);
    expect(existsSync(r.path)).toBe(false);
    expect(keptIn(folder, r.repo)).toEqual(KEPT);
    expect(detail.startsWith('kept 4 files git ignores (')).toBe(true);
    expect(detail.endsWith(`: .env.local, latest, out, venv · not kept: .venv/ (a dependency install, made again from uv.lock), target/ (a cache by its CACHEDIR.TAG)`)).toBe(true);
  });

  // You locked the checkout to look at it, so git refuses to remove it: it stays as you left it, with what was set aside.
  it('puts them back where git refuses to remove the checkout, and says it stays', async () => {
    const r = await madeIgnored(), { bus, seen } = heard();
    git(r.repo, ['worktree', 'lock', r.path]);
    mkdirSync(paths.setAside, { recursive: true });
    const before = readdirSync(paths.setAside);
    expect((await mergeTask({ store: r.store, bus }, r.repo, r.id)).ok).toBe(true);
    const notes = seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kept' && e.taskId === r.id ? [e.detail] : []));
    const back = ['.env.local', 'out/clips/demo.mp4', 'latest', 'venv/bin/pip'].filter((rel) => lstatSync(join(r.path, rel), { throwIfNoEntry: false }) !== undefined);
    expect({ back, said: notes.slice(1).map((n) => n.replace(/ \(.*\)/u, '')), folders: readdirSync(paths.setAside).filter((f) => !before.includes(f)) })
      .toEqual({ back: ['.env.local', 'out/clips/demo.mp4', 'latest', 'venv/bin/pip'], said: [`${r.path} stays: what was set aside is back in it`], folders: [] });
  });

  // The room's start copied your `.env` in, and the task was asked to add a line to it: the copy is its work now.
  it('keeps a file there from the cut that the task changed, and leaves yours as it was', async () => {
    const r = await madeIgnored();
    writeFileSync(join(r.path, '.env'), 'SECRET=yours\nDATABASE_URL=added by the task\n');
    const { detail, folder } = await mergedNote(r);
    expect({ kept: readFileSync(join(folder, '.env'), 'utf8'), yours: readFileSync(join(r.repo, '.env'), 'utf8'), said: detail.includes(': .env, .env.local, latest, out, venv · not kept') })
      .toEqual({ kept: 'SECRET=yours\nDATABASE_URL=added by the task\n', yours: 'SECRET=yours\n', said: true });
  });

  it('keeps the histories that Aider wrote in the checkout, left out of the change as its session leaves them', async () => {
    const r = await madeIgnored(), histories = { '.aider.chat.history.md': '# the conversation\n', '.aider.input.history': '+what was typed\n' };
    expect(await excludeOwnFiles(r.path, Object.keys(histories))).toBe(true);
    for (const [name, text] of Object.entries(histories)) writeFileSync(join(r.path, name), text);
    const { detail, folder } = await mergedNote(r);
    expect({ gone: !existsSync(r.path), kept: Object.keys(histories).map((name) => readFileSync(join(folder, name), 'utf8')), said: detail.includes(': .aider.chat.history.md, .aider.input.history, .env.local, latest, out, venv · not kept') })
      .toEqual({ gone: true, kept: Object.values(histories), said: true });
  });

  it('keeps nothing of Briefy’s plugin for a Goose tab that ended with the machine', async () => {
    const r = await madeIgnored(), plugin = join(r.path, PLUGINS, `${PLUGIN}${randomUUID()}`);
    expect(await excludeOwnFiles(r.path, [PLUGIN_LINE])).toBe(true);
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, 'hooks.json'), '{}');
    const { detail, folder } = await mergedNote(r);
    expect({ gone: !existsSync(r.path), kept: existsSync(join(folder, '.agents')), said: detail.includes('.agents') }).toEqual({ gone: true, kept: false, said: false });
  });

  // A build's output git ignores whole, thousands of files a build makes again, is not kept with each checkout.
  it('leaves a bulk folder the task built, and says why', async () => {
    const r = await madeIgnored();
    mkdirSync(join(r.path, '.next', 'cache'), { recursive: true });
    for (let n = 0; n < 1_000; n += 1) writeFileSync(join(r.path, '.next', 'cache', `chunk-${String(n)}.js`), '');
    const { detail, folder } = await mergedNote(r);
    expect({ kept: readdirSync(folder).toSorted(), said: detail.endsWith(' · not kept: .next/ (a bulk folder, more than 1,000 files and folders), .venv/ (a dependency install, made again from uv.lock), target/ (a cache by its CACHEDIR.TAG)') })
      .toEqual({ kept: KEPT.names, said: true });
  });

  // Git does not look for what it ignores inside a new folder that also holds a file it does not ignore.
  it('moves aside what git ignores inside a new folder beside uncommitted work, as a discarding removal takes the checkout', async () => {
    const r = await madeIgnored();
    mkdirSync(join(r.path, 'deploy', 'out'), { recursive: true });
    writeFileSync(join(r.path, 'deploy', 'notes.txt'), 'nobody committed this\n');
    writeFileSync(join(r.path, 'deploy', '.env'), 'MADE=for the deploy\n');
    writeFileSync(join(r.path, 'deploy', 'out', 'plan.txt'), 'built');
    const { ok: removed, said } = await discarded(r), [line = ''] = said, folder = folderIn(line);
    expect({ removed, said: said.length, gone: !existsSync(r.path), deploy: readdirSync(join(folder, 'deploy')).toSorted(), env: readFileSync(join(folder, 'deploy', '.env'), 'utf8'), out: readdirSync(join(folder, 'deploy', 'out')), named: ['deploy/.env', 'deploy/out'].every((p) => line.split(': ')[1]?.split(' · ')[0]?.split(', ').includes(p)) })
      .toEqual({ removed: true, said: 1, gone: true, deploy: ['.env', 'out'], env: 'MADE=for the deploy\n', out: ['plan.txt'], named: true });
  });

  /** A repo of its own at `name` in the checkout, one commit in it, and an ignored file beside. */
  const repoInside = (r: Ready, name: string): void => {
    const at = join(r.path, name);
    mkdirSync(at, { recursive: true });
    git(at, ['init', '-q']);
    for (const [file, text] of [['.gitignore', '.env\n'], ['index.ts', 'export {};\n'], ['.env', 'MADE=inside\n']] as const) writeFileSync(join(at, file), text);
    git(at, ['add', '-A']);
    git(at, [...WHO, 'commit', '-q', '-m', 'inside']);
  };
  const WHO = ['-c', 'user.name=t', '-c', 'user.email=t@example.test'];
  const INSIDE = ['.env', '.git', '.gitignore', 'index.ts'];
  /** That repo committed by the checkout, as git does it: a pointer. */
  const pointedAt = (r: Ready, name: string): void => {
    git(r.path, ['-c', 'advice.addEmbeddedRepo=false', 'add', name]);
    git(r.path, [...WHO, 'commit', '-q', '-m', 'the pointer']);
  };

  // Git keeps only a pointer to a repo inside a repo: its files, and the commits made in it, are nowhere but here.
  it('keeps whole each repo of its own the task made, committed by its pointer or not at all, and leaves its place clean', async () => {
    const r = await madeIgnored();
    for (const name of ['lib', 'packages/api']) repoInside(r, name);
    pointedAt(r, 'lib');
    const { ok: removed, said } = await discarded(r), [line = ''] = said, folder = folderIn(line);
    const whole = ['lib', 'packages/api'].map((name) => [readdirSync(join(folder, name)).toSorted(), git(join(folder, name), ['log', '--format=%s']).trim()]);
    expect({ removed, said: said.length, gone: !existsSync(r.path), whole }).toEqual({ removed: true, said: 1, gone: true, whole: [[INSIDE, 'inside'], [INSIDE, 'inside']] });
    expect(line).toContain(` · kept 2 git repos the task made, whose files its branch does not hold, in ${folder}: packages/api, lib · not kept: `);
  });

  // A merge removes the checkout without --force, so git must read it as clean with the repo gone from it.
  it('keeps such a repo as a merged task’s checkout goes', async () => {
    const r = await madeIgnored();
    repoInside(r, 'lib');
    pointedAt(r, 'lib');
    const { bus, seen } = heard();
    expect((await mergeTask({ store: r.store, bus }, r.repo, r.id)).ok).toBe(true);
    expect({ gone: !existsSync(r.path), kept: readdirSync(join(noted(seen, r.id).folder, 'lib')).toSorted() }).toEqual({ gone: true, kept: INSIDE });
  });

  it('puts such a repo back in its place where git refuses to remove the checkout', async () => {
    const r = await madeIgnored();
    repoInside(r, 'lib');
    git(r.repo, ['worktree', 'lock', r.path]);
    const { ok: removed, said } = await discarded(r);
    expect({ removed, back: readdirSync(join(r.path, 'lib')).toSorted(), said: said.at(-1)?.endsWith('what was set aside is back in it') }).toEqual({ removed: false, back: INSIDE, said: true });
  });

  // A line names a few, says how many of how many, and where all of them are.
  it('names the first of many and says where all of them are', async () => {
    const r = await madeIgnored();
    for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(r.path, `.env.${String(n)}`), `${String(n)}\n`);
    const { detail, folder } = await mergedNote(r);
    expect({ names: readdirSync(folder).length, said: detail.includes(`: .env.1, .env.2, .env.3, .env.4, .env.5, .env.local, latest, out [8 of 9 paths shown; all of them are in ${folder}] · not kept`) })
      .toEqual({ names: 9, said: true });
  });

  // A worker may leave a link where its checkout's folder stood: it is never followed, so nothing it points at moves.
  it('moves nothing through a link left in the checkout’s place, and says it stays', async () => {
    const r = await madeIgnored(), { bus, seen } = heard();
    const elsewhere = `${r.path}-elsewhere`;
    renameSync(r.path, elsewhere);
    symlinkSync(elsewhere, r.path);
    onTestFinished(() => rm(elsewhere, { recursive: true, force: true }));
    mkdirSync(paths.setAside, { recursive: true });
    const before = readdirSync(paths.setAside);
    await mergeTask({ store: r.store, bus }, r.repo, r.id);
    const notes = seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kept' && e.taskId === r.id ? [e.detail] : []));
    expect({ there: ['.env.local', 'out/clips/demo.mp4', 'latest', 'venv/bin/pip'].filter((rel) => lstatSync(join(elsewhere, rel), { throwIfNoEntry: false }) !== undefined), folders: readdirSync(paths.setAside).filter((f) => !before.includes(f)), notes })
      .toEqual({ there: ['.env.local', 'out/clips/demo.mp4', 'latest', 'venv/bin/pip'], folders: [], notes: [`${r.path} is not a folder of its own (a link, say), so nothing in it is looked into and it stays`] });
  });

  it('moves them aside as a done task’s checkout becomes the next warm slot', async () => {
    const r = await madeIgnored(), { bus, seen } = heard();
    const slot = join(worktreeRoot(r.repo), 'briefy-slot-aside');
    onTestFinished(() => rm(slot, { recursive: true, force: true }));
    const recycle = async (w: Worktree, said?: Said): Promise<boolean> => (await slotFrom(w, slot, NO_RULES, said)).ok;
    expect(await givenBack(r.store, r.repo, { recycle, bus }, r.id)).toBe('gone');
    expect(keptIn(noted(seen, r.id).folder, r.repo)).toEqual(KEPT);
    // The slot is made, and holds nothing the task made.
    expect({ slot: existsSync(join(slot, '.gitignore')), made: ['.env.local', 'out', 'latest', 'venv'].filter((rel) => existsSync(join(slot, rel))) }).toEqual({ slot: true, made: [] });
    // The task's checkout was cut on a branch, with your store; the slot is a worker's, its own store named in its
    // `commondir`, and its git answers there.
    const pin = pinOf(slot);
    expect({ shared: pin?.shared, commondir: readFileSync(join(pin?.gitdir ?? '', 'commondir'), 'utf8'), git: (await daemonGit(slot, ['status', '--porcelain'])).ok })
      .toEqual({ shared: undefined, commondir: 'own-common\n', git: true });
  });
});
