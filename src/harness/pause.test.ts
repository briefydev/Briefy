// A pause is a request against the worker that is running (§3 task path, R15). Two ways it was not: a worker
// stopped mid-leg leaves the same trace as one that never started, so the pause was announced as a vendor
// failing and the task was handed to the other model on a fresh worktree; and a `/pause` refused because
// nothing was running was remembered anyway, so it paused the next task to carry that id and threw away the
// report it had just finished (bugs.md 5 and 10, 2026-09-05).
import { taskIn } from '../memory/store.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterRow, isStartingRow } from '../core/words.js';
import { sleep } from '../core/time.js';
import { checkpointEvent, countOf, observe, observeMany, oneStepWorker, reportEvent, taskState, toolEvent, untilEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED, scriptedWorker, stopsRefused } from '../evals/scripted.js';
import type { AdapterId } from '../workers/adapter.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import type { Booted } from './boot.js';
import { createHolds, type Holds } from './pause-hold.js';
import { FIRST_JUDGED_MS, JUDGED_MS, UNJUDGED_MS } from './task-fixture.js';
import { BRANCHED, branchedRepo, fixtureRepo, gitIn, until } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import * as progress from './progress.js';
import { ok } from '../core/result.js';
import { boardText } from '../tools/board.js';
import { stateText } from './front-state.js';
import { fakeDone } from './completion-fixture.js';

vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).quickWatch(await importOriginal()));

const LEG_MS = 250;
/** The head of the runner's own checkpoint prompt (tasks.ts), which is how a worker knows it is being asked. */
const ASKED = 'Stop now';
const SUMMARY = 'wrote note.md';

type Cut = { readonly stopped: Promise<boolean>; readonly now: () => void };

/** What an interrupt does to a terminal worker's turn: the vendor's stop hook does not fire for it, so the turn
 *  ends with no report and no error at all — nothing but the tool calls it had already made (pty-worker.ts).
 *  Left alone, the same turn reports normally. */
const cut = (): Cut => {
  const c = new AbortController();
  return {
    stopped: new Promise<boolean>((resolve) => {
      c.signal.addEventListener('abort', () => {
        resolve(true);
      }, { once: true });
    }),
    now: () => {
      c.abort();
    },
  };
};

const script = (c: Cut) =>
  async function* send(input: string): AsyncGenerator<WorkerEvent> {
    if (input.startsWith(ASKED)) yield checkpointEvent('write the note', ['opened note.md']);
    else {
      yield toolEvent('Write', { file_path: 'note.md' });
      const stopped = await Promise.race([c.stopped, sleep(LEG_MS).then(() => false)]);
      if (!stopped) yield reportEvent(SUMMARY);
    }
  };

/** A worker that works, answers a checkpoint prompt, and really stops when it is interrupted — on `script`, or the
 *  one it is given. */
const worker = (id: AdapterId, make: (c: Cut) => (input: string) => AsyncGenerator<WorkerEvent> = script): WorkerAdapter => {
  const capability = { ...SCRIPTED, id };
  return {
    capability,
    spawn: (o) => {
      const c = cut();
      return {
        ...scriptedWorker(o, make(c)),
        capability,
        interrupt: () => {
          c.now();
          return Promise.resolve();
        },
      };
    },
  };
};

const checkpointOf = (b: Booted, taskId: string): string => {
  const rows = b.store.tasks();
  return rows.ok ? (rows.value.find((r) => r.id === taskId)?.checkpoint ?? '') : '';
};

/** Task 1 on these workers, paused by you once `at` is seen. It ends paused on the checkpoint the pause took, which
 *  is on the row so `/resume` has somewhere to start from; what the pause said is the few words of UI slice 7
 *  (design #286): it pauses, and when. Every event is returned. */
