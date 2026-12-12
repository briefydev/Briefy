import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { requestTaskStop } from './task-stop.js';
import { finishAcceptedParts } from './accepted-goal-fixture.js';
import * as daemon from '../workers/daemon-git.js';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { dirname, join } from 'node:path';
import { bootHarness, filedTask, goalRunnerOn, held, reportDone, walls, workerStarted, type GoalSession, type TestHarness } from './fixture.js';
import { goalPaused, heldByTheDay } from './park.js';
import { pausedOutcome, requeue } from './legs.js';
import type { Stamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { KILL, LEASH } from '../core/budgets.js';
import type { Profile } from './modes.js';
import { afterRow, STARTING_ROW } from '../core/words.js';
import { parsePlan, type Plan } from '../core/goal.js';
import { err, ok } from '../core/result.js';
import { goalIn, taskIn, type TaskPatch } from '../memory/store.js';
import { emptyCheckpoint, emptyReport } from '../workers/report.js';
import { commitFiles, gitIn, headSha, tempRepo } from '../workers/fixture.js';
import { createPlanner, type Once, type Planner, type PlanResult } from './planner.js';
import { keepOwner } from './plan-card.js';
import { fakeCompletionTree, workerReplies } from './model-fixture.js';
import { ownCallsInWorkers } from '../core/config.js';
import { board } from './task-fixture.js';
import * as goalPlanning from './goal-planning.js';
import * as landing from './landing.js';
import * as goalCheck from './goal-check.js';
import * as results from './results.js';
import * as diffBase from './diff-base.js';
import { GOAL_FILES_LINE, withPredecessors } from './goal-waits.js';
import { formOf } from '../ui/forms.js';
import { REVIEW_LEG } from './spend.js';
import { removeRow } from './crew.js';
import { CARRIES_WHOLE } from './goal-block.js';
import type { WorkerAnswer } from './worker-answer.js';
import { goalFilesOf } from '../workers/scratch.js';
import { ownersWord } from './answers.js';
import { NO_CLIENT, RESTARTED, UNASKED, WITHDRAWN } from './ask.js';
import { buildBrief } from './brief.js';
import { afterConflict, conflictOf } from './conflict.js';
import { boardText } from '../tools/board.js';
import { cancellationIO, cancellationSignal } from '../core/abort.js';

vi.mock('node:os', { spy: true });

/** The scheduler is asynchronous by design (landing is git); a loaded machine needs more than the 1 s default. */
/** Long enough for a shared runner to get there, and still well inside vitest's own timeout. */
const WAIT = { timeout: 15_000 } as const;
const CONFLICT_WAIT = { timeout: 1_500 } as const;

const fakeGoalRevisions = (): void => {
  const git = daemon.daemonGit;
  vi.spyOn(daemon, 'daemonGit').mockImplementation((cwd, args, options) => ['/scripted-goal', '/stand-in-goal'].includes(cwd)
    ? Promise.resolve(ok(`${'a'.repeat(40)}\n${'b'.repeat(40)}\n`)) : git(cwd, args, options));
};

const PLAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"review both","mode":"review","depends_on":[0,1]}]}';

const runnerOn = (h: TestHarness, answer: string | null, profile?: Profile): GoalSession => goalRunnerOn(h, { plan: PLAN, answer, ...(profile === undefined ? {} : { profile }) });

it('preserves a goal already completed when an earlier finish attempts to save', async () => {
  const h = bootHarness();
  const s = goalRunnerOn(h, { plan: '{"tasks":[{"line":"finish isolated fake work"}]}', answer: 'y' });
  const write = h.store.writeRowEvent.bind(h.store);
  const save = vi.spyOn(h.store, 'writeRowEvent').mockImplementation((row, event, publish) => {
    if (row.kind === 'goal' && row.patch.state === 'done') {
      expect(h.store.updateGoal(row.id, { report: 'newer report' }).ok).toBe(true);
      expect(fakeGoalDone({ ...h.store, writeRowEvent: write }, row.id, 'newer completion').ok).toBe(true);
    }
    return write(row, event, publish);
  });
  try {
    expect(s.goals.owns('g1')).toBe(false);
    expect(s.goals.plan('finish isolated fake work').ok).toBe(true);
    await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
    expect(s.goals.owns('g1')).toBe(true);
    reportDone(h, s.started[0]?.taskId ?? '');
    await s.goals.whenIdle?.();
    expect(save.mock.calls.filter(([row]) => row.kind === 'goal' && row.patch.state === 'done')).toHaveLength(1);
    expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'done', summary: 'newer completion', report: 'newer report' });
    expect(h.seen.filter((e) => e.type === 'goal.done')).toEqual([]);
    expect(h.seen.some((e) => e.type === 'task.alert' && e.detail.includes('goal g1 changed before its update'))).toBe(true);
  } finally { save.mockRestore(); s.goals.stop(); expect(s.goals.owns('g1')).toBe(false); h.store.close(); }
});

it('reports a refused planning failure without sending goal.dropped for an unchanged row', async () => {
  const s = goalRunnerOn(bootHarness(), { plan: null, answer: null });
  const h = s.h;
  const planning = vi.spyOn(goalPlanning, 'initialGoalPlan').mockResolvedValue(err('fake input failure'));
  const write = h.store.writeRowEvent.bind(h.store);
  const refused = vi.spyOn(h.store, 'writeRowEvent').mockImplementation((row, event, publish) => row.patch.state === 'failed' ? err(new Error('invalid recorded goal state: future-state')) : write(row, event, publish));
  try {
    expect(s.goals.plan('plan isolated fake work').ok).toBe(true);
    await vi.waitFor(() => {
      expect(h.seen.some((e) => e.type === 'task.alert' && e.detail.includes('invalid recorded goal state: future-state'))).toBe(true);
    }, WAIT);
    expect(goalIn(h.store, 'g1')?.state).toBe('planning');
    expect(h.seen.some((e) => e.type === 'goal.dropped')).toBe(false);
  } finally { refused.mockRestore(); planning.mockRestore(); s.goals.stop(); h.store.close(); }
});

// The auto drive (2026-12-10): "drop the Delete all button" was kept on the goal while its planner ran, the planner was
// stopped, and the goal ran one task made from the words it began with. Words you add while it plans are planned again.
const SAID = 'add a Delete all button and a summary command', DROP = 'drop the Delete all button';
/** A goal whose first planner waits for `answer`; every later one plans the summary command alone. */
const planningHeld = async () => {
  const asked: string[] = [];
  let answer: (r: PlanResult) => void = () => undefined, step: ((text: string) => void) | undefined;
  const planner: Planner = (_line, owner = '', followup) => {
    asked.push(owner);
    step ??= followup?.step;
    return asked.length === 1 ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(ok(parsePlan('{"tasks":[{"line":"add the summary command"}]}') ?? { tasks: [] }));
  };
  const s = goalRunnerOn(bootHarness(), { plan: null, answer: 'y', planner });
  expect(s.goals.plan(SAID).ok).toBe(true);
  await vi.waitFor(() => { expect(asked).toHaveLength(1); }, WAIT);
  const added = (): void => { expect(keepOwner(s.h.store, { id: 'g1', owner: SAID }, DROP, s.h.bus).ok).toBe(true); };
  const summaryOnly = async (): Promise<void> => {
    await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
    expect([asked, s.started[0]?.line.includes('add the summary command')]).toEqual([[SAID, `${SAID}\n${DROP}`], true]);
  };
  return { s, asked, added, summaryOnly, answer: (r: PlanResult): void => { answer(r); }, step: (text: string): void => { step?.(text); } };
};
/** `body` on a goal whose first planner waits, then the summary command alone planned from your latest words. */
const plannedAgain = async (body: (p: Awaited<ReturnType<typeof planningHeld>>) => Promise<void>): Promise<void> => {
  const p = await planningHeld();
  try {
    await body(p);
    await p.summaryOnly();
  } finally { p.s.goals.stop(); p.s.h.store.close(); }
};
const STOPPED = err('worker returned no report or checkpoint');
it.each<[string, PlanResult]>([
  ['is stopped', STOPPED],
  ['answers from the words it began with', ok(parsePlan('{"tasks":[{"line":"add the Delete all button"},{"line":"add the summary command"}]}') ?? { tasks: [] })],
])('plans again from your latest words when its planner %s after you added some', (_name, first) => plannedAgain((p) => {
  p.added();
  p.answer(first);
  return Promise.resolve();
}));
// …and under your pause it asks its planner nothing more until you resume it, and says it waits: a step the planner said
// after your pause leaves it on no planning list (the review of PR #29).
it('asks its planner nothing more while you pause it, then plans from your latest words when you resume', () => plannedAgain(async (p) => {
  expect(p.s.goals.pause('g1').ok).toBe(true);
  p.added();
  p.step('reading the code');
  p.answer(STOPPED);
  await p.s.goals.whenIdle?.();
  const news = p.s.h.seen.filter((e) => e.type === 'goal.planning' || e.type === 'goal.waiting');
  expect([p.asked.length, p.s.started.length, news.at(-1)?.type]).toEqual([1, 0, 'goal.waiting']);
  expect(p.s.goals.unpause('g1').ok).toBe(true);
}));

const session = (answer: string, profile?: Profile): GoalSession => runnerOn(bootHarness(), answer, profile);

/** The goal filed, and its two tasks with nothing before them started. */
const firstTwoStarted = async (s: GoalSession): Promise<GoalSession> => {
  s.goals.plan('add auth to the api and review it');
  await vi.waitFor(() => {
    expect(s.started).toHaveLength(2);
  }, WAIT);
  return s;
};

/** The second task done, and the third — waiting on both — started. Landing on the goal branch made the scheduler
 *  asynchronous: the third task starts once the queue drains. */
const thirdStarted = async (s: Pick<GoalSession, 'h' | 'started'>): Promise<void> => {
  reportDone(s.h, '2');
  await vi.waitFor(() => {
    expect(s.started).toHaveLength(3);
  }, WAIT);
};

/** The worker gives up on a task, as the runner says it: the row, then the event. */
const failTask = (h: TestHarness, taskId: string): void => {
  h.store.updateTask(taskId, { state: 'failed', summary: 'worker gave up' });
  h.bus.emit({ type: 'task.failed', taskId, message: 'worker gave up' });
};

/** The leg cap stops a task, as the runner says it: the row, with what it kept, then the event. */
const CAPPED = `killed: ${String(KILL.maxLegs + 1)} legs: over the ${String(KILL.maxLegs)}-leg cap — its uncommitted work is kept as 0123abcd on its branch`;
const capTask = (h: TestHarness, taskId: string, kept: TaskPatch = {}): void => {
  h.store.updateTask(taskId, { state: 'failed', summary: CAPPED, ...kept });
  h.bus.emit({ type: 'task.failed', taskId, message: kept.summary ?? CAPPED });
};

/** A goal runner asking `planner`, its two tasks with nothing before them started. */
const twoStartedOn = (planner: Planner): Promise<GoalSession> => firstTwoStarted(goalRunnerOn(bootHarness(), { plan: PLAN, planner, answer: 'y' }));

/** The first task capped and the second done: what `planner` answered for the first's rest filed as #4, and started. */
const restStartedOn = async (planner: Planner): Promise<GoalSession> => {
  const s = await twoStartedOn(planner);
  capTask(s.h, '1');
  reportDone(s.h, '2');
  await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '4']); }, WAIT);
  return s;
};

/** Both first tasks started, the first failed and the second done: what the third, waiting on both, starts without. */
const firstFailed = async (s: GoalSession): Promise<GoalSession> => {
  await firstTwoStarted(s);
  failTask(s.h, '1');
  reportDone(s.h, '2');
  return s;
};

/** Until the goal waits on something. */
const awaiting = (h: TestHarness): Promise<void> =>
  vi.waitFor(() => {
    expect(goalOf(h)?.state).toBe('awaiting');
  }, WAIT);

const HELD = heldByTheDay('$100.00 spent today, of a $50 daily ceiling', 'spend up to $51 a day');
/** The day holds a task as the runner holds it — the row, then the event: money, which holds what waits on it. */
const hold = (h: TestHarness, id = '1'): void => {
  h.store.updateTask(id, { state: 'paused', summary: pausedOutcome(HELD) });
  h.bus.emit({ type: 'task.paused', taskId: id, why: HELD, lift: `/resume ${id}` });
};
/** Both first tasks started, the second done, and then the day holds the first: the last thing the goal hears. */
const firstHeld = async (s: GoalSession): Promise<GoalSession> => {
  await firstTwoStarted(s);
  reportDone(s.h, '2');
  hold(s.h);
  await awaiting(s.h);
  return s;
};
/** The first task failed on its own: the third, planned after both, starts without it, and finishes. */
const thirdWithout = async (s: GoalSession): Promise<GoalSession> => {
  await firstFailed(s);
  await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '3']); }, WAIT);
  reportDone(s.h, '3');
  await awaiting(s.h);
  return s;
};

/** Until the `at`-th event of `type` has been seen. */
const seenEvent = <T extends Stamped['type']>(h: TestHarness, type: T, at = 0): Promise<Extract<Stamped, { type: T }>> =>
  vi.waitFor(() => {
    const e = h.seen.filter((seen): seen is Extract<Stamped, { type: T }> => seen.type === type)[at];
    if (e === undefined) throw new Error(`no ${type} yet`);
    return e;
  }, WAIT);

/** Until the goal's first plan is on its card. */
const firstPlanned = (h: TestHarness): Promise<Extract<Stamped, { type: 'goal.planned' }>> => seenEvent(h, 'goal.planned');

const completed = (h: TestHarness): Promise<void> =>
  vi.waitFor(() => { expect(goalOf(h)?.state).toBe('done'); }, WAIT);

it.each(['saved', 'receipt failure', 'event failure'] as const)('keeps goal completion and its evidence together: %s', async (ending) => {
  const s = await firstTwoStarted(session('y'));
  const keep = s.h.store.keepReceipt.bind(s.h.store), write = s.h.store.writeRowEvent.bind(s.h.store);
  const saved = vi.spyOn(s.h.store, 'keepReceipt').mockImplementation((r) => ending === 'receipt failure' && r.name === 'goal-completion' ? err(new Error('receipt disk full')) : keep(r));
  const written = vi.spyOn(s.h.store, 'writeRowEvent').mockImplementation((row, event, publish) => ending === 'event failure' && event.type === 'goal.done' ? err(new Error('event disk full')) : write(row, event, publish));
  try {
    reportDone(s.h, '1');
    await thirdStarted(s);
    // What its review left (developer drive, 2026-12-10): one note open, one the owner overruled, one whose fix finished,
    // and one handed to a fix that never did — that one still stands (`merge-wait.ts standingAt`).
    const note = (claim: string, more: object = {}): object => ({ path: 'a.ts', line: 3, severity: 'nit', claim, ...more });
    const fix = s.h.store.addTask('fix it', 'implement');
    if (!fix.ok) throw fix.error;
    const finished = fakeDone(s.h.store, fix.value);
    if (!finished.ok) throw finished.error;
    s.h.store.updateTask('1', { reviewFindings: JSON.stringify([note('still open'), note('overruled', { superseded: 'fine as it is' }), note('fixed', { fix: fix.value }), note('its fix never finished', { fix: '99' })]) });
    reportDone(s.h, '3');
    await vi.waitFor(() => { expect(goalOf(s.h)?.state).toBe(ending === 'saved' ? 'done' : 'awaiting'); }, WAIT);
    const events = s.h.seen.filter((e) => e.type === 'goal.done');
    expect(events).toHaveLength(Number(ending === 'saved'));
    if (ending === 'saved') {
      const event = events[0]; if (event?.type !== 'goal.done' || event.completion === undefined) throw new Error('missing durable completion');
      expect(s.h.store.findReceipt(event.completion)).toMatchObject({ ok: true, value: { name: 'goal-completion' } });
      expect(event.open).toEqual(['#1 nit a.ts:3 — still open', '#1 nit a.ts:3 — its fix never finished']);
    }
  } finally { saved.mockRestore(); written.mockRestore(); s.goals.stop(); }
});

/** Nothing judged the goal: no report, and no check of its branch. */
const unjudged = (h: TestHarness): boolean => !h.seen.some((e) => e.type === 'goal.done' || e.type === 'goal.checking');

