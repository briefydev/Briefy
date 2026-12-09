// The power assertion's lifecycle (part E item 4): one hold while any work runs, released once at the last.
import { describe, expect, it } from 'vitest';
import type { EventBus } from '../core/events.js';
import { recording, freshStore, workerStarted } from './fixture.js';
import { awakeCommand, keepAwake, type Hold } from './awake.js';
import type { After } from './idle.js';
import { waitFor, type Wait } from '../core/wait.js';

const PID = 4242;

/** The seam: a hold that records rather than asking an operating system to stay up. */
const fake = (): { readonly hold: Hold; readonly taken: () => number; readonly released: () => number } => {
  let taken = 0;
  let released = 0;
  return {
    hold: () => {
      taken += 1;
      return () => {
        released += 1;
      };
    },
    taken: () => taken,
    released: () => released,
  };
};

const approved = (bus: EventBus, goalId: string, taskId = '1'): void => {
  bus.emit({ type: 'goal.approved', goalId, taskIds: [taskId] });
};

const done = (bus: EventBus, goalId: string): void => {
  bus.emit({ type: 'goal.done', goalId, summary: 'landed', done: 1, failed: 0, notes: 0 });
};

/** `n` tasks filed under goal `g1` in `store`, so a start on the bus is one of a goal's. */
const goalTasks = (store: ReturnType<typeof freshStore>, n: number): readonly string[] =>
  Array.from({ length: n }, (_, i) => {
    const filed = store.addTask(`task ${String(i)}`, 'implement');
    const id = filed.ok ? filed.value : '';
    store.updateTask(id, { goalId: 'g1' });
    return id;
  });

const started = (bus: EventBus, taskId: string | undefined): void => {
  workerStarted(bus, taskId ?? '');
};

/** A worker coming off its task — here a pause landing, which is how a parked task's worker stops. */
const stopped = (bus: EventBus, taskId: string | undefined): void => {
  bus.emit({ type: 'task.failed', taskId: taskId ?? '', message: 'paused: by the leash' });
};

const QUIET_MS = 60 * 60_000;

/** The clocks, by hand: `pass` is that long going by — the quiet time, unless it says another — and each clock that
 *  still stands and has run out by then fires, once. */
const clock = (): { readonly after: After; readonly pass: (ms?: number) => void; readonly said: string[] } => {
  let now = 0;
  const standing = new Set<{ readonly at: number; readonly fn: () => void }>();
  return {
    after: (ms, fn) => {
      const timer = { at: now + ms, fn };
      standing.add(timer);
      return () => {
        standing.delete(timer);
      };
    },
    pass: (ms = QUIET_MS) => {
      now += ms;
      for (const timer of [...standing]) if (timer.at <= now && standing.delete(timer)) timer.fn();
    },
    said: [],
  };
};

type Stand = { readonly bus: EventBus; readonly f: ReturnType<typeof fake>; readonly awake: ReturnType<typeof keepAwake>; readonly quiet: ReturnType<typeof clock> };

/** A keeper over a fresh bus, with the store it would read a restart's running goals from. */
const stand = (store = freshStore()): Stand => {
  const { bus } = recording();
  const f = fake();
  const quiet = clock();
  return { bus, f, quiet, awake: keepAwake({ bus, store, hold: f.hold, bridge: () => undefined, after: quiet.after, log: (line) => quiet.said.push(line) }) };
};

/** A store whose last daemon left one goal reading `running`, in `/b`: its id. */
const leftRunning = (store: ReturnType<typeof freshStore>): string => {
  const filed = store.addGoal('a goal the last daemon was running');
  const id = filed.ok ? filed.value : '';
  store.updateGoal(id, { state: 'running', repo: '/b' });
  return id;
};

/** The machine is up, on the one assertion it has ever taken. */
const up = (s: Stand): void => {
  expect(s.awake.holding()).toBe(true);
  expect(s.f.taken()).toBe(1);
};

/** …and it may sleep again, given back exactly once. */
const letGo = (s: Stand): void => {
  expect(s.awake.holding()).toBe(false);
  expect(s.f.released()).toBe(1);
};

/** …or it is held a second time. */
const heldAgain = (s: Stand): void => {
  expect([s.awake.holding(), s.f.taken()]).toEqual([true, 2]);
  s.awake.stop();
};