const pausedAt = async (adapters: readonly WorkerAdapter[], at: (e: Stamped) => boolean): Promise<readonly Stamped[]> => {
  const { b, seen } = await observeMany(adapters);
  if (!b.runner) throw new Error('no runner');
  const running = b.runner.run('1', 'write a note', 'implement');
  await untilEvent(b, at);
  const said = b.tasks.pause('1');
  const outcome = await running;
  const [state, checkpoint] = [taskState(b, '1'), checkpointOf(b, '1')];
  await b.stop();

  expect(said.ok && said.value).toBe('task #1 pauses at next checkpoint');
  expect(outcome.ok ? '' : outcome.error).toBe('paused by you; /resume to continue');
  expect(state).toBe('paused');
  expect(checkpoint).toContain('write the note');
  return seen;
};

/** A running goal whose second task still waits for its first. */
type Filed = { readonly value: string };
const waitingPart = async (): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly goal: Filed; readonly first: Filed; readonly next: Filed }> => {
  const { b, seen } = await observe(worker('codex'));
  const goal = b.store.addGoal('ship the login', '');
  const first = b.store.addTask('add the auth middleware', 'implement');
  const next = b.store.addTask('add the login route', 'implement');
  if (!goal.ok || !first.ok || !next.ok) throw new Error('could not file the goal');
  b.store.updateGoal(goal.value, { state: 'running' });
  b.store.updateTask(first.value, { goalId: goal.value, state: 'running' });
  b.store.updateTask(next.value, { goalId: goal.value, dependsOn: JSON.stringify([first.value]), lastAction: afterRow([first.value]) });
  return { b, seen, goal, first, next };
};

describe('/pause on a running worker', () => {
  it.each(['pause', 'switch'] as const)('holds only the task whose interrupt fails, without another turn (%s)', async (cause) => {
    const reason = 'Codex launcher did not confirm that its owned processes ended.';
    let sent = 0;
    const base = worker('codex', (c) => async function* () {
      sent += 1;
      yield toolEvent('Read', { file_path: 'note.md' });
      await c.stopped;
    });
    let spawned = 0;
    const failing: WorkerAdapter = { ...base, spawn: (o) => {
      spawned += 1;
      if (spawned > 1) return { ...scriptedWorker(o, async function* () { yield await Promise.resolve(reportEvent('unrelated work completed')); }), capability: base.capability };
      const own = base.spawn(o);
      return { ...own, interrupt: async () => { await own.interrupt(); throw new Error(reason); } };
    } };
    const { b, seen } = await observe(failing);
    if (!b.runner) throw new Error('no runner');
    try {
      const running = b.runner.run('1', 'read the note', 'review');
      await untilEvent(b, (event) => event.type === 'worker.tool');
      if (cause === 'pause') b.tasks.pause('1');
      else void b.tasks.switch('1', { adapter: 'codex', model: 'm-3' });
      const outcome = await running;
      expect(sent).toBe(1);
      expect(taskState(b, '1')).toBe('paused');
      expect(outcome.ok ? '' : outcome.error).toContain(reason);
      expect(countOf(seen, (event) => event.type === 'task.paused')).toBe(1);
      const other = await b.runner.run('2', 'read another note', 'review');
      expect(other.ok).toBe(true);
      expect(taskState(b, '2')).toBe('done');
      expect(sent).toBe(1);
    } finally { await b.stop(); }
  });

  onHost('lands a pause with a checkpoint on a worker that has only begun, before any correction leg', async () => {
    const sent: string[] = [];
    const pending = worker('raw-openai', (c) => async function* send(input) {
      sent.push(input);
      if (input.startsWith(ASKED)) yield checkpointEvent('write the note', ['read note.md']);
      else {
        yield { type: 'text', text: 'I will read the files first.' };
        yield toolEvent('Read', { file_path: 'note.md' });
        await c.stopped;
      }
    });
    try {
      const seen = await pausedAt([pending], (e) => e.type === 'worker.tool');
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain(ASKED);
      expect(countOf(seen, (e) => e.type === 'task.told')).toBe(0);
      // The spec is the one the code made as the task started: the worker's first words add no second one.
      expect(countOf(seen, (e) => e.type === 'task.compiled')).toBe(1);
    } finally { vi.restoreAllMocks(); }
  });

  it('pauses that task, instead of calling it a vendor that never started and handing its work to the next model', async () => {
    // Two models, because a rotation with nowhere to rotate to would pass without doing anything. Paused once it has
    // done something, which is when the row was reported wrong: tool calls, then a file.
    const seen = await pausedAt([worker('raw-openai'), worker('raw-ollama')], (e) => e.type === 'worker.tool');
    // Nobody was told the vendor produced nothing, and no second model was spawned on work that was stopped.
    // A `no-start` about the vendor, never the row saying it is waiting for one: the spec and the pool's boot say
    // `no-start` too, and this is counting the rotation that must not have happened.
    expect(countOf(seen, (e) => e.type === 'task.alert' && e.kind === 'no-start' && !isStartingRow(e.detail))).toBe(0);
    expect(countOf(seen, (e) => e.type === 'task.started')).toBe(1);
  });
});

