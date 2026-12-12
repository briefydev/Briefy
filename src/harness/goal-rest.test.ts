// A goal whose unfinished tasks are all paused waits on them (`goal-rest.ts`): the owner's store held two goals that read
// `running` for days with nothing in them a machine could move, picked up, held awake for and asked their ceiling at
// every boot. Each case drives the real goal runner over a real store, on the events the task runner says.
import { describe, expect, it, vi } from 'vitest';
import { BUDGET, KILL } from '../core/budgets.js';
import { parsePlan, type Plan } from '../core/goal.js';
import { err, ok } from '../core/result.js';
import { afterRow, ASK_AGAIN, CANNOT_GO_ON, CORRECTION_HELD, FOR_AN_UPDATE, goOnWithout } from '../core/words.js';
import { waitFor } from '../core/wait.js';
import { taskIn, type TaskPatch } from '../memory/store.js';
import { emptyCheckpoint } from '../workers/report.js';
import { approveGoal } from './accepted-goal-fixture.js';
import { removeRow } from './crew.js';
import { filedTask, goalRunnerOn, goalStateIn, goalSummaryIn, recordedHarness, reportDone, settled, type GoalSession, type TestHarness } from './fixture.js';
import { FIX_MARKER } from './integrate.js';
import { pausedOutcome, requeue } from './legs.js';
import { heldByTheDay, ownerPaused } from './park.js';
import type { Planner } from './planner.js';
import { admittedRequest, atRequestLimit } from './request-room.js';
import { afterRestart, goOn } from './restart.js';
import { admitResume } from './goal-waits.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import type { WorkerAnswer } from './worker-answer.js';

const PAST_CEILING = BUDGET.perGoalUsd + 5;
const AFTER_FIRST: Plan = { tasks: [{ line: 'add the login', mode: 'implement', depends_on: [] }, { line: 'document the login', mode: 'implement', depends_on: [0] }] };
const TWO = ['add the login', 'add the logout'];

type Booting = Partial<Parameters<typeof goalRunnerOn>[1]>;
/** An approved goal of these tasks, filed and not started: what a boot finds. */
const filed = (plan: readonly string[] | Plan): { readonly h: TestHarness; readonly ids: readonly string[] } => {
  const h = recordedHarness(), added = h.store.addGoal('ship the login', 'Ship the login, documented.');
  if (!added.ok) throw added.error;
  return { h, ids: approveGoal(h, added.value, plan) };
};
/** The daemon's goal runner over it, its first steps taken. */
const booted = async (h: TestHarness, o: Booting = {}): Promise<GoalSession> => { const s = goalRunnerOn(h, { plan: null, answer: null, ...o }); s.goals.resume(); await s.goals.whenIdle?.(); return s; };
const save = (h: TestHarness, id: string, patch: TaskPatch): void => { expect(h.store.updateTask(id, patch).ok).toBe(true); };
/** A goal of these tasks whose workers are all on them. */
const working = async (plan: readonly string[] | Plan, o: Booting = {}): Promise<{ readonly h: TestHarness; readonly s: GoalSession; readonly ids: readonly string[] }> => {
  const { h, ids } = filed(plan), s = await booted(h, o);
  for (const { taskId } of s.started) save(h, taskId, { state: 'running', workerId: 'w1' });
  return { h, s, ids };
};
const idle = (s: GoalSession): Promise<void> => s.goals.whenIdle?.() ?? Promise.resolve();
/** A pause landing, as the runner says it: the row, then the event. */
const pause = (h: TestHarness, id: string, why = 'by you'): void => { save(h, id, { state: 'paused', summary: pausedOutcome(why) }); h.bus.emit({ type: 'task.paused', taskId: id, why, lift: `/resume ${id}` }); };
/** A `/resume` taken, its worker on the task again. */
const resume = (h: TestHarness, id: string): void => { expect(requeue(h, id).ok).toBe(true); save(h, id, { state: 'running' }); };
/** A task ending as the runner says it failed, or that you stopped it. */
const ends = (h: TestHarness, id: string, message: string): void => { save(h, id, { state: 'failed', summary: message }); h.bus.emit({ type: 'task.failed', taskId: id, message }); };
const waits = (h: TestHarness): readonly string[] => h.seen.flatMap((e) => (e.type === 'goal.waiting' ? [e.reason] : []));
const resumes = (h: TestHarness): number => h.seen.filter((e) => e.type === 'goal.resumed').length;
/** Nothing judged the goal, documented it, or asked what it may spend. */
const untouched = (h: TestHarness): void => { expect(h.seen.filter((e) => e.type === 'goal.done' || e.type === 'goal.checking' || e.type === 'question.asked' || e.type === 'supervisor.decided')).toEqual([]); };
/** The goal waits on `reason`, said `times` times over. */
const waiting = (h: TestHarness, reason: string, times = 1): void => { expect([goalStateIn(h), goalSummaryIn(h), waits(h).filter((r) => r === reason).length]).toEqual(['awaiting', reason, times]); };
/** It runs, and has said it waits on nothing. */
const unsaid = (h: TestHarness): void => { expect([goalStateIn(h), waits(h)]).toEqual(['running', []]); };
/** The resume of one it names carries it on, and that one is done. */
const carries = async (h: TestHarness, s: GoalSession, id: string): Promise<void> => {
  resume(h, id);
  await idle(s);
  expect([goalStateIn(h), resumes(h)]).toEqual(['running', 1]);
  reportDone(h, id);
  await idle(s);
};
/** Done, having waited once. */
const ended = (h: TestHarness, s: GoalSession): void => {
  expect([goalStateIn(h), waits(h).length]).toEqual(['done', 1]);
  s.goals.stop();
};
const ON_FIRST = 'waiting on #1: paused by you — /resume 1';
const ON_SECOND = 'waiting on #2: paused by you — /resume 2';
/** Both paused the same way: the one why they share is said once (`goal-block.ts`, the first-time walk 2026-11-28). */
const ON_BOTH = 'waiting on #1, #2: paused by you — /resume 1 · /resume 2';