describe('holding the machine awake', () => {
  it('takes one assertion for two goals and releases it once, at the last', () => {
    for (const end of ['done', 'dropped'] as const) {
      const s = stand();
      const cards: string[] = [];
      s.bus.subscribe((e) => {
        if (e.type === 'question.asked') cards.push(e.questionId);
      });
      expect(s.awake.holding()).toBe(false);

      approved(s.bus, 'g1');
      up(s);

      // Preserve both the original shared task and E85's distinct-task lifecycle.
      approved(s.bus, 'g2', end === 'done' ? '1' : '2');
      up(s);

      done(s.bus, 'g1');
      expect(s.f.released()).toBe(0);
      up(s);

      if (end === 'done') done(s.bus, 'g2');
      else s.bus.emit({ type: 'goal.dropped', goalId: 'g2', reason: 'parked' });
      letGo(s);

      s.awake.stop();
      // Stopping a keeper that holds nothing releases nothing twice.
      letGo(s);
      expect(cards).toEqual([]);
    }
  });

  it('lets the machine go when a goal is parked or stopped, not only when it finishes', () => {
    const s = stand();
    approved(s.bus, 'g1');
    s.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'parked at its second parked task' });
    letGo(s);
    s.awake.stop();
  });

  // R20 pass 6, B6: a goal parks the moment it decides to, and its workers stop at their next checkpoint.
  it('keeps the machine up while a parked goal’s workers are still mid-leg, and lets it go when the last one stops', () => {
    const store = freshStore();
    const s = stand(store);
    const [first, second] = goalTasks(store, 2);
    approved(s.bus, 'g1');
    started(s.bus, first);
    started(s.bus, second);
    s.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'paused this goal: 2 of its tasks are parked and nobody was asked' });
    up(s);
    stopped(s.bus, first);
    up(s);
    stopped(s.bus, second);
    letGo(s);
    s.awake.stop();
  });

  it.each(['task.started', 'goal.resumed'] as const)('takes the hold again on %s after a goal parked', (event) => {
    const store = freshStore();
    const s = stand(store);
    const [first] = goalTasks(store, 1);
    approved(s.bus, 'g1');
    s.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'parked' });
    expect(s.awake.holding()).toBe(false);
    for (const type of [event, 'task.started']) {
      if (type === 'goal.resumed') s.bus.emit({ type: 'goal.resumed', goalId: 'g1' });
      else started(s.bus, first);
      expect(s.awake.holding()).toBe(true);
      expect(s.f.taken()).toBe(2);
    }
    s.awake.stop();
    expect(s.f.released()).toBe(2);
  });

  // The owner, 2026-10-01: a line sent from the phone while you are away is a task nobody watches, goal or not.
  it('holds the machine for a task on its own too, from its start to its end', () => {
    const store = freshStore();
    const s = stand(store);
    const alone = store.addTask('one task on its own', 'implement');
    started(s.bus, alone.ok ? alone.value : '');
    up(s);
    s.bus.emit({ type: 'task.paused', taskId: alone.ok ? alone.value : '', why: 'by you', lift: '/resume' });
    letGo(s);
    s.awake.stop();
  });

  // The owner, 2026-12-04: lid-closed mode's heartbeat (`lid.ts`) is taken and let go with the one hold, never apart.
  it('takes the lid heartbeat with the hold and lets it go with it', () => {
    const store = freshStore();
    const { bus } = recording();
    const [f, lid] = [fake(), fake()];
    const awake = keepAwake({ bus, store, hold: f.hold, lid: lid.hold, bridge: () => undefined, after: clock().after });
    const alone = store.addTask('one task on its own', 'implement');
    started(bus, alone.ok ? alone.value : '');
    expect([f.taken(), lid.taken(), lid.released()]).toEqual([1, 1, 0]);
    bus.emit({ type: 'task.paused', taskId: alone.ok ? alone.value : '', why: 'by you', lift: '/resume' });
    expect([f.released(), lid.released()]).toEqual([1, 1]);
    awake.stop();
  });

  // R20 review (2026-10-01): `/room spec`'s tester starts as a task and ends dropped, never done or failed.
  it('holds the machine and the lid heartbeat while the chat answers, in each repo, and lets go when the last ends', () => {
    const s = stand();
    s.bus.forRepo('/a').emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'build the forecast' });
    s.bus.forRepo('/b').emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'and here' });
    s.bus.forRepo('/a').emit({ type: 'turn.started', turnId: 't2', kind: 'command', input: '/status' });
    expect([s.f.taken(), s.awake.holding(), s.awake.holdingIn('/b')]).toEqual([1, true, true]);
    s.bus.forRepo('/a').emit({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 });
    expect(s.awake.holding()).toBe(true);
    s.bus.forRepo('/b').emit({ type: 'turn.error', turnId: 't1', message: 'stopped' });
    expect([s.awake.holding(), s.f.released()]).toEqual([false, 1]);
  });

  it('lets the machine go when a task it held for is dropped', () => {
    const s = stand();
    started(s.bus, '9');
    up(s);
    s.bus.emit({ type: 'task.dismissed', taskId: '9' });
    letGo(s);
    s.awake.stop();
  });

  it('holds it for a room only while its CLI is at work, never while it waits for your next prompt', () => {
    const s = stand();
    s.bus.emit({ type: 'task.started', taskId: '7', workerId: 'w1', adapter: 'gemini', cwd: '/', rulesHash: '', cardHash: '', reason: '', light: false, room: true });
    expect(s.awake.holding()).toBe(false);
    s.bus.emit({ type: 'room.state', taskId: '7', state: 'working' });
    up(s);
    s.bus.emit({ type: 'room.state', taskId: '7', state: 'idle' });
    letGo(s);
    s.bus.emit({ type: 'room.state', taskId: '7', state: 'needs you' });
    expect(s.awake.holding()).toBe(false);
    s.awake.stop();
  });

  it('releases what it holds when the daemon stops, whatever is still running', () => {
    const s = stand();
    approved(s.bus, 'g1');
    s.awake.stop();
    letGo(s);
    // …and it has stopped listening: a goal approved after the daemon went is not the daemon's business.
    approved(s.bus, 'g2');
    expect(s.f.taken()).toBe(1);
  });

  // …and which repo the work holds (the owner, 2026-10-20): a repo whose work runs keeps its attachment, and only
  // that repo (`idle.ts idleRepos`) — a task by the folder its start was stamped with, a running goal by its row.
  it('holds for a goal that was already running when the daemon started, in the repo it runs in', () => {
    const store = freshStore();
    const filed = store.addGoal('a goal the last daemon was running');
    expect(filed.ok).toBe(true);
    if (filed.ok) store.updateGoal(filed.value, { state: 'running', repo: '/b' });
    const s = stand(store);
    expect(s.awake.holding()).toBe(true);
    workerStarted(s.bus.forRepo('/a'), '9');
    expect(['/a', '/b', '/c'].map((f) => s.awake.holdingIn(f))).toEqual([true, true, false]);
    s.bus.forRepo('/a').emit({ type: 'task.dismissed', taskId: '9' });
    expect(['/a', '/b'].map((f) => s.awake.holdingIn(f))).toEqual([false, true]);
    s.awake.stop();
  });
});

