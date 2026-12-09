import { describe, expect, it } from 'vitest';
import { frontRequestAnswer, frontRequestValue } from './front-request.js';

describe('durable front answer replay', () => {
  it('refuses incomplete completed answers rather than fabricating a successful turn', () => {
    expect(frontRequestAnswer({ text: 'looks done', filed: [] }, { cut: false }).ok).toBe(false);
    expect(frontRequestAnswer({ text: 'looks done', filed: [], finish: 'stop', usage: null, ttftMs: 1, totalMs: 2 }, { cut: false }).ok).toBe(false);
  });

  it('restores only the documented missing turn fields for an explicit cut-filed answer', () => {
    expect(frontRequestAnswer({ text: 'it filed #1', filed: ['1'] }, { cut: true })).toMatchObject({ ok: true, value: { text: 'it filed #1', filed: ['1'], finish: 'unknown', usage: { cacheKnown: false }, messages: [] } });
    expect(frontRequestAnswer({ text: 'no filing list' }, { cut: true }).ok).toBe(false);
  });

  it('keeps conversation and tool messages out of the existing public receipt and RPC shape', () => {
    const value = frontRequestValue({ text: 'done', filed: ['1'], finish: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2, messages: [{ role: 'user', content: 'private session instructions' }] });
    expect(value).toEqual({ text: 'done', filed: ['1'], finish: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 });
    expect(JSON.stringify(value)).not.toContain('private session instructions');
  });

  it('preserves explicitly unknown cache telemetry on completed replay', () => {
    expect(frontRequestAnswer({ text: 'done', filed: [], finish: 'stop', usage: { input: 12, output: 4, cacheRead: 0, cacheWrite: 0, cacheKnown: false }, ttftMs: null, totalMs: 5 }, { cut: false })).toMatchObject({ ok: true, value: { usage: { input: 12, output: 4, cacheKnown: false } } });
  });
});
