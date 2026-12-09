// **What the ledger's rows add up to, and the words that say it** (the 2026-10-16 usage accounting): every row once,
// by kind and by the model that served it; tool calls nobody counted said apart from a counted zero; and the owner's
// baseline beside what was measured, a sample nobody took said to be unavailable rather than read as nothing.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { taskBudgetEvidence, taskBudgetFile } from '../../scripts/task-budget.mjs';
import { seedStore } from '../memory/fixture.js';
import { openStore, type Store } from '../memory/store.js';
import { cachedInputRatio, pricedIds, shortOf } from '../providers/models.js';
import type { UsageRow } from '../memory/store.js';
import { callsUnreported, comparisonLines, SAMPLE_KEYS, usageLines, usageShort, usageTotals, type Sample, type SampleKey, type UsageTotals } from './spend-usage.js';
import { preparedDone } from './completion-fixture.js';
import { ok } from '../core/result.js';

type Booked = Pick<UsageRow, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'model' | 'toolCalls' | 'cacheKnown'>;
const row = (o: Partial<Booked>): Booked => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: '', toolCalls: null, ...o });

const totals = (rows: readonly Booked[]): UsageTotals => {
  const summed = usageTotals(rows);
  if (!summed.ok) throw summed.error;
  return summed.value;
};

const ALL_UNAVAILABLE: Readonly<Record<SampleKey, Sample>> = { mergedChange: { unavailable: 'no change merged' }, smallFix: { unavailable: 'no small fix finished' }, handover: { unavailable: 'no task used anything' }, codexCache: { unavailable: 'no Codex turn read anything' }, unrelatedRed: { unavailable: 'nothing counts it' } };