describe('a goal with nothing left but paused tasks', () => {
  it.each(['auto-edits', 'full-auto'] as const)('waits on the one you paused, its ceiling unasked, and a restart says nothing again (%s)', async (profile) => {
    const { h, s } = await working(['add the login'], { profile });
    save(h, '1', { costUsd: PAST_CEILING });
    pause(h, '1');
    await idle(s);
    waiting(h, ON_FIRST);
    expect(h.seen.filter((e) => e.type === 'goal.waiting')).toMatchObject([{ goalId: 'g1', taskId: '1', words: 'Ship the login, documented.' }]);
    s.goals.stop();
    const again = await booted(h, { profile });
    waiting(h, ON_FIRST);
    untouched(h);
    again.goals.stop();
  });

  it.each(['auto-edits', 'full-auto'] as const)('is set to wait by the boot that finds it running, once, its ceiling unasked (%s)', async (profile) => {
    const { h } = filed(TWO);
    save(h, '1', { state: 'paused', summary: 'paused by a restart — /resume 1', costUsd: PAST_CEILING });
    save(h, '2', { state: 'paused', summary: pausedOutcome('by you') });
    const boots = [await booted(h, { profile }), await booted(h, { profile })];
    waiting(h, 'waiting on #1, #2: #1 paused by a restart · #2 paused by you — /resume 1 · /resume 2');
    expect([waits(h).length, resumes(h)]).toEqual([1, 0]);
    untouched(h);
    for (const s of boots) s.goals.stop();
  });

  // The phone, 2026-11-25: a hold cut at its count read "…unproven on it. Nobody is asked h…" in the goal's news.
  it('cuts a long reason where a sentence ends, never inside a word', async () => {
    const { h, s } = await working(['add the login']);
    const why = 'on an untested CLI: its CLI 2.1.332 is newer than this route\'s controls were tested on (2.1.310 to 2.1.331), so they are unproven on it. Nobody is asked here, so it does not run unattended.';
    pause(h, '1', why);
    await idle(s);
    waiting(h, 'waiting on #1: paused on an untested CLI: its CLI 2.1.332 is newer than this route\'s controls were tested on (2.1.310 to 2.1.331), so they are unproven on it. — /resume 1');
    s.goals.stop();
  });

  it('holds what is queued behind the paused one, and runs on to its end once that is resumed', async () => {
    const { h, s } = await working(AFTER_FIRST);
    pause(h, '1');
    await idle(s);
    waiting(h, ON_FIRST);
    expect([taskIn(h.store, '2')?.state, taskIn(h.store, '2')?.lastAction, s.started.map((t) => t.taskId)]).toEqual(['queued', afterRow(['1']), ['1']]);
    await carries(h, s, '1');
    expect(s.started.map((t) => t.taskId)).toEqual(['1', '2']);
    reportDone(h, '2');
    await idle(s);
    ended(h, s);
  });

  it.each([['1', ON_SECOND], ['2', ON_FIRST]] as const)('names both it waits on; resuming #%s carries it on, and then it waits on the other', async (resumed, left) => {
    const { h, s } = await working(TWO);
    pause(h, '1');
    await idle(s);
    unsaid(h);
    pause(h, '2');
    await idle(s);
    waiting(h, ON_BOTH);
    await carries(h, s, resumed);
    waiting(h, left);
    s.goals.stop();
  });

  it('is carried on by the stop of one it names, and by the removal of one that failed', async () => {
    const { h, s } = await working([...TWO, 'add the reset']);
    ends(h, '3', 'worker gave up');
    pause(h, '1');
    pause(h, '2');
    await idle(s);
    waiting(h, 'waiting on #3, #1, #2: #3 worker gave up · #1 paused by you · #2 paused by you — /resume 3, or /resume 3 <what holds> · /resume 1 · /resume 2');
    expect((await removeRow(h, '3')).ok).toBe(true);
    await idle(s);
    waiting(h, ON_BOTH);
    ends(h, '1', 'killed by you while paused');
    await idle(s);
    waiting(h, ON_SECOND);
    ends(h, '2', 'killed by you while paused');
    await idle(s);
    // Nothing is left to wait on: it is judged as it stands, and ends with what the judge said — never a wait on it.
    expect([goalSummaryIn(h).startsWith('waiting on #'), h.seen.some((e) => e.type === 'goal.done' && e.state === 'done'), goalStateIn(h)]).toEqual([false, false, 'failed']);
    expect(goalSummaryIn(h)).toContain('no current completion evidence');
    s.goals.stop();
  });

  it('is carried on by a named task that lands through its own pull request', async () => {
    const { h, s } = await working(TWO);
    pause(h, '1');
    reportDone(h, '2');
    await idle(s);
    waiting(h, ON_FIRST);
    save(h, '1', { state: 'merged' });
    h.bus.emit({ type: 'task.merged', taskId: '1', branch: 'feat/login', files: [], auto: false });
    await idle(s);
    expect([resumes(h), goalSummaryIn(h).startsWith('waiting on #')]).toEqual([1, false]);
    s.goals.stop();
  });

  it.each([
    ['running', (h: TestHarness) => { expect(taskIn(h.store, '2')?.state).toBe('running'); }],
    ['paused for an update', (h: TestHarness) => { pause(h, '2', FOR_AN_UPDATE); }],
  ] as const)('stays running while another of its tasks is %s', async (_, other) => {
    const { h, s } = await working(TWO);
    pause(h, '1');
    other(h);
    await idle(s);
    unsaid(h);
    s.goals.stop();
  });

  // Truth review, 2026-11-29: Briefy's own resume of a step paused for an update, its refused report unsettled, was
  // refused at the door and nothing was written — the row still read "/resume to continue", so its goal never rested and
  // every boot asked again. The door writes the hold, and the goal waits on the stop that lets it go on without the step.
  it('rests on a step paused for an update whose resume the door refuses, the hold written on its row', async () => {
    const { h, s } = await working(['add the login']);
    await withRetryOwner(h.store, '1', (l) => { keepRefusals(h, { taskId: '1' }, l, { refused: 'failure', status: 'failed', grant: '' }); });
    pause(h, '1', FOR_AN_UPDATE);
    await idle(s);
    unsaid(h);
    const row = taskIn(h.store, '1');
    expect(row === undefined ? null : admitResume(h, ok(row), { text: '', by: 'briefy' })).toEqual(err(`task #1 is not resumed: ${CANNOT_GO_ON} — ${ASK_AGAIN}`));
    await idle(s);
    expect(taskIn(h.store, '1')?.summary).toBe(pausedOutcome(CORRECTION_HELD));
    waiting(h, `waiting on #1: paused ${CORRECTION_HELD} — ${goOnWithout('/kill', '1')}`);
    ends(h, '1', 'killed by you while paused');
    await idle(s);
    expect(goalSummaryIn(h).startsWith('waiting on #1')).toBe(false);
    s.goals.stop();
  });

  it('waits again on a task whose resume was refused, once the run that paused it is over', async () => {
    const going = new Set<string>(), runs: (() => void)[] = [];
    const { h, s } = await working(['add the login'], { running: (id) => going.has(id), whenIdle: (id) => (going.has(id) ? new Promise<void>((over) => { runs.push(over); }) : Promise.resolve()) });
    /** A pause said while its worker still closes, then that run over. */
    const closing = async (): Promise<void> => {
      going.add('1');
      pause(h, '1');
      await settled();
      expect(goalStateIn(h)).toBe('running');
      going.clear();
      for (const over of runs.splice(0)) over();
      await idle(s);
    };
    await closing();
    waiting(h, ON_FIRST);
    expect(requeue(h, '1').ok).toBe(true);
    expect([goalStateIn(h), resumes(h)]).toEqual(['running', 1]);
    await closing();
    waiting(h, ON_FIRST, 2);
    s.goals.stop();
  });

  it('is never carried on by anything but its owner while the owner pauses it', async () => {
    const { h, s } = await working(['add the login']);
    pause(h, '1');
    await idle(s);
    expect(s.goals.pause('g1').ok).toBe(true);
    resume(h, '1');
    pause(h, '1');
    await idle(s);
    expect([goalStateIn(h), goalSummaryIn(h)]).toEqual(['awaiting', ownerPaused('g1')]);
    expect(s.goals.unpause('g1').ok).toBe(true);
    await idle(s);
    waiting(h, ON_FIRST, 2);
    s.goals.stop();
  });
});

