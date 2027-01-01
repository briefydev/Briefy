// First: it and `merge-into.js` import each other, and the stand-in below holds only where this one loads before it.
import { mergeTask } from './results.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apart, disposeGoal, goalDisposition, type GoalInput } from './dispose-goal.js';
import { createBus } from '../core/events.js';
import { err, ok, valuesOf, type Result } from '../core/result.js';
import { restoreReversal } from '../memory/reversal.js';
import { takenBack } from './merge-wait.js';
import { goalIn, taskIn, type Origin, type Store } from '../memory/store.js';
import { reviewRef } from './review-fixture.js';
import { freshStore, markRemoved, settled } from './fixture.js';
import { createDisposition, disposeOf, type Verdict } from './disposition.js';
import { ownerPaused } from './park.js';
import { heldWorkId, sweptOnto } from './landed.js';
import { onBaseOf, verdictGate } from './nothing-ran.js';
import { heldMerge } from '../core/words.js';
import { notReviewed, type Unread } from './review-size.js';
import { DECLARATION } from '../core/prefer.js';
import { declarationText } from './checks.js';
import { approveGoal, approvedGoalDone } from './accepted-goal-fixture.js';
import { ONCE_CLEAN } from './merge-card.js';

const io = vi.hoisted(() => ({
  git: vi.fn<typeof import('../core/git-output.js').git>(),
  land: vi.fn<typeof import('./merge-into.js').landWhere>(),
}));
vi.mock('../core/git-output.js', async (original) => ({ ...await original<typeof import('../core/git-output.js')>(), git: io.git }));
vi.mock('../workers/daemon-git.js', async (original) => ({
  ...await original<typeof import('../workers/daemon-git.js')>(),
  defaultBranch: () => Promise.resolve('main'),
  daemonGit: async (repo: string, args: readonly string[]) => {
    const read = await io.git(repo, args);
    return read.ok ? read : err(new Error(read.error));
  },
}));
vi.mock('./merge-into.js', async (original) => ({ ...await original<typeof import('./merge-into.js')>(), landWhere: io.land }));

const took: Verdict = { take: true, why: 'verified · independently reviewed · no blockers · checks declared' };
const heldBack: Verdict = { take: false, why: 'reviewed by codex, which also wrote part of this — not independent, so it waits for you' };

/** A goal that has earned a take: every task of it takeable on its own, and its own branch green. */
const takeable: GoalInput = {
  profile: 'full-auto',
  goalId: 'g1',
  state: 'done',
  failed: 0,
  branch: 'goal/ship-it',
  declaredChecks: 2,
  tasks: [
    { id: '1', verdict: took },
    { id: '2', verdict: took },
  ],
};