describe('a goal paused while a worker of it runs', () => {
  it('has the chat told that worker’s task is asked to pause until it has, and paused after', async () => {
    const { b } = await observe(worker('raw-openai'));
    if (!b.runner) throw new Error('no runner');
    const goal = b.store.addGoal('ship the notes', '');
    const task = b.store.addTask('write a note', 'implement');
    if (!goal.ok || !task.ok) throw new Error('could not file the goal');
    b.store.updateGoal(goal.value, { state: 'running' });
    b.store.updateTask(task.value, { goalId: goal.value });
    /** The task as a turn's state, its news and the board tool's rows say it: the words after its id. */
    const told = (): readonly (string | undefined)[] => {
      const state = stateText(b, null, [`task #${task.value} started`]);
      return [new RegExp(`^#${task.value} · ([^·]+) ·`, 'mu').exec(state)?.[1], /row now: (.*)$/mu.exec(state)?.[1], new RegExp(`^#${task.value} · ([^·]+) ·`, 'mu').exec(boardText(b.store, { all: true, runs: b.tasks }))?.[1]];
    };
    const running = b.runner.run(task.value, 'write a note', 'implement');
    await untilEvent(b, (e) => e.type === 'worker.tool');
    const before = told();
    const said = b.tasks.pause(goal.value);
    const asked = told();
    await running;
    const landed = told();
    await b.stop();
    const ASKED_TO = 'running, asked to pause at its next checkpoint';
    expect([said.ok, before, asked]).toEqual([true, ['running', 'running', 'running'], [ASKED_TO, ASKED_TO, ASKED_TO]]);
    expect(landed).toEqual(['paused', 'paused', 'paused']);
  });
});

describe('a /pause refused because nothing is running', () => {
  it('is not remembered: the next task with that id keeps the report it finished', async () => {
    const { b, seen } = await observe(worker('codex'));
    if (!b.runner) throw new Error('no runner');
    const refused = b.tasks.pause('1');
    // A review, so the report is judged by its own contract and not by what is committed: the set of pending
    // pauses is keyed by task id and knows nothing of the mode, which is the whole defect.
    const outcome = await b.runner.run('1', 'read the note', 'review');
    const state = taskState(b, '1');
    await b.stop();

    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.error).toContain('task #1 is not running');
    expect(outcome.ok && outcome.value.summary).toBe(SUMMARY);
    expect(state).toBe('done');
    expect(countOf(seen, (e) => e.type === 'task.done')).toBe(1);
  });
});

