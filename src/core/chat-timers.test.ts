// A one-shot's five fields hold no year: its minute is read as the first match after the moment its list was seen, in
// the viewer's own zone. The zone is pinned so a clock change falls where the assertions expect it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dueAfter, holdsAt, timerWhen, timerWords, type ChatTimer } from './chat-timers.js';

const ZONE = 'Europe/Berlin';
const once = (schedule: string): ChatTimer => ({ id: 'a1', schedule, recurring: false, prompt: 'check the deploy' });

describe('when a chat timer is due', () => {
  beforeAll(() => { vi.stubEnv('TZ', ZONE); });
  afterAll(() => { vi.unstubAllEnvs(); });

  it('reads a list seen on 31 December for 1 January as the next year', () => {
    const seen = Date.UTC(2026, 11, 31, 20, 0);
    expect(dueAfter(once('0 9 1 1 *'), seen)).toBe(Date.UTC(2027, 0, 1, 8, 0));
  });

  it('keeps the local minute across a clock change', () => {
    // Summer time starts in Berlin on 28 March 2027: 09:30 on the 29th is 07:30 UTC, not 08:30.
    const seen = Date.UTC(2027, 2, 27, 11, 0);
    expect(dueAfter(once('30 9 29 3 *'), seen)).toBe(Date.UTC(2027, 2, 29, 7, 30));
  });

  it('counts from the moment the list was seen, not from now', () => {
    const seen = Date.UTC(2027, 5, 1, 10, 0);
    expect(dueAfter(once('0 14 1 6 *'), seen)).toBe(Date.UTC(2027, 5, 1, 12, 0));
    expect(dueAfter(once('0 11 1 6 *'), seen)).toBe(Date.UTC(2028, 5, 1, 9, 0));
  });

  it('names no minute for a recurring timer or fields that are not one minute', () => {
    expect(dueAfter({ ...once('*/5 * * * *'), recurring: true }, 0)).toBeNull();
    expect(dueAfter(once('*/5 * * * *'), 0)).toBeNull();
    expect(dueAfter(once('0 9 1'), 0)).toBeNull();
  });

  it('names a one-shot by its local day and minute, a recurring one by its cron, and a prompt on one line', () => {
    const seen = Date.UTC(2026, 11, 31, 20, 0);
    expect(timerWhen(once('0 9 1 1 *'), seen)).toBe('1 Jan 09:00');
    expect(timerWhen({ ...once('0 9 * * 1-5'), recurring: true }, seen)).toBe('0 9 * * 1-5');
    expect(timerWords({ ...once(''), prompt: '  look at\n the  build ' })).toBe('look at the build');
  });

  it('holds from five minutes after a minute to an hour before it', () => {
    const now = Date.UTC(2027, 5, 1, 10, 0), minute = 60_000;
    expect([-6, -5, 0, 60, 61].map((m) => holdsAt(now + m * minute, now))).toEqual([false, true, true, true, false]);
    expect([holdsAt(null, now), holdsAt(undefined, now)]).toEqual([false, false]);
  });
});