describe('a paused review, and work that waits on its landing', () => {
  /** A done task, and its reviewer's row as a worker had it. */
  const reviewing = async (o: Booting = {}): Promise<{ readonly h: TestHarness; readonly s: GoalSession; readonly review: string }> => {
    const { h, s } = await working(['add the login'], o);
    const review = filedTask(h, 'Review the change task #1 made', { goalId: 'g1', mode: 'review', reviewOf: '1', state: 'running', workerId: 'w2' });
    reportDone(h, '1');
    await idle(s);
    return { h, s, review };
  };

  it.each([['its own session', undefined], ['a quick review, whose reader waits with it', (id: string) => id === '1']] as const)('waits on it unjudged with the work done, and is judged once it is resumed and read (%s)', async (_, out) => {
    let over = false;
    const { h, s, review } = await reviewing(out === undefined ? {} : { reviewing: (id) => out(id) && !over });
    unsaid(h);
    pause(h, review);
    await idle(s);
    waiting(h, 'waiting on #2: paused by you — /resume 2');
    untouched(h);
    resume(h, review);
    over = true;
    reportDone(h, review);
    await idle(s);
    ended(h, s);
  });

  it('stays running while a review is made of another of its tasks', async () => {
    const { h, s } = await working(TWO, { reviewing: (id) => id === '1' });
    reportDone(h, '1');
    pause(h, '2');
    await idle(s);
    unsaid(h);
    s.goals.stop();
  });

  it('waits on the paused fix a finished task lands with, with what is queued behind that task', async () => {
    const { h } = filed(AFTER_FIRST);
    const fix = filedTask(h, `${FIX_MARKER}: \`git merge feat/login\` in this checkout conflicts.`, { goalId: 'g1', dependsOn: '["1"]', state: 'running' });
    reportDone(h, '1');
    save(h, fix, { state: 'paused', summary: pausedOutcome('by you') });
    const s = await booted(h);
    waiting(h, 'waiting on #3: paused by you — /resume 3');
    expect([taskIn(h.store, '2')?.state, s.started]).toEqual(['queued', []]);
    s.goals.stop();
  });
});