/** g292 read `running` for eight days with two tasks paused and no worker (the owner, 2026-11-23): every daemon took
 *  the hold at its start, and nothing was ever coming to give it back. */
describe('a goal that reads running while nothing moves', () => {
  it('lets the machine go once the quiet time passes, says so, and holds again when work moves', () => {
    const store = freshStore();
    const goalId = leftRunning(store);
    const s = stand(store);
    up(s);
    s.quiet.pass();
    letGo(s);
    expect(s.awake.holdingIn('/b')).toBe(false);
    expect(s.quiet.said).toHaveLength(1);
    expect(s.quiet.said[0]).toContain(goalId);
    // A task of it resumed: its worker holds the machine, and the goal holds the gap after it again.
    workerStarted(s.bus, '9');
    expect([s.awake.holding(), s.f.taken()]).toEqual([true, 2]);
    s.bus.emit({ type: 'task.paused', taskId: '9', why: 'by you', lift: '/resume' });
    expect([s.awake.holding(), s.awake.holdingIn('/b'), s.f.released()]).toEqual([true, true, 1]);
    s.quiet.pass();
    expect([s.awake.holding(), s.f.released()]).toEqual([false, 2]);
    s.awake.stop();
  });

  it('holds again when the goal itself moves, and for no goal it does not hold for', () => {
    const store = freshStore();
    const goalId = leftRunning(store);
    const s = stand(store);
    s.quiet.pass();
    letGo(s);
    s.bus.emit({ type: 'goal.landed', goalId: 'g-other', taskId: '1', outcome: 'landed', detail: '', fixTaskId: '' });
    expect(s.awake.holding()).toBe(false);
    // Its landing is the goal moving: the hold is its again, for the quiet time from now.
    s.bus.emit({ type: 'goal.landed', goalId, taskId: '1', outcome: 'conflict', detail: 'a file both changed', fixTaskId: '' });
    heldAgain(s);
  });

  it('never lets go under a worker mid-leg, and says nothing', () => {
    const store = freshStore();
    leftRunning(store);
    const s = stand(store);
    workerStarted(s.bus, '9');
    s.quiet.pass();
    expect([s.awake.holding(), s.f.taken(), s.f.released(), s.quiet.said.length]).toEqual([true, 1, 0, 0]);
    // The worker stopping is work moving: the goal holds the gap after it, and lets go once that too is quiet.
    stopped(s.bus, '9');
    expect(s.awake.holding()).toBe(true);
    s.quiet.pass();
    letGo(s);
    s.awake.stop();
  });

  it('lets the machine go when the goal waits on you, and holds it again when the goal is carried on', () => {
    const store = freshStore(), goalId = leftRunning(store), s = stand(store);
    const waits = (): void => { store.updateGoal(goalId, { state: 'awaiting' }); s.bus.emit({ type: 'goal.waiting', goalId, taskId: '1', reason: 'waiting on #1: paused by you — /resume 1', words: '' }); };
    up(s);
    waits();
    letGo(s);
    // Waiting, nothing of it holds the machine: an event of it, or a worker of it ending.
    s.bus.emit({ type: 'goal.landed', goalId, taskId: '1', outcome: 'landed', detail: '', fixTaskId: '' });
    expect([s.awake.holding(), s.awake.holdingIn('/b')]).toEqual([false, false]);
    s.bus.emit({ type: 'goal.resumed', goalId });
    heldAgain(s);
  });

  // A removal, a re-check and a freed dependent carry a goal on with no `goal.resumed`: its row alone says it runs.
  it.each(['goal.checking', 'task.done'] as const)('holds again at the next %s of a goal carried on with no word of it', (moves) => {
    const store = freshStore(), goalId = leftRunning(store), [task = ''] = goalTasks(store, 1), s = stand(store);
    s.bus.emit({ type: 'goal.waiting', goalId, taskId: task, reason: 'waiting on #1: worker gave up — /resume 1', words: '' });
    letGo(s);
    if (moves === 'goal.checking') s.bus.emit({ type: moves, goalId, branch: 'goal/b', line: '' });
    else s.bus.emit({ type: moves, taskId: task, summary: 'landed', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    heldAgain(s);
  });

  it('ends with the goal: no clock is left running once it is done', () => {
    const s = stand();
    approved(s.bus, 'g1');
    done(s.bus, 'g1');
    letGo(s);
    s.quiet.pass();
    expect([s.f.taken(), s.f.released(), s.quiet.said.length]).toEqual([1, 1, 0]);
  });
});

/** Task B of a running goal waits at its gate for its plan's window (`gate.ts waitOutQuota`): its row says `quota: waiting
 *  205 min — resumes 02:30`, it has no worker, and the one alert that says so names no goal. The quiet time ran out under
 *  it, the machine slept, the daemon and the folder went at their idle checks, and the start never came. */
const WINDOW_MS = 205 * 60_000;

/** The gate's one alert of a wait on a window: one the vendor named the reset of, `WINDOW_MS` off, unless `of` another. */
const windowShut = (bus: EventBus, taskId: string, of = waitFor.reset(Date.now() + WINDOW_MS)): void => {
  bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: 'quota: waiting 205 min — resumes 02:30', wait: of });
};

