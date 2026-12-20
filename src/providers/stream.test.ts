// The plan's wave 6: a vendor's failure is said where it is caught (`stream.ts failedEvent`) — what failed, why and what
// to do now, read off what was thrown and the plan's and the network's own readers — and its words stay as they came.
import { describe, expect, it } from 'vitest';
import { failedEvent, streamOn } from './stream.js';
import { SPENT_PLAN, SPENT_SPEC } from './openai-fixture.js';
import { spentSaid } from './keys.js';

describe('a vendor’s failure, as its catcher says it', () => {
  it('says Briefy’s own clock and an aborted request by what was thrown, the words as they came', () => {
    const late = 'codex-thread: The operation was aborted due to timeout';
    expect(failedEvent(late, new DOMException(late, 'TimeoutError'))).toEqual({ type: 'error', message: late, fault: { what: 'The model took too long', why: 'No answer came in time, so Briefy stopped waiting.', next: 'Send it again', fix: { again: true } } });
    const cut = 'codex-thread: The operation was aborted.';
    expect(failedEvent(cut, new DOMException(cut, 'AbortError'))).toEqual({ type: 'error', message: cut, fault: { what: 'The answer stopped early', why: 'The request was closed before the model finished.', next: 'Send it again', fix: { again: true } } });
  });

  // S206: a disconnect that carries a plan's usage limit is that limit, in one sentence — never a sign-in or a network.
  it('says a plan’s usage spent in its one sentence, though it rode in on a disconnect', () => {
    const spent = failedEvent(SPENT_PLAN);
    expect(spent).toEqual({ type: 'error', message: SPENT_PLAN, fault: spentSaid(SPENT_SPEC) });
    expect(spent.fault?.what).toBe('ChatGPT plan: subscription sharing limit reached');
    expect(`${spent.fault?.what ?? ''} ${spent.fault?.next ?? ''}`).not.toMatch(/sign in|login|online|internet|API key|\/key/iu);
  });

  it('says a network that never answered, in the words of the step that follows', () => {
    const away = { what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null };
    expect(failedEvent("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)").fault).toEqual(away);
    expect(failedEvent('stream disconnected before completion: failed to lookup address information').fault).toEqual(away);
  });

  it('leaves anything else its own words, with no fault to guess at', () => {
    expect(failedEvent('invalid request', new Error('invalid request'))).toEqual({ type: 'error', message: 'invalid request' });
  });
});

describe('a stream the connection dropped under', () => {
  const thrown = async (cause: Error): Promise<unknown> => {
    const events = streamOn(() => Promise.resolve(null), (): Promise<AsyncIterable<never>> => Promise.reject(cause), () => ({ state: null, out: null }), null);
    for await (const ev of events) return ev;
    return null;
  };

  it('is marked dropped where the API answered nothing, and not where it answered with a status', async () => {
    expect(await thrown(new Error('The socket connection was closed unexpectedly.'))).toEqual({ type: 'error', message: 'The socket connection was closed unexpectedly.', dropped: true });
    expect(await thrown(Object.assign(new Error('400 bad request'), { status: 400 }))).toEqual({ type: 'error', message: '400 bad request' });
  });
});
