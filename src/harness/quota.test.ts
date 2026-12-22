// Why an adapter would take the next task, as its start says it (S152): a vendor's own signal as headroom, and our
// own spend in the metering window as tokens — never as a share of a plan it is not.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { QUOTA } from '../core/budgets.js';
import { createBus, stampedSchema } from '../core/events.js';
import { openStore } from '../memory/store.js';
import { capabilityNamed } from '../evals/kit.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { KEYS, useKeyRing } from '../providers/keys.js';
import { UNREACHABLE } from '../providers/retry.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { createSemaphore } from '../core/semaphore.js';
import { createGate } from './gate.js';
import { createQuota, quotaWaiting, retryQuota } from './quota.js';
import { NATIVE_REFUSED, usageUntil } from '../core/words.js';

const adapter: WorkerAdapter = { capability: capabilityNamed('codex', 'plan'), spawn: vi.fn() };

/** A quota over one codex adapter whose workers spent `input` tokens in the window so far. */
const spending = (input: number) => {
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  if (input > 0) store.value.addUsage({ taskId: '1', workerId: 'codex-1', path: 'worker', role: '', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
  const bus = createBus();
  return { bus, store: store.value, quota: createQuota([adapter], store.value, bus) };
};

const ID = adapter.capability.id;
const HOUR = 3_600_000;
/** The last words of a turn a plan's own CLI ended at the plan's limit. Its time is read nowhere: its reading, said just
 *  before, names the reset. */
const PLAN_LIMIT = "You've hit your session limit · resets 1:54pm (Asia/Calcutta)";
/** The vendor's own word on one window of the adapter's plan. */
const reading = (status: 'rejected' | 'allowed', resetsAt: number | null, window = 'five_hour') => ({ type: 'worker.quota', adapter: ID, status, utilization: null, resetsAt, window }) as const;

/** A quota nothing was spent on, on a clock the test moves. */
const clocked = () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const start = new Date(2026, 10, 24, 11, 0).getTime();
  vi.setSystemTime(start);
  const on = spending(0);
  onTestFinished(() => { on.store.close(); });
  return { ...on, start, at: (ms: number) => { vi.setSystemTime(start + ms); } };
};

describe('the reason a task starts on an adapter', () => {
  it('says our own spend in tokens where no vendor sent a signal, and keeps the placement score as it was', () => {
    const { quota } = spending(844_000);
    expect(quota.reason('codex')).toBe('844k tokens this window');
    expect(quota.reason('codex')).not.toMatch(/%|quota|headroom/u);
    expect(quota.load('codex')).toBeCloseTo(844_000 / 200_000);
  });

  it('says headroom where the vendor sent its own utilization', () => {
    const { bus, quota } = spending(844_000);
    bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: 0.25, resetsAt: null, window: 'five_hour' });
    expect(quota.reason('codex')).toBe('headroom 75%');
  });

  it('carries a status a newer build sent, and says it as it was sent', () => {
    const { bus, quota } = spending(0);
    const read = stampedSchema.safeParse({ type: 'worker.quota', adapter: 'codex', status: 'throttled', utilization: null, resetsAt: null, window: 'five_hour', seq: 1, at: 1 });
    expect(read.success).toBe(true);
    if (!read.success || read.data.type !== 'worker.quota') return;
    bus.emit(read.data);
    expect(quota.reason('codex')).toBe('quota throttled');
    // A word this build cannot act on holds nothing: only the vendor's own no does.
    expect([quota.load('codex'), quota.backoff(['codex']).ms]).toEqual([0, 0]);
    expect(stampedSchema.safeParse({ ...read.data, status: 7 }).success).toBe(false);
  });

  it('weighs an adapter by the window\'s own rows: the ledger before the window is never read (scale step 1)', () => {
    vi.useFakeTimers();
    try {
      const start = Date.parse('2026-10-20T00:00:00Z');
      vi.setSystemTime(start);
      const store = openStore(':memory:');
      if (!store.ok) throw store.error;
      const row = (input: number) => ({ taskId: '1', workerId: 'codex-1', path: 'worker', role: '', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      for (let i = 0; i < 50; i += 1) store.value.addUsage(row(1_000));
      vi.setSystemTime(start + 6 * 3_600_000);
      store.value.addUsage(row(844_000));
      const read: number[] = [];
      const usage = store.value.usage.bind(store.value);
      Object.assign(store.value, { usage: (f: Parameters<typeof usage>[0]) => { const rows = usage(f); read.push(rows.ok ? rows.value.length : -1); return rows; } });
      const quota = createQuota([adapter], store.value, createBus());
      expect(quota.load('codex')).toBeCloseTo(844_000 / 200_000);
      expect(read).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the window is unused where nothing was spent in it', () => {
    expect(spending(0).quota.reason('codex')).toBe('unused in the window');
  });

  // A dropped connection is no refusal either (2026-10-28: 44 drops on native Codex workers were the stream closing,
  // not a quota): holding the route would pause each task on a "refused more usage" card (`login-refused.ts`).
  it('leaves model capacity and a dropped connection out of adapter quota while still holding actual rate limits', () => {
    const { quota } = spending(0);
    for (const error of ['Selected model is at capacity. Please try a different model.', '529 overloaded', '{"type":"overloaded_error","message":"Overloaded"}', UNREACHABLE, 'stream disconnected before completion: websocket closed by server before response.completed']) {
      expect(quota.refused('codex', error)).toBe(false);
      expect(quota.backoff(['codex']).line).toBe('');
      expect(quota.load('codex')).toBe(0);
    }
  });

  // A failed task's words once held its route: a test that expected a 429, or docs about usage limits, paused the task
  // as a refusal and backed the adapter off.
  it('holds no route for what a failure says: only the vendor’s own signal, or a plan’s own limit line, is a refusal', () => {
    const { quota, bus } = spending(0);
    const said = ['the check failed: expected status 429 but received 200 in api.test.ts', 'tests failed: rate limiting middleware does not reject the 6th request', 'could not finish: the docs page on usage limits is missing a heading', '429 rate limited', 'Too Many Requests', 'quota exceeded for project', 'worker returned no report or checkpoint'];
    for (const error of said) {
      expect([error, quota.refused('codex', error), quota.backoff(['codex']).ms, quota.load('codex')]).toEqual([error, false, 0, 0]);
    }
    // The API's own 429, as its adapter heard it (`workers/adapter.ts rateLimited`): the failure it ended is a refusal.
    bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'rejected', utilization: null, resetsAt: null, window: 'rate limit' });
    expect(quota.refused('codex', 'the request failed')).toBe(true);
    expect(quota.backoff(['codex']).line).toContain('quota: waiting');
    // …until the vendor says it answers again.
    bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: null, resetsAt: null, window: 'rate limit' });
    expect([quota.refused('codex', '429 rate limited'), quota.backoff(['codex']).ms]).toEqual([false, 0]);
  });
});

