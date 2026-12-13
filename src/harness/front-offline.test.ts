// The chat's plan at its limit, by the plan's own word on the bus (S128): shut until it answers again or its reset
// passes — the plan, never your key.
import { describe, expect, it } from 'vitest';
import { createBus, type EventBus } from '../core/events.js';
import { KEYS } from '../providers/keys.js';
import { planShut } from './front-offline.js';

const HOUR_MS = 3_600_000;

describe('the chat’s plan at its limit', () => {
  const quota = (adapter: string, status: 'rejected' | 'allowed', resetsAt: number | null, window = 'usage limit'): Parameters<EventBus['emit']>[0] => ({ type: 'worker.quota', adapter, status, utilization: null, resetsAt, window });
  /** The first vendor's plan: its CLI's word, and its chat's model id. */
  const first = { adapter: KEYS[0]?.plan.adapter ?? '', chat: `${KEYS[0]?.plan.family ?? ''}:m` };

  it('is shut from the plan’s word until it answers again or its reset passes — the plan, never your key', () => {
    const bus = createBus();
    let chat = 'codex-thread:gpt-5';
    const plans = planShut(bus, () => chat);
    const heldOn = (ids: readonly string[]): boolean[] => ids.map((id) => {
      chat = id;
      return plans.held();
    });
    bus.emit(quota('codex', 'rejected', null));
    expect(heldOn(['codex-thread:gpt-5', 'openai-api:gpt-5', first.chat])).toEqual([true, false, false]);
    // Another window open is not the shut one open.
    bus.emit(quota('codex', 'allowed', null, 'five_hour'));
    expect(heldOn(['codex-thread:gpt-5'])).toEqual([true]);
    bus.emit(quota('codex', 'allowed', null));
    expect(heldOn(['codex-thread:gpt-5'])).toEqual([false]);
    bus.emit(quota(first.adapter, 'rejected', Date.now() - 1));
    expect(heldOn([first.chat])).toEqual([false]);
    bus.emit(quota(first.adapter, 'rejected', Date.now() + HOUR_MS));
    expect(heldOn([first.chat])).toEqual([true]);
    plans.stop();
    bus.emit(quota(first.adapter, 'allowed', null));
    expect(heldOn([first.chat])).toEqual([true]);
  });
});
