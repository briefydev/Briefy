// What a task spends is counted as what is *paid for* (row 19, 2026-09-16), and a count of tokens stops nothing: billed
// money does (2026-12-15). A worker re-reads its whole context from the cache on every tool turn, and the vendor bills that
// read at a fraction of an uncached token, so seventy honest turns of a 50k context are no runaway.
import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { adapterOf, observe, reportWith, rowOf, toolEvent, type WorkerEvent } from '../evals/kit.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { emptyCheckpoint } from '../workers/report.js';
import { SCRIPTED } from '../evals/scripted.js';
import { codexUsage } from '../providers/codex-thread.js';
import { cachedInputRatio } from '../providers/models.js';
import { pricedIds } from '../providers/models-fixture.js';
import type { Usage } from '../providers/types.js';
import { err } from '../core/result.js';
import * as completionRequest from './task-completion.js';
import { spentOf } from './spend.js';

const CONTEXT = 1_000;

/** One leg that read far more tokens than the 3M cap a task used to die at, every one of them fresh input. */
const READS = 40_000_000;
const spender = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve({ type: 'usage', usage: { input: READS, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0, window: null, model: null } satisfies WorkerEvent);
      yield reportWith('did a thing', []);
    },
  SCRIPTED,
);

/** A worker that keeps every input it is sent and answers each with `answer`. */
const keeping = (sent: string[], answer: (input: string) => WorkerEvent): WorkerAdapter =>
  adapterOf(() => async function* (input: string): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    yield await Promise.resolve(answer(input));
  });

/** The owner's task #73: seventy tool turns, each 2k of fresh input over a 50k context read back from the cache and
 *  1k written to it, on a model the price table knows — its cheapest rung, named without spelling it (R18). */
const TURNS = 70;
const HONEST_TURN: Usage = { input: 2_000, output: 200, cacheRead: 50_000, cacheWrite: 1_000 };
const HONEST_CONTEXT = HONEST_TURN.input + HONEST_TURN.cacheRead + HONEST_TURN.cacheWrite;
const PRICED = pricedIds()[0] ?? '';
const honest = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      for (let i = 0; i < TURNS; i += 1) yield await Promise.resolve({ type: 'usage', usage: HONEST_TURN, contextTokens: HONEST_CONTEXT, costUsd: 0, window: null, model: PRICED } satisfies WorkerEvent);
      yield reportWith('did a thing', []);
    },
  SCRIPTED,
);

/** One task, start to finish, on the given worker: how it ended, and everything the bus saw. */
const ran = async (adapter: WorkerAdapter): Promise<{ readonly ended: string; readonly seen: readonly Stamped[] }> => {
  const { b, seen } = await observe(adapter);
  if (!b.runner) throw new Error('no runner');
  const outcome = await b.runner.run('1', 'do a thing', 'implement');
  await b.stop();
  return { ended: outcome.ok ? 'done' : outcome.error, seen };
};

const watchedSpend = async () => {
  const sent: string[] = [];
  const { b } = await observe(keeping(sent, () => reportWith('did a thing', [])));
  return { b, sent, refused: async () => {
    const outcome = await b.runner?.run('1', 'do a thing', 'implement');
    expect(outcome?.ok).toBe(false);
    return outcome?.ok === false ? outcome.error : '';
  } };
};