// S197: a queued task could not be paused at all — "task #619 is not running" — so nothing kept it from starting.
describe('a /pause of a queued task (S197)', () => {
  it('is taken: the row says paused, and only a /resume starts it', async () => {
    const { b } = await observe(worker('codex'));
    if (!b.runner) throw new Error('no runner');
    const filed = b.store.addTask('write a note', 'implement');
    if (!filed.ok) throw filed.error;
    const id = filed.value;
    const said = b.tasks.pause(id);
    const state = taskState(b, id);
    const resumed = await b.runner.resume(id);
    const after = taskState(b, id);
    await b.stop();

    expect(said.ok ? said.value : said.error).toBe(`task #${id} was queued; it is paused and starts only when you /resume ${id}`);
    expect(state).toBe('paused');
    expect(resumed.ok && resumed.value.summary).toBe(SUMMARY);
    expect(after).toBe('done');
  });

  // #649 review: a goal's task still `after #N`, paused and resumed, ran on its own at once — before #N had landed,
  // off HEAD and without its report. It goes back to its goal, which still waits on #N.
  it('of a goal, before it ran, goes back to its goal on /resume and waits for the task it builds on', async () => {
    const { b, seen, goal, first, next } = await waitingPart();
    const paused = b.tasks.pause(next.value);
    const stateWhilePaused = taskState(b, next.value);
    const waits = untilEvent(b, (e) => (e.type === 'task.alert' && e.taskId === next.value) || (e.type === 'task.started' && e.taskId === next.value));
    const resumed = await b.tasks.resume(next.value);
    await waits;
    const row = b.store.tasks();
    const after = row.ok ? row.value.find((r) => r.id === next.value) : undefined;
    await b.stop();

    expect(paused.ok).toBe(true);
    expect(stateWhilePaused).toBe('paused');
    expect(countOf(seen, (e) => e.type === 'task.started' && e.taskId === next.value)).toBe(0);
    expect(after?.state).toBe('queued');
    expect(after?.lastAction).toBe(afterRow([first.value]));
    expect(after?.summary).toBe('');
    expect(resumed).toEqual({ ok: true, value: `task #${next.value} is back in goal ${goal.value}: it starts when the tasks it builds on have landed` });
  });

  // A stop is not a pause: the resume's clear queues the row before a door is chosen, and the goal's door still takes it.
  it('of a goal, before it ran, goes back to its goal on /resume after /kill, said resumed once', async () => {
    const { b, seen, goal, first, next } = await waitingPart();
    expect(b.tasks.kill(next.value, 'user').ok).toBe(true);
    const waits = untilEvent(b, (e) => (e.type === 'task.alert' && e.taskId === next.value && e.kind !== 'kill') || (e.type === 'task.started' && e.taskId === next.value));
    const resumed = await b.tasks.resume(next.value, '', undefined, true);
    await waits;
    const after = taskIn(b.store, next.value);
    await b.stop();

    expect(resumed).toEqual({ ok: true, value: `task #${next.value} is back in goal ${goal.value}: it starts when the tasks it builds on have landed` });
    expect([countOf(seen, (e) => e.type === 'task.started' && e.taskId === next.value), countOf(seen, (e) => e.type === 'task.resumed' && e.taskId === next.value)]).toEqual([0, 1]);
    expect([after?.state, after?.lastAction, after?.stopReason]).toEqual(['queued', afterRow([first.value]), undefined]);
  });

  // S262: #1338, g133's review of #1313, went back to its goal on /resume — and a goal never starts a review, its
  // review loop does — so it sat queued 7 h with nothing to start it. It starts once, from the reviewed branch.
  it('of a goal’s review, before it ran, starts once on /resume from the branch it reviews', async () => {
    const { repo, base } = await branchedRepo(BRANCHED);
    const { b, seen } = await observe(worker('codex'), repo);
    const goal = b.store.addGoal('ship the readme', '');
    const reviewed = b.store.addTask('add the readme', 'implement');
    const review = b.store.addTask('review #1', 'review');
    if (!goal.ok || !reviewed.ok || !review.ok) throw new Error('could not file the goal');
    b.store.updateGoal(goal.value, { state: 'running' });
    expect(fakeDone(b.store, reviewed.value, { goalId: goal.value, branch: BRANCHED.branch, base })).toEqual(ok(undefined));
    b.store.updateTask(review.value, { goalId: goal.value, reviewOf: reviewed.value });
    b.tasks.pause(review.value);
    const ends = untilEvent(b, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === review.value, { ms: 10_000 }).catch(() => undefined);
    const resumed = await b.tasks.resume(review.value);
    await ends;
    const after = taskState(b, review.value);
    await b.stop();

    expect(seen.flatMap((e) => (e.type === 'task.started' && e.taskId === review.value ? [e.base] : []))).toEqual([gitIn(repo, ['rev-parse', BRANCHED.branch])]);
    expect(seen.filter((event) => event.type === 'task.failed' && event.taskId === review.value)).toEqual([]);
    expect(after).toBe('done');
    expect(resumed).toEqual({ ok: true, value: `task #${review.value} is checking changes before restarting from ${BRANCHED.branch}, as it was filed` });
  });
});

