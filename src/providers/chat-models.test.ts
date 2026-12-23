import { describe, expect, it } from 'vitest';
import type { ChatCall } from '../memory/chat-usage.js';
import { chatByModel } from './chat-models.js';
import { costUsd } from './models.js';
import { freshStore } from '../harness/fixture.js';
import { billedToday, dayHeld } from '../harness/spend.js';

const USAGE = { input: 1000, output: 50, cacheRead: 600, cacheWrite: 100 };
let made = 0;
const call = (path: string, o: Partial<ChatCall> = {}): ChatCall => ({ id: `c${String((made += 1))}`, path, model: 'm', served: '', mine: true, whole: true, usage: USAGE, costUsd: 0, ...o });

describe('a chat’s calls by model', () => {
  it.each([
    ['openai-api:m', 400], ['codex-thread:m', 400], ['codex-app:m', 400], ['compat:box:m', 400],
    ['anthropic-api:m', 1100], ['claude-session:m', 1100], ['claude-binary:m', 1100],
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

  it('has no row for an answer no model was asked for', () => {
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, asked = { model: 'default', usage: none };
    expect(chatByModel([call('claude-binary:cli', asked)])).toEqual([]);
    // A count that leaves something unsaid is no zero.
    expect(chatByModel([call('claude-binary:cli', { ...asked, whole: false }), call('acp:cli', { model: 'default', usage: { ...none, cacheKnown: false } })])).toHaveLength(2);
  });

  it('names and prices what answered where the installed CLI chose the model itself', () => {
    const asked = { model: 'default', served: 'claude-opus-5-5' }, rows = chatByModel([call('claude-binary:cli', asked), call('claude-binary:cli', asked), call('acp:cli', { model: 'default' })]);
    expect(rows.map((r) => [r.path, r.model, r.calls])).toEqual([['claude-binary:cli', 'claude-opus-5-5', 2], ['acp:cli', 'default', 1]]);
    expect(rows[0]?.listUsd).toBeCloseTo(2 * (costUsd('claude-opus-5-5', USAGE) ?? 0));
  });

  it('prices a call’s exact tokens at its model’s own price, by each vendor’s count, beside what was billed', () => {
    const M = 1_000_000, usage = { input: 3 * M, output: M, cacheRead: M, cacheWrite: 0 };
    const [claude] = chatByModel([call('claude-session:claude-opus-5-5', { model: 'claude-opus-5-5', usage })]);
    expect(claude).toMatchObject({ costUsd: 0, listUsd: costUsd('claude-opus-5-5', usage) });
    expect(claude?.listUsd).toBeCloseTo(3 * 4 + 0.2 + 20);
    const rows = [call('claude-session:x', { model: 'claude-opus-5-5', usage, costUsd: 0.5 }), call('claude-session:x', { model: 'claude-opus-5-5', usage })];
    expect(chatByModel(rows)).toMatchObject([{ costUsd: 0.5, listUsd: 2 * (claude?.listUsd ?? 0) }]);
  });

  it('estimates plan work without billing it: the day’s money and its ceiling stand where they stood', () => {
    const store = freshStore(), now = Date.now(), ceiling = 5, usage = { ...USAGE, output: 1_000_000 };
    const before = dayHeld(store, ceiling, now), saved = store.takeRequest('/repo', 'r', 'words');
    if (!saved.ok) throw saved.error;
    const on = { path: 'claude-session:claude-opus-5-5', model: 'claude-opus-5-5' };
    expect(store.beginInvocation({ id: 'plan', parent: { repo: '/repo', ref: 'r', at: saved.value.request.at }, dispatchId: null, requestHash: 'h', taskId: null, goalId: null, workerId: 'front', role: 'front', ...on }).ok).toBe(true);
    expect(store.observeInvocation('plan', { usage, completeness: 'complete', terminal: true }).ok).toBe(true);
    expect(chatByModel([call(on.path, { ...on, usage })])[0]?.listUsd).toBeGreaterThan(ceiling);
    expect(billedToday(store, now)).toBe(0);
    expect(before).toMatchObject({ ok: true, value: { over: '' } });
    expect(dayHeld(store, ceiling, now)).toEqual(before);
    expect(store.addUsage({ taskId: null, workerId: 'front', path: 'fake:key', role: '', ...USAGE, costUsd: 6 }).ok).toBe(true);
    const over = dayHeld(store, ceiling, now);
    expect(over.ok && over.value.over).toContain('$6.00');
    store.close();
  });

  it('has no price for a model nobody priced, nor for a count that leaves the cache unsaid', () => {
    expect(chatByModel([call('codex-app:default', { model: 'default' })])).toMatchObject([{ listUsd: null }]);
    expect(chatByModel([call('claude-session:x', { model: 'claude-opus-5-5' }), call('claude-session:x', { model: 'claude-opus-5-5', usage: { ...USAGE, cacheKnown: false } })])).toMatchObject([{ listUsd: null }]);
  });

  it('counts a call that said nothing, and never calls an unknown cache none', () => {
    expect(chatByModel([call('acp:x', { usage: null, whole: false })])).toMatchObject([{ calls: 1, untold: 1, sent: 0 }]);
    expect(chatByModel([call('compat:box:m', { usage: { ...USAGE, cacheRead: 0, cacheKnown: false } }), call('compat:box:m')])).toMatchObject([{ sent: 1400, cached: null }]);
  });
});