it('waits out each reported usage cap and keeps the vendor’s named reset on the row', async () => {
  vi.useFakeTimers();
  const start = new Date(2026, 9, 28, 8, 52).getTime();
  const reset = new Date(2026, 10, 2, 13, 54).getTime();
  const stores: ReturnType<typeof spending>['store'][] = [];
  try {
    for (const [message, until, heard] of [
      ['Codex says included usage is unavailable. Check ChatGPT Settings → Usage and wait for its reset, then retry. Briefy has not switched to a key or another login.', start + 15_000, null],
      ["You've hit your usage limit. … try again at Nov 2nd, 2026 1:54 PM", reset, null],
      [PLAN_LIMIT, reset, reading('rejected', reset)],
    ] as const) {
      vi.setSystemTime(start);
      const { quota, bus, store } = spending(0);
      stores.push(store);
      const gate = createGate({ store, bus, quota, repo: '', slots: createSemaphore({ all: () => 1, here: () => 1 }), limits: () => DEFAULT_LIMITS, holds: () => 1, assign: { rank: () => [] } });
      const run = vi.fn<() => Promise<string | null>>().mockImplementationOnce(() => {
        if (heard !== null) bus.emit(heard);
        return Promise.resolve(message);
      }).mockResolvedValue(null);
      store.ensureTask('usage', 'wait for usage', 'investigate');
      const pending = retryQuota(quota, 'codex', { run, error: (error) => error, wait: () => gate.waitOutQuota('usage', ['codex']), stopped: () => false });
      await vi.advanceTimersByTimeAsync(0);
      const held = quota.backoff(['codex']);
      expect(held.ms).toBe(until - start);
      expect(quotaWaiting(held.line)).toBe(true);
      expect(store.task('usage')).toMatchObject({ ok: true, value: { state: 'queued', lastAction: held.line } });
      if (until === reset) {
        expect(held.line).toContain('resumes 2026-11-02 13:54');
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(run).toHaveBeenCalledTimes(1);
      }
      const step = Math.min(60_000, until - start);
      vi.setSystemTime(until - step);
      await vi.advanceTimersByTimeAsync(step - 1);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBeNull();
      expect(run).toHaveBeenCalledTimes(2);
      expect(quota.backoff(['codex']).ms).toBe(0);
    }
  } finally { for (const store of stores) store.close(); vi.useRealTimers(); }
});

/** 2026-10-30: the week's reset was named, then Briefy's own undated admission no cut it to a 5-minute retry and queued
 *  tasks started after five steps — 127 retries per task over 10.5 h. The dated admission, the kept reset and the whole
 *  wait are held here together: no start before the reset, one after. */