// Phone live proof, 2026-10-01: a paused task resumed, then switched and stopped a second later, before the resumed
// worker made a single call. The alert said "stopped from the board", the run ended and gave its slot back, and the
// row said `running` for good: an outcome is announced only for a leg that did something, and the stop's did not.
describe('a task stopped before its resumed worker did anything', () => {
  /** Works and checkpoints like `worker`, but a resumed leg makes no call before it is interrupted. */
  const resumedIdle = (id: AdapterId): WorkerAdapter => {
    const capability = { ...SCRIPTED, id };
    let legs = 0;
    return {
      capability,
      spawn: (o) => {
        const c = cut();
        const send = async function* (input: string): AsyncGenerator<WorkerEvent> {
          legs += 1;
          if (input.startsWith(ASKED)) yield checkpointEvent('write the note', ['opened note.md']);
          else if (legs === 1) {
            yield toolEvent('Write', { file_path: 'note.md' });
            await Promise.race([c.stopped, sleep(LEG_MS)]);
          } else await Promise.race([c.stopped, sleep(LEG_MS * 8)]);
        };
        return { ...scriptedWorker(o, send), capability, interrupt: () => { c.now(); return Promise.resolve(); } };
      },
    };
  };

  it('ends stopped on the row, whatever the switch before it asked', async () => {
    const { b, seen } = await observeMany([resumedIdle('raw-openai'), resumedIdle('raw-ollama')]);
    if (!b.runner) throw new Error('no runner');
    const first = b.runner.run('1', 'write a note', 'implement');
    await untilEvent(b, (e) => e.type === 'worker.tool');
    b.tasks.pause('1');
    expect((await first).ok).toBe(false);
    expect(taskState(b, '1')).toBe('paused');
    const again = b.runner.resume('1');
    await untilEvent(b, (e) => e.type === 'task.started' && countOf(seen, (s) => s.type === 'task.started') >= 2);
    void b.runner.switch('1', { adapter: 'raw-ollama' });
    const stopped = b.runner.kill('1', 'user');
    const outcome = await again;
    const state = taskState(b, '1');
    await b.stop();

    expect(stopped.ok && stopped.value).toContain('asked to stop');
    expect(outcome.ok ? '' : outcome.error).toMatch(/^killed by you/u);
    expect(state).toBe('failed');
  });
});

// A tell or a pause that reaches a worker before its first call (phone live run, 2026-10-01): the interrupted turn
// ends in the vendor's error, and an untouched leg with an error read as a vendor that never started — the task went
// to the next model, where the pause waited on its permission card for good (`early-ask.ts`).
const THINK_MS = 400;

/** A worker on `worker`'s terms that keeps every input it is sent, and answers each as `reply` says. */
const keeping = (id: AdapterId, sent: string[], reply: (input: string, c: Cut) => AsyncGenerator<WorkerEvent>): WorkerAdapter =>
  worker(id, (c) =>
    async function* send(input: string): AsyncGenerator<WorkerEvent> {
      sent.push(input);
      yield* reply(input, c);
    },
  );

/** A worker that thinks before its first call, and ends a turn it is interrupted in with the vendor's error and no
 *  call made. What it was sent is kept. */
const slowStarter = (id: AdapterId, sent: string[]): WorkerAdapter =>
  keeping(id, sent, async function* reply(input, c) {
    if (input.startsWith('Carry on')) yield reportEvent(SUMMARY);
    else if (await Promise.race([c.stopped, sleep(THINK_MS * 10).then(() => false)])) yield { type: 'error', message: 'error_during_execution' };
  });

/** One task, asked something a moment after it started: what it ended as, what the worker was sent, and how many
 *  models were tried. */