/** A task on its own waiting on its window in `/a`, and the keeper that heard it say so. */
const waitsAlone = (): Stand & { readonly task: string } => {
  const store = freshStore(), s = stand(store), filed = store.addTask('one task waiting on its own', 'implement');
  const task = filed.ok ? filed.value : '';
  windowShut(s.bus.forRepo('/a'), task);
  return { ...s, task };
};

/** A running goal's task waiting on its window in the goal's folder, `/b` — on a named reset, unless on `wait`. */
const goalWaits = (wait?: Wait): Stand & { readonly goalId: string; readonly task: string } => {
  const store = freshStore(), [task = ''] = goalTasks(store, 1), goalId = leftRunning(store);
  store.updateTask(task, { goalId });
  const s = stand(store);
  windowShut(s.bus.forRepo('/b'), task, wait);
  return { ...s, goalId, task };
};

/** The promised hour going by, and the quiet time after it. */
const pastItsHour = (s: Stand): void => {
  s.quiet.pass(WINDOW_MS);
  s.quiet.pass();
};

/** Whether it holds, how often it took the hold and gave it back, and how many lines it said. */
const reads = (s: Stand): readonly [boolean, number, number, number] => [s.awake.holding(), s.f.taken(), s.f.released(), s.quiet.said.length];

