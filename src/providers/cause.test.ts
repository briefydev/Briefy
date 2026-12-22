// What ended a vendor's call is read from what the vendor gives as data. Codex's shapes below are the ones its CLI
// 0.177.1 sent when a stand-in API answered it with each failure.
import { describe, expect, it } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeCause, claudeHeard, codexCause, limitSaid, thrownCause, type ClaudeHeard } from './cause.js';

describe('an API’s failure, by its status or the code the runtime threw', () => {
  it('tells a refused login, a full model and a host never reached apart, and names nothing else', () => {
    expect([401, 503, 529].map((status) => thrownCause({ status })?.kind)).toEqual(['login', 'capacity', 'capacity']);
    expect([400, 403, 429, 500].map((status) => thrownCause({ status }))).toEqual([undefined, undefined, undefined, undefined]);
    expect(thrownCause(new Error('Connection error.', { cause: { code: 'ENOTFOUND' } }))).toEqual({ kind: 'offline' });
    // Words that only sound like one are no signal.
    expect(thrownCause(new Error('401 Unauthorized: model overloaded, ENOTFOUND'))).toBeUndefined();
  });
});

describe('Codex’s own class of a failure', () => {
  it('reads its app-server’s spelling and its session log’s alike', () => {
    for (const [said, kind] of [['usageLimitExceeded', 'limit'], ['usage_limit_exceeded', 'limit'], ['serverOverloaded', 'capacity'], ['server_overloaded', 'capacity'], ['unauthorized', 'login']] as const) expect([said, codexCause(said)?.kind]).toEqual([said, kind]);
    expect(codexCause({ httpConnectionFailed: { httpStatusCode: 401 } })).toEqual({ kind: 'login' });
    expect(codexCause({ http_connection_failed: { http_status_code: 529 } })).toEqual({ kind: 'capacity' });
    expect(codexCause({ responseStreamDisconnected: { httpStatusCode: null } })).toEqual({ kind: 'offline' });
    for (const info of ['other', 'sandboxError', undefined, null, {}, { httpConnectionFailed: { httpStatusCode: 500 } }]) expect(codexCause(info)).toBeUndefined();
  });
});

const say = (m: Record<string, unknown>): SDKMessage => m as unknown as SDKMessage;
const window = (info: Record<string, unknown>): SDKMessage => say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_000, rateLimitType: 'five_hour', ...info } });
const failed = (error: string, parent: string | null = null): SDKMessage => say({ type: 'assistant', parent_tool_use_id: parent, error, message: {} });
const after = (...said: readonly SDKMessage[]): ClaudeHeard => said.reduce<ClaudeHeard>((h, m) => claudeHeard(m, h), {});

describe('the Claude CLI’s failure', () => {
  it('is a shut window where the CLI said the window shut, with its reset', () => {
    expect(claudeCause(after(window({}), failed('rate_limit')), 429)).toEqual({ kind: 'limit', resetsAt: 1_800_000_000_000 });
    // Reopened, or only its owner can lift it: nothing to wait for.
    for (const last of [window({ status: 'allowed' }), window({ rateLimitType: 'overage' }), window({ errorCode: 'credits_required' })]) expect(claudeCause(after(window({}), last, failed('rate_limit')), 429)).toBeUndefined();
    // Another failure while the window is shut is that failure.
    expect(claudeCause(after(window({}), failed('authentication_failed')), 401)).toEqual({ kind: 'login' });
  });

  it('is the network only where the last try got no answer, and never a sub-agent’s', () => {
    const lost = say({ type: 'system', subtype: 'api_retry', error_status: null, error: 'unknown' });
    expect(claudeCause(after(lost, failed('unknown')), null)).toEqual({ kind: 'offline' });
    expect(claudeCause(after(lost, say({ type: 'assistant', parent_tool_use_id: null, message: {} })), null)).toBeUndefined();
    expect(claudeCause(after(failed('overloaded')), 529)).toEqual({ kind: 'capacity' });
    expect(claudeCause(after(failed('overloaded', 'toolu_1')), null)).toBeUndefined();
  });
});

it('says a shut window as a fault, with its reset where one is known', () => {
  expect(limitSaid({ kind: 'limit' })).toMatchObject({ what: 'You’ve hit your plan’s limit', fix: { line: '/model' } });
  expect(limitSaid({ kind: 'limit', resetsAt: Date.now() + 60_000 })?.why).toMatch(/^It resets /u);
  expect(limitSaid({ kind: 'login' })).toBeUndefined();
});
