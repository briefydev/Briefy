import { describe, expect, it } from 'vitest';
import { err, ok } from './core/result.js';
import { STOPPED_ON_PURPOSE } from './core/stop-mark.js';
import { revive, type Wake } from './revive.js';

describe('a daemon that stays gone', () => {
  /** A daemon that is down until `at.up`, stopped on purpose while `at.stopped`, the knock for it, and how many were
   *  started after five knocks more. */
  const gone = () => {
    const at = { up: false, stopped: false, started: 0 };
    const again = revive(() => Promise.resolve(at.up ? ok('client') : err('gone')), () => { at.started += 1; return Promise.resolve(); }, () => Promise.resolve(at.stopped));
    const five = async (o?: Wake): Promise<number> => {
      for (let i = 0; i < 5; i += 1) await again(o);
      return at.started;
    };
    return { at, again, five };
  };

  it('is knocked for twice, started on the third miss, and again ten misses on where that one died as it started', async () => {
    const d = gone();
    expect([await d.five(), await d.five(), await d.five()]).toEqual([1, 1, 2]);
    d.at.up = true;
    expect((await d.again()).ok).toBe(true);
  });

  // The first-time walk (2026-11-28): a window whose daemon you stopped starts none by itself, and one on your key.
  it('starts none where Briefy was stopped on purpose and says so, one at once when told now, no second while it boots', async () => {
    const d = gone();
    d.at.stopped = true;
    expect([await d.five(), await d.again()]).toEqual([0, { ok: false, error: STOPPED_ON_PURPOSE }]);
    await d.again({ start: 'now' });
    // The daemon it started has taken the record away, and is not up yet.
    d.at.stopped = false;
    expect([d.at.started, await d.five()]).toEqual([1, 1]);
    d.at.up = true;
    expect(await d.again()).toEqual({ ok: true, value: 'client' });
  });

  it('counts a crash after a stop from none: the record gone, the third miss starts one', async () => {
    const d = gone();
    d.at.stopped = true;
    await d.five();
    d.at.stopped = false;
    await d.again();
    await d.again();
    expect(d.at.started).toBe(0);
    await d.again();
    expect(d.at.started).toBe(1);
  });
});