describe('a start promised for the hour a plan’s window reopens', () => {
  it('holds the machine, the daemon and the folder past the quiet time, and hands them to the worker when it starts', () => {
    const s = goalWaits(), here = s.bus.forRepo('/b');
    s.quiet.pass();
    expect(reads(s)).toEqual([true, 1, 0, 0]);
    expect(s.awake.holdingIn('/b')).toBe(true);
    // The window reopened, early or on its hour: the start is the worker's hold, on the assertion already taken.
    workerStarted(here, s.task);
    pastItsHour(s);
    expect(reads(s)).toEqual([true, 1, 0, 0]);
    // …and its end leaves the goal its gap, which the quiet time ends as it always did.
    stopped(here, s.task);
    s.quiet.pass();
    letGo(s);
    expect(s.quiet.said).toEqual([expect.stringContaining(s.goalId)]);
    s.awake.stop();
  });

  it('holds for a task on its own too, in its folder alone, and lets go the quiet time past its hour where no start comes', () => {
    const s = waitsAlone();
    up(s);
    s.quiet.pass(WINDOW_MS);
    expect([...reads(s), ...['/a', '/b'].map((f) => s.awake.holdingIn(f))]).toEqual([true, 1, 0, 0, true, false]);
    s.quiet.pass();
    expect(reads(s)).toEqual([false, 1, 1, 1]);
    expect(s.quiet.said[0]).toContain(`#${s.task}`);
    expect(s.awake.holdingIn('/a')).toBe(false);
  });

  // A backoff of ours is tried again every few minutes for as long as the vendor says no: held for, it would hold for
  // good. And a spend limit names no time at all.
  it.each([['dates no reset', (): Wait => waitFor.quota(Date.now() + WINDOW_MS)], ['has no time', (): Wait => waitFor.quota()]] as const)('promises nothing for a wait that %s: the quiet time lets a goal go as before', (_, wait) => {
    const s = goalWaits(wait());
    // A task on its own that waits so holds nothing at all.
    windowShut(s.bus.forRepo('/a'), 'on-its-own', wait());
    expect([s.awake.holding(), s.awake.holdingIn('/a')]).toEqual([true, false]);
    s.quiet.pass();
    expect([s.awake.holdingIn('/b'), ...reads(s)]).toEqual([false, false, 1, 1, 1]);
    pastItsHour(s);
    expect(reads(s)).toEqual([false, 1, 1, 1]);
  });

  // A kill, a pause or a removal while it waits: the row promises nothing any more.
  it.each(['task.failed', 'task.paused', 'task.dismissed'] as const)('lets go at once when the waiting task ends in %s, and leaves no clock', (ends) => {
    const s = waitsAlone(), there = s.bus.forRepo('/a');
    if (ends === 'task.failed') there.emit({ type: ends, taskId: s.task, message: 'killed by you while queued' });
    else if (ends === 'task.paused') there.emit({ type: ends, taskId: s.task, why: 'by you', lift: '/resume' });
    else there.emit({ type: ends, taskId: s.task });
    letGo(s);
    pastItsHour(s);
    expect([s.awake.holdingIn('/a'), ...reads(s)]).toEqual([false, false, 1, 1, 0]);
  });

  // A worker that met the limit mid-leg waits in its leg, and no start is coming: its own hold is the one there is.
  it('leaves a task whose worker waits mid-leg to the worker’s own hold, and says nothing when the hour passes', () => {
    const s = stand(), there = s.bus.forRepo('/a');
    workerStarted(there, '9');
    windowShut(there, '9');
    pastItsHour(s);
    up(s);
    expect(s.quiet.said).toEqual([]);
    there.emit({ type: 'task.dismissed', taskId: '9' });
    letGo(s);
  });

  it('takes one assertion for two waiting tasks, each holding its own folder, and gives it back at the last', () => {
    const s = waitsAlone(), second = 'another';
    windowShut(s.bus.forRepo('/c'), second);
    stopped(s.bus.forRepo('/a'), s.task);
    expect([...['/a', '/c'].map((f) => s.awake.holdingIn(f)), ...reads(s)]).toEqual([false, true, true, 1, 0, 0]);
    stopped(s.bus.forRepo('/c'), second);
    expect(reads(s)).toEqual([false, 1, 1, 0]);
  });

  it('keeps one clock a task: a later wait of it that names a later hour is the one it holds to', () => {
    const s = waitsAlone();
    windowShut(s.bus.forRepo('/a'), s.task, waitFor.reset(Date.now() + 2 * WINDOW_MS));
    pastItsHour(s);
    up(s);
    s.quiet.pass(WINDOW_MS);
    letGo(s);
    expect(s.quiet.said).toHaveLength(1);
  });

  it('gives the hold back when the daemon stops, and leaves no clock behind it', () => {
    const s = waitsAlone();
    s.awake.stop();
    pastItsHour(s);
    expect([s.awake.holdingIn('/a'), s.quiet.said.length]).toEqual([false, 0]);
    letGo(s);
  });
});

