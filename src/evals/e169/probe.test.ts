import { describe, expect, it } from 'vitest';
import { ASIDE_INPUT } from '../../core/budgets.js';
import { err, ok, type Result } from '../../core/result.js';
import type { AsideInput } from '../../harness/aside-input.js';
import type { CacheSide, Usage } from '../../providers/types.js';
import { asideCase, CHAT, KINDS } from './cases.js';
import { beforeOf, layouts, met, probed, progressed, readingOf, said, type Put, type Reading } from './probe.js';

const CARD = 'front fixture: a tiny ESM package; tests run with node --test.';
const INPUT: AsideInput = {
  rules: 'Answer in one word.',
  parts: [
    { name: 'card', head: 'the project: ', text: CARD, stable: true },
    { name: 'line', head: 'the line: ', text: 'add a --json flag', stable: false },
  ],
};

/** A put that answers each prompt with the next usage in line, and keeps what it was given. */
const fakePut = (usages: readonly Result<Usage, string>[], side: CacheSide = 'inside'): { readonly put: Put; readonly prompts: string[] } => {
  const prompts: string[] = [];
  const put: Put = (prompt) => {
    const next = usages[prompts.length] ?? err('no usage left');
    prompts.push(prompt);
    return Promise.resolve(next.ok ? ok({ usage: next.value, side }) : next);
  };
  return { put, prompts };
};

const usage = (input: number, cacheRead: number): Result<Usage, string> => ok({ input, output: 1, cacheRead, cacheWrite: 0 });
const reading = (arm: Reading['arm'], heat: Reading['heat'], fresh: number, hitPct: number): Reading => ({ arm, heat, ok: true, metrics: { known: true, cached: 0, fresh, hitPct } });

describe('E169: the two layouts', () => {
  it('puts the changing parts first before the change, and the stable ones first after it, with the same inputs in both', () => {
    const both = layouts(INPUT, { budget: ASIDE_INPUT.answerer });
    expect(both.ok).toBe(true);
    if (!both.ok) return;
    expect(both.value.before.indexOf('add a --json flag')).toBeLessThan(both.value.before.indexOf(CARD));
    expect(both.value.after.indexOf(CARD)).toBeLessThan(both.value.after.indexOf('add a --json flag'));
    for (const prompt of [both.value.before, both.value.after]) expect(prompt.startsWith('Answer in one word.')).toBe(true);
    expect(beforeOf(INPUT).parts.every((p) => !p.stable)).toBe(true);
  });

  it('points to a card the session holds after the change, and sends it whole before it', () => {
    const both = layouts(INPUT, { budget: ASIDE_INPUT.answerer, held: CARD });
    expect(both.ok && both.value.after.includes(CARD)).toBe(false);
    expect(both.ok && both.value.before.includes(CARD)).toBe(true);
  });

  it('says an input over its budget rather than cutting it', () => {
    const both = layouts({ ...INPUT, parts: [{ name: 'line', text: 'x'.repeat(ASIDE_INPUT.judge * 8), stable: false }] }, { budget: ASIDE_INPUT.judge });
    expect(both.ok).toBe(false);
    expect(!both.ok && both.error).toContain(`over its budget of ${String(ASIDE_INPUT.judge)}`);
  });
});

describe('E169: the requests', () => {
  it('puts each arm cold then warm, the same prompt each time, before first', async () => {
    const f = fakePut([usage(9000, 0), usage(9000, 2000), usage(9000, 0), usage(9000, 8000)]);
    const readings = await probed({ before: 'B', after: 'A' }, f.put);
    expect(f.prompts).toEqual(['B', 'B', 'A', 'A']);
    expect(readings.map((r) => `${r.arm} ${r.heat}`)).toEqual(['before cold', 'before warm', 'after cold', 'after warm']);
    expect(readingOf(readings, 'after', 'warm')).toMatchObject({ ok: true, metrics: { known: true, cached: 8000, fresh: 1000, hitPct: 89 } });
    expect(progressed(readings)).toBe(true);
  });

  it('puts the chat once cold and once warm, there being no before layout', async () => {
    const f = fakePut([usage(6000, 0), usage(6000, 5000)]);
    const readings = await probed({ after: 'C' }, f.put);
    expect(f.prompts).toEqual(['C', 'C']);
    expect(progressed(readings)).toBe(true);
  });

  it('reads unavailable when the provider sends no cache count, and claims no progress on it', async () => {
    const f = fakePut([usage(9000, 0), usage(9000, 0), ok({ input: 9000, output: 1, cacheRead: 0, cacheWrite: 0, cacheKnown: false }), ok({ input: 9000, output: 1, cacheRead: 0, cacheWrite: 0, cacheKnown: false })]);
    const readings = await probed({ before: 'B', after: 'A' }, f.put);
    expect(said(readingOf(readings, 'after', 'warm'))).toContain('unavailable');
    expect(said(readingOf(readings, 'after', 'warm'))).not.toContain('0%');
    expect(progressed(readings)).toBe(false);
  });

  it('keeps a failed request as its error, never as a reading of 0', async () => {
    const f = fakePut([err('the login lapsed')]);
    const readings = await probed({ after: 'A' }, f.put);
    expect(readings[0]).toEqual({ arm: 'after', heat: 'cold', ok: false, error: 'the login lapsed' });
    expect(said(readings[0])).toBe('failed: the login lapsed');
    expect(progressed(readings)).toBe(false);
  });
});

describe('E169: against the aims', () => {
  it('says how far fresh and cached stand from 5000 and 80%', () => {
    expect(said(reading('after', 'warm', 6200, 60))).toBe('0 cached · 6200 fresh (1200 over the 5000 aim) · 60% hit of the 80% aim');
    expect(said(reading('after', 'warm', 900, 91))).toContain('within the 5000 aim');
    expect(met(reading('after', 'warm', 900, 91))).toBe(true);
    expect(met(reading('after', 'warm', 900, 79))).toBe(false);
  });

  it('is no progress when the warm after request is fresher than the warm before one', () => {
    expect(progressed([reading('before', 'warm', 4000, 70), reading('after', 'warm', 4500, 75)])).toBe(false);
    expect(progressed([reading('before', 'warm', 12_000, 40), reading('after', 'warm', 3000, 80)])).toBe(true);
  });
});

describe("E169's cases", () => {
  it('builds every aside kind within its budget around a card, and refuses a kind it does not know', () => {
    for (const kind of KINDS.filter((k) => k !== CHAT)) {
      const c = asideCase(kind, CARD);
      expect(c.ok && layouts(c.value.input, { budget: c.value.budget }).ok).toBe(true);
    }
    expect(asideCase('nope', CARD).ok).toBe(false);
  });
});
