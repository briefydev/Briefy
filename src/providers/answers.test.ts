import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { answers } from './answers.js';
import { givenBack, modelTurn, WAITS_FOR_MODEL } from './model-turns.js';
import { offlineCandidate } from './offline.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from './types.js';
import type { Candidate } from './index.js';

/** A row whose door says `events` once `heard` settles, and what it was asked, on which signal, and whether it was closed after. */
const row = (id: string, events: readonly StreamEvent[], heard: Promise<void> = Promise.resolve()): { readonly c: Candidate; readonly asked: ChatRequest[]; readonly signals: AbortSignal[]; readonly closed: () => number } => {
  const asked: ChatRequest[] = [], signals: AbortSignal[] = [];
  let closed = 0;
  const provider: Provider = {
    id: 'openai', toolMode: 'dispatch', keepsHistory: false,
    close: () => { closed += 1; return Promise.resolve(); },
    async *stream(req, signal) { asked.push(req); if (signal !== undefined) signals.push(signal); await heard; yield* events; },
  };
  return { c: { ...offlineCandidate(), id, model: 'm', open: () => provider, sealed: () => provider }, asked, signals, closed: () => closed };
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

  // A local model still loading when the pick's clock ran out had its load aborted, and the chat's first turn loaded it
  // again; then the pick said it had not answered and never said it again when it did.
  it('says a slow row has not answered yet, lets its question run on to the word, unaborted, and says the word when it comes', async () => {
    let word = (): void => undefined;
    const late: string[] = [];
    const r = row('ollama:m', [{ type: 'delta', text: 'ok' }], new Promise<void>((resolve) => { word = resolve; }));
    expect(await answers(r.c, 1, { late: (said) => late.push(said) })).toEqual(err('no answer yet in 1 s; it is still asked, and its answer is said when it comes'));
    expect([r.signals.length, r.signals[0]?.aborted, r.closed(), late]).toEqual([1, false, 0, []]);
    word();
    await vi.waitFor(() => { expect(r.closed()).toBe(1); });
    expect([r.signals[0]?.aborted, late]).toEqual([false, [expect.stringMatching(/^answered, after \d+ s$/u)]]);
  });

  // The pick's question went to a local model in the middle of another conversation's turn on it.
  it('asks a local model in its turn, saying it waits, and says the word once its turn came', async () => {
    const late: string[] = [];
    const r = row('ollama:m', [{ type: 'delta', text: 'ok' }]);
    const local = { server: `http://127.0.0.1:1/v1/${randomUUID()}`, window: () => Promise.resolve(null), said: () => null, named: (model: string) => model };
    const provider = { ...r.c.open(), local };
    const other = modelTurn(provider, 'm');
    expect(await answers({ ...r.c, open: () => provider, sealed: () => provider }, 60_000, { late: (said) => late.push(said) })).toEqual(err(`${WAITS_FOR_MODEL}; the question is asked in its turn, and its answer is said when it comes`));
    expect([r.asked.length, late]).toEqual([0, []]);
    givenBack(other);
    await vi.waitFor(() => { expect(r.closed()).toBe(1); });
    expect([r.asked.length, late]).toEqual([1, [expect.stringMatching(/^answered, after \d+ s$/u)]]);
  });

  it('says nothing late of a row that answered inside its clock', async () => {
    const late: string[] = [];
    expect((await answers(row('ollama:m', [{ type: 'delta', text: 'ok' }]).c, 60_000, { late: (said) => late.push(said) })).ok).toBe(true);
    expect(late).toEqual([]);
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
