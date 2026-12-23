import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { keepSeat, type Seat } from './seat.js';

/** A daemon by script: up or down, what it answers a line, and every connection and wait there was. */
const rig = (answer: Result<unknown, string> = ok({})): { readonly seat: Seat; readonly now: { up: boolean }; readonly heard: string[]; readonly sent: unknown[]; readonly waits: number[]; readonly drop: () => void; readonly wake: () => Promise<void> } => {
  const now = { up: true };
  const heard: string[] = [], sent: unknown[] = [], waits: number[] = [];
  let drop = (): void => undefined;
  let rest = (): void => undefined;
  const client = (): Client => ({
    call: (method, params) => { heard.push(method); sent.push(params); return Promise.resolve(answer); },
    attach: () => undefined,
    onEvent: () => () => undefined,
    onClose: (l) => { drop = (): void => { l(DISCONNECTED); }; return () => undefined; },
    close: () => { heard.push('closed'); },
  });
  const seat = keepSeat({
    open: () => { heard.push('open'); return Promise.resolve(now.up ? ok(client()) : err('no daemon')); },
    lost: () => { heard.push('lost'); },
    log: () => undefined,
    sleep: (ms) => { waits.push(ms); return new Promise((done) => { rest = done; }); },
  });
  const settle = (): Promise<void> => new Promise((done) => { setImmediate(done); });
  return { seat, now, heard, sent, waits, drop: () => { drop(); }, wake: async () => { rest(); await settle(); } };
};

describe('a chat door’s seat on the daemon', () => {
  it('is taken again after the daemon went away, each wait longer than the last, with nobody writing', async () => {
    const r = rig();
    await r.seat.ready();
    r.now.up = false;
    r.drop();
    await r.wake();
    await r.wake();
    expect(r.waits).toEqual([1000, 2000, 4000]);
    r.now.up = true;
    await r.wake();
    expect([r.heard, r.waits.length]).toEqual([['open', 'lost', 'open', 'open', 'open'], 3]);
    expect([await r.seat.line('hi', 'telegram'), r.heard.at(-1)]).toEqual([null, 'turn.run']);
  });

  it('says back a line that did not get through, or was cut off, and leaves a turn’s own failure to its events', async () => {
    const down = rig();
    down.now.up = false;
    expect(await down.seat.line('hi', 'slack')).toBe('Briefy did not get that: no daemon');
    expect(await rig(err(DISCONNECTED)).seat.line('hi', 'slack')).toBe('Briefy stopped before it finished that. Send it again if no answer comes.');
    expect(await rig(err('no model')).seat.line('hi', 'slack')).toBeNull();
  });

  it('sends a line’s pictures with it, and names none where there are none', async () => {
    const r = rig(), picture = { mediaType: 'image/png', data: 'iVBORw==' } as const;
    await r.seat.line('look', 'telegram', [picture]);
    await r.seat.line('hi', 'telegram');
    expect(r.sent).toEqual([{ input: 'look', door: 'remote', via: 'telegram', images: [picture] }, { input: 'hi', door: 'remote', via: 'telegram' }]);
  });

  it('is not taken again once closed', async () => {
    const r = rig();
    await r.seat.ready();
    r.seat.close();
    r.drop();
    await r.wake();
    expect([r.heard, r.waits]).toEqual([['open', 'closed', 'lost'], []]);
  });
});
