// The leash and the two parks it produces (part E item 4): three judge blocks in a row, or eight pushed-back
// decisions, and a goal that stops at its second parked task.
import { describe, expect, it, vi } from 'vitest';
import { KILL, LEASH } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { refusedBy } from './verify.js';
import { bootHarness, goalRunnerOn, goalStateIn, recordedHarness, goalSummaryIn, leashRecording, recording, reportDone, walls, workerStarted, type GoalSession, type TestHarness } from './fixture.js';
import { digestBody } from './digest.js';
import { byTheLeash, goalPaused, pausedAtRestart } from './park.js';
import { createLeash, parkThrough } from './leash.js';
import { ok } from '../core/result.js';
import { board } from './task-fixture.js';
import { sleep } from '../core/time.js';

type Walk = (bus: EventBus, id: string, i: number) => void;

/** A task walked into `n` walls of one kind, and what the leash did about it. Every case below is that one
 *  sentence with a different `n`, which is the whole of what "a count" means. */
const walked = (wall: Walk, n: number, taskId = '3'): ReturnType<typeof leashRecording> => {
  const l = leashRecording();
  const cards: string[] = [];
  l.bus.subscribe((e) => {
    if (e.type === 'question.asked') cards.push(e.questionId);
  });
  for (let i = 0; i < n; i += 1) wall(l.bus, taskId, i);
  expect(cards).toEqual([]);
  return l;
};

/** A pushed-back decision with a way through after each, which clears a run of blocks and not this: the count is
 *  over one run of the task, not in a row. */
const backThenOn: Walk = (bus, id) => {
  walls.refused(bus, id);
  walls.through(bus, id);
};

describe('the leash', () => {
  it(`parks a task at ${String(LEASH.blocksInARow)} judge blocks in a row, and never asks`, () => {
    expect(walked(walls.blocked, LEASH.blocksInARow - 1).parks).toHaveLength(0);
    const l = walked(walls.blocked, LEASH.blocksInARow);
    expect(l.parks).toHaveLength(1);
    expect(l.parks[0]?.taskId).toBe('3');
    expect(l.parks[0]?.why).toContain('judge blocks in a row');
    l.stop();
  });

  it(`parks a task at ${String(LEASH.pushedBack)} pushed-back decisions, however far apart they were`, () => {
    const alternating: Walk = (bus, id, i) => {
      (i % 2 === 0 ? walls.refused : walls.sentBack)(bus, id);
    };
    for (const walk of [backThenOn, alternating]) {
      const before = walked(walk, LEASH.pushedBack - 1);
      expect(before.parks).toHaveLength(0);
      before.stop();
      const l = walked(walk, LEASH.pushedBack);
      expect(l.parks).toHaveLength(1);
      expect(l.parks[0]?.why).toContain('pushed back');
      l.stop();
    }
  });

  it('counts blocks in a row and nothing else: one decision through clears the run', () => {
    const l = walked((bus, id) => {
      for (let i = 0; i < LEASH.blocksInARow - 1; i += 1) walls.blocked(bus, id);
      walls.through(bus, id);
    }, LEASH.blocksInARow);
    expect(l.parks).toHaveLength(0);
    l.stop();
  });

  it('parks one task once: the walls it hits on its way out are not a second park', () => {
    // A worker asked to stop finishes its leg first, and the park's own decision comes back round the bus.
    const l = walked(walls.blocked, LEASH.blocksInARow * LEASH.blocksInARow);
    expect(l.parks).toHaveLength(1);
    l.stop();
  });

  it('holds nothing against a task whose park did not happen: the next run of walls parks it (R20 pass 7, filed)', () => {
    const { bus } = recording();
    const tried: string[] = [];
    // The first park is refused — a tester still writing refuses a pause — and the second is taken.
    const leash = createLeash({ bus, park: (l) => tried.push(l.taskId) > 1 });
    for (let i = 0; i < LEASH.blocksInARow * 2; i += 1) walls.blocked(bus, '3');
    expect(tried).toEqual(['3', '3']);
    leash.stop();
  });

  it('leaves a goal alone: a goal parking is not a task hitting a wall', () => {
    const l = walked(walls.blocked, LEASH.blocksInARow + 1, 'g1');
    expect(l.parks).toHaveLength(0);
    l.stop();
  });

  it('gives a resumed task a clean slate rather than the wall it hit an hour ago', () => {
    const l = walked((bus, id) => {
      walls.blocked(bus, id);
      bus.emit({ type: 'task.started', taskId: id, workerId: 'w1', adapter: 'x', cwd: '/', rulesHash: '', cardHash: '', reason: '', light: false });
    }, LEASH.blocksInARow + LEASH.blocksInARow);
    expect(l.parks).toHaveLength(0);
    l.stop();
  });
});