describe('disposeGoal', () => {
  it('takes a goal whose every task was takeable and whose branch passed the repo’s checks', () => {
    expect(disposeGoal(takeable)).toEqual({ take: true, why: 'every task verified and reviewed · the goal branch passes .briefy.json' });
  });

  // Parts that all changed nothing are counted as not reviewed, and a goal with no part a review reads says that.
  it('never says reviewed of a goal whose parts nobody read, or that has none a review reads', () => {
    const unread = { take: true, why: 'nothing read this: its branch changes no file', unread: true } as const;
    expect([disposeGoal({ ...takeable, tasks: [{ id: '1', verdict: unread }, { id: '2', verdict: unread }] }).why, disposeGoal({ ...takeable, tasks: [] }).why]).toEqual([
      'every task verified · 2 of 2 not reviewed · the goal branch passes .briefy.json',
      'every task verified · nothing of it was reviewed · the goal branch passes .briefy.json',
    ]);
  });

  it('never takes on a dial that did not ask for it, and names the dial and the way to land it', () => {
    const said = (['manual', 'auto-edits', 'plan'] as const).map((profile) => {
      const v = disposeGoal({ ...takeable, profile });
      return `${String(v.take)} ${v.why}`;
    });
    expect(said).toEqual(['false profile manual — ready to take, /merge g1 lands it', 'false profile auto-edits — ready to take, /merge g1 lands it', 'false profile plan — ready to take, /merge g1 lands it']);
  });

  // What the goal's own report counted outranks the dial: a goal with anything that did not land is not a goal
  // anybody asked to have merged, and the line says so before it says anything about the profile.
  it('never takes a goal that reports anything that did not land', () => {
    expect(disposeGoal({ ...takeable, failed: 2 })).toEqual({ take: false, why: 'the goal reports 2 that did not land — its report says which' });
    expect(disposeGoal({ ...takeable, failed: 1, profile: 'manual' }).why).toContain('did not land');
  });

  it('never takes a goal that is not finished, or one that never got a branch', () => {
    expect(disposeGoal({ ...takeable, state: 'running' }).why).toContain('only finished work merges');
    expect(disposeGoal({ ...takeable, state: 'awaiting' })).toEqual({ take: false, why: 'it is awaiting, and only finished work merges' });
    expect(disposeGoal({ ...takeable, branch: null }).why).toContain('nothing was integrated');
    expect(disposeGoal({ ...takeable, branch: '' }).why).toContain('nothing was integrated');
  });

  // No declared checks never holds a goal; a held task still holds it.
  it('takes where the project declares no checks, says so in its why, and adds no note', () => {
    const v = disposeGoal({ ...takeable, declaredChecks: 0 });
    expect([v.take, v.note, v.why]).toEqual([true, undefined, expect.stringContaining('no checks declared')]);
    expect(disposeGoal({ ...takeable, declaredChecks: 0, tasks: [{ id: '2', verdict: heldBack }] }).take).toBe(false);
  });

  // Each task's notes ride the goal's merge: must-fix left after its fix round, a review not independent or that did not
  // read the change. The goal never says "independently reviewed" over them.
  it.each(['1 must-fix stand unfixed', 'reviewed by codex, which also wrote part of this — not independent'])('takes a goal whose task carries a note, naming it on its merge: %s', (note) => {
    const v = disposeGoal({ ...takeable, tasks: [{ id: '1', verdict: took }, { id: '2', verdict: { ...took, notes: [note] } }] });
    expect([v.take, v.note]).toEqual([true, `task #2: ${note}`]);
    expect(v.why).toBe(`every task verified and reviewed · the goal branch passes .briefy.json · note: task #2: ${note}`);
  });

  it('never calls a goal reviewed where a task of it was not: it counts them, and its note names what', () => {
    const blind = disposeOf({ profile: 'full-auto', state: 'done', blocking: 0, wroteIt: ['codex'], reviewedBy: 'raw-openai', declaredChecks: 2, goalId: null, unread: true, notes: ['not reviewed: the reviewer could not read book.xlsx'] });
    const v = disposeGoal({ ...takeable, tasks: [{ id: '1', verdict: took }, { id: '2', verdict: blind }] });
    expect([v.take, v.why]).toEqual([true, 'every task verified · 1 of 2 not reviewed · the goal branch passes .briefy.json · note: task #2: not reviewed: the reviewer could not read book.xlsx']);
  });

  it('says a fact its tasks share once, with how many or which share it', () => {
    const [own, open] = ['checks this task added itself, not counted as declared: test', '1 must-fix not shown fixed: a.ts:1 wrong'];
    const noted = (each: readonly (readonly string[])[]): readonly string[] | undefined => disposeGoal({ ...takeable, tasks: each.map((notes, i) => ({ id: String(i + 3), verdict: { ...took, notes } })) }).notes;
    expect(noted(Array.from({ length: 10 }, (_, i) => (i === 7 ? [own, open] : [own])))).toEqual([`each of its 10 tasks: ${own}`, `task #10: ${open}`]);
    expect(noted([[own], [], [own]])).toEqual([`tasks #3, #5: ${own}`]);
  });

  // The whole point of asking each task as well: a goal's own gate cannot see that one of its tasks was reviewed
  // by the model that wrote it, and a goal is not a way for work to reach the developer's branch unreviewed.
  it('never takes a goal holding a task that was not takeable itself, and names the task', () => {
    const v = disposeGoal({ ...takeable, tasks: [{ id: '1', verdict: took }, { id: '2', verdict: heldBack }] });
    expect(v.take).toBe(false);
    expect(v.why).toContain('task #2');
    expect(v.why).toContain('not independent');
  });

  // A daemon restarted between a task's review and its goal's last task never read that review, so it holds
  // rather than merging on the strength of something nothing in this process saw.
  it('holds a task whose review this process never read, and says which', () => {
    const v = disposeGoal({ ...takeable, tasks: [{ id: '1', verdict: took }, { id: '2', verdict: undefined }] });
    expect(v.take).toBe(false);
    expect(v.why).toContain('task #2 was reviewed before this daemon started');
    expect(v.why).toContain('/merge g1');
  });

  // Unseen is asked before held: both are "not yet", and the one a developer can act on is the one naming the
  // task whose review was actually read.
  it('a goal with no tasks at all is nothing to hold against it', () => {
    expect(disposeGoal({ ...takeable, tasks: [] }).take).toBe(true);
  });
});

/** A task of goal `goalId` on the store, by its brief: its id. */
const MERGE_FIX: Origin = { kind: 'merge-fix', ref: '' };
const taskOf = (store: Store, brief: string, goalId: string, origin?: Origin): string => {
  const added = origin === undefined ? store.addTask(brief, 'implement') : store.addTaskFrom(origin, brief, 'implement');
  if (!added.ok) throw added.error;
  store.updateTask(added.value, { goalId });
  return added.value;
};

