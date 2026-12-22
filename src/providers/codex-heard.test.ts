// A Codex turn's usage as the server says it: a cached count it never sent is an unknown cache, never a 0% hit.
import { describe, expect, it } from 'vitest';
import type { Notice } from './codex-app.js';
import { HEARD_NOTHING, heardOf, type TurnOf } from './codex-heard.js';
import { SPENT_PLAN, SPENT_SPEC } from './openai-fixture.js';
import { spentSaid } from './keys.js';
import type { StreamEvent } from './types.js';

const TURN: TurnOf = { turnId: 'tu1', model: 'm', before: null };

/** What a run of notices says, read in order. */
const heardAll = (notices: readonly Notice[]): readonly StreamEvent[] => {
  let heard = HEARD_NOTHING;
  const out: StreamEvent[] = [];
  for (const n of notices) {
    const step = heardOf(n, heard, TURN);
    heard = step.heard;
    out.push(...step.out);
  }
  return out;
};

/** The turn's end, after one usage notice whose breakdowns are `last`. */
const doneAfter = (last: Readonly<Record<string, number>>): StreamEvent | undefined => {
  const notices: Notice[] = [
    { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: last, last, modelContextWindow: 258_400 } } },
    { method: 'turn/completed', params: { turn: { id: 'tu1', status: 'completed', error: null } } },
  ];
  return heardAll(notices).find((e) => e.type === 'done');
};

describe('a Codex turn’s cache count', () => {
  it('is unknown where the server sent no cached count', () => {
    const done = doneAfter({ inputTokens: 900, cacheWriteInputTokens: 0, outputTokens: 40 });
    expect(done?.type === 'done' ? done.usage.cacheKnown : 'no done').toBe(false);
  });

  it('is the server’s own where it sent one, 0 included', () => {
    const done = doneAfter({ inputTokens: 900, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 40 });
    expect(done?.type === 'done' ? done.usage : 'no done').toEqual({ input: 900, output: 40, cacheRead: 0, cacheWrite: 0 });
  });

  it('is unknown where no usage came at all', () => {
    const step = heardOf({ method: 'turn/completed', params: { turn: { id: 'tu1', status: 'completed', error: null } } }, HEARD_NOTHING, TURN);
    const done = step.out.find((e) => e.type === 'done');
    expect(done?.type === 'done' ? done.usage.cacheKnown : 'no done').toBe(false);
  });
});

describe('a try the Codex server says it will make again', () => {
  const retrying = (message: string) => heardOf({ method: 'error', params: { error: { message }, willRetry: true } }, HEARD_NOTHING, TURN);

  it('ends the turn at once on a plan’s usage spent: another try is refused the same way (S206)', () => {
    const step = retrying(SPENT_PLAN);
    // …said as the plan's limit, in its one sentence, beside the server's own words.
    expect([step.ended, step.out]).toEqual([true, [{ type: 'error', message: SPENT_PLAN, fault: spentSaid(SPENT_SPEC) }]]);
  });

  it('is still news, not an end, for a network that dropped', () => {
    const step = retrying('Reconnecting... 2/5 (stream disconnected before completion: failed to lookup address information)');
    expect([step.ended, step.out.map((e) => e.type)]).toEqual([false, ['retry']]);
  });

  // Codex 0.166's own notice, taken from its app-server against an API that never answered: the detail rides beside the line.
  it('says the detail the notice carries beside its line, in the server’s words', () => {
    const error = { message: 'Reconnecting... waiting for network', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: 'Connection failed: error sending request', misalignment: null };
    const step = heardOf({ method: 'error', params: { error, willRetry: true, threadId: 'th', turnId: TURN.turnId } }, HEARD_NOTHING, TURN);
    expect(step.out).toEqual([{ type: 'retry', attempt: null, of: null, inMs: null, reason: 'Connection failed: error sending request' }]);
  });
});

// The owner, 2026-10-22: the chat sat 58 s on `deep in thought` before it filed a task (t38); the server had been saying
// what its reasoning was about the whole time.
describe('a Codex turn’s thinking', () => {
  it('opens on a reasoning item, says each new summary heading as what it is doing, and closes on its end', () => {
    const notices: Notice[] = [
      { method: 'item/started', params: { item: { type: 'reasoning', id: 'r1' } } },
      { method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', summaryIndex: 0, delta: '**Reading the brief**\n\nIt asks for' } },
      { method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', summaryIndex: 0, delta: ' one task.' } },
      { method: 'item/completed', params: { item: { type: 'reasoning', id: 'r1', summary: [] } } },
    ];
    const out = heardAll(notices);
    expect(out.flatMap((e) => (e.type === 'thinking' ? [e.ended] : []))).toEqual([false, true]);
    expect(out.filter((e) => e.type === 'doing')).toHaveLength(1);
  });
});