describe('what a task spends', () => {
  it('starts no worker turn when the ledger cannot be read', async () => {
    const { b, sent, refused } = await watchedSpend();
    const read = vi.spyOn(b.store, 'usage').mockReturnValue(err(new Error('ledger unavailable')));
    try {
      const failure = await refused();
      expect(failure).toContain('spend allowance unavailable');
      expect(sent).toHaveLength(0);
    } finally { read.mockRestore(); await b.stop(); }
  });

  it('dispatches no turn when spend changes after preparation and before send', async () => {
    const { b, sent, refused } = await watchedSpend();
    const original = completionRequest.turnRequest;
    const changed = vi.spyOn(completionRequest, 'turnRequest').mockImplementationOnce((...args) => {
      const prepared = original(...args);
      expect(b.store.addUsage({ taskId: '1', workerId: `${SCRIPTED.id}-1`, path: 'worker', role: 'builder', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 100 }).ok).toBe(true);
      return prepared;
    });
    try {
      const failure = await refused();
      expect(changed).toHaveBeenCalledOnce();
      expect(sent).toHaveLength(0);
      expect(rowOf(b, '1')?.legs ?? 0).toBe(0);
      expect(rowOf(b, '1')?.state).toBe('paused');
      expect(failure).toContain('day’s ceiling');
    } finally { changed.mockRestore(); await b.stop(); }
  });

  // 2026-12-15: 3M weighted tokens used to kill it, on a plan that billed nothing for them.
  it('runs a task to its report however many tokens it reads', async () => {
    const { ended, seen } = await ran(spender);
    expect([ended, seen.some((e) => e.type === 'task.alert' && e.kind === 'kill')]).toEqual(['done', false]);
  });

  // Owner, 2026-12-13: only money stops a task's work. Thirteen legs, each checkpoint naming the same failed attempt
  // again, used to be killed twice over — stuck three times on one failure, and past a twelve-leg cap.
  it('runs a task past thirteen legs that keep naming the same failure, to its report', async () => {
    const LEGS = 13;
    const sent: string[] = [];
    const adapter = keeping(sent, () => {
      // Every other checkpoint drops the attempt, so each one after names it as new again.
      const failed = sent.length % 2 === 1 ? ['tests time out'] : [];
      return sent.length > LEGS ? reportWith('did a thing', []) : { type: 'output', output: { ...emptyCheckpoint({ goal: 'do a thing', remaining: ['the rest of it'] }), failed_attempts: failed } };
    });
    const { ended, seen } = await ran(adapter);
    expect([ended, sent.length]).toEqual(['done', LEGS + 1]);
    expect(seen.filter((e) => e.type === 'task.alert' && e.kind === 'kill')).toHaveLength(0);
  });

  it('lets a healthy worker re-read its cache on every tool turn and report (row 19)', async () => {
    expect((await ran(honest)).ended).toBe('done');
  });

  it('weights a cache read at what the model bills it', () => {
    const ratio = cachedInputRatio(PRICED);
    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThan(1);
    // The raw reading is the same either way: the ledger's number does not move with the price.
    expect(spentOf(HONEST_TURN, ratio).raw).toBe(spentOf(HONEST_TURN, 1).raw);
    // A model the table has never priced gets its typical discount, never full weight by accident; a dated id
    // gets its own model's.
    expect(cachedInputRatio('some-model-nobody-priced')).toBe(cachedInputRatio(null));
    expect(cachedInputRatio(null)).toBeLessThan(1);
    expect(cachedInputRatio(null)).toBeGreaterThan(0);
    expect(cachedInputRatio(`${PRICED}-20260901`)).toBe(ratio);
  });

  it('counts a cache once, whichever way the vendor reports it (R20 review)', () => {
    // One vendor's input already includes what it read from cache; the other's does not. Summing both killed a turn
    // of 1.6M input — 1.5M of it cached — as 3.1M, over the budget on its first leg.
    const inclusive = codexUsage({ input_tokens: 1_600_000, output_tokens: 10, cached_input_tokens: 1_500_000, cache_write_input_tokens: 0, reasoning_output_tokens: 0 });
    expect(spentOf(inclusive, 1).raw).toBe(1_600_000);
    expect(spentOf(inclusive, 1).weighted).toBe(1_600_000);
    expect(spentOf({ input: 1_000, output: 10, cacheRead: 149_000, cacheWrite: 0 }, 1).raw).toBeGreaterThanOrEqual(149_000);
  });
});

// The 2026-10-16 usage accounting: a turn's tool calls are booked on the ledger row of the turn that made them, once,
// with the model that served it — a turn that ran no tool books a counted zero, never "not measured".
describe('the ledger row a worker’s turn books', () => {
  const TURN: Usage = { input: 100, output: 10, cacheRead: 40, cacheWrite: 0 };
  /** One billed turn, served by `model`. */
  const turn = (model: string | null): WorkerEvent => ({ type: 'usage', usage: TURN, contextTokens: CONTEXT, costUsd: 0, window: null, model });
  const switching = adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Read');
        yield toolEvent('Bash');
        yield await Promise.resolve(turn('model-a'));
        yield turn('model-b');
        yield toolEvent('Edit');
        yield turn(null);
        yield reportWith('did a thing', []);
      },
    SCRIPTED,
  );

  it('books each turn’s tool calls and the model that served it on its own row', async () => {
    const { b } = await observe(switching);
    await b.runner?.run('1', 'do a thing', 'implement');
    const rows = b.store.usage({ taskId: '1' });
    await b.stop();
    const booked = rows.ok ? rows.value.filter((r) => r.path === 'worker').map((r) => [r.model, r.toolCalls]) : [];
    // Every leg the runner sent it books its own three turns, once each.
    const PER_LEG = 3;
    expect(booked.length > 0 && booked.length % PER_LEG === 0).toBe(true);
    for (let at = 0; at < booked.length; at += PER_LEG) expect(booked.slice(at, at + PER_LEG)).toEqual([['model-a', 2], ['model-b', 0], ['', 1]]);
  });
});
