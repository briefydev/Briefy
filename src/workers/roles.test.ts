// A terminal worker's window (task row 63): the fetched price list's for the model, else the dated reading — so a
// vendor's next family is not read as 200k until someone types its name into a pattern.
import { afterEach, describe, expect, it } from 'vitest';
import { NO_PRICES, setPrices, type Price } from '../providers/prices.js';
import { claudeCodeWindow } from './roles.js';
import { claudeCodeAdapter } from './claude-code.js';
import { ceilingOf, knownWindow } from '../harness/legs.js';

const listed = (context: number): Price => ({ provider: 'anthropic', usdPerMTok: { input: 4, cachedInput: 0.2, output: 20 }, maxOutput: 128_000, context });

afterEach(() => { setPrices(NO_PRICES); });

describe('a terminal worker’s window', () => {
  it('is the dated reading until a list has answered: the current family serves a million', () => {
    expect(claudeCodeWindow('claude-opus-5-5')).toBe(1_000_000);
    expect(claudeCodeWindow('claude-haiku-4-5')).toBeNull();
    expect(claudeCodeWindow('claude-opus-6')).toBeNull();
  });

  it('is the list’s window for a model newer than the dated reading’s generation, a served id read by its bare name', () => {
    setPrices({ at: 'today', from: 'models.dev', models: { 'claude-opus-6': listed(2_000_000), 'claude-opus-4-6': listed(1_000_000), 'claude-haiku-4-5': listed(200_000) } });
    expect(claudeCodeWindow('claude-opus-6-20270101')).toBe(2_000_000);
    expect(claudeCodeWindow('claude-sonnet-5')).toBe(1_000_000);
    // Older than it: the plan's window was never read, and the API's is not the plan's word (row 63 review).
    expect(claudeCodeWindow('claude-opus-4-6')).toBeNull();
    expect(claudeCodeWindow('claude-haiku-4-5-20251001')).toBeNull();
  });

  it('is a million where the name says so, whatever the list names', () => {
    setPrices({ at: 'today', from: 'models.dev', models: { 'claude-opus-6': listed(2_000_000) } });
    expect(claudeCodeWindow('claude-opus-6[1m]')).toBe(1_000_000);
    expect(claudeCodeWindow('claude-opus-4-6[1m]')).toBe(1_000_000);
  });
});

// #1517, 2026-10-23: 13 workers in 55 min, each cut at 120k — the 200k default's share — before its first turn ended and
// named the model's million-token window, so none ever learned it. A model whose window is known holds a headless
// worker to it from the first token (`legs.ts knownWindow`): the current models to the 200k cap, an older or an unnamed
// one to the default.
describe('the window a headless worker falls back to', () => {
  it("is the model's known window before any turn names one, the adapter's otherwise", () => {
    const capability = claudeCodeAdapter.capability;
    expect(ceilingOf(null, knownWindow(capability, 'claude-opus-5-5'))).toBe(200_000);
    expect(ceilingOf(null, knownWindow(capability, 'claude-opus-4-6'))).toBe(120_000);
    expect(ceilingOf(null, knownWindow(capability, null))).toBe(120_000);
    expect(ceilingOf(150_000, knownWindow(capability, 'claude-opus-5-5'))).toBe(90_000);
  });
});
