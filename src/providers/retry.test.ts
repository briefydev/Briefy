// The vendors' own retries, read into one event (the owner, 2026-09-24: offline, "one line of error" and "1/10,
// 2/10"). Every line below is one the real CLI printed with the network cut (Claude Code 2.1.281, Codex 0.149.1).
import { describe, expect, it } from 'vitest';
import { SPENT_PLAN } from './openai-fixture.js';
import { claudeRetry, codexRetry, modelCapacity, UNREACHABLE, vendorClosed } from './retry.js';

describe('a vendor trying again is news, never the turn’s end', () => {
  it('recognizes model and API capacity wording without mistaking local overload or login limits for it', () => {
    for (const error of ['Selected model is at capacity. Please try a different model.', 'model overloaded', '529 overloaded', 'API Error: overloaded', '{"type":"overloaded_error","message":"Overloaded"}', 'The service is overloaded']) expect(modelCapacity(error)).toBe(true);
    for (const error of ['CPU overloaded', 'disk is full', '429 rate limited', SPENT_PLAN, 'invalid request', '']) expect(modelCapacity(error)).toBe(false);
  });
  it('reads the Claude CLI’s api_retry — its count and its wait; no status is the network', () => {
    expect(claudeRetry({ attempt: 3, max_retries: 10, retry_delay_ms: 2307, error_status: null, error: 'unknown' })).toEqual({ type: 'retry', attempt: 3, of: 10, inMs: 2307, reason: UNREACHABLE });
    expect(claudeRetry({ attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'overloaded' }).reason).toBe('the API is overloaded (529)');
    expect(claudeRetry({ attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 500, error: 'a_word_it_learns_later' }).reason).toBe('API error (500)');
  });

  it('reads Codex’s `Reconnecting...` as a retry — counted, or waiting for the network — and nothing else', () => {
    // Codex's own words are the reason, as they came: none of them is read for a network.
    const lookup = 'stream disconnected before completion: failed to lookup address information: nodename nor servname provided, or not known';
    expect(codexRetry(`Reconnecting... 2/5 (${lookup})`)).toEqual({ type: 'retry', attempt: 2, of: 5, inMs: null, reason: lookup });
    expect(codexRetry('Reconnecting... waiting for network (Connection failed: error sending request)')).toEqual({ type: 'retry', attempt: null, of: null, inMs: null, reason: 'Connection failed: error sending request' });
    // Codex 0.166 says the detail beside its line (`additionalDetails`), and no detail leaves the state its line names.
    expect(codexRetry('Reconnecting... 1/1', 'unexpected status 401 Unauthorized: Incorrect API key provided')).toEqual({ type: 'retry', attempt: 1, of: 1, inMs: null, reason: 'unexpected status 401 Unauthorized: Incorrect API key provided' });
    expect([codexRetry('Reconnecting... waiting for network')?.reason, codexRetry('Reconnecting... 2/5')?.reason]).toEqual(['waiting for network', 'reconnecting']);
    // Words that name a network, a timeout or a refusal are no different from any others.
    for (const words of ['connection refused by the proxy policy', 'request timed out waiting for approval', 'dns record updated']) expect(codexRetry(`Reconnecting... 1/5 (${words})`)?.reason).toBe(words);
    expect(codexRetry('Reconnecting... 1/5 (unexpected status 503 Service Unavailable)')?.reason).toBe('unexpected status 503 Service Unavailable');
    // A real error stays one: the turn ends on it.
    expect(codexRetry('You’ve hit your usage limit. Try again on the 27th.')).toBeNull();
    // S206: a plan's usage limit riding a disconnect was sent again five times — it is the turn's end, not a retry.
    expect(codexRetry(`Reconnecting... 1/5 (${SPENT_PLAN})`)).toBeNull();
  });

  it('S206: a spent plan is no try at any count, nor a wait for the network; a lost network still is both', () => {
    // The owner saw `can’t connect to the API · attempt 5/5`; past its last try Codex waits for the network for good.
    for (const said of [`Reconnecting... 5/5 (${SPENT_PLAN})`, `Reconnecting... waiting for network (${SPENT_PLAN})`]) expect(codexRetry(said)).toBeNull();
    const lost = '(stream disconnected before completion: failed to lookup address information: nodename nor servname provided, or not known)';
    expect(codexRetry(`Reconnecting... 5/5 ${lost}`)).toEqual({ type: 'retry', attempt: 5, of: 5, inMs: null, reason: lost.slice(1, -1) });
    expect(codexRetry(`Reconnecting... waiting for network ${lost}`)).toEqual({ type: 'retry', attempt: null, of: null, inMs: null, reason: lost.slice(1, -1) });
  });

  // 2026-10-28: 44 drops on the native Codex workers, several in the same second every ~10 min, each stored as
  // `can’t connect to the API` with Codex's own words gone, so no one could say which layer failed. "disconnected"
  // read as "connect": a stream the vendor closed (Codex 0.160's own words) was called the network.
  it('never calls a stream the vendor closed the network: its own words are the reason', () => {
    const closed = 'stream disconnected before completion: websocket closed by server before response.completed';
    expect(codexRetry(`Reconnecting... 1/5 (${closed})`)).toEqual({ type: 'retry', attempt: 1, of: 5, inMs: null, reason: closed });
    // The vendor's close is its own layer, in both of Codex 0.160's transports; the network, a stall and a 503 are not it.
    for (const reason of [closed, 'stream disconnected before completion: stream closed before response.completed']) expect(vendorClosed(reason)).toBe(true);
    for (const reason of [UNREACHABLE, 'idle timeout waiting for websocket', 'unexpected status 503 Service Unavailable']) expect(vendorClosed(reason)).toBe(false);
  });
});