describe('the user merges a goal held only by completion judgment', () => {
  let inMain = false;
  const commitsInRange = (range: string | undefined): string => range === 'goal/answer..task/answer' ? '' : 'work-commit';
  const gap = 'No later clear review of the main task.\nThe checks passed.';
  const judgment = `${gap} — /recheck g1 to judge completion again`;
  const waiting = (): { readonly store: Store; readonly bus: ReturnType<typeof createBus>; readonly task: string } => {
    const store = freshStore();
    const goal = store.addGoal('keep the answer window');
    if (!goal.ok) throw goal.error;
    store.updateGoal(goal.value, { state: 'awaiting', summary: judgment, branch: 'goal/answer' });
    const task = taskOf(store, 'keep ANSWER_MS at 5000', goal.value);
    expect(fakeDone(store, task).ok).toBe(true);
    return { store, bus: createBus(), task };
  };

  beforeEach(() => {
    inMain = false;
    io.git.mockReset().mockImplementation((_repo, args) => {
      if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return Promise.resolve(inMain ? ok('') : err('not in history'));
      if (args[0] === 'config' && args.includes('briefy.queue')) return Promise.resolve(ok('on'));
      if (args[0] === 'symbolic-ref') return Promise.resolve(ok('main'));
      if (args[0] === 'rev-parse') return Promise.resolve(ok(inMain ? 'queued-commit' : 'tip'));
      if (args[0] === 'rev-list') return Promise.resolve(ok(commitsInRange(args[2])));
      return Promise.resolve(ok(''));
    });
    io.land.mockReset().mockResolvedValue(ok({ files: ['answer.ts'], sha: 'queued-commit', line: '', gated: undefined, moved: null, keep: 'land' as const, theirs: '', dropped: [], why: '', omitted: '' }));
  });

  /** A goal awaiting its judgment, on its fork base, its task on its branch. */
  const onBranch = (): ReturnType<typeof waiting> => {
    const h = waiting();
    h.store.updateGoal('g1', { base: 'base' });
    expect(fakeDone(h.store, h.task, { branch: 'task/answer' }).ok).toBe(true);
    return h;
  };

  // A goal's branch can reach main inside another goal's: `/merge` must not say "nothing to merge … /drop" and leave
  // the goal waiting for good. On the user's word an awaiting goal already in main is marked merged, as landed work is.
  it('marks an awaiting goal already in main merged on the user’s word, never "nothing to merge"', async () => {
    const h = onBranch();
    inMain = true;
    expect(await mergeTask(h, 'stand-in-repo', 'g1')).toEqual(ok(expect.stringContaining('goal g1 is already in main: it landed outside Briefy, so it is marked merged now')));
    expect([goalIn(h.store, 'g1')?.state, io.land.mock.calls.length]).toEqual(['merged', 0]);
  });

  // 2026-10-28, g187: its failed round-2 fix was removed from the crew, and `/merge g187` still said "goal g187 is
  // awaiting; only finished work merges". A failed task in the crew still holds the merge; one removed does not.
  it('queues on the user’s word past a failed task removed from the crew, and is held by one still in it', async () => {
    const h = onBranch();
    const fix = taskOf(h.store, 'close the round-2 gap', 'g1');
    h.store.updateTask(fix, { state: 'failed' });
    expect(await mergeTask(h, 'stand-in-repo', 'g1')).toEqual(err('goal g1 is awaiting; only finished work merges'));
    h.store.updateTask(fix, { dismissedAt: Date.now() });
    expect(await mergeTask(h, 'stand-in-repo', 'g1')).toEqual(ok(expect.stringContaining('waits in the merge queue as queue/g1')));
  });

  it('states the gap first, queues on the user’s word, and marks the goal and its tasks merged when main takes it', async () => {
    const h = onBranch();
    const merged: string[] = [];
    h.bus.subscribe((e) => { if (e.type === 'goal.merged') merged.push(e.goalId); });
    const reply = await mergeTask(h, 'stand-in-repo', 'g1');
    expect(reply).toEqual(ok(expect.stringMatching(/^Completion judge: No later clear review of the main task\. The checks passed\..*\n.*on the owner's word.*\ngoal g1 .*waits in the merge queue as queue\/g1/u)));
    expect(io.land.mock.calls[0]?.[0]).toMatchObject({ queue: 'queue/g1' });
    // Queueing keeps the judgment row awaiting until main takes the authorized merge.
    expect(await sweptOnto({ ...h, repo: 'stand-in-repo' }, '')).toEqual(ok('main@tip'));
    expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: judgment, landed: 'queued-commit' });
    expect(h.store.task(h.task)).toMatchObject({ value: { state: 'done' } });
    expect(merged).toEqual([]);
    inMain = true;
    expect(await sweptOnto({ ...h, repo: 'stand-in-repo' }, 'main@tip')).toEqual(ok('main@queued-commit'));
    expect(goalIn(h.store, 'g1')?.state).toBe('merged');
    expect(h.store.task(h.task)).toMatchObject({ value: { state: 'merged' } });
    expect(merged).toEqual(['g1']);
  });

  it.each([
    { hold: 'failed tasks', summary: 'waiting on #1: test failed — /resume 1', taskState: 'failed' },
    { hold: 'ceiling', summary: 'parked: its budget ceiling', taskState: 'done' },
    { hold: 'owner pause', summary: ownerPaused('g1'), taskState: 'done' },
    { hold: 'parked work after judgment', summary: judgment, taskState: 'paused' },
    { hold: 'failed work after judgment', summary: judgment, taskState: 'failed' },
  ])('still refuses $hold on an explicit request', async ({ summary, taskState }) => {
    const h = waiting();
    h.store.updateGoal('g1', { summary });
    if (taskState === 'paused') expect(h.store.updateTask(h.task, { state: 'queued' }).ok).toBe(true);
    if (taskState !== 'done') expect(h.store.updateTask(h.task, { state: taskState }).ok).toBe(true);
    expect(await mergeTask(h, 'stand-in-repo', 'g1')).toEqual(err('goal g1 is awaiting; only finished work merges'));
    expect(io.land.mock.calls).toHaveLength(0);
    expect(goalIn(h.store, 'g1')?.landed).toBeNull();
  });

  it('keeps the judgment hold for automatic merging, and records the goal merged once its branch is in yours anyway', async () => {
    const h = waiting();
    h.store.updateGoal('g1', { base: 'base' });
    expect(await mergeTask(h, 'stand-in-repo', 'g1', { auto: true })).toEqual(err('goal g1 is awaiting; only finished work merges'));
    expect(io.land.mock.calls).toHaveLength(0);
    inMain = true;
    expect(await sweptOnto({ ...h, repo: 'stand-in-repo' }, '')).toEqual(ok('main@queued-commit'));
    expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'merged', landed: '' });
  });

  // The user's own /merge goes ahead while a review runs, and its line says so — queued too.
  it('goes ahead on the user’s word past a review in flight, and says so on its line', async () => {
    const h = waiting();
    const merged = await mergeTask({ ...h, reviewing: (id) => id === h.task }, 'stand-in-repo', 'g1');
    expect([merged.ok, merged.ok && merged.value.includes(`taken while the review of #${h.task} still ran — what it finds comes after`), io.land.mock.calls.length]).toEqual([true, true, 1]);
  });

  it('reports a queue failure to the user without claiming a merge', async () => {
    const h = waiting();
    io.land.mockResolvedValue(err('goal g1 did not reach the merge queue: remote refused; nothing landed'));
    expect(await mergeTask(h, 'stand-in-repo', 'g1')).toEqual(err('goal g1 did not reach the merge queue: remote refused; nothing landed'));
    expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: judgment, landed: null });
  });

  it('refuses an unknown goal without attempting a landing', async () => {
    const h = waiting();
    expect(await mergeTask(h, 'stand-in-repo', 'g999')).toEqual(err('no goal g999'));
    expect(io.land.mock.calls).toHaveLength(0);
  });
});