describe('a goal with a task that stopped beside a paused one', () => {
  it('names the failed one first and the paused one with it, once what waited behind the failed one ran without it', async () => {
    const { h, s } = await working({ tasks: [...AFTER_FIRST.tasks, { line: 'add the logout', mode: 'implement', depends_on: [] }] });
    pause(h, '3');
    ends(h, '1', 'worker gave up');
    await idle(s);
    expect(s.started.map((t) => t.taskId)).toEqual(['1', '3', '2']);
    reportDone(h, '2');
    await idle(s);
    waiting(h, 'waiting on #1, #3: #1 worker gave up · #3 paused by you — /resume 1, or /resume 1 <what holds> · /resume 3');
    await carries(h, s, '3');
    waiting(h, 'waiting on #1: worker gave up — /resume 1, or /resume 1 <what holds>');
    expect(h.seen.some((e) => e.type === 'goal.done')).toBe(false);
    s.goals.stop();
  });

  it('names every failed one once what waited behind them ran, and the resume of any carries it on', async () => {
    const { h, s } = await working({ tasks: [...['add the login', 'add the logout', 'add the reset'].map((line): Plan['tasks'][number] => ({ line, mode: 'implement', depends_on: [] })), { line: 'document the reset', mode: 'implement', depends_on: [2] }] });
    ends(h, '1', 'worker gave up');
    ends(h, '3', 'no such table');
    pause(h, '2');
    await idle(s);
    expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '3', '4']);
    reportDone(h, '4');
    await idle(s);
    waiting(h, 'waiting on #1, #3, #2: #1 worker gave up · #3 no such table · #2 paused by you — /resume 1, or /resume 1 <what holds> · /resume 3, or /resume 3 <what holds> · /resume 2');
    await carries(h, s, '3');
    waiting(h, 'waiting on #1, #2: #1 worker gave up · #2 paused by you — /resume 1, or /resume 1 <what holds> · /resume 2');
    expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '3', '4']);
    s.goals.stop();
  });

  it('names one the day holds beside one you paused, each with its own lift', async () => {
    const { h, s } = await working(TWO);
    const held = heldByTheDay('$100.00 spent today, of a $50 daily ceiling', 'spend up to $51 a day');
    pause(h, '2');
    pause(h, '1', held);
    await idle(s);
    waiting(h, `waiting on #1, #2: #1 ${pausedOutcome(held)} · #2 paused by you — /resume 1 · /resume 2`);
    s.goals.stop();
  });

  it('hands a capped task on before it waits, and waits on the paused one once that rest is done', async () => {
    const rest = vi.fn<Planner>().mockResolvedValue(ok(parsePlan('{"tasks":[{"line":"finish the login"}]}') ?? { tasks: [] }));
    const { h, s } = await working(TWO, { planner: rest });
    pause(h, '2');
    save(h, '1', { checkpoint: JSON.stringify(emptyCheckpoint({ goal: 'add the login', remaining: ['the form'] })) });
    ends(h, '1', `killed: ${String(KILL.maxLegs + 1)} legs: over the ${String(KILL.maxLegs)}-leg cap`);
    await idle(s);
    expect([rest.mock.calls.length, s.started.map((t) => t.taskId), goalStateIn(h)]).toEqual([1, ['1', '2', '3'], 'running']);
    reportDone(h, '3');
    await idle(s);
    waiting(h, ON_SECOND);
    s.goals.stop();
  });

  it.each(['paused', 'failed'] as const)('judges nothing where the wait on a %s task could not be saved, and waits at its next step', async (stop) => {
    const { h, s } = await working(['add the login']);
    const write = h.store.writeRowEvent.bind(h.store), update = h.store.updateGoal.bind(h.store);
    const refused = [
      vi.spyOn(h.store, 'writeRowEvent').mockImplementation((row, event, publish) => (row.kind === 'goal' && row.patch.state === 'awaiting' ? err(new Error('disk full')) : write(row, event, publish))),
      vi.spyOn(h.store, 'updateGoal').mockImplementation((id, patch) => (patch.state === 'awaiting' ? err(new Error('disk full')) : update(id, patch))),
    ];
    if (stop === 'paused') pause(h, '1'); else ends(h, '1', 'worker gave up');
    await idle(s);
    expect([goalStateIn(h), waits(h), h.seen.some((e) => e.type === 'task.alert' && e.detail === 'could not save work state: disk full')]).toEqual(['running', [], true]);
    untouched(h);
    for (const spy of refused) spy.mockRestore();
    s.goals.reviewed('1');
    await idle(s);
    waiting(h, stop === 'paused' ? ON_FIRST : 'waiting on #1: worker gave up — /resume 1, or /resume 1 <what holds>');
    s.goals.stop();
  });
});

