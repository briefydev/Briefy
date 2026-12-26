// A Codex turn's usage as the server says it: a cached count it never sent is an unknown cache, never a 0% hit.
import { describe, expect, it } from 'vitest';
import type { Notice } from './codex-app.js';
import { HEARD_NOTHING, heardOf, type TurnOf } from './codex-heard.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from './openai-fixture.js';
import { spentSaid } from './keys.js';
import type { StreamEvent } from './types.js';

const TURN: TurnOf = { turnId: 'tu1', asked: 'm', before: null, plan: 'codex' };

/** The turn failed with Codex's class `info`. */
const failing = (info: unknown, message = 'x') => heardOf({ method: 'turn/completed', params: { turn: { id: 'tu1', status: 'failed', error: { message, codexErrorInfo: info } } } }, HEARD_NOTHING, TURN);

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

it('says a proposed plan whole as it ends, whatever was streamed of it, in a paragraph of its own', () => {
  const plan = { type: 'plan', id: 'p1', text: '# Plan\n- first\n- second\n' };
  const said = heardAll([
    { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm1', text: 'Here it is.', phase: null } } },
    { method: 'item/started', params: { item: { ...plan, text: '' } } },
    { method: 'item/plan/delta', params: { itemId: 'p1', delta: '# Pl' } },
    { method: 'item/completed', params: { item: plan } },
  ]);
  expect(said).toEqual([{ type: 'delta', text: 'Here it is.' }, { type: 'delta', text: `\n\n${plan.text}` }]);
});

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

  // The daemon's forwarder heard the plan's code; Codex itself says only a cut stream, at a try and at the end.
  it('ends the turn at once on a shared plan’s usage spent: another try is refused the same way (S206)', () => {
    const cut = { method: 'error', params: { error: { message: 'Reconnecting... 1/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: SPENT_PLAN }, willRetry: true } };
    planOut();
    try {
      const spent = { type: 'error', message: SPENT_PLAN, fault: spentSaid(SPENT_SPEC), cause: { kind: 'spent' } };
      const step = heardOf(cut, HEARD_NOTHING, TURN);
      expect([step.ended, step.out]).toEqual([true, [spent]]);
      expect(failing('other', SPENT_PLAN).out).toEqual([spent]);
      // A login of its own is on no shared plan, and a failure Codex classes is that failure.
      expect(heardOf(cut, HEARD_NOTHING, { turnId: 'tu1', asked: 'm', before: null }).ended).toBe(false);
      expect(failing('contextWindowExceeded').out).toEqual([{ type: 'error', message: expect.any(String) as unknown }]);
      expect(failing({ httpConnectionFailed: { httpStatusCode: 401 } }).out).toMatchObject([{ cause: { kind: 'login' } }]);
    } finally { plansBack(); }
    // The same words with no code heard are a cut stream like any other.
    expect(heardOf(cut, HEARD_NOTHING, TURN).ended).toBe(false);
  });

  it('ends on what its last try met where Codex classes the end `other`, until the turn moves again', () => {
    const cut: Notice = { method: 'error', params: { error: { message: 'Reconnecting... 1/1', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } }, willRetry: true } };
    const end: Notice = { method: 'turn/completed', params: { turn: { id: 'tu1', status: 'failed', error: { message: 'stream closed', codexErrorInfo: 'other' } } } };
    expect(heardAll([cut, end]).at(-1)).toEqual({ type: 'error', message: 'stream closed', cause: { kind: 'offline' } });
    expect(heardAll([cut, { method: 'item/started', params: { item: { type: 'reasoning', id: 'r1' } } }, end]).at(-1)).toEqual({ type: 'error', message: 'stream closed' });
  });

  it('is still news, not an end, for a network that dropped', () => {
    const step = retrying('Reconnecting... 2/5 (stream disconnected before completion: failed to lookup address information)');
    expect([step.ended, step.out.map((e) => e.type)]).toEqual([false, ['retry']]);
  });

  // Codex 0.166's own notice, taken from its app-server against an API that never answered: the detail rides beside the line.
  it('says the detail the notice carries beside its line, in the server’s words', () => {
    const error = { message: 'Reconnecting... waiting for network', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: 'Connection failed: error sending request', misalignment: null };
    const step = heardOf({ method: 'error', params: { error, willRetry: true, threadId: 'th', turnId: TURN.turnId } }, HEARD_NOTHING, TURN);
    expect(step.out).toEqual([{ type: 'retry', attempt: null, of: null, inMs: null, reason: 'Connection failed: error sending request', cause: { kind: 'offline' } }]);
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
