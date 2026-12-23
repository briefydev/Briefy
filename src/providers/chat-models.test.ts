import { describe, expect, it } from 'vitest';
import type { ChatCall } from '../memory/chat-usage.js';
import { chatByModel } from './chat-models.js';

const USAGE = { input: 1000, output: 50, cacheRead: 600, cacheWrite: 100 };
let made = 0;
const call = (path: string, o: Partial<ChatCall> = {}): ChatCall => ({ id: `c${String((made += 1))}`, path, model: 'm', served: '', mine: true, whole: true, usage: USAGE, costUsd: 0, ...o });

describe('a chat’s calls by model', () => {
  it.each([
    ['openai-api:m', 400], ['codex-thread:m', 400], ['codex-app:m', 400], ['compat:box:m', 400],
    ['anthropic-api:m', 1100], ['claude-session:m', 1100],
  ])('means the same by sent and cached on %s', (path, sent) => {
    expect(chatByModel([call(path)])).toMatchObject([{ sent, cached: 600, output: 50 }]);
  });

  it('adds up each model’s calls, and keeps Briefy’s own apart', () => {
    const rows = chatByModel([call('openai-api:a', { costUsd: 0.5 }), call('openai-api:b'), call('openai-api:a', { costUsd: 0.25 }), call('openai-api:a', { mine: false })]);
    expect(rows.map((r) => [r.path, r.mine, r.calls, r.sent, r.costUsd])).toEqual([['openai-api:a', true, 2, 800, 0.75], ['openai-api:b', true, 1, 400, 0], ['openai-api:a', false, 1, 400, 0]]);
  });

  it('gives each model of one call its own tokens, and counts what the call left untold once', () => {
    const one = { id: 'one', whole: false }, rows = chatByModel([call('claude-session:m', { ...one, served: 'm' }), call('claude-session:m', { ...one, served: 'helper', costUsd: 0.1 }), call('claude-session:m', { served: 'm-dated' })]);
    expect(rows.map((r) => [r.model, r.calls, r.sent, r.untold, r.costUsd])).toEqual([['m', 2, 2200, 1, 0], ['helper', 1, 1100, 0, 0.1]]);
  });

  it('counts a call that said nothing, and never calls an unknown cache none', () => {
    expect(chatByModel([call('acp:x', { usage: null, whole: false })])).toMatchObject([{ calls: 1, untold: 1, sent: 0 }]);
    expect(chatByModel([call('compat:box:m', { usage: { ...USAGE, cacheRead: 0, cacheKnown: false } }), call('compat:box:m')])).toMatchObject([{ sent: 1400, cached: null }]);
  });
});