describe('a goal with a conflict to settle beside a paused task', () => {
  const ASKED = 'Which operation?', READING = 'planner reading the conflict against the goal, repository rules and current main';
  const QUESTION = ok(JSON.stringify({ kind: 'question', question: ASKED, choices: ['Subtract', 'Add'] }));
  const THREE: Plan = { tasks: [{ line: 'add the login', mode: 'implement', depends_on: [] }, { line: 'add the logout', mode: 'implement', depends_on: [] }, { line: 'document the logout', mode: 'implement', depends_on: [1] }] };
  /** #1 stopped on a conflict, #2 paused and #3 queued behind it; the planner's reading is what `worker` answers. */
  const conflicted = async (worker: WorkerAnswer) => {
    const s = await working(THREE, { worker });
    pause(s.h, '2');
    ends(s.h, '1', 'conflict: the reviewer asks for a + b, the goal says a - b');
    return s;
  };
  const both = (detail: string): string => `waiting on #1, #2: #1 ${detail} · #2 paused by you — /resume 2`;
  const startedIds = (s: GoalSession): readonly string[] => s.started.map((t) => t.taskId);
  /** The conflict's question asked, and the goal at rest on it. */
  const askedOf = async (): ReturnType<typeof conflicted> => {
    const c = await conflicted(() => Promise.resolve(QUESTION));
    await idle(c.s);
    return c;
  };
  const cards = (h: TestHarness): readonly string[] => h.asker.pending().map((q) => q.questionId);
  /** #2 resumed and done: what waited behind it starts, the conflict's card still up. */
  const carriedOn = async (h: TestHarness, s: GoalSession): Promise<void> => {
    reportDone(h, '2');
    await idle(s);
    expect([goalStateIn(h), startedIds(s), cards(h)]).toEqual(['running', ['1', '2', '3'], ['goal-conflict-g1-1']]);
  };

  it('has its question asked again by the boot after one that left it up, the work it carried on going on', async () => {
    const { h, s } = await askedOf();
    resume(h, '2');
    await carriedOn(h, s);
    s.goals.stop();
    // As a boot closes the card a daemon before it left up (`cards-left.ts`).
    expect(cards(h)).toEqual([]);
    const again = await booted(h, { worker: () => Promise.resolve(QUESTION) });
    expect([goalStateIn(h), cards(h)]).toEqual(['running', ['goal-conflict-g1-1']]);
    again.goals.stop();
  });

  it('names both, runs on to what waited behind the resumed one, and then waits on the card again, unjudged', async () => {
    const { h, s } = await askedOf();
    waiting(h, both(ASKED));
    resume(h, '2');
    await idle(s);
    expect(goalStateIn(h)).toBe('running');
    await carriedOn(h, s);
    reportDone(h, '3');
    await idle(s);
    waiting(h, `waiting on #1: ${ASKED}`);
    expect(h.seen.some((e) => e.type === 'goal.done' || e.type === 'goal.checking')).toBe(false);
    s.goals.stop();
  });

  it('is carried on by the stop of the paused one, and waits on the conflict alone', async () => {
    const { h, s } = await askedOf();
    ends(h, '2', 'killed by you while paused');
    await idle(s);
    expect(taskIn(h.store, '3')?.state).toBe('blocked');
    waiting(h, `waiting on #1: ${ASKED}`);
    s.goals.stop();
  });

  it('is not set back to wait by the planner’s answer while the resumed one works', async () => {
    let asked = (): void => undefined, answer: (said: typeof QUESTION) => void = () => undefined;
    const reading = new Promise<void>((on) => { asked = on; });
    const { h, s } = await conflicted(() => { asked(); return new Promise((on) => { answer = on; }); });
    await reading;
    waiting(h, both(READING));
    resume(h, '2');
    answer(QUESTION);
    await idle(s);
    expect([goalStateIn(h), cards(h)]).toEqual(['running', ['goal-conflict-g1-1']]);
    await carriedOn(h, s);
    s.goals.stop();
  });

  it('names both again where a restart reads the conflict again', async () => {
    const { h, s } = await askedOf();
    s.goals.stop();
    const again = await booted(h, { worker: () => Promise.resolve(QUESTION) });
    await vi.waitFor(() => { expect(goalSummaryIn(h)).toBe(both(ASKED)); });
    resume(h, '2');
    expect(goalStateIn(h)).toBe('running');
    again.goals.stop();
  });
});

