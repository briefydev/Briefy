// `/pause gN` and `/resume gN`: pausing a goal's running tasks one by one only frees their slots for its own queued
// tasks, which start within minutes. The goal's own pause holds its queued tasks, pauses its running ones, and is
// lifted by the user and nobody else.
import { describe, expect, it, vi } from 'vitest';
import { heldLine } from '../core/limits.js';
import { err, ok } from '../core/result.js';
import { STARTING_ROW } from '../core/words.js';
import { parsePlan } from '../core/goal.js';
import { taskRows, type GoalRow } from '../memory/store.js';
import { bootHarness, filedTask, goalRunnerOn, recordedHarness, reportDone, workerStarted, type GoalSession, type TestHarness } from './fixture.js';
import { startedAre } from './accepted-goal-fixture.js';
import type { GoalsOptions } from './goals.js';
import { pausedOnRow, pausedOutcome } from './legs.js';
import { pausedByUser } from '../memory/held.js';
import { BY_YOU } from '../tools/types.js';
import { ownerPaused } from './park.js';
import { cancellationSignal } from '../core/abort.js';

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
  resumeNow: (id) => {
    calls.push(`resume ${id}`);
    return ok({ said: `task #${id} resumes`, from: 'checkpoint' });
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

/** A goal whose first list failed before executable work was filed, as in #3609 and #3613 (an old row: its planner
 *  answer failed). */
const failedPlanningGoal = (h: TestHarness, state: GoalRow['state']): string => {
  const added = h.store.addGoal(UPLOADER, OWNER);
  if (!added.ok) throw added.error;
  const gid = added.value;
  const failed = h.store.addTask(`Read the code and plan goal ${gid}`, 'investigate', { operation: 'answer', originalRequest: UPLOADER, goalId: gid, targetId: null, fixId: null, repo: null, evidence: UPLOADER, inputState: {} });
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

  it('stays paused by you when its tasks finish: only your /resume lifts it', () => {
    const { h, s, gid, running, queued } = goalOf();
    expect(s.goals.pause(gid).ok).toBe(true);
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
  it('puts its card up again after its list failed to file, and keeps your pause over it', async () => {
    const h = recordedHarness();
    const gid = failedPlanningGoal(h, 'failed');
    const s = goalRunnerOn(h, { plan: null, answer: null });
    try {
      expect(s.goals.unpause(gid)).toEqual(ok(`goal ${gid} carries on: its card goes up again`));
      expect(s.goals.pause(gid).ok).toBe(true);
      await s.goals.whenIdle?.();
      const row = h.store.goal(gid);
      expect(row).toMatchObject({ ok: true, value: { state: 'awaiting', summary: ownerPaused(gid) } });
      expect(parsePlan(row.ok ? row.value?.plan ?? null : null)?.tasks.map((t) => t.line)).toEqual([UPLOADER.split('\n')[0]]);
      expect([h.seen.filter((e) => e.type === 'goal.resumed').length, s.started, h.asker.pending()]).toEqual([1, [], []]);
    } finally { s.goals.stop(); h.store.close(); }
  });

  const independentResume = async (lands: 'before' | 'after'): Promise<void> => {
    const { h, s, gid, running, queued, calls, tasks } = goalOf();
    // The resume is decided when it is asked; the run it starts is the runner's, which a stopped goal's cancellation
    // never reaches (`restart.test.ts` "keeps one independent primary runner…", its `goalScope`).
    const signals: (AbortSignal | undefined)[] = [];
    vi.spyOn(tasks, 'resumeNow').mockImplementation((id) => {
      calls.push(`resume ${id}`);
      signals.push(cancellationSignal());
      return ok({ said: 'checkpoint kept', from: 'checkpoint' });
    });
    const mine = fileIn(h, 'add the logout route', gid, 'paused');
    h.store.updateTask(mine, { summary: pausedOutcome('by you'), heldBy: 'user' });
    try {
      s.goals.pause(gid);
      if (lands === 'before') h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
      calls.length = 0;
      expect(s.goals.unpause(gid, true).ok).toBe(true);
      if (lands === 'after') {
        h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
        h.bus.emit({ type: 'task.paused', taskId: running, why: `with goal ${gid}`, lift: `/resume ${running}` });
      }
      expect(goalRow(h, gid)).toEqual({ state: 'running', summary: 'resumed by you' });
      expect(calls).toEqual([`hold ${queued} `, `resume ${running}`]);
      s.goals.stop();
      await s.goals.whenIdle?.();
      expect(signals).toEqual([undefined]);
      expect(h.store.task(mine)).toMatchObject({ ok: true, value: { state: 'paused', summary: pausedOutcome('by you') } });
    } finally { s.goals.stop(); h.store.close(); }
  };

  // The count is what really resumed: each refused task is named in its own words, and none resumed never reads as going
  // on. The refusals are ones a paused task's resume can meet: Briefy stopping, a goal branch that cannot be read.
  it('counts what its resume really resumed, naming each refusal', () => {
    const { h, s, gid, running, tasks } = goalOf();
    const second = fileIn(h, 'add the logout route', gid, 'running');
    const refusals = new Map<string, string>();
    vi.spyOn(tasks, 'resumeNow').mockImplementation((id) => { const why = refusals.get(id); return why === undefined ? ok({ said: 'resumes', from: 'checkpoint' }) : err(why); });
    const unpaused = (): ReturnType<typeof s.goals.unpause> => {
      s.goals.pause(gid);
      for (const id of [running, second]) h.store.updateTask(id, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
      return s.goals.unpause(gid, true);
    };
    const stopping = `task #${second} is not resumed: Briefy is stopping; /resume it again once Briefy is back`;
    const unread = `task #${running} cannot resume: goal ${gid}'s branch could not be read (database is locked), and cut from main it would not see the goal's earlier work`;
    try {
      const tail = 'its queued tasks wait for a slot again';
      expect(unpaused()).toEqual(ok(`“ship the login” carries on: 2 paused with it resume, ${tail}`));
      refusals.set(second, stopping);
      expect(unpaused()).toEqual(ok(`“ship the login” carries on: 1 of 2 paused with it resume, ${tail} · ${stopping}`));
      refusals.set(running, unread);
      expect(unpaused()).toEqual(ok(`“ship the login” is running again, but none of the 2 paused with it resumed; ${tail} · ${unread} · ${stopping}`));
    } finally { s.goals.stop(); h.store.close(); }
  });

  // A pause that lands after the goal was resumed is resumed at once, and nobody reads that answer: a refusal is said
  // on the task's own row.
  it('says on the task’s row that a pause landing after its goal resumed could not be resumed', () => {
    const { h, s, gid, running, tasks } = goalOf();
    const why = `task #${running} is not resumed: Briefy is stopping; /resume it again once Briefy is back`;
    vi.spyOn(tasks, 'resumeNow').mockReturnValue(err(why));
    try {
      s.goals.pause(gid);
      expect(s.goals.unpause(gid, true).ok).toBe(true);
      h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) });
      h.bus.emit({ type: 'task.paused', taskId: running, why: `with goal ${gid}`, lift: `/resume ${running}` });
      expect(h.seen.filter((e) => e.type === 'task.alert' && e.taskId === running).map((e) => (e.type === 'task.alert' ? e.detail : ''))).toEqual([`not resumed with ${gid}: ${why}`]);
    } finally { s.goals.stop(); h.store.close(); }
  });

  it('lifts the holds and resumes what its pause stopped, never a task you paused yourself', () => independentResume('before'));

  it('resumes a task whose pause lands after you resumed the goal', () => independentResume('after'));

  /** The goal resumed by the user: nothing goes on, and the reply names `id` as the user's with the words of its hold. */
  const resumedNaming = ({ h, s, gid, calls }: Goal, id: string, what: string): void => {
    calls.length = 0;
    expect(s.goals.unpause(gid, true)).toEqual(ok(`“ship the login” carries on: 0 paused with it resume, its queued tasks wait for a slot again · #${id} was ${what} by the user; /resume ${id} carries it on`));
    expect(calls.filter((c) => c.startsWith('resume'))).toEqual([]);
    s.goals.stop(); h.store.close();
  };

  // The plain case, through the user's own pause door: the row's words become the user's, and it is named all the same.
  it('names a task the user paused after the goal’s pause stopped it, and counts only what goes on', () => {
    const goal = goalOf(), { h, s, gid, running } = goal;
    const ended = fileIn(h, 'add the signup route', gid, 'failed');
    expect(h.store.updateTask(ended, { stopRevision: 1, stopReason: 'stopped from the board' }).ok).toBe(true);
    s.goals.pause(gid);
    expect(h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`) }).ok).toBe(true);
    expect(pausedByUser(h.store, running, { pause: () => ok(''), onRow: () => pausedOnRow({ store: h.store, bus: h.bus }, running, BY_YOU) })).toEqual(ok(`task #${running} stays paused until you /resume ${running}`));
    // A task the user's stop ended before the goal paused is over, and not named.
    resumedNaming(goal, running, 'paused');
  });

  // Crossed: the task's own pause and the goal's landed together, so the row keeps the goal's words over the user's hold.
  it.each([
    ['paused', { heldBy: 'user' }],
    ['stopped', { stopRevision: 1, stopReason: 'stopped from the board' }],
  ] as const)('counts only what really goes on, and names a task the user %s on its own', (what, own) => {
    const goal = goalOf(), { h, s, gid, running } = goal;
    s.goals.pause(gid);
    expect(h.store.updateTask(running, { state: 'paused', summary: pausedOutcome(`with goal ${gid}`), ...own }).ok).toBe(true);
    resumedNaming(goal, running, what);
  });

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
    expect(s.goals.unpause('g1', true).ok).toBe(true);
    reportDone(s.h, '2');
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toContain('3'); }, WAIT);
    expect(ceilingCards(s.h)).toBe(1);
    s.goals.stop();
  });

  // Any resume lifted it, the chat's on a turn nobody typed included.
  it('leaves a goal you paused to your own resume, and lets Briefy carry on the pause the chat took by itself', () => {
    const { h, s, gid } = goalOf();
    expect(s.goals.pause(gid).ok).toBe(true);
    expect(s.goals.unpause(gid)).toEqual({ ok: false, error: `${gid} was paused by the user; /resume ${gid} carries it on` });
    expect(goalRow(h, gid)).toEqual(PAUSED(gid));
    expect(s.goals.unpause(gid, 'hold').ok).toBe(true);
    expect(s.goals.pause(gid, 'briefy').ok).toBe(true);
    expect(goalRow(h, gid)).toEqual({ state: 'awaiting', summary: ownerPaused(gid, 'briefy') });
    // Your own pause over the chat's is yours from then on.
    expect([s.goals.pause(gid).ok, goalRow(h, gid), s.goals.unpause(gid).ok]).toEqual([true, PAUSED(gid), false]);
    expect(s.goals.unpause(gid, true).ok).toBe(true);
    expect(s.goals.pause(gid, 'briefy').ok).toBe(true);
    expect([s.goals.unpause(gid).ok, goalRow(h, gid)]).toEqual([true, { state: 'running', summary: 'resumed by Briefy' }]);
  });

  it('refuses a goal you did not pause', () => {
    const { s, gid } = goalOf();
    expect(s.goals.unpause(gid)).toEqual({ ok: false, error: '“ship the login” is not paused by you — /resume a task of it to carry that task on' });
    expect(s.goals.unpause('g999')).toEqual({ ok: false, error: 'no goal g999' });
  });

  // A dropped goal is refused in words that name the drop, never sent to a task's /resume, which refuses it too.
  it('refuses a dropped goal by its drop, and moves nothing', () => {
    const { h, s, gid, calls } = goalOf();
    expect(s.goals.kill(gid).ok).toBe(true);
    const before = [goalRow(h, gid), calls.length];
    expect(s.goals.unpause(gid)).toEqual({ ok: false, error: '“ship the login” was dropped, and nothing resumes it or any task of it — send what is left of it again as a new line' });
    expect([goalRow(h, gid), calls.length]).toEqual(before);
  });
});

// No goal is paused for its tokens: a goal is one request, and its request's allowance holds every leg of it before the
// leg starts, on every dial (`request-room.ts`). A goal past such a pause's old limit runs on here; one an earlier
// version paused still waits on the user's own word.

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
});