/** The fourth, carrying the first on, finishes: the third starts with the goal unjudged, finishes too, and the goal is done. */
const carriedToEnd = async (s: Pick<GoalSession, 'h' | 'started'>): Promise<void> => {
  reportDone(s.h, '4');
  await vi.waitFor(() => { expect([s.started.at(-1)?.taskId, unjudged(s.h)]).toEqual(['3', true]); }, WAIT);
  reportDone(s.h, '3');
  await completed(s.h);
};
/** The first task finishes after all: the third, held behind it, starts and finishes too — and the goal is done. */
const firstDoneAfterAll = async (s: Pick<GoalSession, 'h' | 'started'>): Promise<void> => {
  reportDone(s.h, '1');
  await vi.waitFor(() => {
    expect(s.started.map((t) => t.taskId)).toContain('3');
  }, WAIT);
  reportDone(s.h, '3');
  await completed(s.h);
};

/** A one-task goal whose worker stops on a conflict after the plan was approved. */
const conflictedGoal = async (answer: Awaited<ReturnType<WorkerAnswer>>, o: { readonly goal?: string; readonly conflict?: string } = {}) => {
  const h = bootHarness();
  const worker = vi.fn<WorkerAnswer>().mockResolvedValue(answer);
  const resume = vi.fn<NonNullable<Parameters<typeof goalRunnerOn>[1]['tasks']>['resume']>().mockResolvedValue(ok('resumes'));
  const goal = o.goal ?? 'Implement subtract(a, b) as a - b';
  const s = goalRunnerOn(h, {
    plan: JSON.stringify({ tasks: [{ line: goal, depends_on: [] }] }),
    answer: null,
    profile: 'full-auto',
    worker,
    tasks: { kill: () => ok('stopped'), pause: () => ok('pauses'), resume, hold: () => false },
  });
  s.goals.plan(goal);
  await vi.waitFor(() => { expect(s.started.map((task) => task.taskId)).toEqual(['1']); }, WAIT);
  const conflict = o.conflict ?? 'conflict: the reviewer asks for a + b, but the goal says a - b';
  h.store.updateTask('1', { state: 'failed', summary: conflict });
  h.bus.emit({ type: 'task.failed', taskId: '1', message: conflict });
  return { ...s, worker, resume, conflict, owner: goal };
};

describe('owner settlements on resume', () => {
  type Event = Parameters<TestHarness['bus']['emit']>[0];
  const OWNER = 'Build the arithmetic helpers.';
  const SETTLED = 'Use subtraction when the reviewer asks for addition.';
  const REPO = '/arithmetic';
  // Only a /resume of a task stopped on a conflict settles it for the goal (events.ts atResume).
  const STOPPED = { state: 'failed', summary: 'conflict: the reviewer asks for addition, the goal says subtraction' } as const;
  const resumeGoal = () => {
    const h = bootHarness();
    const s = goalRunnerOn(h, { plan: null, answer: null });
    const goal = h.store.addGoal('Arithmetic helpers', OWNER);
    if (!goal.ok) throw goal.error;
    h.store.updateGoal(goal.value, { repo: REPO });
    const taskId = filedTask(h, 'Implement the arithmetic helper', { goalId: goal.value, repo: REPO, ...STOPPED });
    return { ...s, taskId, goalId: goal.value };
  };

  it('appends each owner resume to the task’s actual goal and announces the retained words', () => {
    const s = resumeGoal();
    try {
      const other = s.h.store.addGoal('Another goal', 'Keep multiplication.');
      if (!other.ok) throw other.error;
      const taskId = filedTask(s.h, 'Another task', { goalId: other.value, ...STOPPED });
      const atEvent = vi.fn();
      const unsubscribe = s.h.bus.subscribe((e) => {
        if (e.type === 'goal.owner') atEvent(goalIn(s.h.store, e.goalId)?.owner, e.owner);
      });
      s.h.bus.emit({ type: 'task.told', taskId, text: 'Keep division too.', atResume: true });
      s.h.bus.emit({ type: 'task.told', taskId: s.taskId, text: SETTLED, atResume: true });
      s.h.bus.emit({ type: 'task.told', taskId: s.taskId, text: 'Preserve unrelated tests.\nKeep the helper small.', atResume: true });
      unsubscribe();
      expect(atEvent.mock.calls).toEqual([
        ['Keep multiplication.\nKeep division too.', 'Keep multiplication.\nKeep division too.'],
        [`${OWNER}\n${SETTLED}`, `${OWNER}\n${SETTLED}`],
        [`${OWNER}\n${SETTLED}\nPreserve unrelated tests.\nKeep the helper small.`, `${OWNER}\n${SETTLED}\nPreserve unrelated tests.\nKeep the helper small.`],
      ]);
    } finally { s.goals.stop(); }
  });

  it('ignores blank, automated, standalone, unconflicted and unrelated events, and stops listening on disposal', () => {
    const s = resumeGoal();
    try {
      const standalone = filedTask(s.h, 'A standalone task', STOPPED);
      const missingGoal = filedTask(s.h, 'A missing goal', { goalId: 'g999', ...STOPPED });
      const foreign = filedTask(s.h, 'A mismatched repository', { goalId: s.goalId, repo: '/other', ...STOPPED });
      const unconflicted = filedTask(s.h, 'A go-ahead for this run', { goalId: s.goalId, repo: REPO, state: 'paused', summary: 'paused at its leash' });
      const events: readonly Event[] = [
        ...['', ' \n\t '].map((text): Event => ({ type: 'task.told', taskId: s.taskId, text, atResume: true })),
        { type: 'task.told', taskId: s.taskId, text: SETTLED, atResume: true, by: 'briefy' },
        { type: 'task.told', taskId: s.taskId, text: SETTLED },
        { type: 'task.told', taskId: s.taskId, text: SETTLED, atCard: true },
        ...[standalone, missingGoal, foreign, unconflicted, '999'].map((taskId): Event => ({ type: 'task.told', taskId, text: SETTLED, atResume: true })),
        { type: 'task.resumed', taskId: s.taskId },
      ];
      for (const e of events) s.h.bus.emit(e);
      expect(s.h.store.goal(s.goalId)).toMatchObject({ ok: true, value: { owner: OWNER } });
      expect(s.h.seen.filter((e) => e.type === 'goal.owner')).toEqual([]);
      s.goals.stop();
      s.h.bus.emit({ type: 'task.told', taskId: s.taskId, text: SETTLED, atResume: true });
      expect(goalIn(s.h.store, s.goalId)?.owner).toBe(OWNER);
    } finally { s.goals.stop(); }
  });

  it.each(['task', 'goal', 'latest goal', 'updateGoal'] as const)('reports a failed %s operation without announcing a retained settlement', (source) => {
    const s = resumeGoal();
    try {
      const failure = err(new Error(`${source} unavailable`));
      if (source === 'latest goal') {
        vi.spyOn(s.h.store, 'goal').mockReturnValueOnce(s.h.store.goal(s.goalId)).mockReturnValueOnce(failure);
      } else vi.spyOn(s.h.store, source).mockReturnValueOnce(failure);
      s.h.bus.emit({ type: 'task.told', taskId: s.taskId, text: SETTLED, atResume: true });
      expect(s.h.seen.filter((e) => e.type === 'task.alert')).toEqual([
        expect.objectContaining({ taskId: s.taskId, detail: `owner settlement could not be retained: ${source} unavailable` }),
      ]);
      expect(s.h.seen.filter((e) => e.type === 'goal.owner')).toEqual([]);
      expect(s.h.store.goal(s.goalId)).toMatchObject({ ok: true, value: { owner: OWNER } });
    } finally { s.goals.stop(); }
  });

  it.each(['same', 'other'] as const)('a later task of the %s goal follows only its own settlement through the worker brief', async (which) => {
    const s = resumeGoal();
    const conflict = 'The caller requires subtraction; the reviewer requires addition.';
    const line = 'Implement the arithmetic helper, then review it.';
    // A controlled worker follows an explicit owner settlement; otherwise it reports the contradiction.
    const worker = vi.fn((brief: string) => brief.includes(SETTLED)
      ? emptyReport({ summary: String(7 - 4) })
      : emptyReport({ conflict, conflict_sides: ['Use subtraction', 'Use addition'] }));
    const run = async (taskId: string): Promise<string> => {
      const report = worker(buildBrief(s.h.store, { taskId, line, repo: REPO }).text);
      if (conflictOf(report) === '') { reportDone(s.h, taskId); return report.summary; }
      const next = await afterConflict({ ...s.h, nobodyAsked: () => true }, { taskId, line }, { conflict: conflictOf(report), sides: report.conflict_sides ?? [] }, { retries: 0, refused: '' });
      if (!('outcome' in next) || next.outcome.ok) throw new Error('the unresolved contradiction did not stop');
      s.h.store.updateTask(taskId, { state: 'failed', summary: next.outcome.error });
      s.h.bus.emit({ type: 'task.failed', taskId, message: next.outcome.error });
      return next.outcome.error;
    };
    try {
      expect(await run(s.taskId)).toBe(`conflict: ${conflict}`);
      s.h.bus.emit({ type: 'task.told', taskId: s.taskId, text: SETTLED, atResume: true });
      expect(await run(s.taskId)).toBe('3');
      let goalId = s.goalId;
      if (which === 'other') {
        const other = s.h.store.addGoal('Equivalent arithmetic helpers', OWNER);
        if (!other.ok) throw other.error;
        goalId = other.value;
        s.h.store.updateGoal(goalId, { repo: REPO });
      }
      const later = filedTask(s.h, line, { goalId, repo: REPO });
      const result = await run(later);
      expect(result).toBe(which === 'same' ? '3' : `conflict: ${conflict}`);
      expect(board(s.h.store, later)?.state).toBe(which === 'same' ? 'done' : 'failed');
      expect(s.h.seen.filter((e) => e.type === 'task.failed' && e.taskId === later)).toHaveLength(which === 'same' ? 0 : 1);
      expect(s.h.seen.filter((e) => e.type === 'question.asked')).toEqual([]);
    } finally { s.goals.stop(); }
  });
});

describe('a goal task stopped by a conflict', () => {
  type ConflictSession = Awaited<ReturnType<typeof conflictedGoal>>;
  const ownerConflict = (): Promise<ConflictSession> => conflictedGoal(ok('{"kind":"question","question":"Which operation?","choices":["Subtract","Add"]}'));
  const answerConflict = async (s: ConflictSession, said = 'Subtract', after?: () => void): Promise<void> => {
    await vi.waitFor(() => { expect(s.h.asker.waitedOn('1')).toHaveLength(1); }, CONFLICT_WAIT);
    const [card] = s.h.asker.waitedOn('1');
    expect(s.h.asker.answer(card?.questionId ?? '', said, 'owner')).toBe(true);
    after?.();
  };
  const ownerUnchanged = (s: ConflictSession): void => {
    expect(goalIn(s.h.store, 'g1')?.owner).toBe(s.owner);
    expect(s.h.seen.filter((event) => event.type === 'goal.owner')).toEqual([]);
  };
  const stillWaiting = (s: ConflictSession): void => {
    expect(s.resume).not.toHaveBeenCalled();
    ownerUnchanged(s);
  };
  const conflictWaiting = (s: ConflictSession, summary: string): Promise<void> =>
    vi.waitFor(() => { expect(goalOf(s.h)?.summary).toBe(summary); }, CONFLICT_WAIT);
  const conflictRepo = (s: ConflictSession): string | null => {
    const goal = goalIn(s.h.store, 'g1');
    if (goal === undefined) throw new Error('missing conflict goal');
    return goal.repo;
  };

  it('resumes a conflict settled by the goal words with the planner answer visible on the row and no owner card', async () => {
    const answer = 'Use a - b: the goal explicitly requires subtraction.';
    const s = await conflictedGoal(ok(JSON.stringify({ kind: 'settled', answer })));
    try {
      await vi.waitFor(() => { expect(s.resume).toHaveBeenCalledWith('1', expect.stringContaining(answer), 'briefy'); }, CONFLICT_WAIT);
      expect(s.worker).toHaveBeenCalledTimes(1);
      expect(s.worker.mock.calls[0]?.[0]).toContain('Implement subtract(a, b) as a - b');
      expect(s.worker.mock.calls[0]?.[0]).toContain(s.conflict);
      const rows = s.h.store.tasks();
      expect(rows.ok && rows.value.find((row) => row.id === '1')?.summary).toContain(answer);
      expect(s.h.seen.filter((event) => event.type === 'question.asked')).toEqual([]);
      ownerUnchanged(s);
      expect(ownersWord(s.h.store, '1')).toBe(`For goal g1, you said:\n${s.owner}`);
    } finally {
      s.goals.stop();
    }
  });

  it.each(['Keep a - b', 'Keep subtraction.\nPreserve the existing tests.'])('retains the accepted owner answer %j for the goal before resuming', async (said) => {
    const question = 'Which operation should subtract use?';
    const choices = ['Keep a - b', 'Use a + b'];
    const s = await conflictedGoal(ok(JSON.stringify({ kind: 'question', question, choices })), { goal: 'Implement an arithmetic helper', conflict: 'conflict: the caller wants subtraction, while the reviewer asks for addition' });
    try {
      await vi.waitFor(() => { expect(s.h.asker.pending().map((card) => [card.text, card.options])).toEqual([[expect.stringContaining(question), choices]]); }, CONFLICT_WAIT);
      expect(s.resume).not.toHaveBeenCalled();
      expect(s.h.seen.filter((event) => event.type === 'question.asked')).toHaveLength(1);
      // The task's run waits on the card, so stopping the task takes it down.
      const [card] = s.h.asker.waitedOn('1');
      expect(card?.options).toEqual(choices);
      // Another owner decision arrived while the conflict card was up.
      s.h.store.updateGoal('g1', { owner: 'Keep the arithmetic helper small.' });
      const other = s.h.store.addGoal('A separate arithmetic goal', 'Use multiplication.');
      const sibling = s.h.store.addTask('Review the arithmetic helper', 'review');
      const unrelated = s.h.store.addTask('Review the separate helper', 'review');
      const repo = conflictRepo(s);
      if (!other.ok || !sibling.ok || !unrelated.ok) throw new Error('could not file sibling fixtures');
      s.h.store.updateTask(sibling.value, { goalId: 'g1', repo });
      s.h.store.updateTask(unrelated.value, { goalId: other.value, repo });
      s.h.store.updateGoal(other.value, { repo });
      const retained = `Keep the arithmetic helper small.\n${said}`;
      const atResume = vi.fn();
      const atEvent = vi.fn();
      const unsubscribe = s.h.bus.subscribe((event) => {
        if (event.type === 'goal.owner') atEvent(goalIn(s.h.store, event.goalId)?.owner, s.resume.mock.calls.length);
      });
      s.resume.mockImplementation(() => {
        atResume(goalIn(s.h.store, 'g1')?.owner, ownersWord(s.h.store, sibling.value));
        return Promise.resolve(ok('resumes'));
      });
      expect(s.h.asker.answer(card?.questionId ?? '', `  ${said}  `, 'owner')).toBe(true);
      await vi.waitFor(() => { expect(s.resume).toHaveBeenCalledWith('1', expect.stringContaining(said), 'briefy'); }, CONFLICT_WAIT);
      unsubscribe();
      const rows = s.h.store.tasks();
      expect(rows.ok && rows.value.find((row) => row.id === '1')?.summary).toBe(`conflict settled by owner: ${said}`);
      expect(atEvent.mock.calls).toEqual([[retained, 0]]);
      expect(atResume.mock.calls).toEqual([[retained, `For goal g1, you said:\n${retained}`]]);
      expect(s.h.seen.filter((event) => event.type === 'goal.owner')).toEqual([expect.objectContaining({ goalId: 'g1', owner: retained })]);
      expect(goalIn(s.h.store, other.value)?.owner).toBe('Use multiplication.');
      expect(ownersWord(s.h.store, unrelated.value)).toBe(`For goal ${other.value}, you said:\nUse multiplication.`);
    } finally {
      s.goals.stop();
    }
  });

  const invalidations: readonly { readonly name: string; readonly change: (s: ConflictSession) => void }[] = [
    { name: 'task resumed', change: (s) => { expect(requeue(s.h, '1').ok).toBe(true); expect(s.h.store.updateTask('1', { state: 'running' }).ok).toBe(true); } },
    { name: 'conflict changed', change: (s) => { s.h.store.updateTask('1', { summary: 'conflict: a different question' }); } },
    { name: 'task killed', change: (s) => { s.h.store.updateTask('1', { summary: 'killed by you' }); } },
    { name: 'task dismissed', change: (s) => { s.h.store.updateTask('1', { dismissedAt: 1 }); } },
    { name: 'goal dropped', change: (s) => { s.h.store.updateGoal('g1', { state: 'dropped' }); } },
    { name: 'goal paused', change: (s) => { s.h.store.updateGoal('g1', { summary: 'paused by you' }); } },
    { name: 'runner stopped', change: (s) => { s.goals.stop(); } },
    { name: 'task moved', change: (s) => { s.h.store.updateTask('1', { goalId: 'g2' }); } },
    { name: 'repo changed', change: (s) => { s.h.store.updateTask('1', { repo: '/another-repo' }); } },
  ];
  it.each(invalidations)('ignores an answer accepted just before $name', async ({ change }) => {
    const s = await ownerConflict();
    try {
      await answerConflict(s, 'Subtract', () => {
        // A changed conflict can start another planner read; it must not reuse this card's answer.
        s.worker.mockResolvedValue(err('the new conflict needs its own reading'));
        change(s);
      });
      // Drain the append module too, so an incorrectly accepted answer cannot hide behind its import.
      await import('./plan-card.js');
      await new Promise<void>((resolve) => setImmediate(resolve));
      stillWaiting(s);
    } finally {
      s.goals.stop();
    }
  });

  it.each(['   ', NO_CLIENT, RESTARTED, UNASKED, WITHDRAWN])('does not retain an unanswered conflict card (%j)', async (said) => {
    const s = await ownerConflict();
    try {
      await answerConflict(s, said);
      await conflictWaiting(s, 'waiting on #1: conflict question was not answered — /resume 1 <what holds>');
      stillWaiting(s);
    } finally {
      s.goals.stop();
    }
  });

  it('reports a retention failure without saving the task settlement or resuming', async () => {
    const s = await ownerConflict();
    const update = s.h.store.updateGoal.bind(s.h.store);
    const save = vi.spyOn(s.h.store, 'updateGoal').mockImplementation((id, patch) => patch.owner === undefined ? update(id, patch) : err(new Error('disk full')));
    try {
      await answerConflict(s);
      await conflictWaiting(s, 'waiting on #1: conflict answer could not be retained: disk full');
      expect(s.resume).not.toHaveBeenCalled();
      expect(s.h.store.task('1')).toMatchObject({ ok: true, value: { summary: s.conflict } });
      ownerUnchanged(s);
    } finally {
      save.mockRestore();
      s.goals.stop();
    }
  });

  it.each(['refused', 'threw'] as const)('keeps the owner settlement and retry guidance when resume %s', async (failure) => {
    const s = await ownerConflict();
    if (failure === 'refused') s.resume.mockResolvedValue(err('runner unavailable'));
    else s.resume.mockRejectedValue(new Error('runner unavailable'));
    try {
      await answerConflict(s);
      await conflictWaiting(s, 'waiting on #1: conflict resume failed: runner unavailable');
      expect(s.h.store.task('1')).toMatchObject({ ok: true, value: { summary: 'conflict settled by owner: Subtract' } });
      expect(goalIn(s.h.store, 'g1')?.owner).toBe(`${s.owner}\nSubtract`);
      expect(s.h.seen.filter((event) => event.type === 'goal.waiting').at(-1)).toMatchObject({ words: `${s.owner}\nSubtract`, reason: 'waiting on #1: conflict resume failed: runner unavailable' });
      expect(s.resume).toHaveBeenCalledTimes(1);
    } finally {
      s.goals.stop();
    }
  });

  it.each([
    { name: 'a failed read', reply: err('the conflict reader failed'), why: /the conflict reader failed/iu },
    { name: 'an empty read', reply: ok(''), why: /conflict answer.*empty/iu },
    { name: 'an empty answer', reply: ok('{"kind":"settled","answer":""}'), why: /conflict answer.*invalid/iu },
  ])('shows $name on the goal row and refuses to resume', async ({ reply, why }) => {
    const s = await conflictedGoal(reply);
    try {
      await vi.waitFor(() => { expect(goalOf(s.h)?.summary).toMatch(why); }, CONFLICT_WAIT);
      expect(s.resume).not.toHaveBeenCalled();
    } finally {
      s.goals.stop();
    }
  });
});