describe('a stop while work holds the machine', () => {
  // 2026-10-29 03:30: the old daemon's hold died with it, the machine chose idle sleep in the 4 s before the new daemon
  // took its own, and slept under its goal until 04:53.
  it('hands the machine to a bridge before its own hold goes, and none when nothing held it', () => {
    const order: string[] = [];
    const { bus } = recording();
    const hold: Hold = () => { order.push('held'); return () => { order.push('let go'); }; };
    const awake = keepAwake({ bus, store: freshStore(), hold, bridge: () => { order.push('bridge'); } });
    approved(bus, 'g1');
    awake.stop();
    expect(order).toEqual(['held', 'bridge', 'let go']);
    const idle = keepAwake({ bus, store: freshStore(), hold, bridge: () => { order.push('bridge'); } });
    idle.stop();
    expect(order).toEqual(['held', 'bridge', 'let go']);
  });
});

describe('the command that holds it', () => {
  it('watches the daemon’s own pid on both platforms, so it dies with it', () => {
    const mac = awakeCommand('darwin', { pid: PID }) ?? [];
    expect(mac).toContain('-w');
    expect(mac).toContain(String(PID));
    const linux = awakeCommand('linux', { pid: PID }) ?? [];
    expect(linux.join(' ')).toContain(`--pid=${String(PID)}`);
  });

  it('prevents only idle sleep and explains it as planned work', () => {
    expect(awakeCommand('darwin', { pid: PID })).toEqual(['caffeinate', '-i', '-w', String(PID)]);
    expect(awakeCommand('linux', { pid: PID })).toEqual(['systemd-inhibit', '--what=idle:sleep', '--who=briefy', '--why=planned work is running', '--mode=block', 'tail', '-f', `--pid=${String(PID)}`, '/dev/null']);
  });

  it('holds for a bridge’s seconds where it does not watch a pid, so it outlives the daemon', () => {
    expect(awakeCommand('darwin', { seconds: 120 })).toEqual(['caffeinate', '-i', '-t', '120']);
    expect(awakeCommand('linux', { seconds: 120 })).toEqual(['systemd-inhibit', '--what=idle:sleep', '--who=briefy', '--why=planned work is running', '--mode=block', 'sleep', '120']);
  });

  it('says plainly that a platform it does not know may sleep', () => {
    expect(awakeCommand('win32', { pid: PID })).toBeNull();
  });
});
