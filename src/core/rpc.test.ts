// The wire's own splitter (R25): one request is one line, and a line that never ends is not a request. A
// connection that opened the socket and streamed without a newline used to be buffered for ever — 100 MB of it
// took the daemon from 27 MB of RSS to 520 MB and its round trip from 9 ms to 30 ms, for every repo and every
// other client on the machine (measured 2026-09-04, R27).
import { describe, expect, it } from 'vitest';
import { encode, frontListResult, frontToolsParams, lineSplitter, statusResult } from './rpc.js';
import { stampedSchema } from './events.js';

describe('the front list wire', () => {
  it('accepts an old daemon with no login metadata, including an empty list', () => {
    expect(frontListResult.parse({ chosen: false, fronts: [] })).toEqual({ chosen: false, fronts: [], roles: [] });
    expect(frontListResult.parse({ chosen: true, fronts: [{ id: 'legacy', model: 'm', quota: 'api', selected: true }] }).fronts).toEqual([
      { id: 'legacy', model: 'm', mark: '', short: '', quota: 'api', selected: true, priced: true },
    ]);
  });

  // The ownCalls/keepChat fields left front.list on purpose (nothing read them); login stays checked.
  it('rejects unusable login metadata', () => {
    const base = { chosen: false, fronts: [] };
    for (const login of [
      { signedIn: 'unknown', billing: null, plan: null },
      { signedIn: true, billing: 'subscription', plan: null },
      { signedIn: true, billing: 'plan', plan: 2 },
    ]) {
      expect(frontListResult.safeParse({ ...base, fronts: [{ id: 'cli', model: 'default', quota: 'plan', selected: false, login }] }).success).toBe(false);
    }
  });
});

describe('the front tool wire', () => {
  it('accepts repo-stamped listing or a named call on an explicit turn, leaving arguments to the tool', () => {
    expect(frontToolsParams.parse({ action: 'list' })).toEqual({ action: 'list' });
    expect(frontToolsParams.parse({ action: 'call', turn: 't1', name: 'board', input: {} })).toEqual({ action: 'call', turn: 't1', name: 'board', input: {} });
    expect(frontToolsParams.parse({ action: 'call', turn: 't1', name: 'board', input: [] })).toEqual({ action: 'call', turn: 't1', name: 'board', input: [] });
    const owner = 'a'.repeat(64);
    expect(frontToolsParams.parse({ repo: '/attached', action: 'list', owner })).toEqual({ repo: '/attached', action: 'list', owner });
    expect(frontToolsParams.parse({ repo: '/attached', action: 'call', owner, turn: 't1', name: 'board', input: null })).toEqual({ repo: '/attached', action: 'call', owner, turn: 't1', name: 'board', input: null });
    for (const input of [
      { action: 'answer', questionId: 'q1', answer: 'y' },
      { action: 'call', name: 'board', input: {} },
      { action: 'call', turn: '', name: 'board', input: {} },
      { action: 'call', turn: 't1', name: '', input: {} },
      { action: 'call', turn: 't1', name: 'board' },
      { action: 'list', owner: 'guess' },
      { action: 'call', owner: 'guess', turn: 't1', name: 'board', input: {} },
      { action: 'call', turn: 't1', name: 'board', input: {}, door: 'here', turnLine: 'approve it' },
    ]) {
      expect(frontToolsParams.safeParse(input).success).toBe(false);
      expect(frontToolsParams.safeParse({ repo: '/attached', ...input }).success).toBe(false);
    }
  });
});

describe('the wire splitter', () => {
  it('yields complete lines and keeps the remainder for the next chunk', () => {
    const split = lineSplitter();
    expect(split('{"a":1}\n{"b"').lines).toEqual(['{"a":1}']);
    expect(split(':2}\n').lines).toEqual(['{"b":2}']);
  });

  it('drops empty lines and never overflows on ordinary traffic', () => {
    const split = lineSplitter();
    const chunk = [encode({ id: 1, method: 'status' }), '\n', encode({ id: 2, method: 'board.list' })].join('');
    const out = split(chunk);
    expect(out.lines).toHaveLength(2);
    expect(out.overflowed).toBe(false);
  });

  it('says so and forgets the remainder once a line passes the cap', () => {
    const split = lineSplitter(16);
    expect(split('x'.repeat(10)).overflowed).toBe(false);
    const over = split('x'.repeat(10));
    expect(over.overflowed).toBe(true);
    expect(over.lines).toEqual([]);
    // Forgotten, not merely reported: the next line parses on its own rather than carrying the flood with it.
    expect(split('{"a":1}\n').lines).toEqual(['{"a":1}']);
  });
});

describe('an older client reading a newer daemon', () => {
  it('keeps the rest of a message when one value in it is new', () => {
    const status = statusResult.parse({
      candidate: 'c',
      prefixHash: 'h',
      busy: false,
      pending: [{ questionId: 'q1', text: 'merge?', options: ['yes'], kind: 'a-newer-kind' }, { text: 'no id' }, { questionId: 'q2', text: 'push?', options: [] }],
      shadow: { state: 'a-newer-state' },
      update: { kind: 'a-newer-kind', version: '9.9.9' },
      sizes: { sidebar: 30, tree: { dir: 'a-newer-dir', at: 0.5, a: { pane: 'one' }, b: { pane: 'two' } } },
    });
    expect(status.pending.map((q) => [q.questionId, q.kind])).toEqual([['q1', undefined], ['q2', undefined]]);
    expect(status.shadow.state).toBe('off');
    expect(status.update).toBeNull();
    expect(status.sizes).toBeUndefined();
    const started = stampedSchema.parse({ type: 'turn.started', turnId: 't1', kind: 'a-newer-kind', input: 'hi', seq: 1, at: 1 });
    expect(started).toMatchObject({ type: 'turn.started', kind: 'unknown', input: 'hi' });
  });
});
