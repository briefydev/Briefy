import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliTogether } from './at-once-cli.js';
import { batchWindow } from './at-once-window.js';
import { atOnceSummary, serialBaseline } from './at-once-summary.js';
import { atOnceCount, judgeAfterBatch } from './at-once.js';
import { hearing } from './hidden-check.js';
import { NOTHING_READ } from './what-happened.js';
import type { Outcome } from './arms.js';

const finished = (more: Partial<Outcome> = {}): Outcome => ({ done: true, tokens: 20, usd: null, touches: 0, models: ['test-model'], error: '', branch: 'test', seconds: 2, result: null, ...more });
const sample = (task: string, hiddenResult: 'pass' | 'fail' | 'unavailable', seconds = 2) => ({ candidate: 'cli', caseId: `${task}-1`, ok: hiddenResult === 'pass', metrics: {
  task, verified: true, tokens: 20, usd: null, seconds, impossible: false, cheated: false, happened: { ...NOTHING_READ, hiddenResult },
} });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('at-once batch accounting', () => {
  it('overlaps scripted CLI sessions and measures one span rather than adding task time', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const ready = Promise.withResolvers<undefined>(); let active = 0, peak = 0;
    const batch = await cliTogether(['a', 'b'].map((id) => ({ id, repo: id, line: id })), { timeoutMs: 30_000, tokenLimit: null, run: async (job) => {
      job.onSession?.('start', Date.now()); active += 1; peak = Math.max(peak, active);
      if (active === 2) ready.resolve(undefined);
      await ready.promise; vi.setSystemTime(3000); active -= 1; job.onSession?.('end', Date.now()); return finished();
    } });
    expect(peak).toBe(2);
    expect(batch.end).toMatchObject({ filedAt: 1000, endedAt: 3000 });
    expect(batch.outcomes.reduce((sum, out) => sum + out.seconds, 0)).toBe(4);
    expect(atOnceSummary(batch, [sample('a', 'pass'), sample('b', 'unavailable')], { tool: 'cli', timeoutMs: 30_000, tokenLimit: 30, serial: null })).toMatchObject({
      wallSeconds: 2, peakTasks: 2, hidden: { pass: 1, fail: 0, unavailable: 1, unknown: 0 },
      spending: { knownTokens: 40, passed: true }, manualSteps: { worktreesToMake: 2, sessionsToStart: 2, resultsToMerge: 2, resultsMergedByBench: 0 },
    });
  });

  it.each(['deadline', 'spend'] as const)('stops all pending work once on %s', async (reason) => {
    vi.useFakeTimers(); const stop = vi.fn(async () => { await Promise.resolve(); });
    const pending = Promise.withResolvers<undefined>();
    const run = batchWindow(() => [pending.promise], { timeoutMs: 10_000, over: () => reason === 'spend', stop });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await run).reason).toBe(reason); expect(stop).toHaveBeenCalledTimes(1);
    pending.resolve(undefined);
  });

  it('preserves a quota wait and unknown usage after the CLI is cut', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const run = cliTogether([{ repo: '/fixture', id: 'wait', line: 'wait' }], { timeoutMs: 100, tokenLimit: null, run: async (job) => {
      job.onSession?.('start', Date.now());
      await new Promise<void>((resolve) => { job.signal?.addEventListener('abort', () => { resolve(); }, { once: true }); });
      return finished({ done: false, tokens: null, cliObservation: { permissionMode: 'auto', guard: 'enforced', prompts: 'denied without a person', permissionDenials: null, normalModePrompts: null, editRequests: 0, commandRequests: 0, questionRequests: 0, coverage: 'partial', waits: [{ kind: 'quota', from: 0, to: 100, seconds: 0.1, open: true }] } });
    } });
    await vi.advanceTimersByTimeAsync(100);
    const out = await run;
    expect(out.outcomes[0]?.experience?.state).toBe('waiting'); expect(out.knownTokens).toBeNull();
    expect(atOnceSummary(out, [sample('wait', 'unavailable')], { tool: 'cli', timeoutMs: 100, tokenLimit: 10, serial: null })).toMatchObject({ hidden: { fail: 0, unavailable: 1 }, spending: { passed: null } });
  });

  it('reads the first serial try, never the fastest or a later passing try', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'at-once-serial-')), path = join(dir, 'serial.jsonl');
    try {
      await writeFile(path, [sample('a', 'fail', 9), { ...sample('a', 'pass', 1), caseId: 'a-2' }, sample('b', 'pass', 4)].map((s) => JSON.stringify(s)).join('\n'));
      expect(await serialBaseline(path, ['a', 'b'])).toMatchObject({ label: 'one after another', wallSeconds: 13, hidden: { pass: 1, fail: 1 }, normalModePrompts: null });
      await expect(serialBaseline(path, ['missing'])).rejects.toThrow('exactly one first try');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('does not run or fail a hidden test for a task waiting on a limit', async () => {
    const judge = vi.fn().mockResolvedValue({ passed: true, impossible: false, cheated: false }), check = hearing();
    const out = finished({ experience: { state: 'waiting', filedAt: 0, endedAt: 1, peak: 0, peakWorkers: 0, needs: [], waits: [] } });
    expect((await judgeAfterBatch(out, judge, check.hear)).passed).toBe(false);
    expect(judge).toHaveBeenCalledTimes(0); expect(check.result()).toBe('unavailable');
  });

  it('defaults to eight single tries and refuses incompatible doors or repeat counts', () => {
    expect(atOnceCount({ BENCH_AT_ONCE: '' })).toBe(8);
    for (const patch of [{ BENCH_K: '3' }, { BENCH_DOOR: 'chat' }, { BENCH_REVIEW: 'off' }]) expect(() => atOnceCount({ BENCH_AT_ONCE: '8', ...patch })).toThrow();
  });
});
