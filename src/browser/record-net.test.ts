import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import type { Kept } from '../drive/flows.js';
import type { Answer, Asked } from './protocol.js';
import { fell, replayable, replayOn, toReplay } from './record-net.js';

const START = 'https://app.example/items';
const read: Kept = { id: 1, steps: [{ step: 'wait', signal: 'text', value: 'Items' }, { step: 'expect', fact: 'text', value: 'Milk' }, { step: 'expect', fact: 'text', value: 'Eggs' }], prints: [null, null, null], requests: [{ method: 'GET', url: START, type: 'html' }, { method: 'GET', url: 'https://app.example/api/items', type: 'json' }, { method: 'GET', url: 'https://cdn.example/app.js', type: 'other' }], module: null, okRuns: 1, ended: '' };

describe('rung B (T8): a kept flow replayed from the site\'s own answers', () => {
  it('answers only a flow that reads and checks by words with no write on the wire', () => {
    expect(replayable(read)).toBe(true);
    expect(replayable({ ...read, steps: [...read.steps, { step: 'click', role: 'button', name: 'Add' }] })).toBe(false);
    expect(replayable({ ...read, steps: [{ step: 'expect', fact: 'selector', value: '#list li' }] })).toBe(false);
    expect(replayable({ ...read, requests: [...read.requests, { method: 'POST', url: 'https://app.example/api/items', type: 'json' }] })).toBe(false);
    expect(replayable({ ...read, requests: [] })).toBe(false);
  });

  it('replays the GETs on the flow\'s own site whose answers have words, and judges the answers', () => {
    expect(toReplay(read, START)).toEqual(read.requests.slice(0, 2));
    const answers = [{ url: START, status: 200, text: 'Items — your list' }, { url: 'https://app.example/api/items', status: 200, text: 'Milk Eggs' }];
    expect(fell(read, answers)).toBeNull();
    expect(fell(read, [answers[0] ?? { url: '', status: 0, text: '' }, { url: 'https://app.example/api/items', status: 500, text: '' }])).toBe('GET https://app.example/api/items answered 500');
    expect(fell(read, [{ url: START, status: 0, text: '' }])).toBe(`GET ${START} answered nothing`);
    expect(fell(read, [answers[0] ?? { url: '', status: 0, text: '' }, { url: 'https://app.example/api/items', status: 200, text: 'Milk' }])).toBe('“Eggs” is in none of the 2 answers');
  });

  it('asks the link once for the requests, and says what the link said when it fell', async () => {
    const asked: Asked[] = [];
    const link = { ask: (c: Asked): Promise<Result<Answer, string>> => { asked.push(c); return Promise.resolve(ok({ of: 'replay', results: [{ url: START, status: 200, text: 'items milk eggs' }, { url: 'https://app.example/api/items', status: 200, text: '' }] })); }, onFact: () => () => undefined };
    expect(await replayOn(link, START)(read)).toEqual({ held: true, words: 'items milk eggs\n' });
    expect(asked).toEqual([{ type: 'replay', requests: [{ url: START }, { url: 'https://app.example/api/items' }] }]);
    expect(await replayOn(link, START)({ ...read, steps: [{ step: 'click', role: 'button', name: 'Add' }] })).toEqual({ held: false, why: null });
    expect(await replayOn(link, 'https://other.example/')(read)).toEqual({ held: false, why: 'none of the flow’s requests is on its own site' });
    // An answer the door cut says so after it — and a check is never found in those words of Briefy's.
    const cut = { ask: (): Promise<Result<Answer, string>> => Promise.resolve(ok({ of: 'replay', results: [{ url: START, status: 200, text: 'items milk eggs', left: 85 }, { url: 'https://app.example/api/items', status: 200, text: '' }] })), onFact: () => () => undefined };
    expect(await replayOn(cut, START)(read)).toEqual({ held: true, words: `items milk eggs\n[15 of 100 characters shown; the rest is at ${START}]\n` });
    expect(await replayOn(cut, START)({ ...read, steps: [{ step: 'expect', fact: 'text', value: 'characters shown' }] })).toMatchObject({ held: false });
    const refused = { ask: (): Promise<Result<Answer, string>> => Promise.resolve(ok({ of: 'error', code: 'no welcome', text: 'no welcome from the daemon yet' })), onFact: () => () => undefined };
    expect(await replayOn(refused, START)(read)).toEqual({ held: false, why: 'no welcome from the daemon yet' });
  });
});
