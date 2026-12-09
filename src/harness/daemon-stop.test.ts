import { describe, expect, it, vi } from 'vitest';
import { stopHandler } from './daemon-stop.js';

describe('a stop recorded before the daemon goes (the first-time walk, 2026-11-28)', () => {
  /** One stop with this many windows open, on a clock the test turns: what it answered, how often it left the home's
   *  record of a stop on purpose, and how often the daemon was told to go before and after its wait. */
  const stopped = async (windows: number, params: unknown) => {
    const count = { marked: 0, killed: 0 };
    const stop = stopHandler({ mark: () => { count.marked += 1; return Promise.resolve(); }, windows: () => windows, kill: () => { count.killed += 1; } });
    vi.useFakeTimers();
    try {
      const answer = await stop(params), before = count.killed;
      await vi.runAllTimersAsync();
      return { answer, marked: count.marked, killed: [before, count.killed] };
    } finally {
      vi.useRealTimers();
    }
  };
  const answer = (value: string) => ({ ok: true, value: `stopping — ${value}` });

  it('leaves the record every window reads, says how many are open and what they do, then goes', async () => {
    expect(await stopped(2, undefined)).toEqual({ answer: answer('the 2 open Briefy windows say it was stopped, and start it again only when you press S there'), marked: 1, killed: [0, 1] });
  });

  it('leaves none for a stop whose caller starts the next daemon: the windows reconnect by themselves', async () => {
    expect(await stopped(1, { again: true })).toEqual({ answer: answer('the open Briefy windows reconnect to the next daemon by themselves'), marked: 0, killed: [0, 1] });
  });

  it('says the next briefy starts a fresh one where no window is open, one window in the singular', async () => {
    expect((await stopped(0, undefined)).answer).toEqual(answer('the next `briefy` starts a fresh daemon'));
    expect((await stopped(1, undefined)).answer).toEqual(answer('the open Briefy window says it was stopped, and starts it again only when you press S there'));
  });
});