it('keeps a named weekly reset across an undated refusal, and a queued start waits it out whole', async () => {
  vi.useFakeTimers();
  const start = new Date(2026, 9, 30, 15, 51).getTime();
  const reset = new Date(2026, 10, 4, 14, 1).getTime();
  vi.setSystemTime(start);
  const { quota, bus, store } = spending(0);
  try {
    const gate = createGate({ store, bus, quota, repo: '', slots: createSemaphore({ all: () => 1, here: () => 1 }), limits: () => DEFAULT_LIMITS, holds: () => 1, assign: { rank: () => [] } });
    expect(quota.refused('codex', usageUntil(reset))).toBe(true);
    expect(quota.refused('codex', NATIVE_REFUSED.usage)).toBe(true);
    expect(quota.backoff(['codex'])).toMatchObject({ ms: reset - start, reset });
    store.ensureTask('queued', 'queued behind the week', 'investigate');
    let starts = 0;
    const waited = gate.waitOutQuota('queued', ['codex']).then(() => { starts += 1; });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(starts).toBe(0);
    vi.setSystemTime(reset);
    await vi.advanceTimersByTimeAsync(60_000);
    await waited;
    expect(starts).toBe(1);
  } finally { store.close(); vi.useRealTimers(); }
});

/** A quota whose vendor said no to the window for `ms`. */
const shutFor = (ms: number) => {
  const on = clocked();
  on.bus.emit(reading('rejected', on.start + ms));
  return on;
};

describe('a plan’s limit in its own CLI’s words', () => {
  it.each([
    PLAN_LIMIT,
    "You've hit your 5-hour limit · resets 2:30pm (Asia/Calcutta) · progress saved",
    "You've hit your weekly limit · resets Nov 28 at 2pm (Asia/Calcutta)",
    "You've hit your Acme limit · resets Nov 28 at 2pm (Asia/Calcutta)",
    "You've reached your weekly limit",
    "You're out of usage credits · resets 2:30pm (Asia/Calcutta)",
    "You're out of extra usage · resets 2:30pm (Asia/Calcutta)",
  ])('holds the adapter to the reset its reading named: %s', (words) => {
    const { quota, start } = shutFor(HOUR);
    expect(quota.refused(ID, words)).toBe(true);
    expect(quota.backoff([ID])).toMatchObject({ ms: HOUR, reset: start + HOUR });
  });

  // Only buying credits, raising the cap or choosing another model ends these: held as a window they were asked for ever.
  it.each([
    "You're out of usage credits. Switch to another model to continue.",
    "You've hit your monthly spend limit. Switch to another model to continue.",
    "You've hit your channel's monthly spend limit · resets Nov 28",
    'Your org is out of usage · contact your admin',
    'the worker read: You’ve hit your weekly limit',
  ])('is no window, and fails in its own words: %s', (words) => {
    const { quota } = shutFor(HOUR);
    expect(quota.refused(ID, words)).toBe(false);
  });

  it('never borrows the reset of a window that is open', () => {
    const { bus, quota, start } = clocked();
    bus.emit(reading('allowed', start + HOUR * 24 * 6, 'seven_day'));
    expect(quota.refused(ID, PLAN_LIMIT)).toBe(true);
    expect(quota.backoff([ID])).toMatchObject({ ms: 15_000, reset: null });
  });

  it.each([['at the reset it named', HOUR], ['five minutes after it was heard, where it named none', null]] as const)('ends a no %s', (_, named) => {
    const { bus, quota, start, at } = clocked();
    bus.emit(reading('rejected', named === null ? null : start + named));
    const ends = named ?? QUOTA.unnamedMs;
    at(ends - 1);
    expect([quota.load(ID), quota.reason(ID)]).toEqual([Number.POSITIVE_INFINITY, 'quota rejected']);
    at(ends);
    expect([quota.load(ID), quota.reason(ID)]).toEqual([0, 'unused in the window']);
  });
});

it('holds an API spend-limit refusal until the stated date, including plural limits', () => {
  vi.useFakeTimers();
  const start = Date.parse('2026-10-20T00:00:00Z');
  vi.setSystemTime(start);
  const spec = KEYS[0];
  if (spec === undefined) throw new Error('key spec missing');
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  try {
    const worker: WorkerAdapter = { capability: capabilityNamed(spec.worker, 'api'), spawn: vi.fn() };
    const quota = createQuota([worker], store.value, createBus());
    const reset = Date.parse('2026-11-01T00:00:00Z');
    expect(quota.refused(spec.worker, 'API Error: 400 You have reached your specified API usage limits. You will regain access on 2026-11-01')).toBe(true);
    expect(quota.load(spec.worker)).toBe(Number.POSITIVE_INFINITY);
    expect(quota.backoff([spec.worker]).ms).toBe(reset - start);
    vi.setSystemTime(new Date(reset - 1));
    expect(quota.load(spec.worker)).toBe(Number.POSITIVE_INFINITY);
    vi.setSystemTime(new Date(reset));
    expect(quota.backoff([spec.worker]).ms).toBe(0);
    expect(quota.load(spec.worker)).not.toBe(Number.POSITIVE_INFINITY);
    quota.refused(spec.worker, 'You have reached your specified API usage limits');
    expect(quota.backoff([spec.worker]).ms).toBe(Number.POSITIVE_INFINITY);
    expect(quota.backoff([spec.worker]).line).toContain('API spend limit reached');
  } finally { store.value.close(); useKeyRing(null); vi.useRealTimers(); }
});