/** The one plan card up, answered with `words`. */
const answer = async (h: TestHarness, words = 'y'): Promise<void> => {
  await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); }, WAIT);
  const question = h.asker.pending()[0];
  if (question === undefined) throw new Error('no plan card to approve');
  h.asker.answer(question.questionId, words);
};

/** The daemon restarts: a new runner over the same store, its goals revived. */
const restarted = (s: GoalSession, planner?: Planner): GoalSession => {
  s.goals.stop();
  const again = planner === undefined ? runnerOn(s.h, 'y') : goalRunnerOn({ ...bootHarness(), store: s.h.store }, { plan: PLAN, planner, answer: null });
  again.goals.resume();
  return again;
};

describe('remaining work after an investigation (S230)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const LINE = 'implement the watcher and investigate its slow verdict';
  const OWNER = 'Build the watcher and the slow verdict, including the findings.';
  const INITIAL = '{"tasks":[{"line":"implement the watcher"},{"line":"investigate the slow verdict","mode":"investigate"}]}';
  const SPLIT = '{"tasks":[{"line":"build the slow verdict"},{"line":"wire the slow verdict","depends_on":[0]}]}';
  const REPORT = emptyReport({ summary: 'The slow verdict needs two implementation tasks', decisions: ['Keep verdict state with the watcher'], notes: 'Build the slow verdict, then wire the slow verdict.' });
  type Investigation = GoalSession & { readonly planner: Mock<Planner> };
  type Stage = 'uninterrupted' | 'awaiting approval' | 'approved';
  const plan = (raw: string): Plan => {
    const value = parsePlan(raw);
    if (value === null) throw new Error('invalid test plan');
    return value;
  };
  const begin = async (remaining: Plan = { tasks: [] }, approved = true): Promise<Investigation> => {
    const planner = vi.fn<Planner>().mockResolvedValueOnce(ok(plan(INITIAL))).mockResolvedValue(ok(remaining));
    const s = goalRunnerOn(bootHarness(), { plan: INITIAL, planner, answer: null });
    s.goals.plan(LINE, OWNER);
    if (approved) {
      await answer(s.h);
      await vi.waitFor(() => { expect(s.started).toHaveLength(2); }, WAIT);
    }
    return { ...s, planner };
  };
  const investigated = (h: TestHarness, report = JSON.stringify(REPORT)): void => {
    reportDone(h, '1');
    h.store.updateTask('2', { report });
    reportDone(h, '2');
  };
  const continueSplit = async (s: Investigation, stage: Stage): Promise<GoalSession> => {
    if (stage !== 'awaiting approval') {
      await answer(s.h);
      await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '3']); }, WAIT);
    }
    const active = stage === 'uninterrupted' ? s : restarted(s, s.planner);
    if (stage === 'awaiting approval') {
      await vi.waitFor(() => { expect(active.h.asker.pending()).toHaveLength(1); }, WAIT);
      expect([active.started.length, goalOf(active.h)?.state, unjudged(active.h)]).toEqual([0, 'awaiting', true]);
      expect(active.goals.unpause('g1')).toEqual(err('goal g1 is awaiting plan approval — answer its plan card'));
      await answer(active.h);
    }
    return active;
  };

  it.each(['uninterrupted', 'awaiting approval', 'approved'] as const)('builds the reported two-task split through another card before completing the goal (%s)', async (stage) => {
    fakeCompletionTree();
    const realLanding = landing.createLanding;
    const docs = vi.fn<landing.Landing['docs']>().mockResolvedValue(false);
    vi.spyOn(landing, 'createLanding').mockImplementation((options) => {
      const real = realLanding(options);
      return { ...real, land: () => Promise.resolve(), integratedIds: (id) => real.integratedIds(id, null), docs, notIntegrated: () => Promise.resolve([]) };
    });
    vi.spyOn(goalCheck, 'verifiedGoal').mockResolvedValue({ passed: true, text: 'goal checks passed' });
    fakeGoalRevisions();
    vi.spyOn(results, 'git').mockImplementation((_cwd, args) => Promise.resolve(ok(args.includes('--numstat') ? '2\t0\twatcher.ts\n 1 file changed, 2 insertions(+)' : '')));
    vi.spyOn(diffBase, 'diffBase').mockResolvedValue(ok('base'));
    const s = await begin(plan(SPLIT));
    const { planner } = s;
    s.h.store.updateGoal('g1', { worktree: '/stand-in-goal', branch: 'goal/g1', base: 'base' });
    investigated(s.h);
    await vi.waitFor(() => { expect(planner).toHaveBeenCalledTimes(2); }, WAIT);
    const input = planner.mock.calls[1];
    expect(input?.[1]).toBe(OWNER);
    for (const words of [LINE, 'implement the watcher', 'investigate the slow verdict', REPORT.summary, ...REPORT.decisions, REPORT.notes ?? '']) expect(input?.[0]).toContain(words);
    await vi.waitFor(() => { expect(s.h.asker.pending()).toHaveLength(1); }, WAIT);
    expect(s.goals.unpause('g1')).toEqual(err('goal g1 is awaiting plan approval — answer its plan card'));
    expect([goalOf(s.h)?.state, s.started.length, unjudged(s.h)]).toEqual(['awaiting', 2, true]);
    expect(docs).not.toHaveBeenCalled();
    const active = await continueSplit(s, stage);
    await vi.waitFor(() => { expect(active.started.at(-1)?.taskId).toBe('3'); }, WAIT);
    const rows = active.h.store.tasks();
    expect(rows.ok && rows.value.map((r) => [r.id, r.goalId, r.dependsOn])).toEqual([['1', 'g1', '[]'], ['2', 'g1', '[]'], ['3', 'g1', '[]'], ['4', 'g1', '["3"]']]);
    expect(active.started.at(-1)?.line).toContain('build the slow verdict');
    // Every task of a goal is told where its goal's files are (`scratch.ts GOAL_FILES`; #2192, 2026-10-27).
    expect(active.started.map((t) => t.line).at(-1)).toContain(GOAL_FILES_LINE);
    reportDone(active.h, '3');
    await vi.waitFor(() => { expect(active.started.at(-1)?.line).toContain('wire the slow verdict'); }, WAIT);
    expect([goalOf(active.h)?.state, unjudged(active.h)]).toEqual(['running', true]);
    expect(docs).not.toHaveBeenCalled();
    reportDone(active.h, '4');
    await completed(active.h);
    expect(vi.mocked(goalCheck.verifiedGoal).mock.calls.map(([options]) => options.rows)).toEqual([
      expect.arrayContaining([expect.objectContaining({ id: '2', goalId: 'g1', report: JSON.stringify(REPORT) })]),
    ]);
    expect(vi.mocked(goalCheck.verifiedGoal).mock.calls.map(([options, goalId]) => goalIn(options.store, goalId)?.line)).toEqual([LINE]);
    expect(planner).toHaveBeenCalledTimes(2);
    expect(active.started.map((t) => t.taskId)).toEqual(stage === 'uninterrupted' ? ['1', '2', '3', '4'] : ['3', '4']);
    expect(docs).toHaveBeenCalledTimes(1);
    active.goals.stop();
  });

  it.each(['initial', 'follow-up'] as const)('keeps the usable %s plan when feedback produces an empty replan', async (stage) => {
    const s = await begin(plan(SPLIT), stage === 'follow-up');
    s.planner.mockResolvedValue(ok({ tasks: [] }));
    if (stage === 'follow-up') {
      s.planner.mockResolvedValueOnce(ok(plan(SPLIT)));
      investigated(s.h);
    }
    await answer(s.h, 'include recovery in the implementation');
    await vi.waitFor(() => {
      expect(s.h.seen.filter((e) => e.type === 'goal.planned').at(-1)).toMatchObject({ note: 'the planner could not answer that — this is the last plan it made' });
    }, WAIT);
    expect(goalOf(s.h)?.state).toBe('awaiting');
    expect(s.h.seen.filter((e) => e.type === 'goal.owner')).toEqual([
      expect.objectContaining({ goalId: 'g1', owner: `${OWNER}\ninclude recovery in the implementation` }),
    ]);
    await answer(s.h);
    const expected = stage === 'initial' ? ['1', '2'] : ['1', '2', '3'];
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(expected); }, WAIT);
    const rows = s.h.store.tasks();
    expect(rows.ok && rows.value.map((r) => r.brief.split('\n')[0])).toEqual(stage === 'initial'
      ? ['implement the watcher', 'investigate the slow verdict']
      : ['implement the watcher', 'investigate the slow verdict', 'build the slow verdict', 'wire the slow verdict']);
    expect(unjudged(s.h)).toBe(true);
    s.goals.stop();
  });

  it.each(['initial', 'feedback', 'follow-up'] as const)('discards a late %s plan once after the goal is killed, without a new card, approval or task (S240)', async (stage) => {
    const pending = Promise.withResolvers<Awaited<ReturnType<Planner>>>();
    const planner = vi.fn<Planner>().mockReturnValue(pending.promise);
    const s = stage === 'initial'
      ? { ...goalRunnerOn(bootHarness(), { plan: INITIAL, planner, answer: 'y', profile: 'full-auto' }), planner }
      : await begin(plan(SPLIT), stage === 'follow-up');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      if (stage === 'initial') s.goals.plan(LINE, OWNER);
      else {
        s.planner.mockReturnValueOnce(pending.promise);
        if (stage === 'feedback') await answer(s.h, 'include recovery in the implementation');
        else investigated(s.h);
      }
      await vi.waitFor(() => { expect(s.planner).toHaveBeenCalledTimes(stage === 'initial' ? 1 : 2); }, WAIT);
      expect(s.goals.kill('g1').ok).toBe(true);
      const stopped = goalOf(s.h);
      expect(stopped?.state).toBe('dropped');
      const filed = s.h.store.tasks();
      const started = [...s.started];
      const afterStop = s.h.seen.length;
      const discarded = (): string[] => stderr.mock.calls.map(([chunk]) => String(chunk)).filter((line) => line.includes('goal g1 is dropped: dropped late plan'));
      pending.resolve(ok(plan(SPLIT)));
      // Wait for either the discard or the old bug's next card, so a negative assertion cannot pass before the answer.
      await vi.waitFor(() => {
        expect(discarded().length + s.h.seen.slice(afterStop).filter((e) => e.type === 'goal.planned').length).toBe(1);
      }, WAIT);
      expect(goalOf(s.h)).toEqual(stopped);
      expect(s.h.store.tasks()).toEqual(filed);
      expect(s.started).toEqual(started);
      expect(s.h.asker.pending()).toEqual([]);
      expect(s.h.seen.slice(afterStop).filter((e) => ['goal.planned', 'goal.approved', 'task.created', 'question.asked'].includes(e.type))).toEqual([]);
      expect(discarded()).toHaveLength(1);
    } finally {
      s.goals.stop();
      s.h.asker.denyAll();
      stderr.mockRestore();
    }
  });

  // 5a's list, 2026-10-27: /kill gN stopped the goal's own tasks and left the worker it asked to plan it running.
  it('stops the worker it asked to plan or judge the goal, named for it, and no other goal’s', async () => {
    // The planner is still reading the code when the goal is killed: its answer never comes.
    const kill = vi.fn<(taskId: string) => ReturnType<GoalSession['goals']['kill']>>().mockReturnValue(ok('stopped'));
    const s = goalRunnerOn(bootHarness(), { plan: INITIAL, planner: vi.fn<Planner>(() => new Promise(() => undefined)), answer: 'y',
      tasks: { kill, pause: () => ok('pauses at next checkpoint'), resume: () => Promise.resolve(ok('resumes')), hold: () => false } });
    try {
      s.goals.plan(LINE, OWNER);
      await vi.waitFor(() => { expect(s.h.seen.some((e) => e.type === 'goal.planning')).toBe(true); }, WAIT);
      const asked = ['Read the code and plan goal g1', 'Review goal g1 against its Done when', 'Read the code and plan goal g2'].map((brief) => {
        const id = s.h.store.addTask(brief, 'investigate');
        if (!id.ok) throw id.error;
        s.h.store.updateTask(id.value, { state: 'running' });
        return id.value;
      });
      expect(s.goals.kill('g1').ok).toBe(true);
      expect(kill.mock.calls.map(([id]) => id)).toEqual(asked.slice(0, 2));
    } finally {
      s.goals.stop();
    }
  });

  it('finishes on an empty answer, ignores reviews, and remembers its source when reopened', async () => {
    const s = await begin();
    const review = s.h.store.addTask('investigate the review findings', 'investigate');
    if (!review.ok) throw review.error;
    s.h.store.updateTask(review.value, { goalId: 'g1', reviewOf: '1' });
    investigated(s.h);
    reportDone(s.h, review.value);
    await completed(s.h);
    expect([s.planner.mock.calls.length, s.h.seen.filter((e) => e.type === 'goal.planned').length]).toEqual([2, 1]);
    const extra = s.h.store.addTask('add the final watcher check', 'implement');
    if (!extra.ok) throw extra.error;
    s.h.store.updateTask(extra.value, { goalId: 'g1' });
    s.h.store.updateGoal('g1', { state: 'running' });
    const again = restarted(s, s.planner);
    await vi.waitFor(() => { expect(again.started).toHaveLength(1); }, WAIT);
    reportDone(again.h, extra.value);
    await completed(again.h);
    expect(s.planner).toHaveBeenCalledTimes(2);
    again.goals.stop();
  });

  it.each(['refused', 'threw', 'invalid report'] as const)('shows %s on the row and retries only on /resume, including after restart', async (failure) => {
    const s = await begin();
    const { planner } = s;
    if (failure === 'refused') planner.mockResolvedValueOnce(err('capacity exhausted'));
    if (failure === 'threw') planner.mockRejectedValueOnce(new Error('capacity exhausted'));
    investigated(s.h, failure === 'invalid report' ? '{"kind":"report","summary":9}' : JSON.stringify(REPORT));
    await awaiting(s.h);
    expect(goalOf(s.h)?.summary).toMatch(failure === 'invalid report' ? /#2 has no usable investigation report.*\/resume g1/u : /planner could not answer.*capacity exhausted.*\/resume g1/u);
    expect(unjudged(s.h)).toBe(true);
    const again = restarted(s, planner);
    const beforeResume = failure === 'invalid report' ? 1 : 2;
    expect(planner).toHaveBeenCalledTimes(beforeResume);
    // The corrected report arrives with its own completion evidence, as a rerun's would.
    if (failure === 'invalid report') expect(fakeDone(again.h.store, '2', { report: JSON.stringify(REPORT) }).ok).toBe(true);
    expect(again.goals.unpause('g1').ok).toBe(true);
    await completed(again.h);
    expect(planner).toHaveBeenCalledTimes(beforeResume + 1);
    expect(again.h.seen.filter((e) => e.type === 'goal.planned')).toHaveLength(0);
    again.goals.stop();
  });

  // 10-30: the planner's login was out for the week, and 10 goals said "the planner could not answer" with no date. Only
  // the vendor call's own error is read as its window: an unparsed plan quotes the model, and a goal may be about 429s.
  it.each([
    ['names the shut window and its reset', { ok: false, error: "You've hit your usage limit. Upgrade to Pro or try again at Nov 4th, 2099 2:01 PM.", vendor: true }, /planner's login is out of usage until 2099-11-04 14:01.*\/resume g1/u],
    ['keeps a plan limit’s own words, whose reset it reads none of', { ok: false, error: "You've hit your session limit · resets 2:30pm (Asia/Calcutta)", vendor: true }, /planner's login is out of usage \(You've hit your session limit · resets 2:30pm \(Asia\/Calcutta\)\).*\/resume g1/u],
    ['keeps "could not answer" for plan text naming a rate limit', err('the planner did not answer with a plan: add a rate limit and a 429 to the API'), /planner could not answer.*rate limit.*\/resume g1/u],
  ] as const)('%s when the planner fails', async (_, failed, said) => {
    const s = await begin();
    s.planner.mockResolvedValueOnce(failed);
    investigated(s.h);
    await awaiting(s.h);
    expect(goalOf(s.h)?.summary).toMatch(said);
    s.goals.stop();
  });

  it('plans separately from each investigation and includes work added by the earlier plan', async () => {
    const s = await begin();
    s.planner.mockResolvedValueOnce(ok(plan(SPLIT)));
    const extra = s.h.store.addTask('investigate watcher recovery', 'investigate');
    if (!extra.ok) throw extra.error;
    s.h.store.updateTask(extra.value, { goalId: 'g1', report: JSON.stringify(emptyReport({ summary: 'Recovery also needs checking', notes: 'Reuse the slow verdict implementation.' })) });
    reportDone(s.h, extra.value);
    investigated(s.h);
    await answer(s.h);
    await vi.waitFor(() => { expect(s.started.at(-1)?.taskId).toBe('4'); }, WAIT);
    reportDone(s.h, '4');
    await vi.waitFor(() => { expect(s.started.at(-1)?.taskId).toBe('5'); }, WAIT);
    reportDone(s.h, '5');
    await completed(s.h);
    expect(s.planner).toHaveBeenCalledTimes(3);
    expect(s.planner.mock.calls[1]?.[0]).toContain(REPORT.summary);
    for (const words of ['Recovery also needs checking', 'Reuse the slow verdict implementation.', '#4', 'build the slow verdict', '#5', 'wire the slow verdict']) expect(s.planner.mock.calls[2]?.[0]).toContain(words);
    s.goals.stop();
  });
});

