import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { answers, askedOf } from './answers.js';
import { askedRow } from './answers-fixture.js';
import { EMPTY_USAGE } from './types.js';

describe('a picked model asked one word (prove before ready, 2026-12-11)', () => {
  it('answers through its own sealed door, with no tools, and closes it after', async () => {
    const r = askedRow('ollama:m', [{ type: 'delta', text: 'ok' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
    expect((await answers(r.c)).ok).toBe(true);
    expect(r.asked.map((q) => [q.tools, q.messages.length])).toEqual([[[], 1]]);
    expect(r.closed()).toBe(1);
  });

  it('says what the vendor said where it did not answer, and the stand-in where nothing is signed in never answers', async () => {
    const r = askedRow('openai-api:m', [{ type: 'error', message: 'HTTP 401: invalid api key' }]);
    expect(await answers(r.c)).toEqual(err('HTTP 401: invalid api key'));
    expect(r.closed()).toBe(1);
    expect(await answers(askedRow('none:offline', []).c)).toEqual(err('no model is signed in'));
  });

  it('asks the installed CLI through its print door, by the model it was picked on', async () => {
    const seen: (string | null)[] = [];
    const cli = (model: string | null): Promise<Result<number, string>> => { seen.push(model); return Promise.resolve(ok(12)); };
    const r = askedRow('claude-binary:cli', []);
    expect(await answers({ ...r.c, model: 'default' }, 1000, { cli })).toEqual(ok(12));
    expect(await answers({ ...r.c, model: 'haiku' }, 1000, { cli })).toEqual(ok(12));
    expect([seen, r.asked]).toEqual([[null, 'haiku'], []]);
  });

  it('puts a question on the same doors, never the conversation\'s own, and returns what was said', async () => {
    const q = { system: 'Answer in JSON.', prompt: 'The names: ["A"]', maxOutputTokens: 100 };
    const r = askedRow('openai-api:m', [{ type: 'delta', text: '{"A": ' }, { type: 'delta', text: 'true}' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
    expect(await askedOf(r.c, q, 1000)).toEqual(ok('{"A": true}'));
    expect([r.asked.map((a) => [a.tools, a.messages]), r.closed()]).toEqual([[[[], [{ role: 'user', content: 'Answer in JSON.\n\nThe names: ["A"]' }]]], 1]);
    const seen: unknown[] = [];
    const asked = (question: unknown): Promise<Result<string, string>> => { seen.push(question); return Promise.resolve(ok('{}')); };
    expect(await askedOf({ ...askedRow('claude-binary:cli', []).c, model: 'default' }, q, 1000, { asked })).toEqual(ok('{}'));
    expect(seen).toEqual([{ model: null, system: q.system, prompt: q.prompt }]);
    const session = askedRow('claude-session:m', []);
    expect((await askedOf({ ...session.c, sealed: null }, q, 1000)).ok).toBe(false);
    expect(session.asked).toEqual([]);
  });
});
