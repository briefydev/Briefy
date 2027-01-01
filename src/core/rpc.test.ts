// The wire's own splitter (R25): one request is one line, and a line that never ends is not a request. A
// connection that opened the socket and streamed without a newline used to be buffered for ever — 100 MB of it
// took the daemon from 27 MB of RSS to 520 MB and its round trip from 9 ms to 30 ms, for every repo and every
// other client on the machine (measured 2026-09-04, R27).
import { describe, expect, it, vi } from 'vitest';
import { encode, frontListResult, frontToolsParams, lineSplitter, statusResult } from './rpc.js';
import { stampedSchema } from './events.js';
import { readStamped } from './read-stamped.js';
import { onUnread, unreadTotal } from './schema.js';
import { pillWords } from './update-check.js';

describe('the front list wire', () => {
  it('accepts an old daemon with no login metadata, including an empty list', () => {
    expect(frontListResult.parse({ chosen: false, fronts: [] })).toEqual({ chosen: false, fronts: [], roles: [] });
    expect(frontListResult.parse({ chosen: true, fronts: [{ id: 'legacy', model: 'm', quota: 'api', selected: true }] }).fronts).toEqual([
      { id: 'legacy', model: 'm', mark: '', short: '', quota: 'api', selected: true, priced: true },
    ]);
  });

  // The ownCalls/keepChat fields left front.list on purpose (nothing read them); login stays checked.
  // A row whose login facts cannot be read is never offered: it is left out, and the rows beside it stay.
  it('offers no row with unusable login metadata, and keeps the readable rows beside it', () => {
    const base = { chosen: false, fronts: [] };
    const good = { id: 'other', model: 'default', quota: 'plan', selected: true };
    for (const login of [
      { signedIn: 'unknown', billing: null, plan: null },
      { signedIn: true, billing: 'subscription', plan: null },
      { signedIn: true, billing: 'plan', plan: 2 },
    ]) {
      const read = frontListResult.safeParse({ ...base, fronts: [{ id: 'cli', model: 'default', quota: 'plan', selected: false, login }, good] });
      expect(read.success && read.data.fronts.map((f) => f.id)).toEqual(['other']);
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

  it('reads a long line once, however many pieces it comes in', () => {
    const split = lineSplitter();
    const pieces = [...Array.from({ length: 500 }, () => 'x'.repeat(100)), '\n'];
    const read = vi.spyOn(String.prototype, 'split');
    const lines = pieces.flatMap((piece) => split(piece).lines);
    const chars = read.mock.contexts.map(String).join('').length;
    read.mockRestore();
    expect(lines).toEqual(['x'.repeat(50_000)]);
    expect(chars).toBe(50_001);
  });

  it('says so and forgets the remainder once a line passes the cap', () => {
    const split = lineSplitter(16);
    expect(split('x'.repeat(10)).overflowed).toBe(false);
    const over = split('x'.repeat(10));
    expect(over.overflowed).toBe(true);
    expect(over.lines).toEqual([]);
    expect(over.cut).toBe('x'.repeat(20));
    // Forgotten whole, up to its own newline, and said once: the next line parses on its own.
    expect(split('x'.repeat(20))).toEqual({ lines: [], overflowed: false, cut: '' });
    expect(split('tail\n{"a":1}\n').lines).toEqual(['{"a":1}']);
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
    // The card of a kind this build has no name for is still a card, with its words and its answers, and the kind as sent.
    expect(status.pending.map((q) => [q.questionId, q.kind, q.options])).toEqual([['q1', 'unknown:a-newer-kind', ['yes']], ['q2', undefined, []]]);
    expect(status.shadow.state).toBe('off');
    expect(status.update).toEqual({ kind: 'unknown:a-newer-kind', version: '9.9.9', how: '' });
    expect(pillWords(status.update ?? { kind: 'out', version: '', how: '' })).toBe('a-newer-kind 9.9.9');
    expect(status.sizes).toBeUndefined();
    const started = stampedSchema.parse({ type: 'turn.started', turnId: 't1', kind: 'a-newer-kind', input: 'hi', seq: 1, at: 1 });
    expect(started).toMatchObject({ type: 'turn.started', kind: 'unknown', input: 'hi' });
  });

  // One new browser state failed the whole status reply: no board, no cards, no word that the window was the older one.
  it('reads a status whose browser is in a state it has no name for', () => {
    const status = statusResult.safeParse({ candidate: 'c', prefixHash: 'h', busy: false, pending: [], build: '2099-01-01', browser: { state: 'pairing', tabs: 2, port: 9 } });
    expect(status.success && [status.data.build, status.data.browser?.state, status.data.browser?.tabs]).toEqual(['2099-01-01', 'unknown:pairing', 2]);
  });

  it('reads an event with a word it has no name for, and one of a known shape exactly as before', () => {
    const asked = stampedSchema.parse({ type: 'question.asked', questionId: 'q9', text: 'spend $4 on a bigger model?', options: ['yes', 'no'], kind: 'spend', seq: 3, at: 3 });
    expect(asked).toMatchObject({ questionId: 'q9', text: 'spend $4 on a bigger model?', options: ['yes', 'no'], kind: 'unknown:spend' });
    expect(stampedSchema.parse({ type: 'question.asked', questionId: 'q9', text: 't', options: [], kind: 'plan', seq: 3, at: 3 })).toMatchObject({ kind: 'plan' });
  });

  it('leaves a row it cannot read out of its list and counts it, once however often the list is read', () => {
    frontListResult.parse({ chosen: true, fronts: [] });
    const heard: number[] = [];
    const off = onUnread((n) => heard.push(n));
    const before = unreadTotal();
    const list = { chosen: true, fronts: [{ id: 'a', model: 'm', quota: 'plan', selected: true }, { id: 'b', model: 'n', quota: 'barter', selected: false }] };
    for (let read = 0; read < 3; read += 1) expect(frontListResult.parse(list).fronts.map((f) => f.id)).toEqual(['a']);
    expect(unreadTotal() - before).toBe(1);
    expect(heard).toEqual([before + 1]);
    // Read again with every row readable, nothing of that list is counted any more.
    frontListResult.parse({ chosen: true, fronts: [] });
    expect(unreadTotal()).toBe(before);
    off();
  });

  it('counts an event it has no reader for once under its seq, however often it is replayed', () => {
    const before = unreadTotal();
    const newer = { type: 'task.teleported', taskId: '7', seq: 4242, at: 1 };
    expect([readStamped(newer), readStamped(newer), readStamped({ type: 'relay.changed', up: true, seq: 4243, at: 1 }).length]).toEqual([[], [], 1]);
    expect(unreadTotal() - before).toBe(1);
  });
});