describe('external inputs before goal planning', () => {
  const roots: string[] = [];
  const sessions: GoalSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) s.goals.stop();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    vi.restoreAllMocks();
  });
  const inputs = async (): Promise<{ repo: string; source: string }> => {
    const root = await mkdtemp(join(os.tmpdir(), 'goal-input-planning-'));
    roots.push(root);
    const repo = join(root, 'repo'), source = join(root, 'reference picture.png'), home = join(root, 'person');
    await Promise.all([mkdir(repo), mkdir(home), writeFile(source, 'the original picture')]);
    // The owner's runtime home is protected input, including a jailed runner's scratch beneath ~/.briefy.
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    return { repo, source };
  };
  /** A goal filed with `words` on a runner whose plan card waits until a test answers it. */
  const filing = (repo: string, planner: Planner, words: string, owner?: string): GoalSession => {
    const s = goalRunnerOn(bootHarness(), { repo, planner, plan: null, answer: null });
    sessions.push(s);
    s.goals.plan(words, owner);
    return s;
  };
  /** The goal failed with `named` said back, and nothing of it filed or started. */
  const failedUnfiled = async (s: GoalSession, named: string): Promise<void> => {
    const event = await seenEvent(s.h, 'goal.dropped');
    expect(event.reason).toContain(named);
    expect(event.state).toBe('failed');
    expect(formOf(event)).toMatchObject({ subject: 'failed' });
    expect(goalOf(s.h)?.state).toBe('failed');
    expect(s.started).toHaveLength(0);
    const tasks = s.h.store.tasks();
    expect(tasks.ok && tasks.value).toEqual([]);
  };
  const quoted = (words: string): string[] => [...words.matchAll(/"([^"]+)"/gu)].map(([, path]) => path ?? '');
  /** The plan card approved, and its one task started. */
  const approvedOne = async (s: GoalSession): Promise<void> => {
    await answer(s.h);
    await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
  };

  it.each([false, true])('stages external inputs for the planner and its briefs, including fallback %s', async (fallback) => {
    const { repo, source } = await inputs();
    const words = `Compare "${source}"`;
    const planner = vi.fn<Planner>().mockResolvedValue(fallback ? err('unavailable') : ok({
      tasks: [{ line: words, mode: 'implement', depends_on: [], carries: [words], rules: [words] }],
    }));
    const s = filing(repo, planner, words);
    const planned = await firstPlanned(s.h);
    const asked = planner.mock.calls[0]?.[0] ?? '';
    const stored = /^Compare "([^"]+)"$/u.exec(asked)?.[1];
    if (stored === undefined) throw new Error('the planner did not receive a quoted input path');
    expect(stored.startsWith(`${goalFilesOf(planned.goalId)}/external/`)).toBe(true);
    expect(await readFile(stored, 'utf8')).toBe('the original picture');
    expect(planned.tasks[0]?.line).toBe(`Compare "${stored}"`);
    if (!fallback) {
      expect(planned.tasks[0]?.carries).toEqual([`Compare "${stored}"`]);
      expect(planned.tasks[0]?.rules).toEqual([`Compare "${stored}"`]);
    }
  });

  it.each(['missing reference', 'filesystem failure'])('reports %s before planning or starting a task', async (failure) => {
    const { repo, source } = await inputs();
    const missing = join(repo, '..', 'missing.png');
    const planner = vi.fn<Planner>().mockResolvedValue(ok({ tasks: [] }));
    const s = goalRunnerOn(bootHarness(), { repo: failure === 'filesystem failure' ? join(repo, 'absent') : repo, planner, plan: null, answer: 'y' });
    sessions.push(s);
    s.goals.plan(`Read ${failure === 'missing reference' ? missing : `"${source}"`}`);
    await failedUnfiled(s, failure === 'missing reference' ? missing : 'ENOENT');
    expect(planner).not.toHaveBeenCalled();
  });

  it.each(['copied', 'missing'] as const)('plans feedback naming a %s outside input from its copies, or fails the goal before filing', async (outcome) => {
    const { repo, source } = await inputs();
    const extra = join(repo, '..', `${outcome}.png`);
    if (outcome === 'copied') await writeFile(extra, 'the feedback picture');
    const planner = vi.fn<Planner>()
      .mockResolvedValueOnce(ok({ tasks: [{ line: `Compare "${source}"`, mode: 'implement', depends_on: [] }] }))
      .mockResolvedValue(ok({ tasks: [{ line: `Compare "${source}" with ${extra}`, mode: 'implement', depends_on: [] }] }));
    const s = filing(repo, planner, `Compare "${source}"`);
    await answer(s.h, `also match ${extra}`);
    if (outcome === 'missing') {
      await failedUnfiled(s, extra);
      expect(planner).toHaveBeenCalledTimes(1);
      return;
    }
    await answer(s.h);
    const created = await seenEvent(s.h, 'task.created');
    const asked = planner.mock.calls[1]?.[0] ?? '';
    const brief = created.brief.split('\n')[0] ?? '';
    const copies = quoted(brief);
    expect([asked.includes(extra), asked.includes(source), brief.includes(extra)]).toEqual([false, false, false]);
    expect(copies.every((path) => path.startsWith(`${goalFilesOf('g1')}/external/`) && asked.includes(path))).toBe(true);
    expect(await Promise.all(copies.map((path) => readFile(path, 'utf8')))).toEqual(['the original picture', 'the feedback picture']);
  });

  // 'input gone' (the owner, 2026-10-29): read from the copy filed with the goal, as g217's swept temp folder needed —
  // it failed the restored plan unfiled before.
  it.each(['as shown', 'as edited', 'input gone'] as const)('files a plan restored %s with briefs naming the copies', async (restored) => {
    const { repo, source } = await inputs();
    const raw = { tasks: [{ line: `Compare "${source}"`, mode: 'implement', depends_on: [] }] };
    const planner = vi.fn<Planner>().mockResolvedValue(ok(parsePlan(JSON.stringify(raw)) ?? { tasks: [] }));
    const first = goalRunnerOn(bootHarness(), { repo, planner, plan: null, answer: null });
    first.goals.plan(raw.tasks[0]?.line ?? '');
    const planned = await firstPlanned(first.h);
    first.goals.stop();
    // A plan saved before its inputs were staged, or edited in its file, still names the original.
    if (restored !== 'as shown') first.h.store.updateGoal('g1', { plan: JSON.stringify(raw) });
    if (restored === 'input gone') await rm(source);
    const again = goalRunnerOn({ ...bootHarness(), store: first.h.store }, { repo, planner, plan: null, answer: 'y' });
    sessions.push(again);
    again.goals.resume();
    await vi.waitFor(() => { expect(again.started).toHaveLength(1); }, WAIT);
    expect(again.started[0]?.line.split('\n')[0]).toBe(planned.tasks[0]?.line);
    expect(planned.tasks[0]?.line).toMatch(new RegExp(`^Compare "${goalFilesOf('g1')}/external/[0-9a-f]+/reference picture\\.png"$`, 'u'));
  });

  it('says an outside picture folder that matches nothing back first, then gives the workers copies of its PNGs (g176)', async () => {
    const { repo } = await inputs();
    const pictures = join(repo, '..', 'notes', 'board-redesign', 'p1');
    await mkdir(pictures, { recursive: true });
    const glob = `${pictures}/*.png`;
    const words = `Pictures: ${glob} (not in git; read them from that path)`;
    const planner = vi.fn<Planner>().mockResolvedValue(ok({ tasks: [{ line: `Match the board to ${glob}`, mode: 'implement', depends_on: [] }] }));
    const s = filing(repo, planner, words);
    await failedUnfiled(s, glob);
    expect(planner).not.toHaveBeenCalled();
    const png = (frame: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(frame)]);
    const originals = [png('board frame'), png('inspector frame')];
    await Promise.all(originals.map((bytes, i) => writeFile(join(pictures, `${String(i + 1)}.png`), bytes)));
    s.goals.plan(words);
    const { goalId } = await firstPlanned(s.h);
    await approvedOne(s);
    const brief = s.started[0]?.line.split('\n')[0] ?? '';
    const copies = quoted(brief);
    const saved = parsePlan(goalIn(s.h.store, goalId)?.plan ?? '');
    expect([planner.mock.calls[0]?.[0].includes(pictures), saved?.tasks[0]?.line.includes(pictures), brief.includes(pictures)]).toEqual([false, false, false]);
    expect(saved?.tasks[0]?.line).toBe(brief);
    expect(copies.map((path) => path.startsWith(`${goalFilesOf(goalId)}/external/`))).toEqual([true, true]);
    expect(await Promise.all(copies.map((path) => readFile(path)))).toEqual(originals);
  });

  /** A goal's one investigation of `source`, approved and started; the planner plans its remaining work from `source`. */
  const investigating = async (): Promise<{ readonly s: GoalSession; readonly planner: Mock<Planner>; readonly source: string }> => {
    const { repo, source } = await inputs();
    const words = `investigate the slow verdict in "${source}"`;
    const planner = vi.fn<Planner>()
      .mockResolvedValueOnce(ok({ tasks: [{ line: words, mode: 'investigate', depends_on: [] }] }))
      .mockResolvedValue(ok({ tasks: [{ line: `build from "${source}"`, mode: 'implement', depends_on: [] }] }));
    const s = filing(repo, planner, words, words);
    await approvedOne(s);
    return { s, planner, source };
  };
  const reported = (s: GoalSession): void => {
    s.h.store.updateTask('1', { report: JSON.stringify(emptyReport({ summary: 'build it from the picture' })) });
    reportDone(s.h, '1');
  };

  // g217 (2026-10-29): its remaining work waited on a person for a temp folder its words named, swept after it was filed
  // (this case waited, saying the input was gone, before): words filed before never stop a later planning.
  it.each(['copied', 'never copied'] as const)('plans an investigation’s remaining work when its outside input has gone since, %s', async (kept) => {
    const { s, planner, source } = await investigating();
    const [copy = ''] = quoted(s.started[0]?.line ?? '');
    await rm(source);
    if (kept === 'never copied') await rm(dirname(copy), { recursive: true });
    reported(s);
    const remaining = await seenEvent(s.h, 'goal.planned', 1);
    expect(remaining.tasks.map((t) => t.line)).toEqual([`build from "${kept === 'copied' ? copy : source}"`]);
    expect(planner).toHaveBeenCalledTimes(2);
  });

  it('plans an investigation’s remaining work from the goal input copies', async () => {
    const { s, planner, source } = await investigating();
    reported(s);
    const remaining = await seenEvent(s.h, 'goal.planned', 1);
    const [copy = ''] = quoted(s.started[0]?.line ?? '');
    const [asked = '', owner = '', followup] = planner.mock.calls[1] ?? [];
    expect([asked.includes(source), owner.includes(source), asked.includes(followup?.report ?? '\0')]).toEqual([false, false, true]);
    expect([copy.startsWith(`${goalFilesOf('g1')}/external/`), asked.includes(copy), owner.includes(copy)]).toEqual([true, true, true]);
    expect(remaining.tasks.map((t) => t.line)).toEqual([`build from "${copy}"`]);
  });

});

