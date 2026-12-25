// Fake clocks exercise inactivity, running tools, cards and retries without racing the test runner's load.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasWorked, startupWatch, turnWatch } from './silence.js';
import { WORKER } from '../core/budgets.js';
import { createBus, type Stamped } from '../core/events.js';
import { SCRIPTED } from '../evals/scripted.js';
import { HAS_THE_MODEL, WAITS_FOR_MODEL } from '../providers/model-turns.js';
import { unjailed } from '../workers/jail.js';
import type { Worker, WorkerEvent } from '../workers/adapter.js';
import { emptyCheckpoint } from '../workers/report.js';
import { cardId, createAsker, NO_CLIENT } from './ask.js';
import { freshStore } from './fixture.js';
import { legProgress } from './task-fixture.js';
import { fromCheckout, leg } from './legs.js';

const BUDGET_MS = 300_000;
const LONG_TOOL_MS = BUDGET_MS * 3;
const untilInterrupted = async function* (signal?: AbortSignal): AsyncGenerator<WorkerEvent> {
  await new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });
  yield { type: 'error', message: 'interrupted' };
};
const filedStore = (): ReturnType<typeof freshStore> => { const store = freshStore(); store.ensureTask('7', 'work with authority', 'implement'); return store; };
const progressFor = (worker: Worker, model: string | null = null): ReturnType<typeof legProgress> => legProgress('7', {
  worker, taskId: '7', mode: 'implement', adapter: 'codex-native', model,
  worktree: { path: '/task', repo: '/repo', branch: 'task', base: '' }, jail: unjailed(), port: 0, warm: false,
});
const SILENT_START = 'worker produced no events in 300s (no WorkerEvent, including thinking, text, tool or usage); last observed: awaiting native session; cause unknown';
/** A leg whose worker says nothing at all, under the real card door: `over` counts its end, and `ask` puts up a card a
 *  task's run waits on and names it. The turn's own clock is far past the start's. */
const startingLeg = async () => {
  const store = filedStore(), bus = createBus(), asker = createAsker(bus), over = vi.fn();
  const worker: Worker = {
    id: 'starting', capability: SCRIPTED, startup: () => 'awaiting native session',
    close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
    send: (_input, signal) => untilInterrupted(signal),
  };
  const running = leg({ store, bus, asker, turnMs: LONG_TOOL_MS * 10 }, progressFor(worker), { input: 'start', onAlert: vi.fn() });
  void running.then(over);
  await vi.advanceTimersByTimeAsync(0);
  const ask = (taskId: string): string => {
    const id = cardId('p', taskId);
    void asker.ask('start a session', ['allow', 'deny'], { id, taskId, kind: 'permission', stopsWithTask: true });
    return id;
  };
  /** Cut in the next millisecond, and not before it. */
  const cutNext = async (): Promise<void> => {
    expect(over).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(over).toHaveBeenCalledTimes(1);
  };
  return { store, asker, over, running, ask, cutNext };
};
/** The leg above, its store closed however the case ends. */
const whileStarting = async (run: (t: Awaited<ReturnType<typeof startingLeg>>) => Promise<void>): Promise<void> => {
  const t = await startingLeg();
  try { await run(t); } finally { t.store.close(); }
};

