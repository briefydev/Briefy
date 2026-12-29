import { describe, expect, it } from 'vitest';
import { ANSWER_MS, fact, IDLE_MS, NUMBERS, OPTIONS_MS, SETTLE_FRAMES, SETTLE_MS, step, toExtension } from './protocol.js';

describe('the wire\'s numbers (T45)', () => {
  it('carries the settle rule to the extension in one welcome: two frames, fifty ms, two hundred for a combobox, the old half second as the ceiling', () => {
    expect(NUMBERS).toMatchObject({ idleMs: IDLE_MS, settleFrames: SETTLE_FRAMES, settleMs: SETTLE_MS, optionsMs: OPTIONS_MS, answerMs: ANSWER_MS });
    expect([SETTLE_FRAMES, SETTLE_MS, OPTIONS_MS, IDLE_MS]).toEqual([2, 50, 200, 500]);
    expect(toExtension.safeParse({ type: 'welcome', ...NUMBERS }).success).toBe(true);
    expect(toExtension.safeParse({ type: 'welcome', ...NUMBERS, settleMs: undefined }).success).toBe(false);
  });
  it('names quiet as a wait\'s signal beside idle, and loaded as a fact beside idle', () => {
    expect(step.safeParse({ step: 'wait', signal: 'quiet' }).success).toBe(true);
    expect(step.safeParse({ step: 'wait', signal: 'idle', timeoutMs: 2000 }).success).toBe(true);
    expect(step.safeParse({ step: 'wait', signal: 'settled' }).success).toBe(false);
    expect(fact.safeParse({ kind: 'loaded', data: { url: 'https://x/' } }).success).toBe(true);
    expect(fact.safeParse({ kind: 'loaded', data: {} }).success).toBe(false);
  });

  it('preserves original observation bindings on runs and guarded geometry reads', () => {
    const observations = { e1: 'document-a:1', 'f3.e2': 'document-b:4' };
    const run = { type: 'run', id: 1, tabId: 7, steps: [{ step: 'click', ref: 'e1' }], observations };
    const snapshot = { type: 'snapshot', id: 2, tabId: 7, filter: 'interactive', observations };
    expect(toExtension.parse(run)).toEqual(run);
    expect(toExtension.parse(snapshot)).toEqual(snapshot);
    expect(toExtension.safeParse({ ...run, observations: { e1: 123 } }).success).toBe(false);
  });
});
