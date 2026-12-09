// How many workers may start under pressure: the plan's pace, the machine's load, both, and each easing — pure
// arithmetic, so every case states its readings and its moment and the answer is the same every time it is asked.
import { describe, expect, it } from 'vitest';
import { PRESSURE, QUOTA } from './budgets.js';
import { admission, loadShare, memoryBudget, memoryShare, quotaShare, type Load, type QuotaReading } from './pressure.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const CAP = 6;
const CALM: Load = { avg: 2, cores: 8 };

/** The five-hour window, `used` spent, reopening `leftMs` from now. */
const fiveHour = (used: number, leftMs: number, status: QuotaReading['status'] = 'allowed'): QuotaReading => ({ adapter: 'plan-cli', status, utilization: used, resetsAt: NOW + leftMs, window: 'five_hour', heardAt: NOW });

describe('the plan’s pace', () => {
  it('slows nothing while the spend keeps pace with the window’s clock, however high it reads', () => {
    // 90% spent with a quarter of an hour of five left: the window reopens before the headroom runs out.
    expect(admission(CAP, { quota: [fiveHour(0.9, HOUR / 4)], load: CALM, now: NOW })).toEqual({ cap: CAP, why: '' });
  });

  it('shrinks the cap by how far the spend is ahead of the clock', () => {
    // 75% spent with four hours of five still to go: 25% of headroom over 80% of the time is under a third.
    expect(admission(CAP, { quota: [fiveHour(0.75, 4 * HOUR)], load: CALM, now: NOW })).toEqual({ cap: 1, why: 'plan 75% used' });
    // Half spent with all of it to go: half the cap.
    expect(admission(CAP, { quota: [fiveHour(0.5, QUOTA.windowMs)], load: CALM, now: NOW })).toEqual({ cap: 3, why: 'plan 50% used' });
  });

  it('paces a week by a week’s clock, never by five hours', () => {
    const week: QuotaReading = { adapter: 'plan-cli', status: 'allowed', utilization: 0.5, resetsAt: NOW + 84 * HOUR, window: 'seven_day', heardAt: NOW };
    // Half the week gone and half the week spent: on pace.
    expect(quotaShare(week, NOW)).toEqual({ share: 1, why: '' });
  });

  it('holds the tightest of every window heard', () => {
    const quota = [fiveHour(0.5, QUOTA.windowMs), { adapter: 'plan-cli', status: 'allowed' as const, utilization: 0.9, resetsAt: NOW + 168 * HOUR, window: 'seven_day', heardAt: NOW }];
    expect(admission(CAP, { quota, load: CALM, now: NOW })).toEqual({ cap: 1, why: 'plan 50% used, plan 90% used' });
  });

  it('keeps one start through a shut window and halves the cap on a warning with nothing to pace by', () => {
    expect(admission(CAP, { quota: [fiveHour(1, HOUR, 'rejected')], load: CALM, now: NOW })).toEqual({ cap: 1, why: 'plan window shut' });
    const warned: QuotaReading = { adapter: 'plan-cli', status: 'allowed_warning', utilization: null, resetsAt: null, window: 'unknown', heardAt: NOW };
    expect(admission(CAP, { quota: [warned], load: CALM, now: NOW })).toEqual({ cap: CAP * PRESSURE.warningShare, why: 'plan near its limit' });
  });

  it('lets go the moment the window reopens', () => {
    // 12.5% of headroom over the last 20% of the clock: five-eighths of the cap.
    const hot = fiveHour(0.875, HOUR);
    expect(admission(CAP, { quota: [hot], load: CALM, now: NOW }).cap).toBe(3);
    expect(admission(CAP, { quota: [hot], load: CALM, now: NOW + HOUR })).toEqual({ cap: CAP, why: '' });
  });

  it('lets go of a no that named no reopening time once the longest backoff on it is over', () => {
    // A room's refusal, a plan's usage spent: rejected, and when it reopens unsaid.
    const shut: QuotaReading = { adapter: 'plan-cli', status: 'rejected', utilization: null, resetsAt: null, window: 'unknown', heardAt: NOW };
    expect(admission(CAP, { quota: [shut], load: CALM, now: NOW + QUOTA.unnamedMs - 1 })).toEqual({ cap: 1, why: 'plan window shut' });
    expect(admission(CAP, { quota: [shut], load: CALM, now: NOW + QUOTA.unnamedMs })).toEqual({ cap: CAP, why: '' });
    // A warning with nothing to pace by ages out the same way.
    const warned: QuotaReading = { ...shut, status: 'allowed_warning' };
    expect(admission(CAP, { quota: [warned], load: CALM, now: NOW + QUOTA.unnamedMs })).toEqual({ cap: CAP, why: '' });
    // The load still holds what it holds after the plan's no has aged out.
    expect(admission(CAP, { quota: [shut], load: { avg: 24, cores: 8 }, now: NOW + QUOTA.unnamedMs })).toEqual({ cap: 2, why: 'load 3.0 a core' });
  });
});