describe('read-only task-budget evidence', () => {
  const window = { repo: '/measurement-fixture', until: Date.parse('2030-01-08T00:00:00Z') };
  const completed = (store: Store, id: string, patch: Parameters<Store['updateTask']>[1] = {}, at = window.until - 1): void => {
    const filed = store.ensureTask(id, 'measurement fixture, not an exported task', 'implement');
    if (!filed.ok) throw filed.error;
    const { state, ...metadata } = patch;
    const done = preparedDone(store, id, { repo: window.repo, ...metadata })(at);
    if (!done.ok) throw done.error;
    if (state !== undefined && state !== 'done') {
      const updated = store.updateTask(id, { state });
      if (!updated.ok) throw updated.error;
    }
  };
  const used = (store: Store, id: string, input: number, patch: Partial<UsageRow> = {}): void => {
    const wrote = store.addUsage({ taskId: id, workerId: 'fixture', path: 'worker', role: 'builder', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, ...patch });
    if (!wrote.ok) throw wrote.error;
  };

  it('measures the exact completion population and all its worker usage with served-model weights', () => {
    const store = seedStore([]);
    try {
      for (const id of ['1', '2', '3', '4', '5']) completed(store, id, id === '2' ? { state: 'merged', tokensSpent: 2_500_000 } : id === '3' ? { tokensSpent: 900_000 } : {});
      used(store, '1', 100_000);
      used(store, '2', 2_000_000);
      used(store, '3', 2_100_000);
      for (const ratio of [0.05, 0.1]) {
        const model = pricedIds().find((id) => cachedInputRatio(id) === ratio);
        if (model === undefined) throw new Error('fixture needs both dated cache price weights');
        used(store, '4', 1_000_000, { model, cacheRead: 1_000_000 });
      }
      used(store, '1', 10_000_000, { role: 'tester' });
      used(store, '1', 10_000_000, { path: 'front' });
      completed(store, 'old', {}, window.until - 7 * 24 * 60 * 60 * 1000 - 1);
      completed(store, 'end', {}, window.until);
      completed(store, 'start', {}, window.until - 7 * 24 * 60 * 60 * 1000);
      completed(store, 'other-repo', { repo: '/another-repo' });
      completed(store, 'investigate', { mode: 'investigate' });
      completed(store, 'failed', { state: 'failed' });
      completed(store, 'room', { room: 'interactive-session' });
      completed(store, 'resumed');
      completed(store, 'resumed', {}, window.until);
      completed(store, '3414', { state: 'failed', legs: 13, checkpoint: 'fixture remaining work' });
      used(store, '3414', 3_010_000);
      store.appendEvent({ type: 'task.failed', taskId: '3414', message: 'fixture keep failure; not an exported reason', at: window.until - 1, seq: store.lastSeq() + 1 });
      store.ensureTask('no-completion', 'fixture', 'implement');
      expect(store.updateTask('no-completion', { repo: window.repo }).ok).toBe(true);
      // A historical finished row without its event is a reader fixture, never a permitted write.
      const report = taskBudgetEvidence({ ...store, tasksIn: (repo) => {
        const read = store.tasksIn(repo);
        return read.ok ? ok({ ...read.value, rows: read.value.rows.map((row) => row.id === 'no-completion' ? { ...row, state: 'done' as const } : row) }) : read;
      } }, window);
      expect(report).toMatchObject({
        fromInclusive: '2030-01-01T00:00:00.000Z', untilExclusive: '2030-01-08T00:00:00.000Z',
        eligible: 6, measured: 4, median: 150_000, p90: 2_100_000, above2M: 1,
        missingUsage: ['5', 'start'], missingCompletion: ['no-completion'],
        // The watch's own count, as the budget reads it, beside the ledger's re-weighting: never a row it did not count.
        budgetCount: { measured: 2, median: 900_000, p90: 2_500_000, above2M: 1, uncounted: ['1', '4', '5', 'start'] },
      });
      expect(report.tasks.map((task) => [task.id, task.weightedTokens])).toEqual([
        ['1', 100_000], ['2', 2_000_000], ['3', 2_100_000], ['4', 150_000], ['5', null], ['start', null],
      ]);
      expect(report.failures.find((task) => task.id === '3414')).toMatchObject({
        legs: 13, weightedTokens: 3_010_000, checkpoint: 'fixture remaining work',
        events: [{ type: 'task.failed', message: 'fixture keep failure; not an exported reason' }],
      });
    } finally {
      store.close();
    }
  });

  it('keeps unavailable statistics null, reads an existing file unchanged, and never creates a missing store', () => {
    const parent = join(process.cwd(), '.budget-handoff');
    mkdirSync(parent, { recursive: true });
    const dir = mkdtempSync(join(parent, 'measurement-'));
    const file = join(dir, 'fixture.sqlite');
    try {
      const store = openStore(file);
      if (!store.ok) throw store.error;
      store.value.close();
      const before = readFileSync(file);
      expect(taskBudgetFile(file, window)).toMatchObject({
        source: file, eligible: 0, measured: 0, median: null, p90: null, above2M: 0,
        failures: [{ id: '3162', unavailable: 'task row missing' }, { id: '3204', unavailable: 'task row missing' }, { id: '3294', unavailable: 'task row missing' }, { id: '3387', unavailable: 'task row missing' }, { id: '3414', unavailable: 'task row missing' }],
      });
      expect(readFileSync(file)).toEqual(before);
      const missing = join(dir, 'missing.sqlite');
      expect(() => taskBudgetFile(missing, window)).toThrow();
      expect(existsSync(missing)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the usage of some ledger rows', () => {
  // A task that ran three rounds on two models: the second round switched to the smaller model and back.
  const ROUNDS = [
    row({ model: 'opus', input: 1000, output: 100, cacheRead: 800, cacheWrite: 50, toolCalls: 2 }),
    row({ model: 'haiku', input: 300, output: 30, cacheRead: 0, cacheWrite: 0, toolCalls: 0 }),
    row({ model: 'opus', input: 2000, output: 200, cacheRead: 1500, cacheWrite: 0, toolCalls: 5 }),
  ];

  it('sums every row exactly once, by kind and by the model that served it, models in name order', () => {
    const t = totals(ROUNDS);
    expect(t.turns).toBe(3);
    expect(t.tokens).toEqual({ input: 3300, output: 330, cacheRead: 2300, cacheWrite: 50 });
    expect(t.byModel).toEqual([
      { model: 'haiku', input: 300, output: 30, cacheRead: 0, cacheWrite: 0, turns: 1 },
      { model: 'opus', input: 3000, output: 300, cacheRead: 2300, cacheWrite: 50, turns: 2 },
    ]);
    // The per-model rows add back up to the whole: nothing counted twice, nothing dropped.
    expect(t.byModel.reduce((n, m) => n + m.input + m.output + m.cacheRead + m.cacheWrite, 0)).toBe(3300 + 330 + 2300 + 50);
    expect(t.toolCalls).toEqual({ count: 7, measured: 3, rows: 3 });
    // The input side of each row is the larger of input and cache read, plus the cache written.
    expect(t.cache).toEqual({ read: 2300, inputSide: 1050 + 300 + 2000, hitTurns: 2 });
  });

  it('says the kinds, the tool calls, the cache hits with their denominator, and a line per model', () => {
    expect(usageLines(totals(ROUNDS))).toEqual([
      '3k in · 330 out · 2k cache read · 50 cache write over 3 turns',
      '7 tool calls over 3 turns',
      'cache hits: 2k of 3k input-side tokens read from cache (69%) · 2 of 3 turns read from cache',
      'haiku · 300 in · 30 out · 0 cache read · 0 cache write over 1 turn',
      'opus · 3k in · 300 out · 2k cache read · 50 cache write over 2 turns',
    ]);
    // A vendor's full name is said as the picker says it (`models.ts shortOf`), never the id the ledger kept.
    const full = pricedIds().find((id) => shortOf(id) !== id) ?? '';
    expect(usageLines(totals([row({ input: 5, model: full })])).at(-1)).toBe(`${shortOf(full)} · 5 in · 0 out · 0 cache read · 0 cache write over 1 turn`);
    expect(shortOf(full)).not.toBe(full);
  });

  // First-time walk, 2026-11-28: a report said "cache counts are incomplete" and "usage incomplete — <a raw call id>: …"
  // for a call it never made. Said once, in plain words; the cache line goes only where some cache was not reported.
  it('says unknown usage once, in plain words with no id, and keeps the cache line where every cache was reported', () => {
    const calls = usageLines({ ...totals(ROUNDS), incomplete: callsUnreported(1) });
    expect(calls.at(-1)).toBe('some usage is unknown: 1 model call did not report its usage — the totals above may be low');
    expect(calls.filter((l) => l.includes('unknown'))).toHaveLength(1);
    expect(calls).toContain('cache hits: 2k of 3k input-side tokens read from cache (69%) · 2 of 3 turns read from cache');
    const cache = usageLines(totals([row({ input: 5, cacheKnown: false })]));
    expect(cache.some((l) => l.startsWith('cache hits'))).toBe(false);
    expect(cache.filter((l) => l.includes('unknown'))).toEqual(['some usage is unknown: cache counts are unknown for some recorded usage — the totals above may be low']);
  });

  it('says a counted zero as a count, and tool calls nobody counted as not measured', () => {
    expect(usageLines(totals([row({ input: 5, toolCalls: 0 })]))[1]).toBe('0 tool calls over 1 turn');
    expect(usageLines(totals([row({ input: 5 }), row({ input: 5 })]))[1]).toBe('tool calls not measured on any of 2 turns');
    expect(usageLines(totals([row({ input: 5, toolCalls: 4 }), row({ input: 5 })]))[1]).toBe('4 tool calls over the 1 of 2 turns that counted them — 1 not measured');
  });

  it('names the rows that named no model, and says a turn with no input side has no cache rate', () => {
    const lines = usageLines(totals([row({ output: 9 })]));
    expect(lines[2]).toBe('cache hits: no input-side tokens to read from cache over 1 turn');
    expect(lines[3]).toBe('model not recorded · 0 in · 9 out · 0 cache read · 0 cache write over 1 turn');
  });

  it('says nothing recorded rather than an empty list', () => {
    expect(usageLines(totals([]))).toEqual(['no usage recorded']);
    expect(usageShort(totals([]))).toBe('no usage recorded');
  });

  // Walk 6, 2026-11-29: a driven tab's report said "no usage recorded" of a turn that ran on the developer's own plan.
  it('says a tab you drive is not counted, on both the short row and the full lines', () => {
    const driven: UsageTotals = { ...totals([]), driven: true };
    expect(usageLines(driven)).toEqual(['not counted — Briefy does not meter a tab you drive']);
    expect(usageShort(driven)).toBe('not counted — Briefy does not meter a tab you drive');
  });

  it('refuses a row that is not a count, rather than a total with a hole in it', () => {
    const negative = usageTotals([row({ input: 5 }), row({ output: -1 })]);
    expect(!negative.ok && negative.error.message).toBe('ledger row 2 has output -1, not a count of tokens');
    const nan = usageTotals([row({ cacheRead: Number.NaN })]);
    expect(!nan.ok && nan.error.message).toBe('ledger row 1 has cacheRead NaN, not a count of tokens');
    const tools = usageTotals([row({ toolCalls: 1.5 })]);
    expect(!tools.ok && tools.error.message).toBe('ledger row 1 has 1.5 tool calls, not a count');
  });

  it('says the same rows the same way however the ledger ordered them, every time', () => {
    const once = usageLines(totals(ROUNDS));
    expect(usageLines(totals(ROUNDS))).toEqual(once);
    expect(usageLines(totals([...ROUNDS].reverse()))).toEqual(once);
  });
});

describe('the owner’s baseline beside what was measured', () => {
  const MEASURED: Readonly<Record<SampleKey, Sample>> = {
    mergedChange: { total: 3_000_000, of: 2 },
    smallFix: { total: 400_000, of: 1 },
    handover: { total: 3, of: 4 },
    codexCache: { total: 600, of: 1000 },
    unrelatedRed: { unavailable: 'nothing counts it' },
  };
  const BASELINE = { date: '2026-10-01', period: 'the week to 2026-10-01', samples: { mergedChange: { total: 2_000_000, of: 1 }, codexCache: { total: 400, of: 1000 }, handover: { total: 1, of: 2 } } };

  it('says a missing baseline as unavailable on every line, never as zero', () => {
    const lines = comparisonLines(null, ALL_UNAVAILABLE, 'last 24 h');
    expect(lines[0]).toBe("baseline: unavailable — the owner's dated baseline is not recorded");
    expect(lines).toHaveLength(1 + SAMPLE_KEYS.length);
    for (const l of lines.slice(1)) {
      expect(l).toContain('baseline: unavailable — no baseline');
      expect(l).not.toContain('· change');
    }
    expect(lines[1]).toBe('merged-change usage (spent tokens per merged change) · last 24 h: unavailable — no change merged · baseline: unavailable — no baseline');
  });

  it('says the baseline with its date and period, each sample with its unit and denominator, and the change', () => {
    expect(comparisonLines(BASELINE, MEASURED, 'last 24 h')).toEqual([
      "baseline: the owner's of 2026-10-01, sampled over the week to 2026-10-01",
      'merged-change usage (spent tokens per merged change) · last 24 h: 1.5M a merged change, over 2 merged changes · baseline: 2.0M a merged change, over 1 merged change · change -25%',
      'small fixes (spent tokens per small fix) · last 24 h: 400k a small fix, over 1 small fix · baseline: unavailable — not in the baseline',
      'handovers (handovers per task) · last 24 h: 0.75 a task, over 4 tasks · baseline: 0.50 a task, over 2 tasks · change +50%',
      'Codex caching (share read from cache per input-side token) · last 24 h: 60% of 1k input-side tokens · baseline: 40% of 1k input-side tokens · change +20 pts',
      'unrelated-red rounds (rounds per task) · last 24 h: unavailable — nothing counts it · baseline: unavailable — not in the baseline',
    ]);
  });

  it('refuses a baseline it cannot read, rather than reading it as nothing measured', () => {
    const lines = comparisonLines({ date: 'yesterday', period: 'a week', samples: { smallFix: { total: -1, of: 0 } } }, MEASURED, 'last 24 h');
    expect(lines[0]?.startsWith('baseline: refused — ')).toBe(true);
    expect(lines[0]).toContain('date');
    expect(lines[2]).toContain('baseline: unavailable — no baseline');
  });

  it('says no change against a baseline of zero, where no ratio of it means anything', () => {
    const lines = comparisonLines({ ...BASELINE, samples: { handover: { total: 0, of: 3 } } }, MEASURED, 'last 24 h');
    expect(lines[3]).toBe('handovers (handovers per task) · last 24 h: 0.75 a task, over 4 tasks · baseline: 0.00 a task, over 3 tasks');
  });
});