describe('automatic goal gap routing', () => {
  it('files one task for the judge’s gap and judges the goal again once it lands', async () => {
    const h = bootHarness();
    const gap = { gap: 'The arithmetic regression is missing.', task: 'Add the arithmetic regression.' };
    const judge = vi.fn<Once>()
      .mockResolvedValueOnce(ok(JSON.stringify({ verdict: 'not met', gaps: [gap] })))
      .mockResolvedValue(ok('{"verdict":"met","gap":"The regression now proves the goal."}'));
    const s = goalRunnerOn(h, {
      plan: '{"tasks":[{"line":"Implement arithmetic"},{"line":"Implement unrelated work"}]}', answer: 'y',
      rungs: () => [{ name: 'scripted:judge', ask: judge }],
    });
    try {
      s.goals.plan('Implement arithmetic and unrelated work');
      await vi.waitFor(() => { expect(s.started.map((task) => task.taskId)).toEqual(['1', '2']); }, WAIT);
      h.store.updateGoal('g1', { branch: 'goal/arithmetic' });
      h.store.updateTask('1', { repo: '', worktree: '/owner-worktree', workerId: 'worker-1', contextTokens: 900_000 });
      reportDone(h, '1');
      reportDone(h, '2');
      await vi.waitFor(() => { expect(s.started.map((task) => task.taskId)).toEqual(['1', '2', '3']); }, WAIT);
      expect(board(h.store, '3')?.brief).toContain('Close what the goal judge found unmet (round 1 of 1)');
      reportDone(h, '3');
      await completed(h);
      expect(judge).toHaveBeenCalledTimes(2);
      expect(h.store.goalTasks('g1')).toMatchObject({ ok: true, value: [{ id: '1' }, { id: '2' }, { id: '3' }] });
    } finally { s.goals.stop(); }
  });
});