/** A run the verifier will not take, as `tasks.ts` runs it: a worker starts, every report is refused until the
 *  runner's own retries are spent, and the last refusal fails the task. */
const refusedRun: Walk = (bus, id) => {
  workerStarted(bus, id);
  for (let i = 0; i <= KILL.verifyRetries; i += 1) walls.refused(bus, id);
  bus.emit({ type: 'task.failed', taskId: id, message: refusedBy(['test']) });
};

/** A worker started on the task, and you told it otherwise `n` times while it ran. */
const toldInOneRun = (n: number): ReturnType<typeof leashRecording> => {
  const l = leashRecording();
  workerStarted(l.bus, '3');
  for (let i = 0; i < n; i += 1) l.bus.emit({ type: 'task.told', taskId: '3', text: 'not that file' });
  return l;
};

// R20 pass 6, filed: "eight pushed-back decisions" could not be reached from the verifier or a review. Ruled by
// design — the count is one run's — and pinned here, so neither the reach nor the reset drifts unsaid.
describe('what the leash counts as pushed back, and over how long', () => {
  it('counts one run: the verifier alone never reaches eight, because its own retries end each run first', () => {
    const l = walked(refusedRun, LEASH.pushedBack);
    expect(l.parks).toHaveLength(0);
    l.stop();
  });

  it('holds nothing of a finished run against it: the review its end starts sends back a task already done', () => {
    const l = toldInOneRun(LEASH.pushedBack - 1);
    l.bus.emit({ type: 'task.done', taskId: '3', summary: 'delivered', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    walls.sentBack(l.bus, '3');
    expect(l.parks).toHaveLength(0);
    l.stop();
  });

  it('parks at eight inside one run, which takes pushes you typed on top of what the verifier can refuse', () => {
    const l = toldInOneRun(LEASH.pushedBack - KILL.verifyRetries - 1);
    for (let i = 0; i <= KILL.verifyRetries; i += 1) walls.refused(l.bus, '3');
    expect(l.parks.map((p) => p.why)).toEqual([expect.stringContaining('pushed back')]);
    l.stop();
  });

  it("never counts a /resume's words as pushed back: #279's \"I authorise it\" is a go-ahead, not a correction", () => {
    const l = toldInOneRun(LEASH.pushedBack - 1);
    l.bus.emit({ type: 'task.told', taskId: '3', text: 'Take your option (a), I authorise it', atResume: true });
    expect(l.parks).toHaveLength(0);
    l.stop();
  });
});

const WHY = '3 judge blocks in a row: it is fighting a rule, not writing code';

/** A task a worker is on, its row saying `said`, with the leash's pause taken on it and not landed yet, and its row as
 *  it reads now. */
const pausing = (said = ''): { readonly h: TestHarness; readonly id: string; readonly row: () => { readonly id: string; readonly summary: string } } => {
  const h = bootHarness();
  const filed = h.store.addTask('make the proof', 'implement');
  if (!filed.ok) throw filed.error;
  const id = filed.value;
  h.store.updateTask(id, { summary: said });
  workerStarted(h.bus, id);
  expect(parkThrough({ tasks: { pause: () => ok('pauses at its next checkpoint') }, bus: h.bus, store: h.store }, { repo: '', taskId: id, why: WHY })).toBe(true);
  return { h, id, row: () => ({ id, summary: board(h.store, id)?.summary ?? '' }) };
};

// R20 review of 678e273, nit: the note is the row saying a pause is on its way, and a pause is lifted before it lands
// when an attempt that never got going ends — the runner says nothing of it — and the next adapter starts the task.
describe('a pause the leash took, before it lands', () => {
  it('goes from the row when a worker starts on the task first, so a restart in that run lands no pause', () => {
    const { h, id, row } = pausing();
    expect(pausedAtRestart(row())).not.toBeNull();
    workerStarted(h.bus, id);
    expect(pausedAtRestart(row())).toBeNull();
  });

  // R20 re-review of 5a57071, nit: the lift wrote '' over the note, and the note had been written over what the row said
  // before — a review task's "review of #7 · $0.12" — so the rest of that run read "nothing reported yet".
  it('gives the row back what it said before the note when a start lifts the pause, a review its price', () => {
    const { h, id, row } = pausing('review of #7 · $0.12 · 3 min');
    workerStarted(h.bus, id);
    expect(row().summary).toBe('review of #7 · $0.12 · 3 min');
  });

  it('leaves a pause that landed in the runner’s words: the resume after it is not the leash’s to clear', () => {
    const { h, id, row } = pausing();
    const landed = `paused ${byTheLeash(WHY)}`;
    h.store.updateTask(id, { state: 'paused', summary: landed });
    h.bus.emit({ type: 'task.failed', taskId: id, message: landed });
    workerStarted(h.bus, id);
    expect(row().summary).toBe(landed);
  });
});

/** Three tasks at once and a fourth after the third: enough to park two, finish one, and see what starts next. */
const PLAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]},{"line":"add the logout route","depends_on":[]},{"line":"document the routes","depends_on":[2]}]}';
const TWO_TASKS = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]}]}';
const RUNNING_AT_ONCE = 3;
const WAIT = { timeout: 15_000 } as const;
/** Long enough for the goal's step to have run, if it were going to start anything. */
const SETTLE_MS = 100;

