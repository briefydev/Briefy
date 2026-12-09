import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { CallInput, Called } from './review-call.js';
import { createEarlyReview } from './review-early.js';

// The owner, 2026-12-04: "Dont leave any loophole". An early quick review is used only where it asked the very question
// the task's end asks and was answered; every other early ask is stopped, its reviewer job too.
const input = (diff: string): CallInput => ({ line: 'review it', diff, wrote: 'cli:model-a', rungs: [] });
const FOUND: Called = { findings: [], by: 'cli:model-b' };
const harness = (answers: readonly Result<Called, string>[]) => {
  const asked: string[] = [], kill = vi.fn<(reviewerId: string, door: string) => unknown>();
  let n = 0;
  const call = (i: CallInput): Promise<Result<Called, string>> => { asked.push(i.diff); return Promise.resolve(answers[n++] ?? ok(FOUND)); };
  return { asked, kill, early: createEarlyReview({ call, kill }) };
};
/** The question `+a` asked early for task 1, as its checks begin. */
const askEarly = (h: ReturnType<typeof harness>): void => { h.early.start('1', () => Promise.resolve(input('+a'))); };
/** That question asked early and again at the task's end, which must be answered FOUND: the harness it ran on. */
const sameQuestion = async (answers: readonly Result<Called, string>[]): Promise<ReturnType<typeof harness>> => {
  const h = harness(answers);
  askEarly(h);
  expect(await h.early.answer('1', input('+a'), '')).toEqual(ok(FOUND));
  return h;
};

describe('the quick review asked while the checks run', () => {
  it('the same question, answered: the end takes it, with no second ask and nothing stopped', async () => {
    const h = await sameQuestion([ok(FOUND)]);
    expect(h.asked).toEqual(['+a']);
    expect(h.kill).not.toHaveBeenCalled();
  });
  it('a moved question: the early one is stopped, its reviewer job too, and the end asks its own', async () => {
    const h = harness([ok(FOUND), ok(FOUND)]);
    let signal: AbortSignal | undefined;
    h.early.start('1', (at) => { signal = at.stopped; at.filed('9'); return Promise.resolve(input('+a')); });
    await h.early.answer('1', input('+b'), '');
    expect(h.asked).toEqual(['+a', '+b']);
    expect(signal?.aborted).toBe(true);
    expect(h.kill).toHaveBeenCalledExactlyOnceWith('9', expect.any(String));
  });
  it('an early ask that failed is never the answer: the end asks again', async () => {
    const h = await sameQuestion([err('a passing network fault'), ok(FOUND)]);
    expect(h.asked).toEqual(['+a', '+a']);
  });
  it('a dropped or replaced start is no longer live, and its job is stopped even when filed after the stop', () => {
    const h = harness([]);
    const live: (() => boolean)[] = [];
    let file: ((id: string) => void) | undefined;
    h.early.start('1', (at) => { live.push(at.live); file = at.filed; return new Promise(() => undefined); });
    h.early.start('1', (at) => { live.push(at.live); at.filed('8'); return Promise.resolve(null); });
    expect(live.map((l) => l())).toEqual([false, true]);
    file?.('7');
    expect(h.kill.mock.calls.map((c) => c[0])).toEqual(['7']);
    h.early.drop('1');
    expect(live[1]?.()).toBe(false);
    expect(h.kill.mock.calls.map((c) => c[0])).toEqual(['7', '8']);
  });
  it('no question at the end: the early one is stopped and the end says why', async () => {
    const h = harness([]);
    h.early.start('1', (at) => { at.filed('9'); return Promise.resolve(input('+a')); });
    expect(await h.early.answer('1', undefined, 'the diff could not be read')).toEqual(err('the diff could not be read'));
    expect(h.kill).toHaveBeenCalledExactlyOnceWith('9', expect.any(String));
  });
});

describe('what the end is told', () => {
  it('the end waits on an early ask only where one stands and asked something', async () => {
    const h = harness([ok(FOUND)]);
    const waits = (): Promise<boolean> => h.early.waits('1');
    expect(await waits()).toBe(false);
    h.early.start('1', () => Promise.resolve(null));
    expect(await waits()).toBe(false);
    askEarly(h);
    expect(await waits()).toBe(true);
    await h.early.answer('1', input('+a'), '');
    expect(await waits()).toBe(false);
    askEarly(h);
    h.early.drop('1');
    expect(await waits()).toBe(false);
  });
});
