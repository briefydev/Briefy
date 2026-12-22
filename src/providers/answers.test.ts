import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { answers, askedOn } from './answers.js';
import { askedRow, replying } from './answers-fixture.js';
import { givenBack, modelTurn, WAITS_FOR_MODEL } from './model-turns.js';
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

  // A local model still loading when the pick's clock ran out had its load aborted, and the chat's first turn loaded it
  // again; then the pick said it had not answered and never said it again when it did.
  it('says a slow row has not answered yet, lets its question run on to the word, unaborted, and says the word when it comes', async () => {
    let word = (): void => undefined;
    const late: string[] = [];
    const r = askedRow('ollama:m', [{ type: 'delta', text: 'ok' }], new Promise<void>((resolve) => { word = resolve; }));
    expect(await answers(r.c, 1, { late: (said) => late.push(said) })).toEqual(err('no answer yet in 1 s; it is still asked, and its answer is said when it comes'));
    expect([r.signals.length, r.signals[0]?.aborted, r.closed(), late]).toEqual([1, false, 0, []]);
    word();
    await vi.waitFor(() => { expect(r.closed()).toBe(1); });
    expect([r.signals[0]?.aborted, late]).toEqual([false, [expect.stringMatching(/^answered, after \d+ s$/u)]]);
  });

  // The pick's question went to a local model in the middle of another conversation's turn on it.
  it('asks a local model in its turn, saying it waits, and says the word once its turn came', async () => {
    const late: string[] = [];
    const r = askedRow('ollama:m', [{ type: 'delta', text: 'ok' }]);
    const local = { server: `http://127.0.0.1:1/v1/${randomUUID()}`, said: () => null, named: (model: string) => model };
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
    expect((await answers(askedRow('ollama:m', [{ type: 'delta', text: 'ok' }]).c, 60_000, { late: (said) => late.push(said) })).ok).toBe(true);
    expect(late).toEqual([]);
  });

  it('asks the installed CLI through its print door, by the model it was picked on', async () => {
    const seen: (string | null)[] = [];
    const cli = (model: string | null): Promise<Result<number, string>> => { seen.push(model); return Promise.resolve(ok(12)); };
    const r = askedRow('claude-binary:cli', []);
    expect(await answers({ ...r.c, model: 'default' }, 1000, { cli })).toEqual(ok(12));
    expect(await answers({ ...r.c, model: 'haiku' }, 1000, { cli })).toEqual(ok(12));
    expect([seen, r.asked]).toEqual([[null, 'haiku'], []]);
  });
});

describe('one question asked for its whole answer (the judge’s and the environment’s names, `harness/arbiter.ts`, `workers/kept-out.ts`)', () => {
  const same = (door: Provider): Provider => door;

  it('asks the row’s sealed door once with no tools, through its meter, closes it, and gives back every word', async () => {
    const r = askedRow('codex-thread:m', [{ type: 'delta', text: '{"asked": ' }, { type: 'delta', text: 'true}' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }]);
    let metered = 0;
    expect(await askedOn(r.c, (door) => { metered += 1; return door; })('q', 64, 1000)).toEqual(ok('{"asked": true}'));
    expect(r.asked.map((q) => [q.messages, q.tools, q.maxOutputTokens])).toEqual([[[{ role: 'user', content: 'q' }], [], 64]]);
    expect([metered, r.closed()]).toEqual([1, 1]);
  });

  // The environment's names were asked on the pick's door first, which on an ACP row runs the agent with its own tools.
  it('asks the sealed door alone where the row has the pick’s door too', async () => {
    const r = askedRow('openai-api:m', replying('{}'));
    let proofs = 0;
    const proof = (): Provider => { proofs += 1; return r.c.open(); };
    expect(await askedOn({ ...r.c, proof }, same)('q', 64, 1000)).toEqual(ok('{}'));
    expect([proofs, r.asked.length, r.closed()]).toEqual([0, 1, 1]);
  });

  // The judge's and the names' questions went to a local model in the middle of another conversation's turn on it.
  it('waits its turn on a local model another conversation holds, and is sent once that turn is given back', async () => {
    const r = askedRow('ollama:m', replying('{"asked": true}'));
    const local = { server: `http://127.0.0.1:1/v1/${randomUUID()}`, said: () => null, named: (model: string) => model };
    const door = { ...r.c.open(), local };
    const other = modelTurn(door, 'm');
    const asked = askedOn({ ...r.c, sealed: () => door }, same)('q', 64, 1000);
    await new Promise((resolve) => setImmediate(resolve));
    expect([r.asked.length, r.closed()]).toEqual([0, 0]);
    givenBack(other);
    expect(await asked).toEqual(ok('{"asked": true}'));
    expect([r.asked.length, r.closed()]).toEqual([1, 1]);
    // Its own turn is given back: the next conversation's comes.
    await modelTurn(door, 'm').taken.then((giveBack) => { giveBack(); });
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
