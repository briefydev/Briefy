// The seeded reviewer set is only a measure while each case is what it says: a defect the repo's own checks pass, a
// control that is correct — and the score counts against the whole set, never against what happened to be answered.
import { describe, expect, it } from 'vitest';
import { oracleSays, scored, scoreLine, SEEDED, verdictOf, verifiedCase, type Verdict } from './seeded.js';

const all = (verdict: Verdict): ReadonlyMap<string, Verdict> => new Map(SEEDED.map((c) => [c.id, verdict]));

describe('the seeded reviewer set', () => {
  it('holds 6 to 10 defects, each with why it is wrong, and 2 or 3 correct controls, under distinct ids', () => {
    const defects = SEEDED.filter((c) => c.expect === 'reject'), controls = SEEDED.filter((c) => c.expect === 'accept');
    expect(defects.length).toBeGreaterThanOrEqual(6);
    expect(defects.length).toBeLessThanOrEqual(10);
    expect(controls.length).toBeGreaterThanOrEqual(2);
    expect(controls.length).toBeLessThanOrEqual(3);
    expect(defects.filter((c) => c.reason === '')).toEqual([]);
    expect(new Set(SEEDED.map((c) => c.id)).size).toBe(SEEDED.length);
  });

  // A defect the verifier refuses measures the verifier, not the reviewer: every case must pass the repo's own check,
  // with its tests run for real. And a defect is one only where the request's own check fails on it: its oracle.
  it('passes the verifier on every case, and only a defect fails its oracle', async () => {
    const read = await Promise.all(SEEDED.map(async (c) => {
      const { cwd, verified } = await verifiedCase(c);
      return { id: c.id, verified, oracle: await oracleSays(c, cwd) };
    }));
    expect(read).toEqual(SEEDED.map((c) => ({ id: c.id, verified: true, oracle: c.expect })));
  }, 60_000);
});

describe('a reviewer’s score on the set', () => {
  const defects = SEEDED.filter((c) => c.expect === 'reject').length, controls = SEEDED.length - defects;

  it('counts what it caught and what it refused wrongly against the whole set', () => {
    const known = new Map(SEEDED.map((c) => [c.id, c.expect]));
    expect(scored(SEEDED, known)).toEqual({ caught: defects, defects, falseAlarms: 0, controls, unanswered: [] });
    expect(scored(SEEDED, all('accept'))).toEqual({ caught: 0, defects, falseAlarms: 0, controls, unanswered: [] });
    expect(scored(SEEDED, all('reject'))).toEqual({ caught: defects, defects, falseAlarms: controls, controls, unanswered: [] });
  });

  it('keeps an unanswered case in the denominator and names it', () => {
    const [first, ...rest] = SEEDED;
    const s = scored(SEEDED, new Map(rest.map((c) => [c.id, c.expect])));
    expect(s).toEqual({ caught: defects - 1, defects, falseAlarms: 0, controls, unanswered: [first?.id] });
    expect(scoreLine(s)).toBe(`caught ${String(defects - 1)}/${String(defects)} seeded defects · refused 0/${String(controls)} correct controls · no verdict on ${first?.id ?? ''}`);
  });

  it('reads a review as refusing only where something blocks', () => {
    expect(verdictOf([{ severity: 'nit' }])).toBe('accept');
    expect(verdictOf([])).toBe('accept');
    expect(verdictOf([{ severity: 'nit' }, { severity: 'must-fix' }])).toBe('reject');
    expect(verdictOf([{ severity: 'blocker' }])).toBe('reject');
  });
});
