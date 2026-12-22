// **What the ledger's rows add up to, and the words that say it** (the 2026-10-16 usage accounting): every row once,
// by kind and by the model that served it; tool calls nobody counted said apart from a counted zero.
import { describe, expect, it } from 'vitest';
import { shortOf } from '../providers/models.js';
import { pricedIds } from '../providers/models-fixture.js';
import type { UsageRow } from '../memory/store.js';
import { callsUnreported, usageLines, usageShort, usageTotals, type UsageTotals } from './spend-usage.js';

type Booked = Pick<UsageRow, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'model' | 'askedModel' | 'toolCalls' | 'cacheKnown'>;
const row = (o: Partial<Booked>): Booked => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: '', toolCalls: null, ...o });

const totals = (rows: readonly Booked[]): UsageTotals => {
  const summed = usageTotals(rows);
  if (!summed.ok) throw summed.error;
  return summed.value;
};

describe('the usage of some ledger rows', () => {
  // A task that ran three rounds on two models: the second round switched to the smaller model and back.
  const ROUNDS = [
    row({ model: 'opus', input: 1000, output: 100, cacheRead: 800, cacheWrite: 50, toolCalls: 2 }),
    row({ model: 'haiku', input: 300, output: 30, cacheRead: 0, cacheWrite: 0, toolCalls: 0 }),
    row({ model: 'opus', input: 2000, output: 200, cacheRead: 1500, cacheWrite: 0, toolCalls: 5 }),
  ];

  it('keeps a row whose vendor named no model apart from the served ones, and says what it was asked for', () => {
    const t = totals([row({ model: 'opus', output: 1 }), row({ askedModel: 'opus', output: 2 }), row({ askedModel: 'opus', output: 3 }), row({ output: 4 })]);
    expect(t.byModel.map((m) => [m.model, m.asked, m.output])).toEqual([['', undefined, 4], ['opus', undefined, 1], ['', 'opus', 5]]);
    expect(usageShort(t)).toContain('model not recorded · opus · opus (asked for) · 4 turns');
    expect(usageLines(t).some((l) => l.startsWith('opus (asked for) · '))).toBe(true);
  });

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
