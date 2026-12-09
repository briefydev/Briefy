import { describe, expect, it } from 'vitest';
import { channel } from './channel.js';

describe('channel', () => {
  it('delivers pushed values in order to a waiting consumer and ends on close', async () => {
    const ch = channel<number>();
    const seen: number[] = [];
    const consumer = (async () => {
      for await (const v of ch) seen.push(v);
    })();
    ch.push(1);
    ch.push(2);
    ch.close();
    await consumer;
    expect(seen).toEqual([1, 2]);
  });
  it('buffers values pushed before anyone iterates', async () => {
    const ch = channel<string>();
    ch.push('a');
    ch.close();
    const it = ch[Symbol.asyncIterator]();
    expect(await it.next()).toEqual({ value: 'a', done: false });
    expect((await it.next()).done).toBe(true);
  });
  it('drops pushes after close and closes when a consumer breaks', async () => {
    const ch = channel<number>();
    ch.push(1);
    for await (const v of ch) {
      expect(v).toBe(1);
      break;
    }
    ch.push(2);
    expect((await ch[Symbol.asyncIterator]().next()).done).toBe(true);
  });
});