type Running = {
  readonly h: TestHarness;
  readonly ids: readonly string[];
  readonly started: () => number;
  /** The first two tasks walked into one wall each, and the goal's state after each one. */
  readonly wallTwo: (wall?: Walk) => readonly string[];
};

/** A goal whose three independent tasks are running, with its plan card answered. */
const goalRunning = async (plan = PLAN, running = RUNNING_AT_ONCE): Promise<Running> => {
  const h = bootHarness();
  const s = goalRunnerOn(h, { plan, answer: 'y' });
  expect(s.goals.plan(plan === TWO_TASKS ? 'add auth and a login route' : 'add auth, a login and a logout route, and document them').ok).toBe(true);
  await vi.waitFor(() => {
    expect(s.started).toHaveLength(running);
  }, WAIT);
  const ids = s.started.map((t) => t.taskId);
  const approvedAt = h.seen.length;
  const wallTwo = (wall: Walk = walls.parked): readonly string[] =>
    ids.slice(0, LEASH.parksBeforePause).map((id, i) => {
      wall(h.bus, id, i);
      expect(h.seen.slice(approvedAt).filter((e) => e.type === 'question.asked')).toEqual([]);
      return goalStateIn(h);
    });
  return { h, ids, started: () => s.started.length, wallTwo };
};

/** How many times the goal was said to pause: each pause is a `goal.dropped` the room and the digest print. */
const pausesSaid = (h: TestHarness): number => h.seen.filter((e) => e.type === 'goal.dropped').length;

/** `taskId` reports done under a paused goal: nothing that depends on it starts, and the goal still waits. */
const finishesAndWaits = async (r: Running, taskId: string): Promise<void> => {
  reportDone(r.h, taskId);
  await sleep(SETTLE_MS);
  expect(r.started()).toBe(RUNNING_AT_ONCE);
  expect(goalStateIn(r.h)).toBe('awaiting');
};

