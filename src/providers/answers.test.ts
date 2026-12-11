import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { answers } from './answers.js';
import { offlineCandidate } from './offline.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from './types.js';
import type { Candidate } from './index.js';

/** A row whose door says `events`, and what it was asked, and whether it was closed after. */
const row = (id: string, events: readonly StreamEvent[]): { readonly c: Candidate; readonly asked: ChatRequest[]; readonly closed: () => number } => {
  const asked: ChatRequest[] = [];
  let closed = 0;
  const provider: Provider = {
    id: 'openai', toolMode: 'dispatch', keepsHistory: false,
    close: () => { closed += 1; return Promise.resolve(); },
    async *stream(req) { asked.push(req); await Promise.resolve(); yield* events; },
  };
  return { c: { ...offlineCandidate(), id, model: 'm', open: () => provider, sealed: () => provider }, asked, closed: () => closed };
};

describe('a picked model asked one word (prove before ready, 2026-12-11)', () => {
  it('answers through its own sealed door, with no tools, and closes it after', async () => {
    const r = row('ollama:m', [{ type: 'delta', text: 'ok' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
    expect((await answers(r.c)).ok).toBe(true);
    expect(r.asked.map((q) => [q.tools, q.messages.length])).toEqual([[[], 1]]);
    expect(r.closed()).toBe(1);
  });

  it('says what the vendor said where it did not answer, and the stand-in where nothing is signed in never answers', async () => {
    const r = row('openai-api:m', [{ type: 'error', message: 'HTTP 401: invalid api key' }]);
    expect(await answers(r.c)).toEqual(err('HTTP 401: invalid api key'));
    expect(r.closed()).toBe(1);
    expect(await answers(row('none:offline', []).c)).toEqual(err('no model is signed in'));
  });

  it('asks the installed CLI through its print door, by the model it was picked on', async () => {
    const seen: (string | null)[] = [];
    const cli = (model: string | null): Promise<Result<number, string>> => { seen.push(model); return Promise.resolve(ok(12)); };
    const r = row('claude-binary:cli', []);
    expect(await answers({ ...r.c, model: 'default' }, 1000, { cli })).toEqual(ok(12));
    expect(await answers({ ...r.c, model: 'haiku' }, 1000, { cli })).toEqual(ok(12));
    expect([seen, r.asked]).toEqual([[null, 'haiku'], []]);
  });
});