describe('goals', () => {
  it('withdraws its plan card on stop and drains without dropping the saved plan', async () => {
    const s = goalRunnerOn(bootHarness(), { plan: PLAN, answer: null });
    try {
      s.goals.plan('keep the approved plan available after restart');
      await vi.waitFor(() => { expect(s.h.asker.pending()).toHaveLength(1); }, WAIT);
      const plan = goalIn(s.h.store, 'g1')?.plan;
      const unrelated = [
        s.h.asker.ask('another plan controller owns this card', [], { kind: 'plan', goalId: 'g1' }),
        s.h.asker.ask('fake worker needs an answer', [], { taskId: '7', stopsWithTask: true }),
      ];
      const untouched = s.h.asker.pending().slice(1);
      s.goals.stop();
      await s.goals.whenIdle?.();
      expect(s.h.asker.pending()).toEqual(untouched);
      for (const question of untouched) s.h.asker.answer(question.questionId, 'n');
      await Promise.all(unrelated);
      expect(goalOf(s.h)).toMatchObject({ state: 'awaiting', plan });
      expect(s.h.seen.some((e) => e.type === 'goal.dropped')).toBe(false);
    } finally { s.goals.stop(); s.h.store.close(); }
  });

  it('cancels an outstanding initial plan on stop without awaiting or filing its late answer', async () => {
    const pending = held(ok(parsePlan(PLAN) ?? { tasks: [] }));
    const planner = vi.fn<Planner>().mockImplementation(pending.call);
    const s = goalRunnerOn(bootHarness(), { planner, plan: null, answer: 'y' });
    try {
      s.goals.plan('plan the isolated change');
      await vi.waitFor(() => { expect(planner).toHaveBeenCalledOnce(); }, WAIT);
      s.goals.stop();
      let drained = false;
      const idle = s.goals.whenIdle?.().then(() => { drained = true; });
      await idle;
      expect(drained).toBe(true);
      pending.land();
      expect(s.started).toEqual([]);
      expect(goalOf(s.h)?.state).toBe('planning');
      expect(s.h.store.goalTasks('g1')).toMatchObject({ ok: true, value: [] });
    } finally { s.goals.stop(); s.h.store.close(); }
  });

  /** Where a late completion ends: the goal's state, its done news, and whether it waits saying why. */
  const LATE = { stop: ['running', 0, false], 'owner words': ['done', 1, false], 'receipt refused': ['awaiting', 0, true], 'event refused': ['done', 1, false] } as const;
  it.each(['stop', 'owner words', 'receipt refused', 'event refused'] as const)('refuses a late completion after %s, tries once more, and keeps its work drainable', async (change) => {
    const pending = Promise.withResolvers<Awaited<ReturnType<Once>>>();
    const judge = vi.fn<Once>().mockReturnValue(pending.promise);
    const s = goalRunnerOn(bootHarness(), { plan: '{"tasks":[{"line":"implement the isolated change"}]}', answer: 'y', rungs: () => [{ name: 'scripted:judge', ask: judge }] });
    try {
      s.goals.plan('implement the isolated change');
      await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
      reportDone(s.h, '1');
      await vi.waitFor(() => { expect(judge).toHaveBeenCalledOnce(); }, WAIT);
      if (change === 'stop') { s.goals.stop(); await s.goals.whenIdle?.(); }
      else if (change === 'owner words') s.h.store.updateGoal('g1', { owner: 'also prove the extra requirement' });
      else if (change === 'receipt refused') vi.spyOn(s.h.store, 'keepReceipt').mockReturnValue(err(new Error('receipt disk full')));
      else vi.spyOn(s.h.store, 'writeRowEvent').mockReturnValueOnce(err(new Error('event disk full')));
      pending.resolve(ok('{"verdict":"met","gap":"The original requirement passed."}'));
      await s.goals.whenIdle?.();
      // One more try (`goals.ts advance`) judges the goal as it now stands: a passing hiccup is carried past, a lasting one waits.
      expect([goalOf(s.h)?.state, s.h.seen.filter((e) => e.type === 'goal.done').length, goalOf(s.h)?.summary.includes('planned work could not continue:')]).toEqual(LATE[change]);
    } finally { s.goals.stop(); s.h.store.close(); }
  });

  describe('event dispatch', () => {
    it.each(['goal.planning', 'goal.done'] as const)('keeps %s subscribers independent of goal cancellation', async (type) => {
      const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
      const signals: (AbortSignal | undefined)[] = [];
      let completed = 0;
      let pending: Promise<void> | undefined;
      const s = goalRunnerOn(bootHarness(), { plan: '{"tasks":[{"line":"implement isolated work"}]}', answer: 'y' });
      const unsubscribe = s.h.bus.subscribe((event) => {
        if (event.type !== type || pending !== undefined) return;
        pending = (async () => {
          signals.push(cancellationSignal());
          entered.resolve(undefined);
          await release.promise;
          await cancellationIO(() => { completed += 1; return Promise.resolve(); });
        })();
        void pending.catch(() => undefined);
      });
      try {
        expect(s.goals.plan('implement isolated work').ok).toBe(true);
        await vi.waitFor(() => { expect(s.started.map((task) => task.taskId)).toEqual(['1']); }, WAIT);
        if (type === 'goal.done') reportDone(s.h, '1');
        await entered.promise;
        expect(signals).toEqual([undefined]);
        s.goals.stop();
        await s.goals.whenIdle?.();
        expect(completed).toBe(0);
        release.resolve(undefined);
        await pending;
        expect(completed).toBe(1);
      } finally {
        unsubscribe(); release.resolve(undefined); await pending?.catch(() => undefined);
        s.goals.stop(); await s.goals.whenIdle?.(); s.h.store.close();
      }
    });
  });

  it('cancels a landing before its answer and fences its late callback after store closure', async () => {
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>(), finished = Promise.withResolvers<undefined>();
    const actual = landing.createLanding;
    const mocked = vi.spyOn(landing, 'createLanding').mockImplementation((o) => ({
      ...actual(o),
      land: async () => {
        entered.resolve(undefined);
        await release.promise;
        try { o.bus.emit({ type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'late landing must not publish' }); } finally { finished.resolve(undefined); }
      },
    }));
    const s = goalRunnerOn(bootHarness(), { plan: '{"tasks":[{"line":"implement isolated work"}]}', answer: 'y' });
    let closed = false;
    try {
      s.goals.plan('implement isolated work');
      await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
      expect(s.h.store.updateGoal('g1', { worktree: '/scripted-goal', branch: 'kept-branch', base: 'kept-base' }).ok).toBe(true);
      reportDone(s.h, '1');
      await entered.promise;
      const before = s.h.store.goal('g1');
      s.goals.stop();
      await s.goals.whenIdle?.();
      expect(s.h.store.goal('g1')).toEqual(before);
      s.h.store.close(); closed = true;
      release.resolve(undefined);
      await finished.promise;
      expect(s.h.seen.some((e) => e.type === 'task.alert' && e.detail === 'late landing must not publish')).toBe(false);
    } finally { mocked.mockRestore(); release.resolve(undefined); s.goals.stop(); await s.goals.whenIdle?.(); if (!closed) s.h.store.close(); }
  });

  const stepFailure = () => {
    const realLanding = landing.createLanding;
    const integratedIds = vi.fn<ReturnType<typeof landing.createLanding>['integratedIds']>();
    const mocked = vi.spyOn(landing, 'createLanding').mockImplementation((options) => {
      const actual = realLanding(options);
      integratedIds.mockImplementation(actual.integratedIds);
      return { ...actual, integratedIds };
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const s = session('y');
    const failStep = async (): Promise<string> => {
      // Twice: a step that throws is tried once more before the work is held.
      integratedIds.mockRejectedValueOnce(new Error('cannot read the landing index')).mockRejectedValueOnce(new Error('cannot read the landing index'));
      s.goals.reviewed('1');
      await s.goals.whenIdle?.();
      return 'planned work could not continue: Error: cannot read the landing index — /resume g1 to carry on';
    };
    return { s, integratedIds, mocked, stderr, failStep };
  };

  /** `stepFailure` with the goal's first two tasks started and settled, `body` run on it, and everything put back. */
  const afterTwoStarted = async (body: (f: ReturnType<typeof stepFailure>) => Promise<void>): Promise<void> => {
    const f = stepFailure();
    try {
      await firstTwoStarted(f.s);
      await f.s.goals.whenIdle?.();
      await body(f);
    } finally { f.s.goals.stop(); f.mocked.mockRestore(); f.stderr.mockRestore(); }
  };

  it('tries a step that threw once more, and carries on without a hold when that try works', () => afterTwoStarted(async ({ s, integratedIds, stderr }) => {
    const calls = integratedIds.mock.calls.length;
    integratedIds.mockRejectedValueOnce(new Error('cannot read the landing index'));
    s.goals.reviewed('1');
    await s.goals.whenIdle?.();
    expect(integratedIds).toHaveBeenCalledTimes(calls + 2);
    expect(goalIn(s.h.store, 'g1')).toMatchObject({ state: 'running' });
    expect(s.h.seen.filter((event) => event.type === 'goal.waiting')).toEqual([]);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('cannot read the landing index — trying once more'));
  }));

  it('holds planned work when a step throws twice, announces the saved reason, and advances again on /resume', async () => {
    const { s, integratedIds, mocked, stderr, failStep } = stepFailure();
    const atWaiting = vi.fn();
    const unsubscribe = s.h.bus.subscribe((event) => {
      if (event.type === 'goal.waiting') atWaiting(event, goalIn(s.h.store, event.goalId));
    });
    try {
      await firstTwoStarted(s);
      await s.goals.whenIdle?.();
      const reason = await failStep();
      s.goals.resume();
      await s.goals.whenIdle?.();
      expect(goalIn(s.h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: reason });
      expect(atWaiting).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'goal.waiting', goalId: 'g1', taskId: '', reason, words: 'add auth to the api and review it' }),
        expect.objectContaining({ state: 'awaiting', summary: reason }),
      );
      const event = s.h.seen.find((event) => event.type === 'goal.waiting');
      expect(event && formOf(event)).toMatchObject({ subject: 'waits', result: reason });
      expect(boardText(s.h.store, { all: false })).toContain('g1 · awaiting · no branch · add auth to the api and review it · planned work could not continue: Error: cannot read the landing index');
      const calls = integratedIds.mock.calls.length;
      expect(s.goals.unpause('g1')).toEqual(ok('add auth to the api and review it carries on'));
      await s.goals.whenIdle?.();
      expect(integratedIds).toHaveBeenCalledTimes(calls + 1);
      expect(goalIn(s.h.store, 'g1')).toMatchObject({ state: 'running', summary: '' });
      expect(s.h.seen.filter((event) => event.type === 'goal.resumed')).toMatchObject([{ goalId: 'g1' }]);
      reportDone(s.h, '1');
      await thirdStarted(s);
      reportDone(s.h, '3');
      await completed(s.h);
    } finally { unsubscribe(); s.goals.stop(); mocked.mockRestore(); stderr.mockRestore(); }
  });

  it.each(['event throws', 'store throws', 'store refuses'] as const)('keeps the original step error and advances again when reporting: %s', async (reporting) => {
    const { s, integratedIds, mocked, stderr, failStep } = stepFailure();
    const update = vi.spyOn(s.h.store, 'writeRowEvent');
    const emit = vi.spyOn(s.h.bus, 'inject');
    try {
      await firstTwoStarted(s);
      await s.goals.whenIdle?.();
      if (reporting === 'event throws') emit.mockImplementationOnce(() => { throw new Error('event unavailable'); });
      if (reporting === 'store throws') update.mockImplementationOnce(() => { throw new Error('store unavailable'); });
      if (reporting === 'store refuses') update.mockReturnValueOnce(err(new Error('store unavailable')));
      const reason = await failStep();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reporting === 'event throws' ? 'event unavailable' : 'store unavailable'));
      const calls = integratedIds.mock.calls.length;
      if (reporting === 'event throws') {
        expect(goalIn(s.h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: reason });
        expect(s.goals.unpause('g1')).toEqual(ok('add auth to the api and review it carries on'));
      } else {
        expect(s.h.seen.filter((event) => event.type === 'goal.waiting')).toHaveLength(0);
        s.goals.reviewed('1');
      }
      await s.goals.whenIdle?.();
      expect(integratedIds).toHaveBeenCalledTimes(calls + 1);
      expect(goalIn(s.h.store, 'g1')?.state).toBe('running');
    } finally { s.goals.stop(); mocked.mockRestore(); update.mockRestore(); emit.mockRestore(); stderr.mockRestore(); }
  });

  it.each(['dropped', 'failed', 'done', 'merged', 'awaiting'] as const)('preserves work changed to %s while a step was running', (state) => afterTwoStarted(async ({ s, integratedIds, stderr }) => {
    const entered = Promise.withResolvers<undefined>();
    const pending = Promise.withResolvers<ReadonlySet<string>>();
    integratedIds.mockImplementationOnce(() => { entered.resolve(undefined); return pending.promise; });
    s.goals.reviewed('1');
    await entered.promise;
    if (state === 'done') finishAcceptedParts(s.h.store, 'g1');
    const settled = state === 'done' ? fakeGoalDone(s.h.store, 'g1', 'by you') : s.h.store.updateGoal('g1', { state, summary: 'by you' });
    expect(settled.ok).toBe(true);
    const waiting = s.h.seen.filter((event) => event.type === 'goal.waiting').length;
    pending.reject(new Error('late landing failure'));
    await s.goals.whenIdle?.();
    expect(goalIn(s.h.store, 'g1')).toMatchObject({ state, summary: 'by you' });
    expect(s.h.seen.filter((event) => event.type === 'goal.waiting')).toHaveLength(waiting);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Error: late landing failure'));
  }));

  it('acks before the planning worker answers, keeps its plan card, and ends on a reviewer report without direct calls', async () => {
    const h = bootHarness();
    const oneTask = '{"tasks":[{"line":"pin the answer window"}]}';
    const { run, worker } = workerReplies(h, ['{"verdict":"not met","gap":"The regression is missing."}']);
    const once = vi.fn<Once>().mockResolvedValue(ok(oneTask));
    let release: (answer: Awaited<ReturnType<Once>>) => void = () => undefined;
    const pending = new Promise<Awaited<ReturnType<Once>>>((resolve) => { release = resolve; });
    run.mockReturnValueOnce(pending.then((r) => r.ok ? ok(emptyReport({ summary: 'Read the code', notes: r.value })) : r));
    const ownCalls = (): boolean => ownCallsInWorkers({ ownCalls: { '/repo': 'on' } }, '/repo');
    const planner = createPlanner({ once, store: h.store, repo: '', ownCalls, worker });
    const s = goalRunnerOn(h, { plan: null, answer: 'y', planner, ownCalls, worker, rungs: () => [{ name: 'scripted:judge', ask: once }] });
    try {
      const ack = s.goals.plan('Keep the answer window', 'Done when: a regression pins it at five seconds.');
      expect(ack.ok && ack.value.goalId).toBe('g1');
      expect(h.seen.filter((e) => e.type === 'goal.planned')).toHaveLength(0);
      await vi.waitFor(() => { expect(run).toHaveBeenCalledTimes(1); }, WAIT);
      expect(run.mock.calls[0]?.[2]).toBe('investigate');
      expect(h.seen.filter((e) => e.type === 'goal.planning').at(-1)).toMatchObject({ step: 'reading the code and writing the plan' });
      release(ok(oneTask));
      await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
      expect((await firstPlanned(h)).tasks.map((t) => t.line)).toEqual(['pin the answer window']);
      const taskId = s.started[0]?.taskId ?? '';
      reportDone(h, taskId);
      // The judge's unmet word, with no task to close it, is the goal's note: it ends, never waiting on the judge.
      await completed(h);
      expect(goalOf(h)?.summary).toContain('note: the judge found it not met: The regression is missing.');
      expect(run.mock.calls.map((c) => c[2])).toEqual(['investigate', 'review']);
      expect(once).not.toHaveBeenCalled();
      expect(s.started).toHaveLength(1);
    } finally { s.goals.stop(); }
  });

  it('judges Done when once, and ends with an unmet or unjudged word said as its note, never a wait (S248)', async () => {
    fakeCompletionTree();
    const line = 'Cut test weight';
    const owner = 'Briefy’s tests weigh what the rules say.\nDone when: remove repeated tests instead of adding plans.';
    const gap = 'Asked to cut test weight; the branch adds 1,676 lines of plans.';
    const realLanding = landing.createLanding;
    fakeGoalRevisions();
    const checks = vi.spyOn(goalCheck, 'verifiedGoal').mockResolvedValue({ passed: true, text: 'existing checks passed' });
    vi.spyOn(landing, 'createLanding').mockImplementation((options) => ({
      ...realLanding(options), land: () => Promise.resolve(), docs: () => Promise.resolve(false),
      notIntegrated: () => Promise.resolve([]), integratedIds: () => Promise.resolve(new Set(['1'])),
    }));
    vi.spyOn(diffBase, 'diffBase').mockResolvedValue(ok('goal-fork'));
    const git = vi.spyOn(results, 'git');
    const metStat = '0\t1676\ttests.test.ts\n 1 file changed, 1676 deletions(-)';
    const commits = 'Update the goal branch\n\nKeep the goal branch evidence with its changes.';
    try {
      for (const c of [
        { verdict: 'not met', gap, note: `note: the judge found it not met: ${gap}`, stat: '1676\t0\tdocs/plan.md\n 1 file changed, 1676 insertions(+)', available: true },
        { verdict: 'malformed', gap: 'Unusable.', note: 'note: Goal completion could not be judged: the reviewer did not answer met or not met with a gap', stat: metStat, available: true },
        { verdict: 'unavailable', gap: 'Unused.', note: 'note: Goal completion could not be judged: no reviewer model is available', stat: metStat, available: false },
        { verdict: 'met', gap: 'Repeated tests were removed.', note: '', stat: metStat, available: true },
      ]) {
        checks.mockClear();
        const { stat, available } = c;
        git.mockImplementation((_cwd, args) => {
          if (args[0] === 'diff') return Promise.resolve(ok(args.includes('--numstat') ? stat : ''));
          if (args[0] === 'log') return Promise.resolve(ok(commits));
          return Promise.resolve(err('detached HEAD'));
        });
        const ask = vi.fn<Once>()
          .mockResolvedValue(ok(JSON.stringify({ verdict: c.verdict, gap: c.gap })));
        const expensive = vi.fn<Once>().mockResolvedValue(err('the expensive rung must not be called'));
        const rungs = vi.fn(() => available ? [{ name: 'scripted:cheap', ask }, { name: 'scripted:expensive', ask: expensive }] : []);
        const options = { plan: '{"tasks":[{"line":"prune repeated tests"}]}', answer: 'y', rungs };
        const s = goalRunnerOn(bootHarness(), options);
        s.goals.plan(line, owner);
        await vi.waitFor(() => { expect(s.started).toHaveLength(1); }, WAIT);
        s.h.store.updateGoal('g1', { worktree: '/scripted-goal', branch: 'goal/prune', base: 'original-base' });
        reportDone(s.h, '1');
        await vi.waitFor(() => { expect(goalOf(s.h)?.state).toBe('done'); }, WAIT);
        expect(ask).toHaveBeenCalledTimes(c.available ? 1 : 0);
        expect(checks).toHaveBeenCalledTimes(1);
        expect(expensive).not.toHaveBeenCalled();
        const judgedGoal = goalIn(s.h.store, 'g1');
        if (judgedGoal === undefined) throw new Error('the judged goal disappeared');
        const parent = s.h.store.workRequest({ kind: 'goal', id: judgedGoal.id, at: judgedGoal.at });
        if (!parent.ok || parent.value === null) throw new Error('the judgment parent was not bound');
        expect(rungs).toHaveBeenCalledWith({ goalId: judgedGoal.id, goalAt: judgedGoal.at, request: parent.value, role: REVIEW_LEG });
        for (const words of c.available ? [line, owner, ...c.stat.split('\n'), '1 landed', commits] : []) expect(ask.mock.calls[0]?.[0]).toContain(words);
        expect(git).toHaveBeenCalledWith('/scripted-goal', ['diff', '--numstat', '--shortstat', 'goal-fork..HEAD']);
        expect([s.h.seen.filter((e) => e.type === 'goal.done').length, s.h.seen.filter((e) => e.type === 'goal.waiting').length]).toEqual([1, 0]);
        expect(goalOf(s.h)?.summary).toContain(c.note);
        s.goals.stop();
      }
    } finally { vi.restoreAllMocks(); }
  });

  // The owner, 2026-10-23: the chat sat blank ~50 s between the ack and the plan, and the board said nothing ran.
  it('says it is planning from the moment it is filed, before its plan', async () => {
    const { h, goals } = session('y');
    goals.plan('add auth to the api and review it');
    await firstPlanned(h);
    const types = h.seen.filter((e) => e.type === 'goal.planning' || e.type === 'goal.planned').map((e) => e.type);
    expect(types[0]).toBe('goal.planning');
    expect(types.indexOf('goal.planning')).toBeLessThan(types.indexOf('goal.planned'));
    expect(h.seen.find((e) => e.type === 'goal.planning')).toMatchObject({ goalId: 'g1', step: '' });
  });

  it('runs the approved plan in dependency order and hands on what the predecessors reported', async () => {
    const { h, started, goals } = session('y');
    const planned = goals.plan('add auth to the api and review it');
    expect(planned.ok && planned.value.goalId).toBe('g1');
    await vi.waitFor(() => {
      expect(started).toHaveLength(2);
    }, WAIT);
    const filed = h.store.tasks();
    expect(filed.ok && filed.value.every((r) => r.goalId === 'g1')).toBe(true);
    reportDone(h, '1');
    expect(started).toHaveLength(2);
    await thirdStarted({ h, started });
    expect(started[2]?.line).toContain('Already done for this goal:');
    expect(started[2]?.line).toContain('- task #1: 1 landed');
    reportDone(h, '3');
    await vi.waitFor(() => {
      expect(h.seen.filter((e) => e.type === 'goal.done')).toHaveLength(1);
    }, WAIT);
    const goalRows = h.store.goals();
    expect(goalRows.ok && goalRows.value[0]?.state).toBe('done');
    goals.stop();
  });

  // A dependent needs what its predecessor decided and where that work is, not 400 characters of summary.
  it('hands a dependent its predecessor’s summary, decisions, changed paths and commit, bounded', () => {
    const h = bootHarness();
    const filed = h.store.addTask('add the csv export', 'implement');
    if (!filed.ok) throw filed.error;
    const row = taskIn(h.store, filed.value);
    if (row === undefined) throw new Error('no row');
    const decisions = ['CSV lines end in CRLF', 'cells starting with = are escaped', 'x'.repeat(2000)];
    const paths = Array.from({ length: 14 }, (_, i) => `src/f${String(i)}.ts`);
    const report = JSON.stringify(emptyReport({ summary: 'Add CSV export', decisions, changes: paths.map((path) => ({ path, kind: 'modified' as const, note: '' })) }));
    const dep = { ...row, id: '7', summary: 'Add CSV export of the report table', branch: 'feat/csv', landed: 'a'.repeat(40), report };
    const brief = withPredecessors({ ...row, id: '8', brief: 'document it' }, [dep]);
    const handed = brief.slice(brief.indexOf('Already done for this goal:'));
    expect(handed).toContain('- task #7: Add CSV export of the report table\n  decided: CSV lines end in CRLF\n  decided: cells starting with = are escaped');
    expect(handed).toContain(`changed: ${paths.slice(0, 12).join(', ')} and 2 more`);
    expect(handed).toContain(`its work: branch feat/csv, landed in ${'a'.repeat(12)}`);
    // The long decision is cut at the handoff cap: the handoff stays bounded.
    expect(handed.length).toBeLessThan(1700);
  });

  // §25.87 row 6: the cockpit draws the plan dialog from `goal.planned` and hides the card behind it, so why a goal
  // is one task — said only on the card — was said to nobody.
  it('says on a waiting task’s row what it waits on, once, and that it is starting the moment it is launched (row 59)', async () => {
    const { h, started, goals } = await firstTwoStarted(session('y'));
    const lastAction = (id: string): string | undefined => {
      const rows = h.store.tasks();
      return rows.ok ? rows.value.find((r) => r.id === id)?.lastAction : undefined;
    };
    // It said nothing at all — `queued`, a slot's word, on the board — for the whole of its predecessors' run.
    expect(lastAction('3')).toBe(afterRow(['1', '2']));
    expect(lastAction('1')).toBe(STARTING_ROW);
    reportDone(h, '1');
    await vi.waitFor(() => {
      expect(lastAction('3')).toBe(afterRow(['2']));
    }, WAIT);
    await thirdStarted({ h, started });
    expect(lastAction('3')).toBe(STARTING_ROW);
    // Each line once, however many steps the goal took past it: the open client hears every change and no repeat.
    const lines = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '3' ? [e.detail] : []));
    expect(lines).toEqual([afterRow(['1', '2']), afterRow(['2']), STARTING_ROW]);
    goals.stop();
  });

  it.each([null, '{"tasks":[]}'])('says on the event why an unusable initial plan (%s) runs as one task, and where its file is', async (plan) => {
    const h = bootHarness();
    const { goals } = goalRunnerOn(h, { plan, answer: null });
    goals.plan('add auth to the api');
    const planned = await firstPlanned(h);
    expect([planned.tasks.length, planned.note]).toEqual([1, `the planner did not answer (${plan === null ? 'the model refused' : 'the planner returned an empty initial plan'}) — this runs as one task`]);
    expect(planned.file).toMatch(/plans\/g1-add-auth[\w-]*\.md$/u);
    goals.stop();
  });

  // S226: g66's one task never ran. The body's words picked its mode; its first line asks for the work.
  it('takes the one-task fallback mode from the goal first line, never its body (S226)', async () => {
    const h = bootHarness();
    const { goals } = goalRunnerOn(h, { plan: null, answer: null });
    goals.plan("build the gate's six batches and commit them\nthe audit #824 is at https://example.com/audit/824");
    expect((await firstPlanned(h)).tasks.map((t) => t.mode)).toEqual(['implement']);
    goals.stop();
  });

  it('runs a refused implementation plan in implement mode despite review references', async () => {
    const h = bootHarness();
    const { goals, started } = goalRunnerOn(h, { plan: null, answer: 'y' });
    const words = 'Fix the fallback and review it after PR #27 lands.\nKeep the goal’s original requirements.';
    try {
      goals.plan(words);
      const planned = await firstPlanned(h);
      expect(planned.tasks.map((t) => [t.line, t.mode])).toEqual([[words.split('\n')[0], 'implement']]);
      expect(planned.tasks[0]?.carries).toEqual([words]);
      await vi.waitFor(() => { expect(started).toHaveLength(1); }, WAIT);
      expect(h.store.task(started[0]?.taskId ?? '')).toMatchObject({
        ok: true, value: { mode: 'implement', goalId: 'g1' },
      });
      expect(started[0]?.line).toContain('Fix the fallback and review it after PR #27 lands.');
      expect(started[0]?.line).toContain('Keep the goal’s original requirements.');
    } finally { goals.stop(); }
  });

  // The owner's plan, wave 4: no mode is read off a goal's words. Where the planner did not answer, its one task is
  // implement, carrying the goal whole; a planner that answers names each task's mode itself.
  it.each(['Write a review of PR #12', 'Review PR #12 and update the findings', 'Investigate why PR #12 failed', 'Write an investigation of PR #12'])('runs the fallback for %s as implement, never a mode read off its words', async (words) => {
    const h = bootHarness();
    const { goals } = goalRunnerOn(h, { plan: null, answer: null });
    try {
      goals.plan(words);
      expect((await firstPlanned(h)).tasks.map((task) => [task.mode, task.carries])).toEqual([['implement', [words]]]);
    } finally { goals.stop(); }
  });

  it('drops the goal when the card is refused: nothing is filed, nothing runs', async () => {
    const { h, started, goals } = session('n');
    goals.plan('add auth to the api and review it');
    await vi.waitFor(() => {
      expect(h.seen.some((e) => e.type === 'goal.dropped')).toBe(true);
    }, WAIT);
    expect(started).toHaveLength(0);
    const none = h.store.tasks();
    expect(none.ok && none.value).toHaveLength(0);
    goals.stop();
  });

  // Plan step 3 (2026-10-13): #166 stopped, and #167, #168, #171 and the goal were each said failed at once. Then they
  // were held paused behind it until someone typed /resume (owner, 2026-12-05: only money, publishing, deleting, secrets
  // and the project's own red check hold work): they start without it, told what is missing.
  it('starts what waited on a task that failed, told what is missing — and the goal waits on that task, unjudged', async () => {
    const { h, started, goals } = await firstFailed(session('y'));
    await vi.waitFor(() => { expect(started.map((t) => t.taskId)).toEqual(['1', '2', '3']); }, WAIT);
    const brief = started[2]?.line ?? '';
    expect(brief).toContain('Already done for this goal:\n- task #2');
    expect(brief).toContain('Planned before this task, but not on the goal branch: it did not finish, or never landed. Where your task needs its work, do that part too, or say plainly what is missing:\n- task #1: worker gave up');
    expect(brief).not.toContain('- task #1: worker gave up\n- task #2');
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '3' && e.kind === 'declared' ? [e.detail] : []))).toEqual(['starts without #1, which did not reach the goal branch — its brief says what is missing']);
    expect(h.seen.some((e) => (e.type === 'task.paused' || e.type === 'task.failed') && e.taskId === '3')).toBe(false);
    reportDone(h, '3');
    await vi.waitFor(() => {
      const waiting = h.seen.find((e) => e.type === 'goal.waiting');
      expect(waiting?.type === 'goal.waiting' && [waiting.goalId, waiting.taskId, waiting.words]).toEqual(['g1', '1', 'add auth to the api and review it']);
    }, WAIT);
    const g = h.store.goals();
    expect(g.ok && [g.value[0]?.state, g.value[0]?.summary]).toEqual(['awaiting', 'waiting on #1: worker gave up — /resume 1, or /resume 1 <what holds>']);
    expect(unjudged(h)).toBe(true);
    goals.stop();
  });

  it('keeps a stopped task’s dependent requirement unmet after judging the remaining work', async () => {
    const s = session('y');
    try {
      await firstTwoStarted(s);
      const row = taskIn(s.h.store, '1');
      if (row === undefined) throw new Error('missing task #1');
      expect(requestTaskStop({ store: s.h.store, bus: s.h.bus }, row, 'stopped from the board').ok).toBe(true);
      s.h.store.updateTask('1', { state: 'failed', summary: 'killed by you: stopped from the board' });
      s.h.bus.emit({ type: 'task.failed', taskId: '1', message: 'killed by you: stopped from the board' });
      reportDone(s.h, '2');
      // Nothing is left to wait on: it ends failed, saying which part has no proof — never done, never a wait.
      await vi.waitFor(() => { expect(goalOf(s.h)?.state).toBe('failed'); }, WAIT);
      expect(taskIn(s.h.store, '3')?.state).toBe('blocked');
      expect(s.h.seen.some((e) => e.type === 'goal.done' && e.state === 'done')).toBe(false);
      expect(goalOf(s.h)?.summary).toContain('has no current completion evidence');
    } finally { s.goals.stop(); }
  });

  // Removed by you before what waits on it starts, the task takes that one out of the crew with it (`crew.ts`): its part
  // stays unmet, never done.
  it('keeps a removed task’s dependent requirement unmet instead of declaring the goal done', async () => {
    const s = await firstTwoStarted(session('y'));
    try {
      failTask(s.h, '1');
      expect((await removeRow({ store: s.h.store, bus: s.h.bus }, '1')).ok).toBe(true);
      reportDone(s.h, '2');
      await vi.waitFor(() => { expect(goalOf(s.h)?.summary).toContain('has no current completion evidence'); }, WAIT);
      expect([goalOf(s.h)?.state, taskIn(s.h.store, '3')?.state, s.started.length]).toEqual(['failed', 'blocked', 2]);
      expect(s.h.seen.some((e) => e.type === 'goal.done' && e.state === 'done')).toBe(false);
    } finally { s.goals.stop(); }
  });

  // Dependable, part 15 (the owner, 2026-10-28: "its supposed to consume 11x less"): a task at its cap waited on a
  // `/resume` that reopened it with its whole history. It ends with its commits kept on its branch, and the planner files
  // what it left on its goal as fresh tasks, each from that branch with a short handoff: its checkpoint and its diff.
  it.each([CAPPED, 'handed on near its task cap'])('files the rest as fresh tasks from the committed branch and checkpoint after %s', async (summary) => {
    const repo = await tempRepo();
    const base = headSha(repo);
    gitIn(repo, ['checkout', '-q', '-b', 'feat/auth-middleware']);
    await commitFiles(repo, { 'src/auth.ts': 'export const parsed = true;\n' }, "Keep task #1's work, stopped by a cap");
    const asked: string[] = [];
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    // The refresh path builds on the token check: it waits on it.
    const LEFT = '{"tasks":[{"line":"add the token check"},{"line":"add the refresh path","depends_on":[0]}]}';
    const planner: Planner = async (line) => {
      asked.push(line);
      if (line.includes('stopped at its cap')) await held;
      return ok(parsePlan(line.includes('stopped at its cap') ? LEFT : PLAN) ?? { tasks: [] });
    };
    const s = await twoStartedOn(planner);
    const cp = emptyCheckpoint({ goal: 'add the auth middleware', done: ['the session parser'], remaining: ['the token check', 'the refresh path'] });
    capTask(s.h, '1', { summary, branch: 'feat/auth-middleware', base, worktree: repo, checkpoint: JSON.stringify(cp) });
    reportDone(s.h, '2');
    // Review of #2818: a second pass — a runner from before a restart, still out — asks too while the first waits on the
    // planner, and both answers come back. The rest is filed once, never twice as duplicate tasks on the goal.
    await vi.waitFor(() => { expect(asked).toHaveLength(2); }, WAIT);
    const again = goalRunnerOn({ ...bootHarness(), store: s.h.store }, { plan: PLAN, planner, answer: null });
    again.goals.resume();
    await vi.waitFor(() => { expect(asked).toHaveLength(3); }, WAIT);
    answer();
    await vi.waitFor(() => { expect([s.started.map((t) => t.taskId), again.started.map((t) => t.taskId)]).toEqual([['1', '2', '4'], ['4']]); }, WAIT);
    again.goals.stop();
    const rows = s.h.store.goalTasks('g1');
    expect((rows.ok ? rows.value : []).map((r) => r.id)).toEqual(['1', '2', '3', '4', '5']);
    // Fresh tasks on the goal, from the capped branch and with nothing else to start with: no session to resume.
    expect(s.started.slice(2).map((t) => t.opts)).toEqual([{ from: 'feat/auth-middleware' }]);
    const left = (rows.ok ? rows.value : []).filter((r) => r.id === '4' || r.id === '5');
    expect(left.map((r) => [r.goalId, r.brief.split('\n')[0]])).toEqual([['g1', 'add the token check'], ['g1', 'add the refresh path']]);
    // The handoff: the task it carries on, its diff off its branch, and its checkpoint's done and left — told the planner too.
    for (const said of [...left.map((r) => r.brief), asked[1] ?? '']) for (const part of ['Carries on task #1, stopped at its cap', `${base}..feat/auth-middleware`, 'src/auth.ts', '- the session parser', '- the refresh path']) expect(said).toContain(part);
    // Nothing waits on the capped task: what waited on it waits on the tasks carrying it on, and the goal ends done.
    expect(s.started.map((t) => t.taskId)).not.toContain('3');
    reportDone(s.h, '4');
    // The refresh path starts once the token check landed, from the goal's branch (none in this fixture) that holds it,
    // never from the capped branch without it (review of #2818).
    await vi.waitFor(() => { expect(s.started.map((t) => [t.taskId, t.opts])).toEqual([['1', undefined], ['2', undefined], ['4', { from: 'feat/auth-middleware' }], ['5', undefined]]); }, WAIT);
    reportDone(s.h, '5');
    await vi.waitFor(() => { expect(s.started.at(-1)?.taskId).toBe('3'); }, WAIT);
    reportDone(s.h, '3');
    await completed(s.h);
    expect(s.h.seen.find((e) => e.type === 'goal.done')).toMatchObject({ done: 4, failed: 0 });
    expect(s.h.seen.filter((e) => e.type === 'goal.waiting')).toEqual([]);
    s.goals.stop();
  });

  const briefsOf = (s: GoalSession): readonly (string | undefined)[] => { const rows = s.h.store.goalTasks('g1'); return rows.ok ? rows.value.map((r) => r.brief.split('\n')[0]) : []; };
  /** A planner whose every hand-on answers one task, `meanwhile` happening first, and the asks for one so far. */
  const restPlanner = (meanwhile: (ask: number) => void = () => undefined) => {
    const asked: string[] = [];
    const planner: Planner = (line) => {
      if (!line.includes('stopped at its cap')) return Promise.resolve(ok(parsePlan(PLAN) ?? { tasks: [] }));
      asked.push(line);
      meanwhile(asked.length);
      return Promise.resolve(ok(parsePlan(`{"tasks":[{"line":"rest ${String(asked.length)}"}]}`) ?? { tasks: [] }));
    };
    return { asked, planner };
  };
  const neverBlocked = (s: GoalSession): void => { expect(s.h.seen.filter((e) => e.type === 'task.paused' && e.taskId === '3')).toEqual([]); };

  // Two tasks capped close together: only the first was handed on, and the same step blocked the second one's dependents.
  it('hands on two tasks capped at once before it blocks what waits on them', async () => {
    const s = await twoStartedOn(restPlanner().planner);
    for (const id of ['1', '2']) capTask(s.h, id);
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '4', '5']); }, WAIT);
    expect(briefsOf(s).slice(3)).toEqual(['rest 1', 'rest 2']);
    for (const id of ['4', '5']) reportDone(s.h, id);
    await vi.waitFor(() => { expect(s.started.at(-1)?.taskId).toBe('3'); }, WAIT);
    neverBlocked(s);
    s.goals.stop();
  });

  // The goal itself changed while its capped task's rest was planned: that plan is of the goal as it was, so it is asked
  // for once more — then the goal waits, saying so, and asks nothing again by itself.
  it.each([1, 2])('plans a rest once more where the goal changed meanwhile, and waits where it changed again (%i changes)', async (changes) => {
    let change = (): void => undefined;
    const { asked, planner } = restPlanner((ask) => { if (ask <= changes) change(); });
    const s = await twoStartedOn(planner);
    change = () => { expect(s.h.store.updateGoal('g1', { owner: `add auth, change ${String(asked.length)}` }).ok).toBe(true); };
    capTask(s.h, '1');
    await vi.waitFor(() => { expect(asked).toHaveLength(2); }, WAIT);
    await s.goals.whenIdle?.();
    neverBlocked(s);
    expect([goalOf(s.h)?.state, goalOf(s.h)?.summary, briefsOf(s).slice(3), asked.length]).toEqual(changes === 1
      ? ['running', '', ['rest 2'], 2]
      : ['awaiting', 'remaining work: #1 stopped at its cap and the goal changed each time its rest was planned — /resume g1 to try again', [], 2]);
    s.goals.stop();
  });

  // g230, 2026-10-30: a dependent blocked behind a failed task stayed blocked after that task was resumed, capped and
  // handed on, and the task carrying it on had finished. Only a hold blocks one now: the day's ceiling here.
  it('starts what was blocked behind a capped task once the tasks carrying it on are done', async () => {
    const s = await firstHeld(goalRunnerOn(bootHarness(), { plan: PLAN, planner: restPlanner().planner, answer: 'y' }));
    const third = (): string | undefined => taskIn(s.h.store, '3')?.state;
    expect(third()).toBe('blocked');
    s.h.store.updateTask('1', { state: 'queued' });
    s.h.bus.emit({ type: 'task.resumed', taskId: '1' });
    capTask(s.h, '1');
    await vi.waitFor(() => { expect(s.started.at(-1)?.taskId).toBe('4'); }, WAIT);
    expect([third(), unjudged(s.h)]).toEqual(['blocked', true]);
    await carriedToEnd(s);
    s.goals.stop();
  });

  // Review of #2818: with the planner down, a capped task's own line was filed again whole, with a fresh budget, and
  // capped again it was handed on again — for ever, the burn the cap stops. Filed whole it was no smaller: capped, its
  // goal waits on it, and nothing is asked or filed for it again.
  it('never hands on again a task its capped one was filed again whole as, and the goal waits on it', async () => {
    const asked: string[] = [];
    const planner: Planner = (line) => { asked.push(line); return Promise.resolve(asked.length === 1 ? ok(parsePlan(PLAN) ?? { tasks: [] }) : err('the model refused')); };
    const s = await restStartedOn(planner);
    capTask(s.h, '4');
    // What waited on it starts without it, told so; once that is done the goal waits on the capped one.
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '4', '3']); }, WAIT);
    reportDone(s.h, '3');
    await awaiting(s.h);
    const rows = s.h.store.goalTasks('g1');
    expect([goalOf(s.h)?.summary.split(':')[0], asked.length, (rows.ok ? rows.value : []).map((r) => r.id)]).toEqual(['waiting on #4', 2, ['1', '2', '3', '4']]);
    s.goals.stop();
  });

  // The plan's second review (S5): a planner that reads a capped part's partial progress and answers that nothing is
  // left has declared the part done. The part is never dropped: its own line goes on whole, the goal is judged only
  // once that finishes, and the capped row stays named in the goal's report.
  it('never lets a planner plan a capped part away: its line goes on whole, and the goal is judged only after it', async () => {
    const s = await restStartedOn((line) => Promise.resolve(ok(line.includes('stopped at its cap') ? { tasks: [] } : parsePlan(PLAN) ?? { tasks: [] })));
    const whole = s.h.store.task('4');
    const brief = whole.ok ? whole.value?.brief ?? '' : '';
    expect([brief.split('\n')[0], brief.includes('Carries on task #1, stopped at its cap'), brief.includes(`the planner returned no tasks for it: ${CARRIES_WHOLE}`), unjudged(s.h)]).toEqual(['add the auth middleware', true, true, true]);
    // The review that waited on #1 waits on the task carrying it on, and the goal is still unjudged when it starts.
    await carriedToEnd(s);
    const done = s.h.seen.filter((e) => e.type === 'goal.done');
    expect(done.map((e) => [e.done, e.failed, e.summary.includes('#1 failed: killed:')])).toEqual([[3, 0, true]]);
    s.goals.stop();
  });

  // Goal judge, round 1 (#2988): a rest that could not be filed said `/resume g1 to try again`, and that /resume refused.
  it('files the rest of a capped task on /resume once filing it failed', async () => {
    const planner: Planner = (line) => Promise.resolve(ok(parsePlan(line.includes('stopped at its cap') ? '{"tasks":[{"line":"add the token check"}]}' : PLAN) ?? { tasks: [] }));
    const s = await twoStartedOn(planner);
    vi.spyOn(s.h.store, 'addTask').mockReturnValueOnce(err(new Error('disk full')));
    capTask(s.h, '1');
    reportDone(s.h, '2');
    await awaiting(s.h);
    expect(goalOf(s.h)?.summary).toBe('remaining work: #1 stopped at its cap and its rest could not be filed (disk full) — /resume g1 to try again');
    expect(s.goals.unpause('g1')).toEqual(ok('goal g1 carries on: retrying its remaining-work plan'));
    await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(['1', '2', '4']); }, WAIT);
    const filed = s.h.store.task('4');
    expect([goalOf(s.h)?.state, filed.ok && filed.value?.brief.split('\n')[0]]).toEqual(['running', 'add the token check']);
    s.goals.stop();
  });

  // 2026-10-29: #2958 and #2989, g171's and g215's merges into their goal branch, sat queued 4 h under goals awaiting
  // only their completion judge, with no reason said, until a person's /resume. A goal you paused still starts nothing
  // (`goal-owner-pause.test.ts`, and the gate refuses its task: `gate.test.ts`).
  it('starts what waited behind a task once it finishes, under a goal awaiting only its completion judge', async () => {
    const s = session('y');
    await firstTwoStarted(s);
    s.h.store.updateGoal('g1', { state: 'awaiting', summary: 'one case unmet — /recheck g1 to judge completion again' });
    // The review waits on both: each finishes under the goal awaiting its judge, and the review starts after them.
    for (const id of ['1', '2']) reportDone(s.h, id);
    await vi.waitFor(() => {
      expect([s.started.map((t) => t.taskId), goalOf(s.h)?.state]).toEqual([['1', '2', '3'], 'awaiting']);
    }, WAIT);
    s.goals.stop();
  });

  // Task row 32, lever 2c: #86 failed and #87–#90 stayed blocked for good, even once #86 was seen through. They start
  // without it now; seen through after all, it lands too, the goal ends done, and nothing starts twice.
  it('runs on and ends done when the task the others started without finishes after all', async () => {
    const { h, started, goals } = await thirdWithout(session('y'));
    expect(h.seen.find((e) => e.type === 'goal.waiting')).toMatchObject({ taskId: '1' });
    reportDone(h, '1');
    await completed(h);
    // Seen through after all, #1 lands too, and nothing starts twice.
    expect(started.map((t) => t.taskId).join(' ')).toBe('1 2 3');
    goals.stop();
  });

  // The owner, 2026-09-14: full-auto asks nobody. The plan is approved the way its first answer approves it — the crew
  // unattended — and the digest says so; the plan itself is still written down before anything runs.
  it('on the full-auto dial raises no plan card: it approves the plan unattended, says so, and runs it', async () => {
    const { h, goals } = await firstTwoStarted(runnerOn(bootHarness(), null, 'full-auto'));
    expect(h.seen.filter((e) => e.type === 'question.asked')).toEqual([]);
    expect(h.seen.find((e) => e.type === 'supervisor.decided')).toMatchObject({ taskId: 'g1', what: 'approved the plan — 3 tasks, run unattended', outcome: 'allowed', rule: '' });
    expect(h.seen.some((e) => e.type === 'goal.planned')).toBe(true);
    goals.stop();
  });

  it('puts a card that was still up back up after a restart, and runs the goal once it is answered', async () => {
    const first = runnerOn(bootHarness(), null);
    first.goals.plan('add auth to the api and review it');
    await vi.waitFor(() => {
      const rows = first.h.store.goals();
      expect(rows.ok && rows.value[0]?.state).toBe('awaiting');
    }, WAIT);
    first.goals.stop();
    expect(first.started).toHaveLength(0);
    // The daemon restarts: a new runner over the same store finds the goal waiting on a card nobody answered.
    const second = runnerOn(first.h, 'y');
    second.goals.resume();
    await vi.waitFor(() => {
      expect(second.started).toHaveLength(2);
    }, WAIT);
    const rows = second.h.store.goals();
    expect(rows.ok && rows.value[0]?.state).toBe('running');
    second.goals.stop();
  });

  // Row 41, found live: `goal.planned` said "returns a - b" and the task it filed said "returns a; b".
  it('files a planned task as the planner wrote it, its code whole', async () => {
    const line = 'add a subtract(a, b) function to src/math.ts that returns a - b';
    const { h, goals } = goalRunnerOn(bootHarness(), { plan: JSON.stringify({ tasks: [{ line, depends_on: [] }] }), answer: 'y' });
    goals.plan('add subtraction to the math module');
    const created = await seenEvent(h, 'task.created');
    expect(created.brief.split('\n')[0]).toBe(line);
    goals.stop();
  });
});

