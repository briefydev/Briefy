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

  /** What an SDK throws for a request the runtime could not make: its own connection error, the runtime's as its cause. */
  const wrapped = (code: string): Error => new Error('Connection error.', { cause: Object.assign(new TypeError(`${code}: failed`), { code }) });

  it('says a host that was never reached by the code the runtime threw, however its SDK wrapped it', () => {
    const away = { what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null };
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']) {
      expect([code, failedEvent('Connection error.', wrapped(code)).fault]).toEqual([code, away]);
      expect([code, failedEvent(`${code}: failed`, Object.assign(new TypeError(`${code}: failed`), { code })).fault]).toEqual([code, away]);
    }
  });

  // The words of an error once decided this: a failed call that only mentioned a network, or a connection cut on the
  // way, was said offline and never sent again.
  it('reads no network off an error’s words: the same words with no such code carry no fault', () => {
    for (const words of ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", 'Connection error.', 'fetch failed', 'read ECONNRESET', 'the test for "connection timed out" fails', 'could not resolve host in the fixture']) {
      expect(failedEvent(words)).toEqual({ type: 'error', message: words });
      expect(failedEvent(words, new Error(words))).toEqual({ type: 'error', message: words });
    }
  });

  it('carries the status the API answered with, and none where it did not answer', () => {
    expect(failedEvent('429 too many requests', Object.assign(new Error('429 too many requests'), { status: 429 }))).toEqual({ type: 'error', message: '429 too many requests', status: 429 });
    expect(failedEvent('expected status 429 but received 200', new Error('expected status 429 but received 200'))).toEqual({ type: 'error', message: 'expected status 429 but received 200' });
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
    expect(await thrown(Object.assign(new Error('400 bad request'), { status: 400 }))).toEqual({ type: 'error', message: '400 bad request', status: 400 });
  });

  /** What each SDK and the runtime throw for a connection cut on the way, as read off both against a local stand-in. */
  const reset = Object.assign(new TypeError('ECONNRESET: The socket connection was closed unexpectedly.'), { code: 'ECONNRESET' });
  it.each([
    ['an SDK’s connection error over a reset', new Error('Connection error.', { cause: reset })],
    ['the runtime’s reset mid-stream', reset],
    ['a bare fetch failure', new TypeError('fetch failed')],
    ['an SDK’s own timeout', Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' })],
    ['a stream the peer ended', new TypeError('terminated')],
  ])('is marked dropped, to be sent once more, for %s', async (_, cause) => {
    expect(await thrown(cause)).toEqual({ type: 'error', message: cause.message, dropped: true });
  });

  it('is not sent again where the host was never reached: the fault says so', async () => {
    const refused = new Error('Connection error.', { cause: Object.assign(new TypeError('ECONNREFUSED: Unable to connect.'), { code: 'ECONNREFUSED' }) });
    expect(await thrown(refused)).toMatchObject({ type: 'error', message: 'Connection error.', fault: { what: 'Can’t reach the model' } });
    expect(await thrown(refused)).not.toHaveProperty('dropped');
  });
});