describe('the inactivity clock', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([0, -1, NaN, Infinity, 0.5])('refuses an invalid inactivity limit: %s', (limit) => {
    expect(() => turnWatch({}, limit, () => false, vi.fn())).toThrow('turn inactivity limit must be a positive safe integer');
  });

  /** Not cut a millisecond short of `ms` from now, and cut at it. */
  const cutAt = (quiet: ReturnType<typeof turnWatch>, ms: number): void => {
    vi.advanceTimersByTime(ms - 1);
    expect(quiet.fired()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(quiet.fired()).toBe(true);
    expect(quiet.signal.aborted).toBe(true);
  };
  /** A watch held through several looks, its hold ended a millisecond before the next. */
  const afterHold = (): ReturnType<typeof turnWatch> => {
    let held = true;
    const quiet = turnWatch({}, BUDGET_MS, () => held, vi.fn());
    vi.advanceTimersByTime(LONG_TOOL_MS - 1);
    held = false;
    return quiet;
  };

  it('stops a worker that produces nothing at all', () => {
    cutAt(turnWatch({}, BUDGET_MS, () => false, vi.fn()), BUDGET_MS);
  });

  it('keeps the first-event deadline even when adapter diagnostics throw', () => {
    const quiet = startupWatch({ startup: () => { throw new Error('diagnostic broke'); } }, BUDGET_MS, () => false);
    expect(() => vi.advanceTimersByTime(BUDGET_MS)).not.toThrow();
    expect(quiet.signal.aborted).toBe(true);
    expect(quiet.fired()).toBe(true);
    expect(quiet.detail()).toContain('startup diagnostic failed: diagnostic broke; cause unknown');
  });

  it('holds startup for an owner card, and says when startup diagnostics are unavailable', () => {
    let held = true;
    const quiet = startupWatch({}, BUDGET_MS, () => held);
    vi.advanceTimersByTime(BUDGET_MS);
    expect(quiet.signal.aborted).toBe(false);
    held = false;
    vi.advanceTimersByTime(BUDGET_MS);
    expect(quiet.signal.aborted).toBe(true);
    expect(quiet.detail()).toBe('worker produced no events in 300s (no WorkerEvent, including thinking, text, tool or usage); last observed: adapter does not expose startup activity; cause unknown');
  });

  it('ends startup on a thinking event and removes the clock when the turn ends', () => {
    const diagnostic = vi.fn();
    const quiet = startupWatch({ startup: diagnostic }, BUDGET_MS, () => false);
    quiet.seen({ type: 'thinking', subject: '', ended: false });
    vi.advanceTimersByTime(LONG_TOOL_MS);
    expect(quiet.signal.aborted).toBe(false);
    expect(diagnostic).not.toHaveBeenCalled();
    quiet.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports the first-event deadline through the leg with the last startup step and an unknown cause', async () => {
    const t = await startingLeg();
    try {
      await vi.advanceTimersByTimeAsync(BUDGET_MS);
      const result = await t.running;
      expect(result.error).toBe(SILENT_START);
      expect(result.touched).toBe(false);
      expect(result.timedOut).toBe(true);
    } finally { t.store.close(); }
  });

  // The session card is raised before any event: an allow late in the five minutes was lost with the worker it was for.
  it('ends the first-event clock on the CLI’s bookkeeping, and puts it on the bus marked as known', async () => {
    const store = filedStore(), bus = createBus(), over = vi.fn(), marks: unknown[] = [];
    bus.subscribe((e) => { if (e.type === 'worker.unmodeled') marks.push([e.kind, e.known]); });
    const worker: Worker = {
      id: 'starting', capability: SCRIPTED, close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
      send: async function* (_input, signal) { yield { type: 'unmodeled', kind: 'command_lifecycle', text: '{}', known: true }; yield* untilInterrupted(signal); },
    };
    void leg({ store, bus, asker: createAsker(bus), turnMs: LONG_TOOL_MS * 10 }, progressFor(worker), { input: 'start', onAlert: vi.fn() }).then(over);
    await vi.advanceTimersByTimeAsync(BUDGET_MS * 2);
    expect(marks).toEqual([['command_lifecycle', true]]);
    expect(over).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LONG_TOOL_MS * 10);
    expect(over).toHaveBeenCalledTimes(1);
  });

  it('starts the first-event clock afresh once a card is answered, and still cuts a silent worker after it', async () => {
    await whileStarting(async (t) => {
      const card = t.ask('7');
      await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
      t.asker.answer(card, 'allow');
      await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
      // The same answer again closes no card, so it gives no second clock.
      t.asker.answer(card, 'allow');
      await t.cutNext();
      expect((await t.running).error).toBe(SILENT_START);
    });
  });

  it('waits for the last of two cards up together, and gives a whole clock after it', async () => {
    await whileStarting(async (t) => {
      const [first, second] = [t.ask('7'), t.ask('7')];
      await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
      t.asker.answer(first, 'allow');
      await vi.advanceTimersByTimeAsync(BUDGET_MS / 2);
      t.asker.answer(second, 'allow');
      await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
      await t.cutNext();
    });
  });

  it('gives one clock for each card in a row that its own clock closed, and no more', async () => {
    await whileStarting(async (t) => {
      for (let card = 1; card <= 3; card += 1) {
        const up = t.ask('7');
        await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
        t.asker.answer(up, NO_CLIENT);
        await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
        expect(t.over).not.toHaveBeenCalled();
      }
      await t.cutNext();
    });
  });

  it('gives no clock for another task’s card', async () => {
    await whileStarting(async (t) => {
      const other = t.ask('8');
      await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
      t.asker.answer(other, 'allow');
      await t.cutNext();
    });
  });

  it.each(['seen', 'stop'] as const)('arms no first-event clock for a card answered after the start is over: %s', (end) => {
    let held = true;
    const quiet = startupWatch({}, BUDGET_MS, () => held);
    if (end === 'stop') quiet.stop();
    else quiet.seen({ type: 'text', text: 'on its way' });
    held = false;
    quiet.carded();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('expires silence while repeated vendor retries do not extend it', () => {
    const say = vi.fn();
    const quiet = turnWatch({}, BUDGET_MS, () => false, say);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      quiet.seen({ type: 'retry', reason: 'cannot connect', attempt, of: null, inMs: null });
      vi.advanceTimersByTime(BUDGET_MS / 3);
    }
    expect(quiet.fired()).toBe(true);
    expect(quiet.signal.aborted).toBe(true);
    expect(say).toHaveBeenCalledWith('selected model', 'cannot connect');
  });

  it('holds for a running tool then bounds silence after its result', () => {
    const quiet = turnWatch({}, BUDGET_MS, () => false, vi.fn());
    quiet.seen({ type: 'tool', id: 'call', name: 'Bash', input: {}, parent: null });
    vi.advanceTimersByTime(LONG_TOOL_MS);
    expect(quiet.fired()).toBe(false);
    quiet.seen({ type: 'result', id: 'call', tail: 'done', ok: true, lines: [] });
    cutAt(quiet, BUDGET_MS);
  });

  // A hold's end sends no event: counted from the look before, made a whole limit earlier, the worker was cut the
  // moment its card was answered or its turn on the model came.
  it('holds for a card, then gives a whole clock from the look that finds it answered', () => {
    const quiet = afterHold();
    vi.advanceTimersByTime(BUDGET_MS);
    expect(quiet.fired()).toBe(false);
    vi.advanceTimersByTime(BUDGET_MS);
    expect(quiet.signal.aborted).toBe(true);
  });

  it('counts the silence of a hold that ended from the work that follows it', () => {
    const quiet = afterHold();
    quiet.seen({ type: 'text', text: 'on with it' });
    cutAt(quiet, BUDGET_MS);
  });

  // The wait for a turn on the model is said as a retry: left standing, the next look said it as the vendor's.
  it('says nothing of a wait that ended, though no word follows until the turn is cut', () => {
    let held = true;
    const say = vi.fn(), quiet = turnWatch({}, LONG_TOOL_MS, () => held, say);
    quiet.seen({ type: 'retry', reason: WAITS_FOR_MODEL, attempt: null, of: null, inMs: null });
    vi.advanceTimersByTime(BUDGET_MS);
    held = false;
    quiet.seen({ type: 'unmodeled', kind: 'model turn', text: HAS_THE_MODEL });
    cutAt(quiet, LONG_TOOL_MS);
    expect(say).not.toHaveBeenCalled();
  });

  // A terminal worker's hook names no call id and sends no result: held by it, a dead session was never replaced.
  it('is not held by a tool its adapter never pairs with a result', () => {
    const quiet = turnWatch({}, BUDGET_MS, () => false, vi.fn());
    quiet.seen({ type: 'tool', id: '', name: 'Bash', input: {}, parent: null });
    vi.advanceTimersByTime(BUDGET_MS);
    expect(quiet.fired()).toBe(true);
  });

  it('resets on work and removes its timer when the leg ends', () => {
    const quiet = turnWatch({}, BUDGET_MS, () => false, vi.fn());
    vi.advanceTimersByTime(BUDGET_MS / 2);
    quiet.seen({ type: 'text', text: 'still making progress' });
    vi.advanceTimersByTime(BUDGET_MS / 2);
    expect(quiet.signal.aborted).toBe(false);
    quiet.stop();
    vi.advanceTimersByTime(LONG_TOOL_MS);
    expect(quiet.fired()).toBe(false);
  });

  it('recognizes actual usage rather than zero-token refusals', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const event = { type: 'usage', usage, contextTokens: null, costUsd: 0, model: null, window: null } as const;
    expect(hasWorked(event)).toBe(false);
    expect(hasWorked({ ...event, usage: { ...usage, input: 1 } })).toBe(true);
  });

  it.each(['silent', 'retry', 'vendor'])('recovers a silent rotated session with its saved work; activity=%s', async (activity) => {
    const store = freshStore(), bus = createBus(), seen: Stamped[] = [];
    bus.subscribe((event) => { seen.push(event); });
    store.ensureTask('7', 'continue the work', 'implement');
    const saved = emptyCheckpoint({ goal: 'finish', done: ['made model calls and saved work'], remaining: ['finish'] });
    const checkpoint = JSON.stringify(saved);
    store.updateTask('7', { checkpoint, state: 'running' });
    const worker: Worker = {
      id: 'rotated', capability: SCRIPTED, interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
      vendorWait: () => activity === 'vendor' ? { model: 'gpt-6.1-sol', since: 0 } : null,
      async *send(_input, signal) {
        if (activity !== 'silent') yield { type: 'retry', reason: 'awaiting first response', attempt: 1, of: null, inMs: null };
        yield* untilInterrupted(signal);
      },
    };
    const p = { ...progressFor(worker, 'gpt-6.1-sol'), prev: saved, rotations: 1 };
    const alerts = vi.fn();
    const running = leg({ store, bus }, p, { input: 'continue', onAlert: alerts });
    await vi.advanceTimersByTimeAsync(BUDGET_MS);
    if (activity === 'vendor') {
      const row = store.task('7');
      expect(row.ok && row.value?.lastAction).toContain('vendor: waiting for gpt-6.1-sol');
      expect(seen).toContainEqual(expect.objectContaining({ type: 'task.alert', wait: { kind: 'vendor', on: 'gpt-6.1-sol', wake: 'clock' } }));
    }
    if (activity !== 'silent') await vi.advanceTimersByTimeAsync(WORKER.turnTimeoutMs - BUDGET_MS);
    const result = await running;
    expect(result.timedOut).toBe(true);
    const recovered = fromCheckout(p, result);
    expect(recovered.leg.error).toBeNull();
    expect(recovered.paused.fresh).toBe(true);
    expect(recovered.paused.cp.done).toEqual(['made model calls and saved work']);
    expect(recovered.paused.cp.remaining[0]).toContain('Read git status, git diff and the commits');
    const again = fromCheckout({ ...p, prev: recovered.paused.cp }, result);
    expect(again.paused.cp.remaining).toEqual(recovered.paused.cp.remaining);
    expect(alerts).not.toHaveBeenCalled();
    expect(store.task('7')).toMatchObject({ ok: true, value: { checkpoint } });
    store.close();
  });
});
