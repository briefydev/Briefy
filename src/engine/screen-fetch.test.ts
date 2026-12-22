// The attached worker's terminal, fetched as what changed (rooms P1a, task row 1): one fetch in flight per pane,
// the newest screen asked for when it lands, and a daemon that has no frames fetched whole as before.
import { describe, expect, it } from 'vitest';
import type { Result } from '../core/result.js';
import type { FrameWire } from '../core/rpc.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import { screenFetch } from './screen-fetch.js';

const TASK = '7';
const VIEW = { rows: [[{ t: 'whole' }]], size: { cols: 5, rows: 1 }, cursor: { row: 0, col: 0, visible: true }, last: 'whole' };
const frame = (rev: number, text: string): FrameWire => ({ screen: 's', rev, whole: true, kept: 0, history: [], rows: [[0, [{ t: text }]]], size: VIEW.size, cursor: VIEW.cursor, last: text, clip: null });

/** A session with only what the fetch reads and writes, and a daemon whose answers are released by hand. */
const stand = (answer: (method: string) => Result<unknown, string>): { readonly extra: () => Extra; readonly asked: string[]; readonly release: () => void; readonly fetch: (taskId: string) => void } => {
  const held = { now: emptyExtra };
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  const fetch = screenFetch(
    { extra: () => held.now, setExtra: (f) => { held.now = f(held.now); } },
    {
      client: { call: (method) => {
        asked.push(method);
        return new Promise((resolve) => waiting.push(() => { resolve(answer(method)); }));
      } },
      wanted: () => true,
      changed: () => undefined,
      copy: () => undefined, say: () => undefined, typing: () => false,
    },
  );
  return { extra: () => held.now, asked, fetch, release: () => { waiting.shift()?.(); } };
};

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('the pane’s screen fetch', () => {
  it('keeps one fetch in flight, and asks once more for the ticks that landed meanwhile', async () => {
    let rev = 0;
    const s = stand(() => {
      rev += 1;
      return { ok: true, value: frame(rev, `rev ${String(rev)}`) };
    });
    s.fetch(TASK);
    s.fetch(TASK);
    s.fetch(TASK);
    expect(s.asked).toEqual(['task.frame']);
    s.release();
    await settle();
    expect(s.asked).toEqual(['task.frame', 'task.frame']);
    s.release();
    await settle();
    expect(s.extra().screens[TASK]?.rows[0]?.[0]?.t).toBe('rev 2');
    expect(s.asked).toHaveLength(2);
  });

  it('fetches whole screens from a daemon that has no frames', async () => {
    const s = stand((method) => (method === 'task.frame' ? { ok: false, error: 'unknown method: task.frame' } : { ok: true, value: VIEW }));
    s.fetch(TASK);
    s.release();
    await settle();
    s.release();
    await settle();
    expect(s.asked).toEqual(['task.frame', 'task.screen']);
    expect(s.extra().screens[TASK]?.last).toBe('whole');
    s.fetch(TASK);
    expect(s.asked.at(-1)).toBe('task.screen');
  });

  it('keeps asking for frames when the daemon only says this task has none', async () => {
    const s = stand(() => ({ ok: false, error: `task #${TASK} is not running` }));
    s.fetch(TASK);
    s.release();
    await settle();
    s.fetch(TASK);
    expect(s.asked).toEqual(['task.frame', 'task.frame']);
  });
});
