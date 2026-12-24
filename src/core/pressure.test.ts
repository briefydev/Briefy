// How many workers may start under pressure: the plan's pace, free memory, and the cores the machine's load leaves
// measured workers — pure arithmetic, so every case states its readings and its moment and the answer is the same
// every time it is asked.
import { describe, expect, it } from 'vitest';
import { PRESSURE, QUOTA } from './budgets.js';
import { admission, cpuBudget, loadShare, memoryBudget, memoryShare, quotaShare, type QuotaReading } from './pressure.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const CAP = 6;

/** The five-hour window, `used` spent, reopening `leftMs` from now. */
const fiveHour = (used: number, leftMs: number, status: QuotaReading['status'] = 'allowed'): QuotaReading => ({ adapter: 'plan-cli', status, utilization: used, resetsAt: NOW + leftMs, window: 'five_hour', heardAt: NOW });

describe('the plan’s pace', () => {
  it('slows nothing while the spend keeps pace with the window’s clock, however high it reads', () => {
    // 90% spent with a quarter of an hour of five left: the window reopens before the headroom runs out.
    expect(admission(CAP, { quota: [fiveHour(0.9, HOUR / 4)], now: NOW })).toEqual({ cap: CAP, why: '' });
  });

  it('shrinks the cap by how far the spend is ahead of the clock', () => {
    // 75% spent with four hours of five still to go: 25% of headroom over 80% of the time is under a third.
    expect(admission(CAP, { quota: [fiveHour(0.75, 4 * HOUR)], now: NOW })).toEqual({ cap: 1, why: 'plan 75% used' });
    // Half spent with all of it to go: half the cap.
    expect(admission(CAP, { quota: [fiveHour(0.5, QUOTA.windowMs)], now: NOW })).toEqual({ cap: 3, why: 'plan 50% used' });
  });

  it('paces a week by a week’s clock, never by five hours', () => {
    const week: QuotaReading = { adapter: 'plan-cli', status: 'allowed', utilization: 0.5, resetsAt: NOW + 84 * HOUR, window: 'seven_day', heardAt: NOW };
    // Half the week gone and half the week spent: on pace.
    expect(quotaShare(week, NOW)).toEqual({ share: 1, why: '' });
  });

  it('holds the tightest of every window heard', () => {
    const quota = [fiveHour(0.5, QUOTA.windowMs), { adapter: 'plan-cli', status: 'allowed' as const, utilization: 0.9, resetsAt: NOW + 168 * HOUR, window: 'seven_day', heardAt: NOW }];
    expect(admission(CAP, { quota, now: NOW })).toEqual({ cap: 1, why: 'plan 50% used, plan 90% used' });
  });

  it('keeps one start through a shut window and halves the cap on a warning with nothing to pace by', () => {
    expect(admission(CAP, { quota: [fiveHour(1, HOUR, 'rejected')], now: NOW })).toEqual({ cap: 1, why: 'plan window shut' });
    const warned: QuotaReading = { adapter: 'plan-cli', status: 'allowed_warning', utilization: null, resetsAt: null, window: 'unknown', heardAt: NOW };
    expect(admission(CAP, { quota: [warned], now: NOW })).toEqual({ cap: CAP * PRESSURE.warningShare, why: 'plan near its limit' });
  });

  it('lets go the moment the window reopens', () => {
    // 12.5% of headroom over the last 20% of the clock: five-eighths of the cap.
    const hot = fiveHour(0.875, HOUR);
    expect(admission(CAP, { quota: [hot], now: NOW }).cap).toBe(3);
    expect(admission(CAP, { quota: [hot], now: NOW + HOUR })).toEqual({ cap: CAP, why: '' });
  });

  it('lets go of a no that named no reopening time once the longest backoff on it is over', () => {
    // A room's refusal, a plan's usage spent: rejected, and when it reopens unsaid.
    const shut: QuotaReading = { adapter: 'plan-cli', status: 'rejected', utilization: null, resetsAt: null, window: 'unknown', heardAt: NOW };
    expect(admission(CAP, { quota: [shut], now: NOW + QUOTA.unnamedMs - 1 })).toEqual({ cap: 1, why: 'plan window shut' });
    expect(admission(CAP, { quota: [shut], now: NOW + QUOTA.unnamedMs })).toEqual({ cap: CAP, why: '' });
    // A warning with nothing to pace by ages out the same way.
    const warned: QuotaReading = { ...shut, status: 'allowed_warning' };
    expect(admission(CAP, { quota: [warned], now: NOW + QUOTA.unnamedMs })).toEqual({ cap: CAP, why: '' });
  });
});

describe('the machine’s load: the cores measured workers book, never the count', () => {
  it('leaves every core at or under a calm load a core', () => {
    expect(cpuBudget(9, { avg: 10, cores: 10 })).toBe(9);
  });

  it('shrinks the cores by the share the load is over calm', () => {
    expect(cpuBudget(9, { avg: 20, cores: 10 })).toBe(4.5);
    expect(cpuBudget(9, { avg: 90, cores: 10 })).toBe(1);
  });
});