// S115, E47: since #320 a spawn the day's ceiling holds is a pause, not a failure — and a goal that waited only on a
// `failed` task ran on behind it with no exit, and nothing on its row to say why.
describe('a task the day’s ceiling held', () => {
  const BEFORE_S115 = 'held: $100.00 spent today, of a $50 daily ceiling — “spend up to $N a day” raises it, or /resume tomorrow';
  const WAITING = `waiting on #1: ${pausedOutcome(HELD)} — /resume 1`;

  /** `/resume 1`: the row runs again, and its worker starts — the goal running on behind it. */
  const resume = (h: TestHarness): void => {
    expect(h.store.updateTask('1', { state: 'queued' }).ok).toBe(true);
    expect(h.store.updateTask('1', { state: 'running', summary: '' }).ok).toBe(true);
    workerStarted(h.bus, '1');
    expect(goalOf(h)).toMatchObject({ state: 'running', summary: 'runs on: #1 started again' });
  };

  const stateOfTask = (h: TestHarness, id: string): string | undefined => board(h.store, id)?.state;

  it('waits on it, its row saying the day’s ceiling and the /resume that lifts it, and holds what waits behind it', async () => {
    const { h, goals } = await firstHeld(session('y'));
    expect(goalOf(h)).toMatchObject({ state: 'awaiting', summary: WAITING });
    expect(h.seen.find((e) => e.type === 'goal.waiting')).toMatchObject({ goalId: 'g1', taskId: '1', reason: WAITING });
    expect(stateOfTask(h, '3')).toBe('blocked');
    expect(unjudged(h)).toBe(true);
    goals.stop();
  });

  it('still waits on one held before S115, failed with `held:`', async () => {
    const s = await firstTwoStarted(session('y'));
    s.h.store.updateTask('1', { state: 'failed', summary: BEFORE_S115 });
    s.h.bus.emit({ type: 'task.failed', taskId: '1', message: BEFORE_S115 });
    reportDone(s.h, '2');
    await vi.waitFor(() => {
      expect(goalOf(s.h)).toMatchObject({ state: 'awaiting', summary: `waiting on #1: ${BEFORE_S115} — /resume 1` });
    }, WAIT);
    s.goals.stop();
  });

  it('runs on at its /resume, waits again if the day still holds it, and is done once it finishes', async () => {
    const { h, started, goals } = await firstHeld(session('y'));
    resume(h);
    hold(h);
    await vi.waitFor(() => {
      expect(goalOf(h)).toMatchObject({ state: 'awaiting', summary: WAITING });
    }, WAIT);
    resume(h);
    await firstDoneAfterAll({ h, started });
    goals.stop();
  });

  it('keeps the goal waiting on it across a restart: its row as it was, nothing refiled, and its /resume carries it on', async () => {
    const s = await firstHeld(session('y'));
    const again = restarted(s);
    expect(goalOf(s.h)).toMatchObject({ state: 'awaiting', summary: WAITING });
    const rows = s.h.store.tasks();
    expect(rows.ok && rows.value.length).toBe(3);
    resume(s.h);
    again.goals.stop();
  });

  /** The ways a task stops with its waiters behind it (S264): held by the day, failed, or paused by you. */
  const STALLS: readonly (readonly [string, (h: TestHarness) => void])[] = [
    ['is held', hold],
    ['failed', (h) => { failTask(h, '1'); }],
    ['is paused by you', (h) => {
      h.store.updateTask('1', { state: 'paused', summary: pausedOutcome('by you') });
      h.bus.emit({ type: 'task.paused', taskId: '1', why: 'by you', lift: '/resume 1' });
    }],
  ];

  // S264, 2026-10-22: g125's eval transfers waited on each other only for scripts/evals.sh, and #1323-#1325 sat paused
  // 5-6 hours each "behind #1322, which did not finish" once it was held.
  it.each(STALLS)('lets a task that waits on it only for a shared file start once when it %s, from the branch as it stands', async (_, stall) => {
    const shared = '{"tasks":[{"line":"move E33","depends_on":[]},{"line":"move E34","depends_on":[0],"shares_on":[0]}]}';
    const { h, started, goals } = goalRunnerOn(bootHarness(), { plan: shared, answer: 'y' });
    goals.plan('move the eval transfers');
    await vi.waitFor(() => { expect(started).toHaveLength(1); }, WAIT);
    const second = board(h.store, '2');
    // Filed with the file's wait said apart, and still waiting while #1 runs: the two would conflict.
    expect([second?.dependsOn, second?.sharesOn, second?.lastAction, started.length]).toEqual(['["1"]', '["1"]', afterRow(['1']), 1]);
    stall(h);
    await vi.waitFor(() => { expect(started.map((t) => t.taskId)).toEqual(['1', '2']); }, WAIT);
    // #1 finishing after all passes over the goal again: #2 is not started twice.
    reportDone(h, '1');
    reportDone(h, '2');
    await vi.waitFor(() => { expect(goalOf(h)?.state).toBe('done'); }, WAIT);
    expect(started.map((t) => t.taskId)).toEqual(['1', '2']);
    expect(h.seen.some((e) => e.type === 'task.paused' && e.taskId === '2')).toBe(false);
    goals.stop();
  });

  // #1433 review: a task waiting on one task for a shared file and on another for its result. Letting go of the file's
  // wait never lets go of the result's: it is blocked when the day's ceiling holds that one, and starts once it finishes.
  it('still holds a task on the result it waits for when only its other wait is a shared file’s', async () => {
    const mixed = '{"tasks":[{"line":"move E33","depends_on":[]},{"line":"write the E33 notes","depends_on":[]},{"line":"move E34 as the notes say","depends_on":[0,1],"shares_on":[0]}]}';
    const { h, started, goals } = goalRunnerOn(bootHarness(), { plan: mixed, answer: 'y' });
    goals.plan('move the eval transfers');
    await vi.waitFor(() => { expect(started).toHaveLength(2); }, WAIT);
    hold(h);
    await vi.waitFor(() => { expect(board(h.store, '3')?.lastAction).toBe(afterRow(['2'])); }, WAIT);
    hold(h, '2');
    await vi.waitFor(() => { expect(h.seen.find((e) => e.type === 'task.paused' && e.taskId === '3')).toMatchObject({ why: 'behind #2, which did not finish' }); }, WAIT);
    expect([stateOfTask(h, '3'), started.length]).toEqual(['blocked', 2]);
    // The notes are written after all: #3 starts, though #1 is held still.
    reportDone(h, '2');
    await vi.waitFor(() => { expect(started.map((t) => t.taskId)).toEqual(['1', '2', '3']); }, WAIT);
    reportDone(h, '3');
    await awaiting(h);
    expect(started.map((t) => t.taskId)).toEqual(['1', '2', '3']);
    goals.stop();
  });
});