/** A fresh store and bus, and the reports goal running on its branch. */
const runningReports = (): { readonly store: Store; readonly bus: ReturnType<typeof createBus>; readonly goal: string } => {
  const [store, bus] = [freshStore(), createBus()];
  const goal = store.addGoal('ship the reports page');
  if (!goal.ok) throw goal.error;
  expect(store.updateGoal(goal.value, { branch: 'goal/reports', state: 'running' }).ok).toBe(true);
  return { store, bus, goal: goal.value };
};
const [REPORTS_HEAD, REPORTS_TREE] = [reviewRef('reports-head'), reviewRef('reports-tree')];
/** What git says of the reports task's checkout: its one declared check, its branch's head and tree, and the one
 *  source file that head changed; nothing else. */
const reportsGit = (args: readonly string[]): string => {
  if (args[0] === 'show') return args[1]?.endsWith(`:${DECLARATION}`) === true ? declarationText([{ name: 'test', run: 'true' }]) : '';
  if (args[0] === 'diff') return args.includes('--name-only') && args.includes(REPORTS_HEAD) ? 'src/reports.ts\0' : '';
  if (args[0] !== 'rev-parse') return '';
  return args[1] === 'feat/reports' ? `${REPORTS_HEAD}\n` : args[1] === `${REPORTS_HEAD}^{tree}` ? `${REPORTS_TREE}\n` : '';
};

