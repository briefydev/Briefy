// `/pause gN` and `/resume gN` (S197): pausing a goal's running tasks one by one only freed their slots for its own
// queued tasks, which started within minutes (#616-#618, then #619-#621), and there was no goal-wide pause at all. The
// goal's own pause holds its queued tasks, pauses its running ones, and is lifted by the owner and nobody else.
import { describe, expect, it, vi } from 'vitest';
import { heldLine } from '../core/limits.js';
import { err, ok } from '../core/result.js';
import { STARTING_ROW } from '../core/words.js';
import { parsePlan } from '../core/goal.js';
import { taskRows, type GoalRow } from '../memory/store.js';
import { bootHarness, filedTask, goalRunnerOn, recordedHarness, reportDone, walls, workerStarted, type GoalSession, type TestHarness } from './fixture.js';
import type { GoalsOptions } from './goals.js';
import { pausedOutcome } from './legs.js';
import { ownerPaused, pausedByOwner } from './park.js';
import type { Planner } from './planner.js';
import { answerLine } from './worker-answer.js';
import { cancellationIO, cancellationSignal } from '../core/abort.js';

type Goal = { readonly h: TestHarness; readonly s: GoalSession; readonly gid: string; readonly running: string; readonly queued: string; readonly other: string; readonly calls: string[]; readonly tasks: GoalsOptions['tasks'] };

/** What each control was asked, in order, so a test reads exactly which task the goal's pause touched. */
const recordingTasks = (calls: string[]): GoalsOptions['tasks'] => ({
  kill: (id) => ok(`stopped ${id}`),
  pause: (id, why) => {
    calls.push(`pause ${id} ${why ?? ''}`);
    return ok(`task #${id} pauses at next checkpoint`);
  },
  resume: (id) => {
    calls.push(`resume ${id}`);
    return Promise.resolve(ok(`task #${id} resumes`));
  },
  hold: (id, why) => {
    calls.push(`hold ${id} ${why}`);
    return true;
  },
});

const fileIn = (h: TestHarness, brief: string, goalId: string | null, state: string): string => filedTask(h, brief, { goalId, state });

/** A running goal with one task running and one queued, and a task of no goal queued beside them. */
const goalOf = (h: TestHarness = bootHarness()): Goal => {
  const calls: string[] = [];
  const tasks = recordingTasks(calls);
  const added = h.store.addGoal('ship the login', '');
  if (!added.ok) throw added.error;
  const gid = added.value;
  h.store.updateGoal(gid, { state: 'running' });
  const running = fileIn(h, 'add the auth middleware', gid, 'running');
  const queued = fileIn(h, 'add the login route', gid, 'queued');
  const other = fileIn(h, 'add a settings screen', null, 'queued');
  return { h, s: goalRunnerOn(h, { plan: null, answer: null, tasks }), gid, running, queued, other, calls, tasks };
};

const goalRow = (h: TestHarness, gid: string): { readonly state: string; readonly summary: string } => {
  const goals = h.store.goals();
  const g = goals.ok ? goals.value.find((r) => r.id === gid) : undefined;
  return { state: g?.state ?? '', summary: g?.summary ?? '' };
};

const PAUSED = (gid: string): { readonly state: string; readonly summary: string } => ({ state: 'awaiting', summary: ownerPaused(gid) });

const lastActionOf = (h: TestHarness, taskId: string): string => taskRows(h.store).find((r) => r.id === taskId)?.lastAction ?? '';

const WAIT = { timeout: 15_000 } as const;
const PLAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"review both","mode":"review","depends_on":[0,1]}]}';
const UPLOADER = 'Ship uploader\nDone when: retries work\nConstraint: preserve API';
const OWNER = 'Keep filenames intact.\nKeep exponential backoff.';