const askedEarly = async (ask: (b: Booted) => void): Promise<{ readonly error: string; readonly state: string; readonly sent: readonly string[]; readonly tried: number }> => {
  const sent: string[] = [];
  const { b, seen } = await observeMany([slowStarter('raw-openai', sent), slowStarter('raw-ollama', sent)]);
  if (!b.runner) throw new Error('no runner');
  const running = b.runner.run('1', 'note the plan', 'implement');
  await untilEvent(b, (e) => e.type === 'task.started');
  await sleep(THINK_MS / 4);
  ask(b);
  const outcome = await running;
  const state = taskState(b, '1');
  await b.stop();
  return { error: outcome.ok ? '' : outcome.error, state, sent, tried: countOf(seen, (e) => e.type === 'task.started') };
};

describe('an ask before the worker made a call', () => {
  it('pauses the task there and then, and no other model is tried', async () => {
    const early = await askedEarly((b) => b.tasks.pause('1'));
    expect(early.error).toBe('paused by you; /resume to continue');
    expect(early.state).toBe('paused');
    expect(early.tried).toBe(1);
  });

  it('hands a tell to the same worker with the work, and no other model is tried', async () => {
    const early = await askedEarly((b) => b.tasks.tell('1', 'Keep it short.'));
    expect(early.sent.find((input) => input.startsWith('Carry on'))).toContain('- Keep it short.');
    expect(early.tried).toBe(1);
  });
});

// E50-06, red since S112: a pause taken the moment the task started, before its first leg was sent, interrupted a
// worker with no turn to cut. The leg that began then held it as if a card were up, nothing ever released it, and the
// leg's report stood: the task ended done with your pause on it.
describe('a pause taken before the first leg was sent', () => {
  it('holds the task: it ends paused on the checkpoint after that leg, never done on its report', async () => {
    // `script` on a cut that never comes: the leg works and reports, whatever interrupt is sent.
    const deaf = worker('codex', () => script({ stopped: new Promise<boolean>(() => undefined), now: () => undefined }));
    const seen = await pausedAt([deaf], (e) => e.type === 'task.started');
    expect(countOf(seen, (e) => e.type === 'task.done')).toBe(0);
  });
});

// #410's review: the leg after a pause taken between legs — the last leg over, so `/pause` sent no interrupt — was
// counted as cut, and nothing ever interrupted it. It is held for that leg, and its first result cuts it.
describe('a pause taken between legs', () => {
  /** Task 1's holds, after one leg that ended with no pause, and every interrupt they sent. */
  const afterALeg = (waits: () => boolean): { readonly bus: EventBus; readonly holds: Holds; readonly cuts: string[] } => {
    const bus = createBus();
    const cuts: string[] = [];
    const holds = createHolds({ bus, waits, interrupt: (taskId) => { cuts.push(taskId); } });
    holds.leg('1', false);
    holds.over('1');
    return { bus, holds, cuts };
  };
  const call = (bus: EventBus, id: string): void => {
    bus.emit({ type: 'worker.tool', taskId: '1', workerId: 'w', name: 'Read', input: {}, parent: null, id });
    bus.emit({ type: 'worker.result', taskId: '1', workerId: 'w', id, tail: '', ok: true, lines: [] });
  };

  it('is held for the next leg, and its first result cuts that leg', () => {
    const { bus, holds, cuts } = afterALeg(() => false);
    // What `askWorker` reads: the leg is over, so the pause is only noted — never an interrupt between legs.
    expect(holds.isCut('1')).toBe(true);
    holds.leg('1', true);
    expect([holds.isCut('1'), cuts]).toEqual([false, []]);
    call(bus, 'a');
    expect([holds.isCut('1'), cuts]).toEqual([true, ['1']]);
  });

  it('is asked of that leg even when no result comes: the checkpoint after it lands the pause', () => {
    const { holds, cuts } = afterALeg(() => false);
    holds.leg('1', true);
    expect([holds.over('1'), cuts]).toEqual([{ unsent: false }, []]);
  });

  it('is asked of the leg after a card nobody answered: no answered call is left to run first', () => {
    let card = true;
    const { holds } = afterALeg(() => card);
    holds.hold('1');
    card = false;
    holds.nobody('1');
    holds.leg('1', true);
    expect(holds.over('1')).toEqual({ unsent: false });
  });

  it('waits out a card, and one never sent past it leaves the leg’s own failure its own (S112)', () => {
    let card = true;
    const { bus, holds, cuts } = afterALeg(() => card);
    holds.leg('1', true);
    call(bus, 'a');
    expect(cuts).toEqual([]);
    expect(holds.over('1')).toEqual({ unsent: true });
    card = false;
    holds.leg('1', true);
    call(bus, 'b');
    expect(cuts).toEqual(['1']);
  });
});

