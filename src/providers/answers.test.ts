import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { answers, askedOf, askedOn } from './answers.js';
import { askedRow } from './answers-fixture.js';
import { offlineCandidate } from './offline.js';
import { EMPTY_USAGE, type Provider } from './types.js';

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
    const said = (model: string | null, question: unknown): Promise<Result<string, string>> => { seen.push([model, question]); return Promise.resolve(ok('{}')); };
    expect(await askedOf({ ...askedRow('claude-binary:cli', []).c, model: 'default' }, q, 1000, { said })).toEqual(ok('{}'));
    expect(seen).toEqual([[null, q]]);
    const session = askedRow('claude-session:m', []);
    expect((await askedOf({ ...session.c, sealed: null }, q, 1000)).ok).toBe(false);
    expect(session.asked).toEqual([]);
  });
});

describe('one question asked for its whole answer (the judge’s, `harness/arbiter.ts`)', () => {
  const same = (door: Provider): Provider => door;

  it('asks the row’s sealed door once with no tools, through its meter, closes it, and gives back every word', async () => {
    const r = askedRow('codex-thread:m', [{ type: 'delta', text: '{"asked": ' }, { type: 'delta', text: 'true}' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
    let metered = 0;
    expect(await askedOn(r.c, (door) => { metered += 1; return door; })('q', 64, 1000)).toEqual(ok('{"asked": true}'));
    expect(r.asked.map((q) => [q.messages, q.tools, q.maxOutputTokens])).toEqual([[[{ role: 'user', content: 'q' }], [], 64]]);
    expect([metered, r.closed()]).toEqual([1, 1]);
  });

  it('asks the installed CLI in its print mode, the question whole, by the model it was picked on', async () => {
    const seen: [string | null, string][] = [];
    const said = (model: string | null, q: { readonly prompt: string }): Promise<Result<string, string>> => { seen.push([model, q.prompt]); return Promise.resolve(ok('{"asked": false}')); };
    const r = askedRow('claude-binary:cli', []), cli = { ...r.c, sealed: null };
    expect(await askedOn({ ...cli, model: 'default' }, same, { said })('q', 64)).toEqual(ok('{"asked": false}'));
    expect(await askedOn({ ...cli, model: 'haiku' }, same, { said })('q', 64)).toEqual(ok('{"asked": false}'));
    expect([seen, r.asked]).toEqual([[[null, 'q'], ['haiku', 'q']], []]);
  });

  // An ACP agent's only other door is the pick's check, which runs the agent with its own tools in the person's folder.
  it('asks nothing of a row with no sealed door, its pick’s door included, or of the stand-in where nothing is signed in, and says so', async () => {
    const r = askedRow('acp:cursor', []);
    expect(await askedOn({ ...r.c, sealed: null, proof: r.c.open }, same)('q', 64)).toEqual(err('the chat’s model (acp:cursor) has no tool-free door to ask through'));
    expect(await askedOn(offlineCandidate(), same)('q', 64)).toEqual(err('no model is signed in'));
    expect(r.asked).toEqual([]);
  });
});