describe('what lifts a pause a card holds', () => {
  it('names the open card its route waits on, and the answer’s resume carries the goal on', async () => {
    const { h, s } = await working(TWO);
    const why = '— the vendor refused its login (“expired”): paste a working key with /key, or sign in again';
    void h.asker.ask('builder: the login expired.\n\nAffected tasks are held.', ['Check again', 'Keep paused'], { id: 'route-refused:login', kind: 'question' });
    // #1 was held on the same card once, and has run since: what pauses it now is you.
    for (const taskId of ['1', '2']) h.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: 'builder: the login expired.', wait: waitFor.card('route-refused:login'), routeHold: { adapter: 'builder', model: null, outcome: pausedOutcome(why), quota: false } });
    pause(h, '1');
    pause(h, '2', why);
    await idle(s);
    waiting(h, `waiting on #1, #2: #1 paused by you · #2 paused ${why} — /resume 1 · answer “builder: the login expired. Affected tasks are held.”`);
    h.asker.answer('route-refused:login', 'Check again');
    resume(h, '2');
    expect(goalStateIn(h)).toBe('running');
    s.goals.stop();
  });

  it('names the card its request’s allowance is asked on while it is up, and its /resume once it is answered', async () => {
    const { h, s } = await working(['add the login']);
    const at = admittedRequest(h.store, '1', { taskRequestTokens: 1_000_000, goalRequestTokens: 1_000_000 });
    if (!at.ok) throw at.error;
    const held = atRequestLimit({ store: h.store, bus: h.bus, asker: h.asker, nobodyAsked: () => false }, { ...at.value, taskId: '1', over: '1M of its 1M tokens' });
    pause(h, '1', held);
    await idle(s);
    expect(goalSummaryIn(h)).toMatch(/^waiting on #1: paused — held by its request’s allowance: .+ — answer “.+ has spent 1M of its 1M tokens\. Carry on/u);
    h.asker.answer(h.asker.pending()[0]?.questionId ?? '', 'n');
    resume(h, '1');
    pause(h, '1', held);
    await idle(s);
    expect(goalSummaryIn(h).endsWith(' — /resume 1')).toBe(true);
    s.goals.stop();
  });
});

describe('a restart that cut a goal’s task', () => {
  /** What the boot does with the rows the last daemon left, in either order beside the goals it picks up. */
  const boot = async (goalsFirst: 'goals first' | 'goals last'): Promise<TestHarness> => {
    const { h } = filed(['add the login']);
    save(h, '1', { state: 'running', workerId: 'w1' });
    const cut = afterRestart(h.store, h.bus, '', undefined), s = goalRunnerOn(h, { plan: null, answer: null });
    const on = (): void => { goOn(cut, { store: h.store, bus: h.bus, resume: (id) => Promise.resolve(requeue(h, id)), updated: [] }); };
    if (goalsFirst === 'goals last') on();
    s.goals.resume();
    if (goalsFirst === 'goals first') on();
    await idle(s);
    s.goals.stop();
    return h;
  };

  // A restart carries its cut tasks on by itself on every dial (`restart.ts goOn`), so no goal waits on one.
  it.each(['goals first', 'goals last'] as const)('never says a goal waits on a task the restart carries on at once (%s)', async (order) => {
    const h = await boot(order);
    expect([goalStateIn(h), taskIn(h.store, '1')?.state, waits(h), resumes(h)]).toEqual(['running', 'queued', [], 0]);
  });
});
