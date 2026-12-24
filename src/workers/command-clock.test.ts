import { afterEach, describe, expect, it, vi } from 'vitest';
import { SITE_CARD_MS } from '../core/budgets.js';
import { commandClock } from './command-clock.js';

/** A clock on a limit of a second, on fake time. */
const limited = (): { readonly clock: ReturnType<typeof commandClock>; readonly end: ReturnType<typeof vi.fn>; readonly stop: () => void } => {
  vi.useFakeTimers();
  const clock = commandClock(), end = vi.fn();
  return { clock, end, stop: clock.start(1000, end) };
};
afterEach(() => { vi.useRealTimers(); });

describe('a command’s time limit while a person is asked', () => {
  it('stands still until every card is answered, then runs what was left', async () => {
    const { clock, end } = limited();
    await vi.advanceTimersByTimeAsync(400);
    for (const ms of [5000, 9000]) clock.hold(new Promise((done) => { setTimeout(done, ms); }));
    await vi.advanceTimersByTimeAsync(9000 + 599);
    expect(end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('runs again where nobody answers, however many cards wait', async () => {
    const { clock, end } = limited();
    clock.hold(new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(SITE_CARD_MS + 500);
    clock.hold(new Promise(() => undefined));
    expect(end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('ends nothing once its command is over, a card still up or not', async () => {
    const { clock, end, stop } = limited();
    let answer = (): void => undefined;
    clock.hold(new Promise<void>((done) => { answer = done; }));
    stop();
    answer();
    await vi.advanceTimersByTimeAsync(SITE_CARD_MS * 2);
    expect(end).not.toHaveBeenCalled();
  });
});