describe('a goal at its second parked task', () => {
  it('does not count a refused call as a parked task: the worker carries on, and so does the goal (R20 pass 6, B5)', async () => {
    expect((await goalRunning()).wallTwo(walls.blocked)).toEqual(['running', 'running']);
  });

  it('carries on at the first leash park and pauses at the second, saying so first in the digest', async () => {
    for (const [plan, running] of [[PLAN, RUNNING_AT_ONCE], [TWO_TASKS, 2]] as const) {
      const { h, wallTwo } = await goalRunning(plan, running);
      expect(wallTwo(walls.blocked)).toEqual(['running', 'running']);
      // One task walled off is the fleet working around it.
      expect(wallTwo()).toEqual(['running', 'awaiting']);
      const body = digestBody(h.seen.filter((e) => e.type === 'supervisor.decided'));
      expect(body[0]).toContain(goalPaused(LEASH.parksBeforePause));
    }
  });

  it('writes no deadline on either park: both wait for a /resume, and nothing reads a clock (R20 pass 6, filed)', async () => {
    const { h, wallTwo } = await goalRunning();
    wallTwo();
    const parks = h.seen.flatMap((e) => (e.type === 'supervisor.decided' && e.outcome === 'parked' ? [e.until] : []));
    expect(parks).toEqual([0, 0, 0]);
  });

  it('starts nothing more while paused, and starts it once you resume one of the parked tasks (B5)', async () => {
    const running = await goalRunning();
    const { h, ids, started, wallTwo } = running;
    const [first = '', , third = ''] = ids;
    wallTwo();
    // The third finishes: what depends on it would start now, and must not while the goal is waiting for you.
    await finishesAndWaits(running, third);
    workerStarted(h.bus, first);
    expect(goalStateIn(h)).toBe('running');
    reportDone(h, first);
    await vi.waitFor(() => {
      expect(started()).toBe(RUNNING_AT_ONCE + 1);
    }, WAIT);
  });

  it('carries on by itself when a parked task finishes anyway, rather than waiting for a resume there is nothing to give (B5)', async () => {
    const { h, ids, wallTwo } = await goalRunning();
    expect(wallTwo().at(-1)).toBe('awaiting');
    reportDone(h, ids[0] ?? '');
    expect([goalStateIn(h), goalSummaryIn(h)]).toEqual(['running', `carried on: parked task #${ids[0] ?? ''} finished; 1 of its tasks is still parked`]);
  });

  it('says a parked task you stopped was stopped, never that it finished (R20 pass 7, filed)', async () => {
    const { h, ids, wallTwo } = await goalRunning();
    wallTwo();
    h.bus.emit({ type: 'task.failed', taskId: ids[1] ?? '', message: 'killed by you: stopped from the board' });
    expect(goalSummaryIn(h)).toBe(`carried on: you stopped parked task #${ids[1] ?? ''}; 1 of its tasks is still parked`);
  });

  it('stays paused when a task of it that was not parked starts: a slot the pause freed is not a resume (R20 pass 7, B4)', async () => {
    const running = await goalRunning();
    const { h, ids, wallTwo } = running;
    const [, , third = ''] = ids;
    expect(wallTwo().at(-1)).toBe('awaiting');
    // The third was waiting for a slot; the two pauses give it one. Nobody resumed anything.
    workerStarted(h.bus, third);
    expect(goalStateIn(h)).toBe('awaiting');
    // …and the goal is not carried on and paused again behind your back: one pause, said once (R20 pass 8, filed).
    expect(pausesSaid(h)).toBe(1);
    // …and when it finishes, what depends on it still waits: both parked tasks are still parked.
    await finishesAndWaits(running, third);
  });

  it('stays paused while two stay parked: with three parked, one resumed is not enough, and a second is (B4)', async () => {
    const { h, ids, wallTwo } = await goalRunning();
    const [first = '', second = '', third = ''] = ids;
    wallTwo();
    walls.parked(h.bus, third);
    workerStarted(h.bus, first);
    expect(goalStateIn(h)).toBe('awaiting');
    expect(pausesSaid(h)).toBe(1);
    workerStarted(h.bus, second);
    expect(goalStateIn(h)).toBe('running');
  });

  it('counts one task’s parks once: the same task parked twice is still one park', async () => {
    const { h, ids } = await goalRunning();
    walls.parked(h.bus, ids[0] ?? '');
    walls.parked(h.bus, ids[0] ?? '');
    expect(goalStateIn(h)).toBe('running');
  });
});

