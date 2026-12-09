// A busy command can keep running; only a missing executor status reply closes its lease, once.
import { afterEach, expect, it, vi } from 'vitest';
import { isObject, recordOf } from '../core/schema.js';
import { executorHealth } from './native-health.js';

afterEach(() => { vi.useRealTimers(); });
it('keeps a responsive executor alive, consumes only its own status replies, and closes a frozen one once', () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  const failed = vi.fn();
  const health = executorHealth({ send: (line) => { sent.push(line); }, failed });
  health.start(); health.start();
  vi.advanceTimersByTime(1000);
  expect(sent).toHaveLength(1);
  const ping = recordOf(sent[0] ?? '{}');
  expect(health.accepts('{"id":22,"result":{}}')).toBe(false);
  expect(health.accepts('invalid')).toBe(false);
  if (!isObject(ping)) throw new Error('no executor status request');
  const id = ping['id'];
  expect(health.accepts(JSON.stringify({ id, result: { status: 'ready' } }))).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(sent).toHaveLength(2);
  expect(failed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10000);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(2);
  health.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('keeps an executor that is writing while its status reply is late, and closes it once it goes quiet', () => {
  vi.useFakeTimers();
  const failed = vi.fn();
  const health = executorHealth({ send: () => undefined, failed });
  health.start();
  // Its status reply never comes in time, but it writes every second, as a busy executor on a loaded machine does.
  for (let second = 0; second < 10; second += 1) { vi.advanceTimersByTime(1000); health.alive(); }
  expect(failed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10000);
  expect(failed).toHaveBeenCalledTimes(1);
  health.close();
});