// P12 — the money floor. A goal past the ceiling used to stop and **ask**; with `never ask me` kept there is
// nobody to ask, so it parks with a default and a deadline and the digest names the rule that lifts it. The
// trap this proves it does not fall into: the overspend must not become a card, and must not quietly carry on.
describe('the ceiling under “never ask me”', () => {
  /** A goal whose first task has already spent `usd`, with `rules` kept before anything runs. */
  const overspending = async (usd: number, ...rules: readonly string[]): Promise<GoalSession> => overspendingAt('auto-edits', usd, ...rules);
  const overspendingAt = async (profile: Profile, usd: number, ...rules: readonly string[]): Promise<GoalSession> => {
    const s = session('y', profile);
    for (const text of rules) s.h.store.insertMemory({ kind: 'rule', text, source: 'test' });
    await firstTwoStarted(s);
    s.h.store.updateTask('1', { costUsd: usd });
    reportDone(s.h, '1');
    return s;
  };

  /** Until the goal's ceiling has parked it. */
  const parkedAtCeiling = (s: GoalSession): Promise<void> =>
    vi.waitFor(() => {
      expect(s.h.seen.some((e) => e.type === 'supervisor.decided' && e.outcome === 'parked')).toBe(true);
    }, WAIT);

  it('parks, raises no card, and says which rule would have let it spend on', async () => {
    const s = await overspending(40, 'never ask me');
    await parkedAtCeiling(s);
    const parked = s.h.seen.find((e) => e.type === 'supervisor.decided');
    expect(parked).toMatchObject({ what: 'would have paid $40.00, budget is $20.00', lift: 'spend up to $40 per planned work' });
    const rows = s.h.store.goals();
    expect(rows.ok && rows.value[0]?.state).toBe('awaiting');
    const interruption = s.h.seen.find((e) => e.type === 'goal.dropped');
    expect(interruption).toMatchObject({ state: 'awaiting' });
    if (interruption !== undefined) expect(formOf(interruption)).toMatchObject({ subject: 'waits', ink: 'accent' });
    // The plan card is the only question this goal ever asked; the ceiling asked nothing.
    expect(s.h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
    s.goals.stop();
  });

  // Accept 3: the lifting rule exists, so the spend goes through — and is listed rather than done in silence.
  it('spends on when a standing rule raised the ceiling, and lists that it did', async () => {
    const s = await overspending(40, 'never ask me', 'you may spend up to $100 a goal');
    await vi.waitFor(() => {
      expect(s.h.seen.some((e) => e.type === 'supervisor.decided')).toBe(true);
    }, WAIT);
    expect(s.h.seen.find((e) => e.type === 'supervisor.decided')).toMatchObject({ outcome: 'allowed', what: 'paid $40.00 against a $100.00 budget' });
    const rows = s.h.store.goals();
    expect(rows.ok && rows.value[0]?.state).toBe('running');
    s.goals.stop();
  });

  // The owner, 2026-09-14: full-auto asks nobody, in shadow as much as live. The goal runner is handed the dial as
  // asked for, which is what shadow is; the ceiling is read off it rather than off the rule alone.
  it('with the dial at full-auto and no rule kept, parks the same way and raises no ceiling card', async () => {
    const s = await overspendingAt('full-auto', 40);
    await parkedAtCeiling(s);
    expect(s.h.seen.find((e) => e.type === 'supervisor.decided' && e.outcome === 'parked')).toMatchObject({ what: 'would have paid $40.00, budget is $20.00', lift: 'spend up to $40 per planned work', rule: '' });
    expect(s.h.seen.some((e) => e.type === 'question.asked' && e.text.includes('has spent'))).toBe(false);
    expect(goalOf(s.h)?.state).toBe('awaiting');
    s.goals.stop();
  });

  it('without the rule the ceiling is still a card, exactly as it was', async () => {
    const s = await overspending(40);
    await vi.waitFor(() => {
      expect(s.h.seen.some((e) => e.type === 'question.asked' && e.text.includes('has spent'))).toBe(true);
    }, WAIT);
    expect(s.h.seen.some((e) => e.type === 'supervisor.decided')).toBe(false);
    s.goals.stop();
  });
  // R20 pass 7: why a goal waits has one answer, and a restart reads it off the row rather than guessing it.
  it('comes back from a restart still parked at its ceiling, not paused by the parks it collected while it waited', async () => {
    const s = await overspending(40, 'never ask me');
    s.h.bus.subscribe((e) => void s.h.store.appendEvent(e));
    await awaiting(s.h);
    // Two tasks the leash parks after the ceiling already stopped the goal: a count, not the reason it waits.
    walls.parked(s.h.bus, '2');
    walls.parked(s.h.bus, '3');
    const again = restarted(s);
    expect(goalOf(s.h)?.summary).toContain('ceiling');
    expect(goalOf(s.h)?.summary).not.toContain(goalPaused(LEASH.parksBeforePause));
    // …so a `/resume` of either of its tasks is the developer saying carry on, as a ceiling park always was.
    workerStarted(s.h.bus, '2');
    expect(goalOf(s.h)?.state).toBe('running');
    again.goals.stop();
  });
});

const goalOf = (h: TestHarness): { readonly state: string; readonly summary: string } | undefined => {
  const goals = h.store.goals();
  return goals.ok ? goals.value[0] : undefined;
};

// The owner, 2026-09-16, row 11: a card up when the dial moved to full-auto stayed up — "it should adapt". The ceiling's
// card is the dial's where full-auto would have carried on, and the owner's where full-auto would have parked.
describe('the ceiling card when the dial reaches full-auto', () => {
  /** A harness whose plan card is answered yes, and whose ceiling card, if one comes up, nobody answers. */
  const plansAnswered = (): TestHarness => {
    const h = bootHarness();
    h.bus.subscribe((e) => {
      if (e.type === 'question.asked' && !e.text.includes('has spent')) h.asker.answer(e.questionId, 'y');
    });
    return h;
  };
  /** A ceiling card up with nobody answering it, on a goal whose first task overran as `overran` makes it. */
  const ceilingUp = async (overran: (h: TestHarness) => void): Promise<{ readonly h: TestHarness; readonly s: GoalSession }> => {
    const h = plansAnswered();
    const s = await firstTwoStarted(runnerOn(h, null));
    overran(h);
    reportDone(h, '1');
    await vi.waitFor(() => {
      expect(h.asker.pending().map((q) => q.text)).toEqual([expect.stringContaining('has spent')]);
    }, WAIT);
    return { h, s };
  };

  it('at the money floor stays the owner’s: full-auto would have parked there, and they are at the dial', async () => {
    const { h, s } = await ceilingUp((at) => at.store.updateTask('1', { costUsd: 40 }));
    expect(h.asker.unask()).toBe(0);
    expect(h.asker.pending()).toHaveLength(1);
    s.goals.stop();
  });

  // A goal's tokens are its request's now (`request-room.ts`, 2026-11-16): past the retired 4M token line its ceiling
  // raises no card and decides nothing, and its next task starts; its request holds its legs at the gate instead.
  it('asks nothing of a goal past the retired token line, and starts its next task', async () => {
    const h = plansAnswered();
    const s = await firstTwoStarted(runnerOn(h, null));
    h.store.addUsage({ taskId: '1', workerId: 'w-1', path: 'worker', role: '', input: 4_500_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    reportDone(h, '1');
    await thirdStarted(s);
    expect([h.asker.pending(), h.seen.filter((e) => e.type === 'supervisor.decided'), goalOf(h)?.state]).toEqual([[], [], 'running']);
    s.goals.stop();
  });
});

// R20 pass 7 review: a pause and a ceiling can both hold one goal, because the ceiling's card is a question that
// stays up while the goal still runs. Whichever comes second, the two parked tasks still decide when it carries on.
describe('a goal paused by its parks and parked at its ceiling at once', () => {
  const FIVE = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"add the logout route","depends_on":[]},{"line":"add the session store","depends_on":[]},{"line":"document the middleware","depends_on":[0]}]}';
  const RUNNING = 4;
  const SETTLE_MS = 200;

  /** Four tasks running, the first finished past the ceiling, and the ceiling's card up with nobody answering it. */
  const cardUp = async (): Promise<{ readonly h: TestHarness; readonly s: GoalSession; readonly answer: (a: string) => void }> => {
    const h = bootHarness();
    const ceiling: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      if (e.text.includes('has spent')) ceiling.push(e.questionId);
      else h.asker.answer(e.questionId, 'y');
    });
    const s = goalRunnerOn(h, { plan: FIVE, answer: null });
    s.goals.plan('add auth, a login, a logout, a session store, and document the middleware');
    await vi.waitFor(() => {
      expect(s.started).toHaveLength(RUNNING);
    }, WAIT);
    h.store.updateTask('1', { costUsd: 40 });
    reportDone(h, '1');
    await vi.waitFor(() => {
      expect(ceiling).toHaveLength(1);
    }, WAIT);
    return { h, s, answer: (a) => h.asker.answer(ceiling[0] ?? '', a) };
  };

  /** Two of its tasks parked while the card was up, and then the card answered `said`. */
  const pausedThenAnswered = async (said: string): Promise<{ readonly h: TestHarness; readonly s: GoalSession }> => {
    const { h, s, answer } = await cardUp();
    walls.parked(h.bus, '2');
    walls.parked(h.bus, '3');
    answer(said);
    await sleep(SETTLE_MS);
    return { h, s };
  };

  /** Still waiting, and nothing more started. */
  const held = (h: TestHarness, s: GoalSession): void => {
    expect(s.started).toHaveLength(RUNNING);
    expect(goalOf(h)?.state).toBe('awaiting');
    s.goals.stop();
  };

  it('keeps the pause’s reason when the card is refused after it, and a task that was not parked starting does not carry it on', async () => {
    const { h, s } = await pausedThenAnswered('n');
    expect(goalOf(h)?.summary).toContain(goalPaused(LEASH.parksBeforePause));
    workerStarted(h.bus, '4');
    held(h, s);
  });

  it('launches nothing when the card is allowed after the goal paused', async () => {
    const { h, s } = await pausedThenAnswered('y');
    held(h, s);
  });

  it('is paused by its parks once a resume lifts the ceiling with two of its tasks still parked', async () => {
    const { h, s, answer } = await cardUp();
    answer('n');
    await vi.waitFor(() => {
      expect(goalOf(h)?.summary).toContain('parked:');
    }, WAIT);
    walls.parked(h.bus, '2');
    walls.parked(h.bus, '3');
    workerStarted(h.bus, '4');
    expect(goalOf(h)?.summary).toContain(goalPaused(LEASH.parksBeforePause));
    await sleep(SETTLE_MS);
    held(h, s);
  });
});