/** An initial planner failed before executable work was filed, as in #3609 and #3613. */
const failedPlanningGoal = (h: TestHarness, state: GoalRow['state']): string => {
  const added = h.store.addGoal(UPLOADER, OWNER);
  if (!added.ok) throw added.error;
  const gid = added.value;
  const failed = h.store.addTask(answerLine('investigate', gid), 'investigate', { operation: 'answer', originalRequest: UPLOADER, goalId: gid, targetId: null, fixId: null, repo: null, evidence: UPLOADER, inputState: {} });
  if (!failed.ok) throw failed.error;
  h.store.updateTask(failed.value, { state: 'failed', summary: 'interrupted' });
  h.store.updateGoal(gid, { state, summary: 'planner failed' });
  return gid;
};

/** How often the goal's ceiling card was raised. */
const ceilingCards = (h: TestHarness): number => h.seen.filter((e) => e.type === 'question.asked' && e.text.includes('has spent')).length;

describe('/pause gN (S197)', () => {
  it('holds its queued tasks, pauses its running ones, and leaves a task of no goal alone', () => {
    const { h, s, gid, running, queued, other, calls } = goalOf();
    const said = s.goals.pause(gid);
    expect(said).toEqual(ok(`“ship the login” paused: 1 running pause at their next checkpoint, 1 queued held — /resume ${gid} to carry on`));
    expect(goalRow(h, gid)).toEqual(PAUSED(gid));
    expect(calls).toEqual([`hold ${queued} goal ${gid} paused`, `pause ${running} with goal ${gid}`]);
    expect(calls.join('\n')).not.toContain(` ${other} `);
  });

  it('refuses a goal that does not exist, is over, or is already paused', () => {
    const { h, s, gid } = goalOf();
    expect(s.goals.pause('g999')).toEqual({ ok: false, error: 'no goal g999' });
    const empty = h.store.addGoal('nothing filed yet', '');
    if (!empty.ok) throw empty.error;
    expect(s.goals.pause(empty.value).ok).toBe(true);
    expect(goalRow(h, empty.value)).toEqual(PAUSED(empty.value));
    expect(s.goals.pause(gid).ok).toBe(true);
    expect(s.goals.pause(gid)).toEqual({ ok: false, error: `“ship the login” is already paused — /resume ${gid} to carry it on` });
    h.store.updateGoal(gid, { state: 'merged' });
    expect(s.goals.pause(gid)).toEqual({ ok: false, error: '“ship the login” is already merged; nothing to pause' });
  });

  it.each(['before answer', 'after answer', 'after restart'] as const)('holds a planner-only goal until resumed %s (#3654)', async (resumeAt) => {
    const h = recordedHarness();
    const pending = Promise.withResolvers<Awaited<ReturnType<GoalsOptions['planner']>>>();
    const planner = vi.fn(() => pending.promise);
    const s = goalRunnerOn(h, { plan: null, planner, answer: 'y', profile: 'full-auto' });
    const filed = s.goals.plan('ship the login');
    if (!filed.ok) throw new Error(filed.error);
    const gid = filed.value.goalId;
    await vi.waitFor(() => { expect(planner).toHaveBeenCalledTimes(1); }, WAIT);
    expect(s.goals.pause(gid).ok).toBe(true);
    expect(goalRow(h, gid)).toEqual(PAUSED(gid));
    expect(h.seen.filter((e) => e.type === 'goal.waiting').at(-1)).toMatchObject({ goalId: gid, reason: ownerPaused(gid) });
    if (resumeAt === 'before answer') expect(s.goals.unpause(gid).ok).toBe(true);
    const plan = parsePlan(PLAN);
    if (plan === null) throw new Error('invalid fixture plan');
    pending.resolve(ok(plan));
    if (resumeAt === 'before answer') {
      await vi.waitFor(() => { expect(s.started).toHaveLength(2); }, WAIT);
    } else {
      await vi.waitFor(() => {
        const row = h.store.goal(gid);
        expect(row.ok ? row.value?.plan : '').toBe(JSON.stringify(plan));
      }, WAIT);
      expect(goalRow(h, gid)).toEqual(PAUSED(gid));
      expect(s.started).toEqual([]);
      expect(h.asker.pending()).toEqual([]);
      expect(taskRows(h.store)).toEqual([]);
      if (resumeAt === 'after restart') {
        s.goals.stop();
        const again = goalRunnerOn(h, { plan: null, planner, answer: 'y', profile: 'full-auto' });
        again.goals.resume();
        expect(goalRow(h, gid)).toEqual(PAUSED(gid));
        expect(again.goals.unpause(gid).ok).toBe(true);
        await vi.waitFor(() => { expect(again.started).toHaveLength(2); }, WAIT);
        again.goals.stop();
      } else {
        expect(s.goals.unpause(gid).ok).toBe(true);
        await vi.waitFor(() => { expect(s.started).toHaveLength(2); }, WAIT);
      }
    }
    expect(planner).toHaveBeenCalledTimes(1);
    expect(h.seen.filter((e) => e.type === 'goal.approved')).toHaveLength(1);
    s.goals.stop();
  });

  it('pauses a task of it that starts while it is paused: its slot was granted before the pause', () => {
    const { h, s, gid, queued, calls } = goalOf();
    s.goals.pause(gid);
    calls.length = 0;
    workerStarted(h.bus, queued);
    expect(calls).toEqual([`pause ${queued} with goal ${gid}`]);
    expect(goalRow(h, gid)).toEqual(PAUSED(gid));
  });

  it('says held on a queued row only where no slot was granted: a starting row keeps saying starting', () => {
    const h = bootHarness();
    const { gid, queued } = goalOf(h);
    const granted = filedTask(h, 'add the signup route', { goalId: gid, state: 'queued', lastAction: STARTING_ROW });
    // The runner's own controls: no slot waiter is held at the take, so the row is what says it.
    const s = goalRunnerOn(h, { plan: null, answer: null });
    expect(s.goals.pause(gid).ok).toBe(true);
    expect(lastActionOf(h, queued)).toBe(heldLine(`goal ${gid} paused`));
    expect(lastActionOf(h, granted)).toBe(STARTING_ROW);
  });

  it('stays paused by you when a park pause under it clears: only your /resume lifts it', () => {
    const { h, s, gid, running, queued } = goalOf();
    walls.parked(h.bus, running);
    walls.parked(h.bus, queued);
    expect(goalRow(h, gid).state).toBe('awaiting');
    expect(s.goals.pause(gid).ok).toBe(true);
    // Both parks clear: a goal its parks alone paused would carry on here.
    reportDone(h, running);
    reportDone(h, queued);
    expect(goalRow(h, gid)).toEqual(PAUSED(gid));
  });

  it('stays paused by you across a restart, never "parked at its ceiling"', () => {
    const first = goalOf();
    expect(first.s.goals.pause(first.gid).ok).toBe(true);
    first.s.goals.stop();
    const again = goalRunnerOn(first.h, { plan: null, answer: null, tasks: first.tasks });
    again.goals.resume();
    expect(goalRow(first.h, first.gid)).toEqual(PAUSED(first.gid));
    // …and a task of it starting after the restart is paused too, not read as you resuming the goal.
    first.calls.length = 0;
    workerStarted(first.h.bus, first.queued);
    expect(first.calls).toEqual([`pause ${first.queued} with goal ${first.gid}`]);
    expect(goalRow(first.h, first.gid)).toEqual(PAUSED(first.gid));
    again.goals.stop();
  });
});

