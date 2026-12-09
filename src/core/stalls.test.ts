// The stall line: one line a person can paste, and the count the doctor reads back off the same lines.
import { describe, expect, it } from 'vitest';
import { countStalls, stallLine, type Stall } from './stalls.js';

const HOUR_MS = 3_600_000;
const AT = Date.UTC(2026, 8, 16, 10, 0, 0);

const stall = (over: Partial<Stall> = {}): Stall => ({ kind: 'input→paint', ms: 240.4, input: 'key "x" 245ms ago', pending: ['task.hunks 180ms'], frame: { plan: 3.2, paint: 1.1, write: 0.4 }, ...over });

describe('the stall line', () => {
  it('names what was slow, how long, the last input, the pending calls and the frame, on one line', () => {
    const line = stallLine(AT, stall());
    expect(line).toBe('2026-09-16T10:00:00.000Z stall input→paint 240ms · last input key "x" 245ms ago · pending rpc task.hunks 180ms · frame plan 3ms paint 1ms write 0ms');
    expect(line.includes('\n')).toBe(false);
  });

  it('says when nothing was pending and nothing had been typed', () => {
    expect(stallLine(AT, stall({ kind: 'lag', ms: 130, input: '', pending: [] }))).toContain('stall lag 130ms · last input none · pending rpc none ·');
  });

  it('names a slow call by its method', () => {
    expect(stallLine(AT, stall({ kind: 'rpc task.hunks', ms: 612 }))).toContain('stall rpc task.hunks 612ms');
  });
});

describe('countStalls', () => {
  const lines = [stallLine(AT - 2 * HOUR_MS, stall()), stallLine(AT - HOUR_MS / 2, stall()), stallLine(AT - 1, stall({ kind: 'lag' })), 'not a stall line', ''].join('\n');

  it('counts the lines stamped inside the window and ignores the rest', () => {
    expect(countStalls(lines, { since: AT - HOUR_MS })).toBe(2);
  });

  it('counts nothing in an empty log', () => {
    expect(countStalls('', { since: 0 })).toBe(0);
  });
});