describe('the machine’s load', () => {
  it('slows nothing at or under a calm load a core', () => {
    expect(admission(CAP, { quota: [], load: { avg: 8, cores: 8 }, now: NOW })).toEqual({ cap: CAP, why: '' });
  });

  it('shrinks the cap by the share the load is over calm', () => {
    expect(admission(CAP, { quota: [], load: { avg: 16, cores: 8 }, now: NOW })).toEqual({ cap: 3, why: 'load 2.0 a core' });
    expect(admission(CAP, { quota: [], load: { avg: 400, cores: 8 }, now: NOW })).toEqual({ cap: 1, why: 'load 50.0 a core' });
  });
});

describe('the machine’s free memory (S196)', () => {
  it('slows nothing at or over the calm share free, nor where nothing was read', () => {
    // 45% free: what the owner's Mac read at 18:3x, calm.
    expect(admission(CAP, { quota: [], load: CALM, memory: 0.45, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { quota: [], load: CALM, memory: PRESSURE.calmFree, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { quota: [], load: CALM, memory: null, now: NOW })).toEqual({ cap: CAP, why: '' });
  });

  // Memory is held in bytes now (`memoryBudget`, goal brief 4): it names itself on a held row but lowers no count.
  it('names low memory but leaves the count to the plan and the load', () => {
    expect(admission(CAP, { quota: [], load: CALM, memory: 0.15, now: NOW })).toEqual({ cap: CAP, why: 'memory 15% free' });
    expect(admission(CAP, { quota: [], load: CALM, memory: 0, now: NOW })).toEqual({ cap: CAP, why: 'memory 0% free' });
  });

  it('holds the load’s count under low memory, and names both', () => {
    expect(admission(CAP, { quota: [], load: { avg: 16, cores: 8 }, memory: 0.1, now: NOW })).toEqual({ cap: 3, why: 'load 2.0 a core, memory 10% free' });
  });

  it('shrinks the machine’s byte budget by the share free memory is under calm', () => {
    const ceiling = 8 * 1024 * 1_048_576;
    expect(memoryBudget(ceiling, 0.45)).toBe(ceiling);
    expect(memoryBudget(ceiling, PRESSURE.calmFree)).toBe(ceiling);
    expect(memoryBudget(ceiling, 0.15)).toBe(ceiling / 2);
    expect(memoryBudget(ceiling, 0)).toBe(0);
  });

  it('holds no bytes back where nothing was read, and refuses a ceiling that is no number', () => {
    expect(memoryBudget(1024, null)).toBeNull();
    expect(memoryBudget(1024, undefined)).toBeNull();
    expect(memoryBudget(1024, 1.5)).toBeNull();
    expect(memoryBudget(Number.NaN, 0.1)).toBeNull();
    expect(memoryBudget(-1, 0.1)).toBeNull();
  });

  it('refuses a reading that is no share', () => {
    expect(memoryShare(Number.NaN)).toBeNull();
    expect(memoryShare(-0.1)).toBeNull();
    expect(memoryShare(1.5)).toBeNull();
    expect(memoryShare(undefined)).toBeNull();
    expect(admission(CAP, { quota: [], load: CALM, memory: 1.5, now: NOW })).toEqual({ cap: CAP, why: '' });
  });
});

describe('both at once, and easing', () => {
  it('holds the tighter of the two, and names both', () => {
    const quota = [fiveHour(0.5, QUOTA.windowMs)];
    expect(admission(CAP, { quota, load: { avg: 24, cores: 8 }, now: NOW })).toEqual({ cap: 2, why: 'plan 50% used, load 3.0 a core' });
  });

  it('relaxes the pressure that eased and keeps the one that did not', () => {
    const quota = [fiveHour(0.5, QUOTA.windowMs)];
    // The load eased: the plan's half still holds.
    expect(admission(CAP, { quota, load: CALM, now: NOW })).toEqual({ cap: 3, why: 'plan 50% used' });
    // The plan's window reopened: the load's third still holds.
    expect(admission(CAP, { quota, load: { avg: 24, cores: 8 }, now: NOW + QUOTA.windowMs })).toEqual({ cap: 2, why: 'load 3.0 a core' });
    // Both eased: the owner's number, whole.
    expect(admission(CAP, { quota, load: CALM, now: NOW + QUOTA.windowMs })).toEqual({ cap: CAP, why: '' });
  });

  it('gives the same answer every time it is given the same readings at the same moment', () => {
    const inputs = { quota: [fiveHour(0.8, 3 * HOUR), fiveHour(0.6, 2 * HOUR)], load: { avg: 13, cores: 10 }, now: NOW };
    const first = admission(CAP, inputs);
    for (let i = 0; i < 5; i += 1) expect(admission(CAP, inputs)).toEqual(first);
  });

  it('never raises a cap and never lowers one below a single worker', () => {
    expect(admission(1, { quota: [fiveHour(1, HOUR, 'rejected')], load: { avg: 100, cores: 1 }, now: NOW }).cap).toBe(1);
    expect(admission(2, { quota: [], load: CALM, now: NOW }).cap).toBe(2);
  });
});

describe('where a start is placed (S213)', () => {
  /** The owner's plan, 90% of its week spent with the week not yet half over: every start on it slows to one. */
  const plan: QuotaReading = { adapter: 'codex', status: 'allowed', utilization: 0.9, resetsAt: NOW + 120 * HOUR, window: 'seven_day', heardAt: NOW };
  const inputs = { quota: [plan], load: CALM, now: NOW };

  it('slows a start placed on the plan, and one whose placement is not known, as it always did', () => {
    expect(admission(CAP, inputs, { adapter: 'codex' })).toEqual({ cap: 1, why: 'plan 90% used' });
    expect(admission(CAP, inputs)).toEqual({ cap: 1, why: 'plan 90% used' });
  });

  it('never slows a start billed to a key by a plan it does not use, whatever the plan reads', () => {
    expect(admission(CAP, inputs, { adapter: 'raw-openai', billed: true })).toEqual({ cap: CAP, why: '' });
    // Even a window shut: the key is not that plan's.
    expect(admission(CAP, { ...inputs, quota: [{ ...plan, status: 'rejected' }] }, { adapter: 'raw-openai', billed: true })).toEqual({ cap: CAP, why: '' });
  });

  it('weighs only the readings of the adapter a plan start is placed on', () => {
    expect(admission(CAP, inputs, { adapter: 'gemini' })).toEqual({ cap: CAP, why: '' });
    // Another plan, half spent with all of its window to go: a start on it meets that and not the week at 90%.
    const other: QuotaReading = { ...fiveHour(0.5, QUOTA.windowMs), adapter: 'raw-ollama' };
    expect(admission(CAP, { ...inputs, quota: [plan, other] }, { adapter: 'raw-ollama' })).toEqual({ cap: 3, why: 'plan 50% used' });
    expect(admission(CAP, { ...inputs, quota: [plan, other] }, { adapter: 'codex' })).toEqual({ cap: 1, why: 'plan 90% used' });
  });

  it('still holds a billed start by the machine’s load and free memory', () => {
    const key = { adapter: 'raw-openai', billed: true } as const;
    expect(admission(CAP, { ...inputs, load: { avg: 24, cores: 8 } }, key)).toEqual({ cap: 2, why: 'load 3.0 a core' });
    expect(admission(CAP, { ...inputs, memory: 0.15 }, key)).toEqual({ cap: CAP, why: 'memory 15% free' });
  });

  it('weighs every plan for a placement that names no adapter, billed or not, as for one not known', () => {
    expect(admission(CAP, inputs, { adapter: '' })).toEqual({ cap: 1, why: 'plan 90% used' });
    expect(admission(CAP, inputs, { adapter: '', billed: true })).toEqual({ cap: 1, why: 'plan 90% used' });
  });

  it('meets the goal’s day: the week at 90% two days from its reset slows a plan start to two of six, and a key start not at all', () => {
    // 0.1 left over 0.265 of the week to go is a share of 0.38: floor(6 × 0.38) = 2, and with the load over calm, 1.
    const week: QuotaReading = { ...plan, resetsAt: NOW + 44.5 * HOUR };
    const day = { ...inputs, quota: [week] };
    expect(admission(CAP, day, { adapter: 'codex' })).toEqual({ cap: 2, why: 'plan 90% used' });
    expect(admission(CAP, { ...day, load: { avg: 32, cores: 8 } }, { adapter: 'codex' })).toEqual({ cap: 1, why: 'plan 90% used, load 4.0 a core' });
    expect(admission(CAP, day, { adapter: 'raw-openai', billed: true })).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { ...day, load: { avg: 24, cores: 8 } }, { adapter: 'raw-openai', billed: true })).toEqual({ cap: 2, why: 'load 3.0 a core' });
  });
});