// S39: the row's progress check waits while a call the worker made is still open (`progress.ts busy`).
const GREEN = 'green';
const CALL_ID = 'run-tests';

/** A worker that announces a call, writes the file its task's check looks for while that call is open, and has its
 *  result only once `returns` resolves: then it reports, once `reports` does. */
const openCall = (returns: Promise<undefined>, reports: Promise<undefined>): WorkerAdapter =>
  oneStepWorker(async function* (o): AsyncGenerator<WorkerEvent> {
    yield { type: 'tool', id: CALL_ID, name: 'Bash', input: { command: 'npm test' }, parent: null };
    writeFileSync(join(o.cwd, GREEN), `${GREEN}\n`);
    await returns;
    yield { type: 'result', id: CALL_ID, tail: '', ok: true, lines: [] };
    await reports;
  });

describe('a worker call still open', () => {
  it('keeps its task busy until its result, and a new leg forgets one a park left open', () => {
    const bus = createBus();
    const holds = createHolds({ bus, waits: () => false, interrupt: () => undefined });
    expect(holds.busy('1')).toBe(false);
    bus.emit({ type: 'worker.tool', taskId: '1', workerId: 'w', name: 'Bash', input: { command: 'npm test' }, parent: null, id: 'a' });
    expect([holds.busy('1'), holds.busy('2')]).toEqual([true, false]);
    bus.emit({ type: 'worker.result', taskId: '1', workerId: 'w', id: 'a', tail: '', ok: true, lines: [] });
    expect(holds.busy('1')).toBe(false);
    bus.emit({ type: 'worker.tool', taskId: '1', workerId: 'w', name: 'Bash', input: { command: 'sleep 9' }, parent: null, id: 'b' });
    holds.leg('1', false);
    expect(holds.busy('1')).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
  // The runner's own watch is what reads it (#616's review): holds.busy and watchProgress each pass alone, so only a
  // task run end to end fails when `tasks.ts progressFor` hands the watch no busy, or another task's.
  it('holds the row’s check on a running task until that call returns, then runs it', async () => {
    // Unconfined: the suite's own jail refuses one inside it (`jail-fixture.ts`), and the check's jail is not the subject.
    vi.stubEnv('BRIEFY_JAIL', 'off');
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'proof', run: `test -f ${GREEN}` }] }) }, 'a check to hold');
    const returns = Promise.withResolvers<undefined>();
    const reports = Promise.withResolvers<undefined>();
    const { b, seen } = await observe(openCall(returns.promise, reports.promise), cwd);
    // The worker never commits its file, so its report is refused until the run ends: the user stops it at the card.
    stopsRefused(b);
    if (!b.runner) throw new Error('no runner');
    const running = b.runner.run('1', 'run the tests', 'implement');
    const rowsSince = (type: Stamped['type']): readonly Stamped[] => {
      const at = seen.findIndex((e) => e.type === type);
      return at < 0 ? [] : seen.slice(at).filter((e) => e.type === 'task.progress');
    };
    expect(await until(() => seen.some((e) => e.type === 'worker.tool'), FIRST_JUDGED_MS)).toBe(true);
    // The tree changed under the open call: unheld, the watch judges it well within this.
    const held = !(await until(() => rowsSince('worker.tool').length > 0, 2 * UNJUDGED_MS));
    returns.resolve(undefined);
    await until(() => rowsSince('worker.result').length > 0, JUDGED_MS);
    const after = rowsSince('worker.result').map((e) => e.type === 'task.progress' && e.ok);
    reports.resolve(undefined);
    await running;
    await b.stop();
    expect(held).toBe(true);
    expect(after.slice(0, 1)).toEqual([true]);
  }, 2 * FIRST_JUDGED_MS + JUDGED_MS);

  it.each([['implement', true], ['review', false]] as const)('watches the check on a running %s task: %s', async (mode, watched) => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    const watch = vi.spyOn(progress, 'watchProgress');
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'proof', run: 'true' }] }) }, 'a check to watch');
    const { b } = await observe(openCall(Promise.resolve(undefined), Promise.resolve(undefined)), cwd);
    stopsRefused(b);
    await b.runner?.run('1', 'read the change', mode);
    await b.stop();
    expect(watch.mock.calls.map(([o]) => o.check?.name === 'proof')).toContain(watched);
    expect(watch.mock.calls.map(([o]) => o.check?.name === 'proof')).not.toContain(!watched);
    watch.mockRestore();
  });
});

