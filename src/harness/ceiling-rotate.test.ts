import { expectNoTaskFailures, standInLeg } from './retry-fixture.js';
// A context at its ceiling hands over (g22, `rotation.ts`): the checkpoint saved before the next worker exists, that
// worker told the whole of it and none of the old transcript, one rotation however many alerts, a failed save that
// starts nothing, and a worker taken over that never acts again.
import { describe, expect, it, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import * as time from '../core/time.js';
import { adapterOf, capabilityNamed, CROWDED, observe, reportEvent, rowOf, untilEvent, type WorkerEvent } from '../evals/kit.js';
import { unjailed } from '../workers/jail.js';
import { emptyCheckpoint, type Checkpoint } from '../workers/report.js';
import type { Booted } from './boot.js';
import * as credit from './credit.js';
import { bootHarness } from './fixture.js';
import { ceilingOf } from './legs.js';
import { answerRunner } from './model-fixture.js';
import { sentBack, unusable } from './rotation.js';
import { spentOf } from './spend.js';
import * as workerAnswer from './worker-answer.js';

const PROSE = 'thinking aloud about the routes table';
const checkpoint = (over: Partial<Checkpoint>): WorkerEvent => ({ type: 'output', output: emptyCheckpoint({ goal: 'add auth', ...over }) });

/** Each spawn's inputs, in order: what every worker the task had was handed. */
type Spawns = string[][];
/** A worker per spawn whose `n`th leg overall (from 0) yields `legs[n]`, else a report. */
const scripted = (spawns: Spawns, legs: readonly (readonly WorkerEvent[])[]) => {
  let n = 0;
  return adapterOf(() => {
    const inputs: string[] = [];
    spawns.push(inputs);
    return async function* send(input: string) {
      inputs.push(input);
      const events = legs[n] ?? [reportEvent('added auth with jose')];
      n += 1;
      for (const e of events) yield await Promise.resolve(e);
    };
  });
};
/** Task 1 run until it ends or pauses — `given`: the spawns that were handed anything, read when asked. */
const run = async (legs: readonly (readonly WorkerEvent[])[], before?: (b: Booted) => void): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly given: () => Spawns }> => {
  const spawns: Spawns = [];
  const { b, seen } = await observe(scripted(spawns, legs));
  before?.(b);
  await b.runner?.run('1', 'add auth to the api', 'implement');
  return { b, seen, given: () => spawns.filter((s) => s.length > 0) };
};
const rotations = (seen: readonly Stamped[]): readonly Stamped[] => seen.filter((e) => e.type === 'worker.rotated');
/** Stopped, and held to the rotations it made, the workers it handed anything, and how it ended. */
const over = async (r: Awaited<ReturnType<typeof run>>, rotated: number, workers: number, ending: Stamped['type']): Promise<void> => {
  await r.b.stop();
  expect(rotations(r.seen)).toHaveLength(rotated);
  expect(r.given()).toHaveLength(workers);
  expect(r.seen.some((e) => e.type === ending)).toBe(true);
};