describe('/resume gN (S197)', () => {
  it.each(['failed', 'awaiting', 'open fallback card'] as const)('re-plans after initial planner failure from %s without duplicates or overriding owner pauses', async (stage) => {
    const h = recordedHarness();
    const gid = failedPlanningGoal(h, stage === 'open fallback card' ? 'planning' : stage);
    let finish: (plan: Awaited<ReturnType<Planner>>) => void = () => { throw new Error('planner did not start'); };
    const planner = vi.fn<Planner>(() => new Promise((resolve) => { finish = resolve; }));
    if (stage === 'open fallback card') planner.mockResolvedValueOnce(err('interrupted'));
    const s = goalRunnerOn(h, { plan: null, answer: null, planner });
    try {
      if (stage === 'open fallback card') {
        s.goals.resume();
        await vi.waitFor(() => { expect(h.asker.pending().filter((q) => q.kind === 'plan' && q.goalId === gid)).toHaveLength(1); });
      }
      expect(s.goals.unpause(gid)).toEqual(ok(`goal ${gid} carries on: retrying its initial plan`));
      expect(s.goals.unpause(gid)).toEqual(err(`goal ${gid} is already planning`));
      const calls = stage === 'open fallback card' ? 2 : 1;
      await vi.waitFor(() => { expect(planner).toHaveBeenCalledTimes(calls); });
      expect(planner.mock.calls[calls - 1]?.[0]).toContain(UPLOADER);
      expect(planner.mock.calls[calls - 1]?.[1]).toContain(OWNER);
      expect(h.seen.filter((e) => e.type === 'goal.resumed')).toHaveLength(1);
      expect(s.goals.pause(gid).ok).toBe(true);
      const plan = parsePlan(PLAN);
      if (plan === null) throw new Error('invalid plan fixture');
      finish(ok(plan));
      await vi.waitFor(() => { expect(h.store.goal(gid)).toMatchObject({ ok: true, value: { plan: JSON.stringify(plan), state: 'awaiting', summary: ownerPaused(gid) } }); });
      expect(s.started).toEqual([]);
    } finally { s.goals.stop(); h.store.close(); }
  });

  const independentResume = async (lands: 'before' | 'after'): Promise<void> => {
    const { h, s, gid, running, queued, calls, tasks } = goalOf();
    const release = Promise.withResolvers<undefined>();
    const signals: (AbortSignal | undefined)[] = [];
    const resumed: ReturnType<GoalsOptions['tasks']['resume']>[] = [];
    let completed = 0;
    vi.spyOn(tasks, 'resume').mockImplementation((id) => {
      calls.push(`resume ${id}`);
      const pending = (async () => {
        signals.push(cancellationSignal());
        await release.promise;
        return await cancellationIO(() => { completed += 1; return Promise.resolve(ok('checkpoint kept')); });
      })();
      resumed.push(pending);
      void pending.catch(() => undefined);
      return pending;
    });
    const mine = fileIn(h, 'add the logout route', gid, 'paused');
    h.store.updateTask(mine, { summary: pausedOutcome('by you') });
    try {
      s.goals.pause(gid);
      if (lands === 'before') h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
      calls.length = 0;
      expect(s.goals.unpause(gid).ok).toBe(true);
      if (lands === 'after') {
        h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
        h.bus.emit({ type: 'task.paused', taskId: running, why: `with goal ${gid}`, lift: `/resume ${running}` });
      }
      expect(goalRow(h, gid)).toEqual({ state: 'running', summary: 'resumed by you' });
      expect(calls).toEqual([`hold ${queued} `, `resume ${running}`]);
      s.goals.stop();
      await s.goals.whenIdle?.();
      expect(signals).toEqual([undefined]);
      expect(completed).toBe(0);
      release.resolve(undefined);
      await Promise.all(resumed);
      expect(completed).toBe(1);
      expect(h.store.task(mine)).toMatchObject({ ok: true, value: { state: 'paused', summary: pausedOutcome('by you') } });
    } finally {
      release.resolve(undefined); s.goals.stop();
      await Promise.allSettled(resumed);
      await s.goals.whenIdle?.(); h.store.close();
    }
  };

  it('lifts the holds and resumes what its pause stopped, never a task you paused yourself', () => independentResume('before'));

  it('resumes a task whose pause lands after you resumed the goal', () => independentResume('after'));

  it('never asks again a ceiling you approved, and a start under the pause keeps it paused even when its pause is refused', async () => {
    const calls: string[] = [];
    const tasks = { ...recordingTasks(calls), pause: () => ({ ok: false as const, error: 'task #3 is not running' }) };
    const s = goalRunnerOn(bootHarness(), { plan: PLAN, answer: 'y', tasks });
    s.goals.plan('add auth to the api and review it');
    await vi.waitFor(() => { expect(s.started).toHaveLength(2); }, WAIT);
    s.h.store.updateTask('1', { costUsd: 40 });
    reportDone(s.h, '1');
    await vi.waitFor(() => { expect(goalRow(s.h, 'g1').state).toBe('running'); expect(ceilingCards(s.h)).toBe(1); }, WAIT);
    expect(s.goals.pause('g1').ok).toBe(true);
    workerStarted(s.h.bus, '3');
    expect(goalRow(s.h, 'g1')).toEqual(PAUSED('g1'));
    expect(s.goals.unpause('g1').ok).toBe(true);
    reportDone(s.h, '2');
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toContain('3'); }, WAIT);
    expect(ceilingCards(s.h)).toBe(1);
    s.goals.stop();
  });

  it('refuses a goal you did not pause', () => {
    const { s, gid } = goalOf();
    expect(s.goals.unpause(gid)).toEqual({ ok: false, error: '“ship the login” is not paused by you — /resume a task of it to carry that task on' });
    expect(s.goals.unpause('g999')).toEqual({ ok: false, error: 'no goal g999' });
  });
});