// Row 41: the runner cut the worker's turn short to ask for a checkpoint — a tell, a switch — and the vendor's CLI ends
// the call it cut in the user's name: the tool use "was rejected", "wait for the user". Nobody refused it. Live on a
// private home (2026-10-01), the checkpoint written next kept it as a failed attempt and as an open question, and the
// run waited ten minutes on that question's card. The worker is told at the ask, and the run that goes on is told again.
const REFUSED_NOBODY = 'not anyone refusing';

/** What the worker does with its first leg: works until it is cut, or checkpoints on its own. */
type First = 'work' | 'checkpoint';

/** A worker whose first leg does `first`; asked for a checkpoint it writes one, and it reports on anything else. What it
 *  was sent is kept, across both models. */
const recording = (id: AdapterId, sent: string[], first: First): WorkerAdapter =>
  keeping(id, sent, async function* reply(input, c) {
    if (input.startsWith(ASKED) || (sent.length === 1 && first === 'checkpoint')) yield checkpointEvent('read the note', ['opened note.md']);
    else if (sent.length > 1) yield reportEvent(SUMMARY);
    else {
      yield toolEvent('Read', { file_path: 'note.md' });
      await c.stopped;
    }
  });

/** Task 1 on two recording models, asked something once its worker has made a call — a worker that checkpoints on its
 *  own is asked nothing: every input the two were sent. */
const continuedAfter = async (first: First, ask: (b: Booted) => void = () => undefined): Promise<readonly string[]> => {
  const sent: string[] = [];
  const { b } = await observeMany([recording('raw-openai', sent, first), recording('raw-ollama', sent, first)]);
  if (!b.runner) throw new Error('no runner');
  const running = b.runner.run('1', 'read the note', 'review');
  if (first === 'work') await untilEvent(b, (e) => e.type === 'worker.tool');
  ask(b);
  await running;
  await b.stop();
  return sent;
};

/** What a worker read next after its checkpoint: the session's own continue, or a switched-to worker's brief. */
const nextAfterCheckpoint = (sent: readonly string[]): string => sent[sent.findIndex((input) => input.startsWith(ASKED)) + 1] ?? '';

describe('a checkpoint the runner cut the turn short for', () => {
  it('is asked for in words that say the cut was nobody’s refusal, so the checkpoint keeps none', async () => {
    const sent = await continuedAfter('work', (b) => b.tasks.tell('1', 'keep it short'));
    expect(sent.find((input) => input.startsWith(ASKED))).toContain(REFUSED_NOBODY);
  });

  it('tells the session that goes on that nobody refused the call it cut off', async () => {
    const next = nextAfterCheckpoint(await continuedAfter('work', (b) => b.tasks.tell('1', 'keep it short')));
    expect([next.startsWith('Continue.'), next.includes(REFUSED_NOBODY)]).toEqual([true, true]);
  });

  it('tells the worker a switch moves the task to, which reads that checkpoint', async () => {
    const next = nextAfterCheckpoint(await continuedAfter('work', (b) => void b.runner?.switch('1', { adapter: 'raw-ollama' })));
    expect(next).toContain(REFUSED_NOBODY);
  });

  it('says nothing of it after a checkpoint the worker wrote on its own', async () => {
    const next = (await continuedAfter('checkpoint'))[1] ?? '';
    expect([next.startsWith('Continue.'), next.includes(REFUSED_NOBODY)]).toEqual([true, false]);
  });
});
