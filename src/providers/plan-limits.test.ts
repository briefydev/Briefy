// The windows a CLI lists beside its limit signal: read only in the shape they were seen in, on made-up numbers.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { planWindowsOf } from './plan-limits.js';

const good = { utilization: 0.25, resetsAt: 1_800_000_000, status: 'allowed' };

describe('the windows listed beside a limit signal', () => {
  it('are each read by the name the CLI gave them, a new name too', () => {
    expect(planWindowsOf({ unifiedWindows: { seven_day: good, monthly_pool: { ...good, utilization: 1, status: 'rejected' } } })).toEqual({ windows: [
      { window: 'seven_day', utilization: 0.25, resetsAt: 1_800_000_000_000, status: 'allowed' }, { window: 'monthly_pool', utilization: 1, resetsAt: 1_800_000_000_000, status: 'rejected' }] });
  });

  it.each([
    ['no field', {}], ['a list', { unifiedWindows: [good] }], ['nothing in it', { unifiedWindows: {} }],
    ['a share past 1', { unifiedWindows: { seven_day: { ...good, utilization: 25 } } }], ['no share', { unifiedWindows: { seven_day: { ...good, utilization: undefined } } }],
    ['no reset', { unifiedWindows: { seven_day: { ...good, resetsAt: null } } }], ['a status not known', { unifiedWindows: { seven_day: { ...good, status: 'paused' } } }],
  ])('are not read from %s', (_, info) => {
    expect(planWindowsOf(info)).toEqual({});
  });

  it('leave out only the one of another shape', () => {
    expect(planWindowsOf({ unifiedWindows: { five_hour: 'soon', seven_day: good } }).windows?.map((w) => w.window)).toEqual(['seven_day']);
  });

  // The field is read without a type to hold it. When an SDK adds a field here, look whether it is this one, typed, and read that.
  it('are still in no type of the installed SDK', () => {
    type Info = Extract<SDKMessage, { type: 'rate_limit_event' }>['rate_limit_info'];
    expectTypeOf<keyof Info>().toEqualTypeOf<
      'status' | 'resetsAt' | 'rateLimitType' | 'utilization' | 'overageStatus' | 'overageResetsAt' | 'overageDisabledReason' | 'isUsingOverage' | 'overageInUse' | 'overageEnabled'
      | 'surpassedThreshold' | 'limitScope' | 'errorCode' | 'canUserPurchaseCredits' | 'hasChargeableSavedPaymentMethod'>();
  });
});