describe('a goal whose tasks went out as their own PRs (2026-09-25)', () => {
  /** Goal g1 with two tasks of its own and a review's fix, and the PRs each has as `prs` says. */
  const withPrs = (prs: Readonly<Record<string, { readonly number: number; readonly state: 'open' | 'merged' }>>): Store => {
    const store = freshStore();
    const [one = '', two = '', fix = ''] = ['one', 'two', 'fix'].map((brief) => taskOf(store, brief, 'g1'));
    store.updateTask(fix, { reviewOf: one });
    for (const [key, pr] of Object.entries(prs)) store.keepPr(key === 'one' ? one : two, { number: pr.number, state: pr.state });
    return store;
  };

  it('is merged when every one of its own tasks’ PRs is, and waits while any is open', () => {
    expect(apart(withPrs({ one: { number: 3, state: 'merged' }, two: { number: 4, state: 'merged' } }), 'g1')).toEqual({ merged: true, numbers: [3, 4] });
    expect(apart(withPrs({ one: { number: 3, state: 'merged' }, two: { number: 4, state: 'open' } }), 'g1')).toEqual({ merged: false, numbers: [3, 4] });
  });

  // The sixth walk's second read (2026-11-29): the goal's merge said no branch where its PRs went into a known one.
  it('says the branch its PRs went into as the last of them merges', async () => {
    const store = freshStore();
    const goal = store.addGoal('ship the reports page');
    if (!goal.ok) throw goal.error;
    store.updateGoal(goal.value, { state: 'failed', branch: 'goal/reports' });
    const [one = '', two = ''] = ['one', 'two'].map((brief) => taskOf(store, brief, goal.value));
    for (const [id, number] of [[one, 3], [two, 4]] as const) store.keepPr(id, { number, state: 'merged', base: 'main' });
    const bus = createBus();
    const merged: unknown[] = [];
    bus.subscribe((e) => { if (e.type === 'goal.merged') merged.push(e.into); });
    const disposed = goalDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge: () => Promise.resolve(ok('')), taskVerdict: () => undefined });
    bus.emit({ type: 'task.merged', taskId: two, branch: 'feat/two', files: [], auto: false });
    await vi.waitFor(() => { expect(merged).toEqual(['main']); });
    disposed.stop();
  });

  it('merges as one, as before, where any of its own tasks has no PR — a review’s fix is not one of its own', () => {
    expect(apart(withPrs({ one: { number: 3, state: 'merged' } }), 'g1')).toBeNull();
  });

  // Proof run 17 (2026-09-26): all five PRs merged into main, and the goal still read failed — a merge resolved into
  // its own branch counted as a piece with no PR, and its branch had failed its checks on that resolution.
  it('counts no merge resolved into the goal branch as a piece of it', () => {
    const store = withPrs({ one: { number: 3, state: 'merged' }, two: { number: 4, state: 'merged' } });
    taskOf(store, '`git merge feat/two` in this checkout conflicts.', 'g1', MERGE_FIX);
    expect(apart(store, 'g1')).toEqual({ merged: true, numbers: [3, 4] });
  });

  // 2026-10-28: g174, g162 and g164 sat done for hours on a dial reading full-auto that shadow held, and nothing said so.
  it('writes on its row where a finished goal waits when the dial reads full-auto and shadow holds it, and nothing on a dial that never promised', async () => {
    io.git.mockResolvedValue(ok(''));
    const alerts: string[] = [];
    const held = async (o: { readonly shadowed: boolean }): Promise<string> => {
      const [finished, said] = [freshStore(), createBus()];
      said.subscribe((e) => { if (e.type === 'task.alert') alerts.push(`${e.kind}: ${e.detail}`); });
      const added = finished.addGoal('ship the reports page');
      if (!added.ok) throw added.error;
      expect(finished.updateGoal(added.value, { branch: 'goal/reports', summary: '#1 done', state: 'running' }).ok).toBe(true);
      approvedGoalDone({ store: finished, bus: said }, added.value, '#1 done');
      // Through the disposition boot makes (2026-10-28: the goal half was handed no `shadowed`, and g161, g162 and g164
      // waited in silence again with the line on main).
      const disposed = createDisposition({ store: finished, bus: said, cwd: '', profile: () => 'auto-edits', shadowed: () => o.shadowed, merge: () => Promise.resolve(ok('')) });
      said.emit({ type: 'goal.done', goalId: added.value, summary: '#1 done', done: 1, failed: 0, notes: 0 });
      await vi.waitFor(() => { expect(io.git).toHaveBeenCalled(); });
      await new Promise((resolve) => setTimeout(resolve, 50));
      disposed.stop();
      return goalIn(finished, added.value)?.summary ?? '';
    };
    expect(await held({ shadowed: true })).toBe('#1 done · not taken — full-auto not switched on: finished work waits for your /merge g1 · /mode, then ↵ switches it on');
    expect(await held({ shadowed: false })).toBe('#1 done');
    // On the row alone (the sixth walk, 2026-11-29): the goal's done line already offered `/merge g1`.
    expect(alerts).toEqual([`shadow-held: not taken — full-auto not switched on: finished work waits for your /merge g1 · /mode, then ↵ switches it on`]);
  });

  /** The reports goal, running on the checkout git describes (`reportsGit`), and its first task finished on its branch. */
  const reportsPart = () => {
    io.git.mockImplementation((_repo, args) => Promise.resolve(ok(reportsGit(args))));
    const { store, bus, goal } = runningReports();
    const [task = ''] = approveGoal({ store, bus }, goal, ['build the reports page']);
    expect(fakeDone(store, task, { branch: 'feat/reports', base: reviewRef('reports-base'), adapter: 'codex' }).ok).toBe(true);
    return { store, bus, goal, task };
  };
  /** The reports task reviewed clear on its row, up to its branch's head. */
  const reviewedOnRow = (store: Store, task: string): void => {
    expect(store.updateTask(task, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: REPORTS_HEAD } }).ok).toBe(true);
  };
  /** …and its clear verdict on the log. */
  const reviewedOnLog = (store: Store, task: string): void => {
    expect(store.nextSeq({ type: 'task.reviewed', taskId: task, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [], at: 1 })).not.toBeNull();
  };
  /** The goal said done on full-auto: what its disposition merged, and what its row says after. */
  const disposedAs = async (o: Pick<ReturnType<typeof reportsPart>, 'store' | 'bus' | 'goal'>, expected: readonly [readonly string[], string]): Promise<void> => {
    const merged: string[] = [];
    const disposed = createDisposition({ store: o.store, bus: o.bus, cwd: '', profile: () => 'full-auto', merge: (id) => { merged.push(id); return Promise.resolve(ok('')); } });
    o.bus.emit({ type: 'goal.done', goalId: o.goal, summary: '#1 done', done: 1, failed: 0, notes: 0 });
    await vi.waitFor(() => { expect([merged, goalIn(o.store, o.goal)?.summary]).toEqual(expected); });
    disposed.stop();
  };
  // 2026-10-28: take-main restarts the daemon after every landing, and g186, g164, g165 and g175 each finished on
  // full-auto with a task reviewed before the restart: held on "was reviewed before this daemon started" for a /merge.
  // …and g164 again on #2214, a merge it resolved, which no review ever reads: never reviewed, it asks no verdict.
  // …and g171 on #2348, a failed evidence task removed from the crew before any review.
  // …and not #4102 (g255, 2026-11-08): work whose request held that merge's words, taken unread. Only what the goal
  // recorded filing is its merge, and what nothing read is never said to be reviewed.
  it.each([
    { how: 'takes the goal', recorded: true, left: '' },
    { how: 'holds it on work that only holds a merge repair’s words', recorded: false, left: 'not taken — task #2: no finished review of it is on record — /review 2 buys one, /merge g1 lands it unread' },
  ])('reads back earlier reviews, skips work outside review or the crew, and $how', async ({ recorded, left }) => {
    // The checkout declares one check, and the task's branch sits at REPORTS_HEAD with one source file changed: git
    // says so, and nothing else.
    const { store, bus, goal, task } = reportsPart();
    reviewedOnRow(store, task);
    const resolved = taskOf(store, 'resolve goal/reports', goal, MERGE_FIX);
    const looked = taskOf(store, 'find where the reports page reads its data', goal);
    expect(fakeDone(store, resolved, { branch: 'goal/reports', dependsOn: JSON.stringify([task]) }).ok).toBe(true);
    if (recorded) store.nextSeq({ type: 'goal.landed', goalId: goal, taskId: task, outcome: 'conflict', detail: 'src/reports.ts', fixTaskId: resolved, at: 1 });
    expect(fakeDone(store, looked, { branch: 'feat/look', mode: 'investigate' }).ok).toBe(true);
    const removed = taskOf(store, 'gather evidence for the reports page', goal);
    store.updateTask(removed, { state: 'failed', branch: 'feat/evidence', dismissedAt: 1 });
    // A finished part the user took off the board before any review asks none either: its work is no part of the goal.
    const letGo = taskOf(store, 'draft the reports copy', goal);
    expect(fakeDone(store, letGo, { branch: 'feat/copy' }).ok).toBe(true);
    markRemoved(store, letGo);
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    // Reviewed clear by the daemon before this one: on the log, never on this process's bus.
    reviewedOnLog(store, task);
    await disposedAs({ store, bus, goal }, [recorded ? [goal] : [], left]);
  });

  // At full auto a goal lands by itself, so its undo must hold: nothing the undo says, and no disposition started again
  // over the same store, as a restarted daemon starts one, merges it or asks for a pull request again.
  it('lands a goal once, and after its undo no disposition lands or publishes it again, one started afresh included', async () => {
    const { store, bus, goal, task } = reportsPart();
    reviewedOnRow(store, task);
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    reviewedOnLog(store, task);
    // The disposition's merge road, the pull request one too (`pr-auto.ts`): each call lands it, as `markMerged` and
    // `goal-tasks.ts markCarried` leave the rows.
    const asked: string[] = [];
    const merge = (id: string): Promise<Result<string, string>> => {
      asked.push(id);
      expect(store.writeRowEvent({ kind: 'goal', id, expectedState: 'done', patch: { state: 'merged', fromStates: ['done'], landed: REPORTS_HEAD } },
        { type: 'goal.merged', goalId: id, branch: 'goal/reports', sha: REPORTS_HEAD, carried: [task], repo: '', at: 2 }, bus.inject).ok).toBe(true);
      expect(store.updateTask(task, { state: 'merged' }).ok).toBe(true);
      return Promise.resolve(ok(''));
    };
    const first = createDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge });
    bus.emit({ type: 'goal.done', goalId: goal, summary: '#1 done', done: 1, failed: 0, notes: 0 });
    await vi.waitFor(() => { expect(asked).toEqual([goal]); });
    // Undone: every subscriber hears `goal.reverted` and the task's `task.reverted` as they are written.
    expect(valuesOf(restoreReversal(store, bus.inject, { kind: 'goal', id: goal }, ''))).toEqual([task]);
    first.stop();
    // Started again over the same store, it hears what the undo wrote once more, as a reconnect replays it.
    const again = createDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge });
    for (const e of valuesOf(store.recent(['goal.reverted', 'task.reverted'], 10))) bus.inject(e);
    // Every subscriber picks its events as they come: neither is a `goal.done` or a `task.done`, so nothing is decided.
    expect([asked, goalIn(store, goal)?.state, taskIn(store, task)?.state, takenBack(store, goal)]).toEqual([[goal], 'done', 'done', 'its merge was undone']);
    again.stop();
  });

  // Removed after its work landed on the goal branch: that work is the goal's, so it is reviewed as any.
  it('holds a goal on a part that landed and was then removed, unreviewed', async () => {
    const { store, bus, goal, task } = reportsPart();
    expect(store.nextSeq({ type: 'goal.landed', goalId: goal, taskId: task, outcome: 'landed', detail: '', fixTaskId: '', at: 1 })).not.toBeNull();
    markRemoved(store, task);
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    await disposedAs({ store, bus, goal }, [[], `not taken — task #${task}: no finished review of it is on record — /review ${task} buys one, /merge ${goal} lands it unread`]);
  });

  // A part nobody read gets the verdict a lone task gets, read from its own log by its order: it is counted as not
  // reviewed, and every hold a read part meets stays. No such word, or a finish after it, still holds, in today's words.
  const unreadBy = (store: Store, task: string, why: Unread): void => { expect(store.nextSeq({ type: 'task.unreviewed', taskId: task, why, at: 1 })).not.toBeNull(); };
  const unreviewedHold = (goal: string, task: string): string => `not taken — task #${task}: no finished review of it is on record — /review ${task} buys one, /merge ${goal} lands it unread`;
  it.each([
    { why: 'waived', said: notReviewed('build the reports page') },
    { why: 'off', said: 'nothing read this change: the review dial is off' },
    { why: 'quiet', said: 'nothing read this: its branch changes no file a review reads' },
    { why: 'unread', said: 'not reviewed: its review gave no verdict, and none when asked again' },
    { why: 'unchanged', said: 'nothing read this: its branch changes no file' },
  ] as const)('takes a goal whose part ended $why, nobody reading it, and says why on its merge', async ({ why, said }) => {
    const { store, bus, goal, task } = reportsPart();
    unreadBy(store, task, why);
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    const notes: (string | undefined)[] = [];
    const disposed = createDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge: (_id, by) => { notes.push(by?.note); return Promise.resolve(ok('')); } });
    bus.emit({ type: 'goal.done', goalId: goal, summary: '#1 done', done: 1, failed: 0, notes: 0 });
    await vi.waitFor(() => { expect(notes).toEqual([`task #${task}: ${said}`]); });
    disposed.stop();
  });
  it.each([
    { why: 'unread', said: 'not reviewed: its review gave no verdict, and none when asked again' },
    { why: 'waived', said: notReviewed('build the reports page') },
  ] as const)('holds a goal whose part ended $why with a must-fix still standing', async ({ why, said }) => {
    const part = reportsPart();
    expect(part.store.updateTask(part.task, { reviewFindings: JSON.stringify([{ path: 'src/reports.ts', line: 1, severity: 'must-fix', claim: 'the total is off by one' }]) }).ok).toBe(true);
    unreadBy(part.store, part.task, why);
    expect(fakeGoalDone(part.store, part.goal, '').ok).toBe(true);
    await disposedAs(part, [[], `not taken — task #${part.task}: ${said} · 1 must-fix is still standing`]);
  });
  it.each([
    { what: 'a finish after it', then: (store: Store, task: string) => fakeDone(store, task, { summary: 'again' }).ok, last: 'task.done' },
    { what: 'a kind no review reads', then: (store: Store, task: string) => store.nextSeq({ type: 'task.unreviewed', taskId: task, why: 'kind', at: 1 }) !== null, last: 'task.unreviewed' },
  ])('holds a goal whose part ended unread with $what, as it held before', async ({ then, last }) => {
    const { store, bus, goal, task } = reportsPart();
    unreadBy(store, task, 'waived');
    expect(then(store, task)).toBe(true);
    // The part's newest ending is that later word, after the waived one.
    expect(valuesOf(store.events(task, 1, ['task.done', 'task.reviewed', 'task.review-accepted', 'task.unreviewed'])).map((e) => e.type)).toEqual([last]);
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    await disposedAs({ store, bus, goal }, [[], unreviewedHold(goal, task)]);
  });
  it('holds a goal whose unread part is red on its declared check, as a read part is held', async () => {
    const { store, bus, goal, task } = reportsPart();
    const red = { type: 'task.verified' as const, taskId: task, passed: false, checks: [{ name: 'test', ok: false, evidence: 'failed', rule: '' }] };
    expect(store.nextSeq({ ...red, at: 1 })).not.toBeNull();
    unreadBy(store, task, 'waived');
    expect(fakeGoalDone(store, goal, '').ok).toBe(true);
    await disposedAs({ store, bus, goal }, [[], `not taken — task #${task}: ${verdictGate(red, onBaseOf(store, task)) ?? ''} — ${heldMerge(heldWorkId(store, task))}`]);
  });
  it('reads a review after the unread word, and the unread word after a review, newest first', async () => {
    const read = reportsPart();
    unreadBy(read.store, read.task, 'waived');
    expect(read.store.updateTask(read.task, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: REPORTS_HEAD } }).ok).toBe(true);
    expect(read.store.nextSeq({ type: 'task.reviewed', taskId: read.task, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [], at: 1 })).not.toBeNull();
    expect(fakeGoalDone(read.store, read.goal, '').ok).toBe(true);
    await disposedAs(read, [[read.goal], '']);
    const unread = reportsPart();
    expect(unread.store.nextSeq({ type: 'task.reviewed', taskId: unread.task, reviewTaskId: '', adapter: 'raw-openai', blockers: 1, blocking: 1, fixTaskId: '', findings: [], at: 1 })).not.toBeNull();
    unreadBy(unread.store, unread.task, 'quiet');
    expect(fakeGoalDone(unread.store, unread.goal, '').ok).toBe(true);
    await disposedAs(unread, [[unread.goal], '']);
  });

  /** A failed goal of two pieces, their PRs merged or none, watched by a full-auto disposition. */
  const dashboard = (pr: 'merged' | 'none', summary = '') => {
    const store = freshStore();
    const goal = store.addGoal('build the dashboard');
    if (!goal.ok) throw goal.error;
    const pieces = ['shell', 'orders'].map((brief) => taskOf(store, brief, goal.value));
    if (pr === 'merged') pieces.forEach((id, i) => store.keepPr(id, { number: i + 1, state: 'merged' }));
    store.updateGoal(goal.value, { state: 'failed', branch: 'goal/dashboard', summary });
    const bus = createBus();
    const disposed = goalDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge: () => Promise.resolve(ok('')), taskVerdict: () => undefined });
    return { store, goal: goal.value, pieces, bus, disposed };
  };
  it('merges a goal that failed on its own branch once the last of its pieces’ PRs merges', () => {
    const { store, goal, pieces, bus, disposed } = dashboard('merged');
    bus.emit({ type: 'task.merged', taskId: pieces[1] ?? '', branch: 'feat/orders', files: [], auto: true });
    disposed.stop();
    expect(goalIn(store, goal)?.state).toBe('merged');
  });

  /** A goal of two pieces that ended not met with nothing failed, said to a full-auto disposition: its row after. */
  const notMet = async (pr: 'merged' | 'none'): Promise<{ readonly state?: string; readonly summary?: string }> => {
    io.git.mockResolvedValue(ok(''));
    const { store, goal, bus, disposed } = dashboard(pr, 'note: the parts check');
    bus.emit({ type: 'goal.done', goalId: goal, state: 'failed', summary: 'note: the parts check', done: 0, failed: 0, notes: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    disposed.stop();
    const row = goalIn(store, goal);
    return { ...(row === undefined ? {} : { state: row.state, summary: row.summary }) };
  };
  // Its pieces' PRs merged before it ended: no later `task.merged` comes, so its end is what marks it merged.
  it('merges a goal not met with nothing failed whose pieces’ PRs all merged before it ended', async () => {
    expect((await notMet('merged')).state).toBe('merged');
  });
  // The user was never told such a goal was finished, so no line says why it was not taken.
  it('writes no hold line on a goal not met with nothing failed', async () => {
    expect(await notMet('none')).toEqual({ state: 'failed', summary: 'note: the parts check' });
  });
});