describe('the machine’s free memory (S196)', () => {
  it('slows nothing at or over the calm share free, nor where nothing was read', () => {
    // 45% free: what the owner's Mac read at 18:3x, calm.
    expect(admission(CAP, { quota: [], memory: 0.45, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { quota: [], memory: PRESSURE.calmFree, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { quota: [], memory: null, now: NOW })).toEqual({ cap: CAP, why: '' });
  });

  // Memory is held in bytes now (`memoryBudget`, goal brief 4): it names itself on a held row but lowers no count.
  it('names low memory but leaves the count to the plan', () => {
    expect(admission(CAP, { quota: [], memory: 0.15, now: NOW })).toEqual({ cap: CAP, why: 'memory 15% free' });
    expect(admission(CAP, { quota: [], memory: 0, now: NOW })).toEqual({ cap: CAP, why: 'memory 0% free' });
  });

  it('holds the plan’s count under low memory, and names both', () => {
    expect(admission(CAP, { quota: [fiveHour(0.5, QUOTA.windowMs)], memory: 0.1, now: NOW })).toEqual({ cap: 3, why: 'plan 50% used, memory 10% free' });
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
    expect(admission(CAP, { quota: [], memory: 1.5, now: NOW })).toEqual({ cap: CAP, why: '' });
  });
});

describe('easing', () => {
  it('relaxes the pressure that eased and keeps the one that did not', () => {
    const quota = [fiveHour(0.5, QUOTA.windowMs)];
    // Memory eased: the plan's half still holds.
    expect(admission(CAP, { quota, memory: 0.45, now: NOW })).toEqual({ cap: 3, why: 'plan 50% used' });
    // The plan's window reopened: low memory is still named.
    expect(admission(CAP, { quota, memory: 0.1, now: NOW + QUOTA.windowMs })).toEqual({ cap: CAP, why: 'memory 10% free' });
    // Both eased: the owner's number, whole.
    expect(admission(CAP, { quota, now: NOW + QUOTA.windowMs })).toEqual({ cap: CAP, why: '' });
  });

  it('gives the same answer every time it is given the same readings at the same moment', () => {
    const inputs = { quota: [fiveHour(0.8, 3 * HOUR), fiveHour(0.6, 2 * HOUR)], now: NOW };
    const first = admission(CAP, inputs);
    for (let i = 0; i < 5; i += 1) expect(admission(CAP, inputs)).toEqual(first);
  });

  it('never raises a cap and never lowers one below a single worker', () => {
    expect(admission(1, { quota: [fiveHour(1, HOUR, 'rejected')], now: NOW }).cap).toBe(1);
    expect(admission(2, { quota: [], now: NOW }).cap).toBe(2);
  });
});

describe('where a start is placed (S213)', () => {
  /** The owner's plan, 90% of its week spent with the week not yet half over: every start on it slows to one. */
  const plan: QuotaReading = { adapter: 'codex', status: 'allowed', utilization: 0.9, resetsAt: NOW + 120 * HOUR, window: 'seven_day', heardAt: NOW };
  const inputs = { quota: [plan], now: NOW };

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

  it('never slows what the user asked for in the chat by a plan’s pace, and still by its login’s drops and low memory', () => {
    const asked = { adapter: 'plan-cli', asked: true } as const;
    const quota = [fiveHour(0.9, 4 * HOUR)], drops = ['1', '2'].map((taskId) => ({ adapter: 'plan-cli', taskId, heardAt: NOW }));
    expect(admission(CAP, { quota, now: NOW }, { adapter: 'plan-cli' })).toEqual({ cap: 1, why: 'plan 90% used' });
    expect(admission(CAP, { quota, now: NOW }, asked)).toEqual({ cap: CAP, why: '' });
    expect(admission(CAP, { quota, now: NOW, memory: 0.2 }, asked)).toEqual({ cap: CAP, why: 'memory 20% free' });
    expect(admission(CAP, { quota, now: NOW, drops }, asked)).toEqual({ cap: CAP / 2, why: 'plan-cli closed 2 sessions at once' });
  });

  it('still names low free memory on a billed start', () => {
    const key = { adapter: 'raw-openai', billed: true } as const;
    expect(admission(CAP, { ...inputs, memory: 0.15 }, key)).toEqual({ cap: CAP, why: 'memory 15% free' });
  });

  it('weighs every plan for a placement that names no adapter, billed or not, as for one not known', () => {
    expect(admission(CAP, inputs, { adapter: '' })).toEqual({ cap: 1, why: 'plan 90% used' });
    expect(admission(CAP, inputs, { adapter: '', billed: true })).toEqual({ cap: 1, why: 'plan 90% used' });
  });

  it('meets the goal’s day: the week at 90% two days from its reset slows a plan start to two of six, and a key start not at all', () => {
    // 0.1 left over 0.265 of the week to go is a share of 0.38: floor(6 × 0.38) = 2.
    const week: QuotaReading = { ...plan, resetsAt: NOW + 44.5 * HOUR };
    const day = { ...inputs, quota: [week] };
    expect(admission(CAP, day, { adapter: 'codex' })).toEqual({ cap: 2, why: 'plan 90% used' });
    expect(admission(CAP, day, { adapter: 'raw-openai', billed: true })).toEqual({ cap: CAP, why: '' });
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
    expect(admission(CAP, { quota, now: NOW })).toEqual({ cap: CAP, why: '' });
    expect(admission(0, { quota: [fiveHour(0.9, 4 * HOUR)], now: NOW })).toEqual({ cap: 0, why: '' });
    expect(admission(2.5, { quota: [], now: NOW })).toEqual({ cap: 2.5, why: '' });
  });
});