describe('a context at its ceiling', () => {
  // Owner's store, 2026-10-30: #3396 (g228), ceiling at 12:04:31, raw capacity failure at 12:05:32;
  // #3500 (g238), ceiling at 13:20:26, same failure at 13:20:31, both on the selected native model.
  // The alert read "173361 context tokens, past the 155040 ceiling: hand over rather than grow".
  it('retries capacity during the ceiling hand-over and pauses on the selected model and login', async () => {
    const h = bootHarness();
    const capacity = 'Selected model is at capacity. Please try a different model.';
    vi.spyOn(time, 'sleep').mockResolvedValue(undefined);
    vi.spyOn(credit, 'leasedCredit').mockResolvedValue({ attribution: 'none', coauthor: false });
    vi.spyOn(workerAnswer, 'headForAnswer').mockReturnValue({ stop: () => Promise.resolve() });
    standInLeg('add auth');
    const send = vi.fn(async function* (): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(send.mock.calls.length === 1 ? CROWDED : { type: 'error', message: capacity } satisfies WorkerEvent);
    });
    const lease = {
      worker: { id: 'builder', capability: capabilityNamed('codex-native', 'plan'), send, interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
      worktree: { path: '/stand-in', repo: '', base: '', branch: 'feat/auth' },
      adapter: 'codex-native', model: 'gpt-6.1-sol', taskId: '1', mode: 'investigate', jail: unjailed(), port: 0, warm: true,
    } as const;
    try {
      const { runner, acquire } = answerRunner(h, lease);
      const result = await runner.run('1', 'add auth', 'investigate');
      expect(result).toEqual(err(expect.stringContaining(`paused gpt-6.1-sol at capacity: ${capacity}`)));
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'paused', adapter: 'codex-native', model: 'gpt-6.1-sol' } });
      expect(h.seen.flatMap((e) => e.type === 'task.alert' && e.detail.includes('at capacity: retry') ? [e.detail] : [])).toEqual([
        'gpt-6.1-sol at capacity: retry 1/3',
        'gpt-6.1-sol at capacity: retry 2/3',
        'gpt-6.1-sol at capacity: retry 3/3',
      ]);
      expect(send).toHaveBeenCalledTimes(5);
      expect(acquire.mock.calls.map(([o]) => [o.adapter, o.model])).toEqual([['codex-native', 'gpt-6.1-sol']]);
      expectNoTaskFailures(h.seen);
    } finally {
      vi.restoreAllMocks();
      h.store.close();
    }
  });

  it('hands the next worker the whole checkpoint — done and decisions unchanged since the last one too — and none of the old prose', async () => {
    const before = { done: ['read the routes'], decisions: ['use jose'], remaining: ['wire the middleware'] };
    const r = await run([
      [{ type: 'text', text: PROSE }, checkpoint(before)],
      [CROWDED, checkpoint({ ...before, remaining: ['test the middleware'] })],
    ]);
    await over(r, 1, 2, 'task.done');
    const next = r.given()[1]?.[0] ?? '';
    for (const said of ['add auth', 'read the routes', 'use jose', 'test the middleware']) expect(next).toContain(said);
    expect(next).not.toContain(PROSE);
  });

  it('rotates once and starts one worker, however many alerts come in the leg and in the checkpoint ask', async () => {
    const r = await run([
      [CROWDED, CROWDED, CROWDED, { type: 'text', text: PROSE }],
      [CROWDED, CROWDED, checkpoint({ done: ['read the routes'], remaining: ['wire the middleware'] })],
    ]);
    await over(r, 1, 2, 'task.done');
    // The leg and the checkpoint ask, and nothing more, on the worker the alerts came from.
    expect(r.given()[0]).toHaveLength(2);
  });

  it('starts nothing on a checkpoint it could not save, says why, and goes on from that checkpoint at /resume', async () => {
    const restore: (() => void)[] = [];
    const { b, seen, given } = await run([[CROWDED, checkpoint({ done: ['read the routes'], remaining: ['wire the middleware'] })]], (booted) => {
      const original = booted.store.updateTask.bind(booted.store);
      const spy = vi.spyOn(booted.store, 'updateTask').mockImplementation((id, patch) => ('checkpoint' in patch ? err(new Error('disk full')) : original(id, patch)));
      restore.push(() => { spy.mockRestore(); });
    });
    expect(rotations(seen)).toEqual([]);
    expect(given()).toHaveLength(1);
    expect(given()[0]).toHaveLength(1);
    expect(seen.flatMap((e) => (e.type === 'task.paused' ? [e.why] : []))).toEqual([expect.stringContaining('could not be saved: disk full')]);
    for (const r of restore) r();
    const done = untilEvent(b, (e) => e.type === 'task.done');
    expect((await b.tasks.resume('1')).ok).toBe(true);
    await done;
    // Saved again at the resume: the row holds the checkpoint the failed save kept.
    expect(rowOf(b, '1')?.checkpoint).toContain('wire the middleware');
    await b.stop();
    expect(rotations(seen)).toEqual([]);
    expect(given()).toHaveLength(2);
    expect(given()[0]).toHaveLength(1);
    for (const said of ['add auth', 'read the routes', 'wire the middleware']) expect(given()[1]?.[0]).toContain(said);
  });

  it('sends nothing to the next worker when the task is stopped as it takes over', async () => {
    const r = await run([[CROWDED, checkpoint({ remaining: ['wire the middleware'] })]], (booted) => {
      booted.bus.subscribe((e) => { if (e.type === 'worker.rotated') booted.tasks.kill(e.taskId); });
    });
    await over(r, 1, 1, 'task.failed');
    expect(r.seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []))).toEqual([expect.stringContaining('killed by you')]);
  });

  // The ask after each push is billed on the ledger, and its spend went to no budget: two pushes' asks let a task run on
  // past the budget its ledger already read. The legs spend little, so the rate that closes a task near its cap
  // (`watch.ts nearCap`) never fires, and only the second ask, counted, crosses the budget.
  it('counts the checkpoint ask after each push in the task budget once, and the kill reads the ledger’s sum', async () => {
    const little = 1_000;
    const spending = (input: number): WorkerEvent => ({ type: 'usage', usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 900, costUsd: 0, window: 1000, model: null });
    const r = await run([
      [spending(little), { type: 'text', text: PROSE }],
      [spending(little), checkpoint({ remaining: ['wire the middleware'] })],
      [spending(little), { type: 'text', text: PROSE }],
      [spending(KILL.maxTaskTokens - 3 * little + 1), checkpoint({ remaining: ['test the middleware'] })],
    ]);
    const rows = r.b.store.usage({ taskId: '1' });
    await over(r, 1, 2, 'task.failed');
    const ledger = rows.ok ? rows.value.filter((u) => u.path === 'worker').reduce((n, u) => n + spentOf(u, 1).weighted, 0) : 0;
    expect(ledger).toBe(KILL.maxTaskTokens + 1);
    expect(r.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kill' ? [e.detail] : []))).toEqual([expect.stringContaining(`${String(ledger)} weighted tokens spent: over the task budget`)]);
    expect(r.seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []))).toEqual([expect.stringContaining('over the task budget')]);
  });

  it('takes a report sent back while the ceiling was pending to the next worker, never the same session', async () => {
    const r = await run([[CROWDED, { type: 'text', text: PROSE }], [reportEvent('I added auth')]]);
    await over(r, 1, 2, 'task.done');
    const [first] = rotations(r.seen);
    expect(first?.type === 'worker.rotated' && first.to !== first.from).toBe(true);
    expect(r.given()[0]).toHaveLength(2);
    const next = r.given()[1]?.[0] ?? '';
    expect(next).toContain('I added auth');
    expect(next).toContain('the verifier sent the last report back');
    expect(next).not.toContain(PROSE);
  });
});