// Never stall (wave 1): a goal's take your unsaved changes held is judged again by itself once your checkout changes
// (`disposition.ts merge` calls `again`).
describe('a goal merge your unsaved changes held', () => {
  it('is judged again on the word, and says the same hold once', async () => {
    io.git.mockReset().mockResolvedValue(err('no git here'));
    const { store, bus, goal } = runningReports();
    approvedGoalDone({ store, bus }, goal, '#1 done');
    const said = `MINE.md is uncommitted in your checkout, and merging goal ${goal} would land on top of it — ${ONCE_CLEAN}`;
    const merge = vi.fn(() => Promise.resolve(err(said))), alerts: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') alerts.push(e.detail); });
    const disposed = goalDisposition({ store, bus, cwd: '', profile: () => 'full-auto', merge, taskVerdict: () => took });
    try {
      bus.emit({ type: 'goal.done', goalId: goal, summary: '', done: 0, failed: 0, notes: 0 });
      await vi.waitFor(() => { expect(goalIn(store, goal)?.summary).toBe(`#1 done · not taken — ${said}`); });
      disposed.again(goal);
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(2); });
      await settled();
      expect([goalIn(store, goal)?.summary, alerts.length]).toEqual([`#1 done · not taken — ${said}`, 1]);
    } finally { disposed.stop(); store.close(); }
  });
});