describe('what it cannot use', () => {
  it('refuses readings that are no number, and windows that already reopened', () => {
    expect(quotaShare({ ...fiveHour(0.5, HOUR), utilization: Number.NaN }, NOW)).toBeNull();
    expect(quotaShare({ ...fiveHour(0.5, HOUR), utilization: -1 }, NOW)).toBeNull();
    expect(quotaShare({ ...fiveHour(0.5, HOUR), resetsAt: Number.POSITIVE_INFINITY }, NOW)).toBeNull();
    expect(quotaShare(fiveHour(0.9, -HOUR), NOW)).toBeNull();
    expect(quotaShare(fiveHour(0.9, HOUR), Number.NaN)).toBeNull();
    expect(quotaShare({ ...fiveHour(0.9, HOUR), resetsAt: null, heardAt: Number.NaN }, NOW)).toBeNull();
    expect(loadShare({ avg: Number.NaN, cores: 8 })).toBeNull();
    expect(loadShare({ avg: 4, cores: 0 })).toBeNull();
    expect(loadShare({ avg: 4, cores: 2.5 })).toBeNull();
  });

  it('slows nothing on a reading it refused, and leaves a cap that is no whole number as it was given', () => {
    const quota = [{ ...fiveHour(0.9, 4 * HOUR), utilization: Number.NaN }];
    expect(admission(CAP, { quota, load: { avg: Number.NaN, cores: 8 }, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(0, { quota: [fiveHour(0.9, 4 * HOUR)], load: CALM, now: NOW })).toEqual({ cap: 0, why: '' });
    expect(admission(2.5, { quota: [], load: { avg: 64, cores: 8 }, now: NOW })).toEqual({ cap: 2.5, why: '' });
  });
});