// The push mid-leg and the decision at the checkpoint read one ceiling (`ceilingOf`, R7): SCRIPTED's 100k window
// when the leg names none, the named one under the 200k cap otherwise.
const WINDOWS = [
  { named: null, ceiling: 60_000 },
  { named: 1_000_000, ceiling: 200_000 },
  { named: 150_000, ceiling: 90_000 },
] as const;

describe('the ceiling a leg is held to', () => {
  it('is the named window’s share under 200k, and the fallback’s for a window that is null or no positive number', () => {
    for (const { named, ceiling } of WINDOWS) expect(ceilingOf(named, 100_000)).toBe(ceiling);
    for (const named of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(ceilingOf(named, 100_000)).toBe(60_000);
  });

  for (const { named, ceiling } of WINDOWS) {
    it(`agrees between the push and the checkpoint on either side of ${String(ceiling)}, on the first session and the fresh one (window ${String(named)})`, async () => {
      const at = (contextTokens: number, window: number | null = named): WorkerEvent => ({ type: 'usage', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens, costUsd: 0, window, model: null });
      const r = await run([
        // At the ceiling, then a usage that names no window (a turn cut short): no push, and the worker's own
        // checkpoint goes on in place — measured against the window named, never the fallback.
        [at(ceiling), at(ceiling, null), checkpoint({ remaining: ['wire the middleware'] })],
        // One past it: the push, and the ask's checkpoint rotates.
        [at(ceiling + 1), at(ceiling + 1, null), { type: 'text', text: PROSE }],
        [at(ceiling + 1), at(ceiling + 1, null), checkpoint({ remaining: ['test the middleware'] })],
        // The fresh session at the ceiling: no push, and in place again.
        [at(ceiling), at(ceiling, null), checkpoint({ remaining: ['ship it'] })],
      ]);
      await over(r, 1, 2, 'task.done');
      expect(r.seen.filter((e) => e.type === 'task.alert' && e.kind === 'ceiling')).toHaveLength(1);
      expect(r.given().map((s) => s.length)).toEqual([3, 2]);
    });
  }
});

describe('what a rotation goes on from', () => {
  it('refuses a checkpoint naming neither the planned work nor anything left', () => {
    expect(unusable(emptyCheckpoint())).toBe('its checkpoint named neither the planned work nor what is left');
    expect(unusable(emptyCheckpoint({ goal: '  ' }))).toBe('its checkpoint named neither the planned work nor what is left');
    expect(unusable(emptyCheckpoint({ goal: 'add auth' }))).toBe('');
    expect(unusable(emptyCheckpoint({ remaining: ['wire it'] }))).toBe('');
  });

  it('keeps what the last checkpoint held and adds the sent-back report and its note', () => {
    const prev = emptyCheckpoint({ goal: 'add auth', done: ['read the routes'], decisions: ['use jose'], remaining: ['wire it'], open_questions: ['which header?'] });
    const report = reportEvent('added auth');
    const leg = { output: report.type === 'output' ? report.output : null, contextTokens: 900, window: 1000 };
    expect(sentBack({ line: 'add auth to the api', prev }, leg, 'name the header')).toEqual({
      cp: { ...prev, done: ['read the routes', 'added auth'], remaining: ['the verifier sent the last report back: name the header', 'wire it'], open_questions: [] },
      contextTokens: 900,
      window: 1000,
    });
    expect(sentBack({ line: 'add auth to the api', prev: null }, { output: null, contextTokens: null, window: null }, 'again').cp).toMatchObject({ goal: 'add auth to the api', done: [], remaining: ['the verifier sent the last report back: again'] });
  });
});

// #1517, 2026-10-23: 11 hand-overs in 55 min, each fresh worker full within 2–10 min, until the leg cap failed it — ~45
// min and their tokens after it was plain the hand-over was not keeping the context small. Three hand-overs, each inside
// KILL.quickRotationMs of the one before, pause the task with why; the checkpoint is saved, and /resume goes on from it.
describe('hand-overs that come too fast', () => {
  it('pauses the task at the third, saying why, with no fresh worker after it', async () => {
    const legs = Array.from({ length: 4 }, (_, n) => [CROWDED, checkpoint({ done: [`part ${String(n)}`], remaining: ['the rest'] })]);
    const r = await run(legs);
    await r.b.stop();
    expect(rotations(r.seen)).toHaveLength(KILL.quickRotations - 1);
    expect(r.given()).toHaveLength(KILL.quickRotations);
    expect(r.seen.flatMap((e) => (e.type === 'task.paused' ? [e.why] : []))).toEqual([expect.stringContaining('fresh workers in a row each filled their context')]);
  });
});
