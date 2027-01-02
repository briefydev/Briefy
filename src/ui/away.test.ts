import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { awayLine, awayReducer, emptyAway, emptyLedger, ledgerReducer, savedTokens, type Ledger } from './away.js';
import { NO_CHANGES } from '../core/words.js';


const MINUTE = 60_000;
const events: readonly Stamped[] = [
  { type: 'task.done', taskId: '1', summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 1, at: 1 },
  { type: 'task.done', taskId: '2', summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 2, at: 2 },
  { type: 'task.failed', taskId: '3', message: 'died', seq: 3, at: 3 },
  { type: 'task.merged', files: [], auto: false, taskId: '1', branch: 'briefy/task-1', seq: 4, at: 4 },
  { type: 'question.asked', questionId: 'q1', text: 'merge?', options: [], seq: 5, at: 5 },
  { type: 'question.asked', questionId: 'q2', text: 'push?', options: [], seq: 6, at: 6 },
  { type: 'question.answered', questionId: 'q1', answer: 'y', seq: 7, at: 7 },
];

describe('the away digest', () => {
  it('is one line for everything that happened, and counts an answered card as answered', () => {
    const tally = events.reduce(awayReducer, emptyAway());
    expect(tally).toEqual({ done: 2, failed: 1, merged: 1, waiting: 1 });
    // A stop, yours or Briefy's, is no failure to count.
    expect(['killed by you: stopped with /kill', NO_CHANGES].reduce((t, message, i) => awayReducer(t, { type: 'task.failed', taskId: String(i), message, seq: 9 + i, at: 9 + i }), tally)).toEqual(tally);
    expect(awayLine(tally, 6 * MINUTE)).toBe('while you were away · 6 min · 2 tasks finished · 1 merged · 1 task failed · 1 card waiting for you');
  });

  it('says nothing when nothing happened, or when you did not really go anywhere', () => {
    expect(awayLine(emptyAway(), 10 * MINUTE)).toBe(null);
    expect(awayLine(events.reduce(awayReducer, emptyAway()), 30_000)).toBe(null);
  });
});

// P16 — the saved-tokens line. Both halves are measured: the light tasks' own `worker.usage` totals against the
// repo's own average finished task. It says nothing at all until it has one of each, because an average over no
// tasks is a number nobody counted (R23).
const usage = (taskId: string, input: number, output: number, seq: number): Stamped => ({ type: 'worker.usage', taskId, workerId: `w${taskId}`, usage: { input, output, cacheRead: 0, cacheWrite: 0 }, contextTokens: input, costUsd: 0, model: null, window: null, seq, at: seq });
const started = (taskId: string, o: { readonly light: boolean; readonly seq: number }): Stamped => ({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: o.light ? 'raw-openai' : 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: o.light, seq: o.seq, at: o.seq });
const done = (taskId: string, seq: number): Stamped => ({ type: 'task.done', taskId, summary: 's', confidence: 1, workerId: `w${taskId}`, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq, at: seq });

const ledgerOf = (es: readonly Stamped[]): Ledger => es.reduce(ledgerReducer, emptyLedger());

describe('what the light workers saved (P16)', () => {
  const FULL = [started('1', { light: false, seq: 1 }), usage('1', 90_000, 10_000, 2), done('1', 3)];
  const LIGHT = [started('2', { light: true, seq: 4 }), usage('2', 18_000, 2_000, 5), done('2', 6)];

  it('compares one light task against this repo\'s average full one, in measured tokens', () => {
    expect(savedTokens(ledgerOf([...FULL, ...LIGHT]))).toBe(80_000);
    expect(awayLine({ done: 2, failed: 0, waiting: 0, merged: 0 }, 6 * MINUTE, 80_000)).toBe(
      'while you were away · 6 min · 2 tasks finished · light workers saved 80k against this repo\'s average task',
    );
  });

  it('says nothing with only one kind of task, or when light came out no cheaper', () => {
    expect(savedTokens(ledgerOf(LIGHT))).toBe(null);
    expect(savedTokens(ledgerOf(FULL))).toBe(null);
    expect(savedTokens(ledgerOf([...FULL, started('3', { light: true, seq: 7 }), usage('3', 200_000, 0, 8), done('3', 9)]))).toBe(null);
  });

  it('counts a re-placed task as the worker that finished it, tokens and all (P16\'s hand-back)', () => {
    // The light worker spends, the verifier refuses, the vendor's worker takes over on the same task id.
    const l = ledgerOf([started('4', { light: true, seq: 1 }), usage('4', 5_000, 0, 2), started('4', { light: false, seq: 3 }), usage('4', 20_000, 0, 4), done('4', 5)]);
    expect(l.full).toEqual({ tasks: 1, tokens: 25_000 });
    expect(l.light).toEqual({ tasks: 0, tokens: 0 });
  });
});