// The goal token pause (the owner, 2026-10-29) is retired, 2026-11-16: a goal is one request, and its request's allowance
// holds every leg of it before the leg starts, on every dial (`request-room.ts`; decisions 18-20). A goal past what used to
// pause it runs on here; one that pause paused before the change still waits on the owner's own word.
/** The goal's tasks started so far, once they are `ids`. */
const startedAre = (s: { readonly started: readonly { readonly taskId: string }[] }, ids: readonly string[]): Promise<void> => vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(ids); }, WAIT);

/** Two tasks running at g154's 351M-token shape, past where the retired pause stopped a goal. */
const pastTheOldPause = async (): Promise<{ readonly h: TestHarness; readonly s: GoalSession; readonly calls: string[] }> => {
  const h = recordedHarness(), calls: string[] = [];
  const s = goalRunnerOn(h, { plan: PLAN, answer: null, profile: 'full-auto', tasks: recordingTasks(calls) });
  s.goals.plan('add auth to the api and review it');
  await startedAre(s, ['1', '2']);
  h.store.updateTask('2', { state: 'running' });
  h.store.addUsage({ taskId: '1', workerId: 'w-1', path: 'worker', role: '', input: 100_000_000, output: 1_000_000, cacheRead: 250_000_000, cacheWrite: 0, costUsd: 0 });
  return { h, s, calls };
};

describe('the retired goal token pause', () => {
  it('runs a goal on past what used to pause it: nothing held or paused, no card, its next task started', async () => {
    const { h, s, calls } = await pastTheOldPause();
    try {
      reportDone(h, '1');
      reportDone(h, '2');
      await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toContain('3'); }, WAIT);
      expect([goalRow(h, 'g1').state, calls, h.seen.filter((e) => e.type === 'question.asked').length]).toEqual(['running', [], 0]);
    } finally { s.goals.stop(); await s.goals.whenIdle?.(); h.store.close(); }
  });

  it('still lets your /resume lift a goal that pause paused before it was retired', () => {
    expect(pausedByOwner({ state: 'awaiting', summary: 'paused at its token pause: 351.0M tokens of its 350.0M pause — /resume g1 to carry on, /kill g1 to stop it' })).toBe(true);
  });
});
