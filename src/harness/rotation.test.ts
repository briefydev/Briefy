import { expectNoTaskFailures, standInLeg } from './retry-fixture.js';
// A served model that changes under the task hands over (g22, `rotation.ts`), as a switch does: the checkpoint saved
// before the next worker exists, that worker told the whole of it and none of the old transcript, one rotation however
// many alerts, a failed save that starts nothing, and a worker taken over that never acts again. A full context hands
// nothing over: the CLI compacts its own session, and the worker's own words never do (owner, 2026-12-13).
import { describe, expect, it, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import * as time from '../core/time.js';
import { adapterOf, capabilityNamed, MODEL_MOVED, observe, reportEvent, rowOf, untilEvent, type WorkerEvent } from '../evals/kit.js';
import { unjailed } from '../workers/jail.js';
import { emptyCheckpoint, type Checkpoint } from '../workers/report.js';
import type { Booted } from './boot.js';
import * as credit from './credit.js';
import { bootHarness } from './fixture.js';
import { answerRunner } from './model-fixture.js';
import { sentBack, unusable } from './rotation.js';
import { spentOf } from './spend.js';
import * as workerAnswer from './worker-answer.js';

const PROSE = 'thinking aloud about the routes table';
/** Prose that used to restart a session as "agreeing, not thinking". */
const FLATTERING: WorkerEvent = { type: 'text', text: 'You’re absolutely right, and you are completely right.' };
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

describe('a rotation on a served model that moved', () => {
  // Owner's store, 2026-10-30: #3396 (g228) and #3500 (g238) met a raw capacity failure in the hand-over's checkpoint
  // ask, both on the selected native model.
  it('retries capacity during the hand-over and pauses on the selected model and login', async () => {
    const h = bootHarness();
    const capacity = 'Selected model is at capacity. Please try a different model.';
    vi.spyOn(time, 'sleep').mockResolvedValue(undefined);
    vi.spyOn(credit, 'leasedCredit').mockResolvedValue({ attribution: 'none', coauthor: false });
    vi.spyOn(workerAnswer, 'headForAnswer').mockReturnValue({ stop: () => Promise.resolve() });
    standInLeg('add auth');
    const send = vi.fn(async function* (): AsyncGenerator<WorkerEvent> {
      for (const e of send.mock.calls.length === 1 ? MODEL_MOVED : [{ type: 'error', message: capacity } satisfies WorkerEvent]) yield await Promise.resolve(e);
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
      [...MODEL_MOVED, checkpoint({ ...before, remaining: ['test the middleware'] })],
    ]);
    await over(r, 1, 2, 'task.done');
    const next = r.given()[1]?.[0] ?? '';
    for (const said of ['add auth', 'read the routes', 'use jose', 'test the middleware']) expect(next).toContain(said);
    expect(next).not.toContain(PROSE);
  });

  it('rotates once and starts one worker, however many alerts come in the leg and in the checkpoint ask', async () => {
    const r = await run([
      [...MODEL_MOVED, ...MODEL_MOVED, ...MODEL_MOVED, { type: 'text', text: PROSE }],
      [...MODEL_MOVED, ...MODEL_MOVED, checkpoint({ done: ['read the routes'], remaining: ['wire the middleware'] })],
    ]);
    await over(r, 1, 2, 'task.done');
    // The leg and the checkpoint ask, and nothing more, on the worker the alerts came from.
    expect(r.given()[0]).toHaveLength(2);
  });

  it('starts nothing on a checkpoint it could not save, says why, and goes on from that checkpoint at /resume', async () => {
    const restore: (() => void)[] = [];
    const { b, seen, given } = await run([[...MODEL_MOVED, checkpoint({ done: ['read the routes'], remaining: ['wire the middleware'] })]], (booted) => {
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
    const r = await run([[...MODEL_MOVED, checkpoint({ remaining: ['wire the middleware'] })]], (booted) => {
      booted.bus.subscribe((e) => { if (e.type === 'worker.rotated') booted.tasks.kill(e.taskId); });
    });
    await over(r, 1, 1, 'task.failed');
    expect(r.seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []))).toEqual([expect.stringContaining('killed by you')]);
  });

  // The ask after each alert is billed on the ledger, and its spend went to no budget: two alerts' asks let a task run on
  // past the budget its ledger already read. The legs spend little, so the rate that closes a task near its cap
  // (`watch.ts nearCap`) never fires, and only the second ask, counted, crosses the budget.
  it('counts the checkpoint ask after each alert in the task budget once, and the kill reads the ledger’s sum', async () => {
    const little = 1_000;
    const spending = (input: number): WorkerEvent => ({ type: 'usage', usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 900, costUsd: 0, window: 1000, model: null });
    const r = await run([
      [spending(little), ...MODEL_MOVED],
      [spending(little), checkpoint({ remaining: ['wire the middleware'] })],
      [spending(little), ...MODEL_MOVED],
      [spending(KILL.maxTaskTokens - 3 * little + 1), checkpoint({ remaining: ['test the middleware'] })],
    ]);
    const rows = r.b.store.usage({ taskId: '1' });
    await over(r, 1, 2, 'task.failed');
    const ledger = rows.ok ? rows.value.filter((u) => u.path === 'worker').reduce((n, u) => n + spentOf(u, 1).weighted, 0) : 0;
    expect(ledger).toBe(KILL.maxTaskTokens + 1);
    expect(r.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kill' ? [e.detail] : []))).toEqual([expect.stringContaining(`${String(ledger)} weighted tokens spent: over the task budget`)]);
    expect(r.seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []))).toEqual([expect.stringContaining('over the task budget')]);
  });

  it('takes a report sent back while the hand-over was pending to the next worker, never the same session', async () => {
    const r = await run([[...MODEL_MOVED, { type: 'text', text: PROSE }], [reportEvent('I added auth')]]);
    await over(r, 1, 2, 'task.done');
    const [first] = rotations(r.seen);
    expect(first?.type === 'worker.rotated' && first.to !== first.from).toBe(true);
    expect(r.given()[0]).toHaveLength(2);
    const next = r.given()[1]?.[0] ?? '';
    expect(next).toContain('I added auth');
    expect(next).toContain('the verifier sent the last report back');
    expect(next).not.toContain(PROSE);
  });

  // Owner, 2026-12-13: what the worker says never stops or restarts it. "You're absolutely right" three times in a leg,
  // and again in the next, used to restart the session as agreeing rather than thinking.
  it('restarts no session for what its worker says, and the task reports', async () => {
    const r = await run([
      [FLATTERING, FLATTERING, FLATTERING, checkpoint({ done: ['read the routes'], remaining: ['wire the middleware'] })],
      [FLATTERING, FLATTERING, FLATTERING, checkpoint({ done: ['read the routes'], remaining: ['test the middleware'] })],
    ]);
    await over(r, 0, 1, 'task.done');
    expect(r.given()[0]).toHaveLength(3);
    expect(r.seen.filter((e) => e.type === 'task.alert' && (e.kind === 'trajectory' || e.kind === 'kill'))).toEqual([]);
  });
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