describe('a paused goal across a restart (R20 pass 7)', () => {
  /** The daemon coming back: a new goal runner over the same store, picking its goals up. */
  const restart = (h: TestHarness): GoalSession => {
    const s = goalRunnerOn(h, { plan: PLAN, answer: 'y' });
    s.goals.resume();
    return s;
  };

  /** A goal whose three independent tasks are running, on a harness whose bus is written to its store — the
   *  daemon's ledger, which is all a restart has to read the parks back from. */
  const logged = async (): Promise<{ readonly h: TestHarness; readonly first: GoalSession; readonly ids: readonly string[] }> => {
    const h = recordedHarness();
    const first = goalRunnerOn(h, { plan: PLAN, answer: 'y' });
    first.goals.plan('add auth, a login and a logout route, and document them');
    await vi.waitFor(() => {
      expect(first.started).toHaveLength(RUNNING_AT_ONCE);
    }, WAIT);
    return { h, first, ids: first.started.map((t) => t.taskId) };
  };

  /** The goal paused by its parks, the daemon gone, and the daemon back. */
  const pausedThenRestarted = (h: TestHarness, first: GoalSession): GoalSession => {
    expect(goalStateIn(h)).toBe('awaiting');
    first.goals.stop();
    return restart(h);
  };

  it('comes back paused by its parks, not parked at its ceiling, and only a parked task carries it on — twice over', async () => {
    const { h, first, ids } = await logged();
    const [one = '', two = '', three = ''] = ids;
    walls.parked(h.bus, one);
    walls.parked(h.bus, two);
    const second = pausedThenRestarted(h, first);
    expect(goalStateIn(h)).toBe('awaiting');
    expect(goalSummaryIn(h)).toContain(goalPaused(LEASH.parksBeforePause));
    expect(goalSummaryIn(h)).not.toContain('ceiling');
    // B4's rule survives it: the task that was not parked starting is not a resume.
    workerStarted(h.bus, three);
    expect(goalStateIn(h)).toBe('awaiting');
    second.goals.stop();

    // A second restart reads the same answer, because the first one did not overwrite it.
    const third = restart(h);
    expect(goalSummaryIn(h)).toContain(goalPaused(LEASH.parksBeforePause));
    workerStarted(h.bus, one);
    expect(goalStateIn(h)).toBe('running');
    third.goals.stop();
  });

  it('comes back paused by parks that landed further back than the replay window: the rows say so (R20 pass 7, filed)', async () => {
    const { h, first, ids } = await logged();
    for (const id of ids.slice(0, LEASH.parksBeforePause)) {
      walls.parked(h.bus, id);
      // The pause lands on the row the way the runner writes it, and the task's log runs on past the window.
      h.store.updateTask(id, { state: 'paused', summary: `paused ${byTheLeash('3 judge blocks in a row')}; /resume to continue` });
      for (let i = 0; i < LEASH.replayEvents; i += 1) h.bus.emit({ type: 'worker.text', taskId: id, workerId: 'w1', text: 'still here' });
    }
    const second = pausedThenRestarted(h, first);
    expect([goalStateIn(h), goalSummaryIn(h)]).toEqual(['awaiting', expect.stringContaining(goalPaused(LEASH.parksBeforePause))]);
    second.goals.stop();
  });

  it('counts a park from before a restart when the goal was still running, so the second after it pauses the goal', async () => {
    const { h, first, ids } = await logged();
    const [one = '', two = ''] = ids;
    walls.parked(h.bus, one);
    expect(goalStateIn(h)).toBe('running');
    first.goals.stop();
    const second = restart(h);
    walls.parked(h.bus, two);
    expect(goalStateIn(h)).toBe('awaiting');
    second.goals.stop();
  });
});
