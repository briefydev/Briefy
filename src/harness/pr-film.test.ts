// Row 1, step 10: the film itself — pictures kept only when the page moved, the goal cut off at its time, and a
// long walk played faster rather than cut.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { Backend } from '../browser/backend.js';
import type { Answer, Asked } from '../browser/protocol.js';
import { framesOf, inTime, recorder, timings } from './pr-film.js';

const PICTURE_MS = 700;

/** A tab whose picture is `shown()` — the same bytes while the page stands still. */
const tabShowing = (shown: () => string, asked: string[] = []): Backend => ({
  ask: (c: Asked): Promise<Result<Answer, string>> => {
    asked.push(c.type);
    if (c.type === 'navigate') return Promise.resolve(ok({ of: 'navigate', tabId: 7, url: c.url }));
    if (c.type === 'capture') return Promise.resolve(ok({ of: 'capture', image: Buffer.from(shown()).toString('base64'), width: 2, height: 2 }));
    return Promise.resolve(ok({ of: 'error', code: 'test', text: 'unused' }));
  },
  onFact: () => () => undefined,
});

describe('the recorder', () => {
  it('keeps one picture while the page stands still, and a new one each time it moves', async () => {
    let page = 'loading';
    const dir = mkdtempSync(join(tmpdir(), 'briefy-reel-'));
    const rec = recorder(tabShowing(() => page), dir, new AbortController().signal);
    await rec.link.ask({ type: 'navigate', url: 'http://127.0.0.1:1/' });
    await sleep(PICTURE_MS);
    page = 'Hello, Ada';
    await sleep(PICTURE_MS);
    const reel = await rec.stop();
    expect(reel.stills).toHaveLength(2);
    expect(readdirSync(dir).filter((f) => f.endsWith('.jpg'))).toHaveLength(2);
    expect(reel.end).not.toBe('');
  });

  it('sizes each new tab to a laptop before the driver reads it, once — never the phone layout of a desktop app', async () => {
    // Proof run 16: the recorder's tab opened at 756 × 476, where the dashboard's sidebar was a drawer over the page.
    const asked: string[] = [];
    const sized: unknown[] = [];
    const link = tabShowing(() => 'x', asked);
    const rec = recorder({ ...link, ask: (c, o) => { if (c.type === 'viewport') sized.push({ tabId: c.tabId, width: c.width, height: c.height }); return link.ask(c, o); } }, mkdtempSync(join(tmpdir(), 'briefy-reel-')), new AbortController().signal);
    await rec.link.ask({ type: 'navigate', url: 'http://127.0.0.1:1/' });
    await rec.link.ask({ type: 'navigate', url: 'http://127.0.0.1:1/orders' });
    await rec.stop();
    expect(asked.slice(0, 2)).toEqual(['navigate', 'viewport']);
    expect(sized).toEqual([{ tabId: 7, width: 1280, height: 800 }]);
  });

  it('keeps each batch of steps as it starts, in the film\'s words — a batch of waits alone is no step', async () => {
    const rec = recorder(tabShowing(() => 'x'), mkdtempSync(join(tmpdir(), 'briefy-reel-')), new AbortController().signal);
    const began = Date.now();
    rec.mark([{ step: 'navigate', url: 'http://127.0.0.1:5173/orders' }]);
    rec.mark([{ step: 'wait', signal: 'quiet' }]);
    rec.mark([{ step: 'click', role: 'tab', name: 'Pending' }, { step: 'wait', signal: 'idle' }]);
    const reel = await rec.stop();
    expect(reel.marks.map((m) => m.said)).toEqual(['open /orders', 'click "Pending"']);
    expect(reel.marks.every((m) => m.at >= began && m.at <= Date.now())).toBe(true);
  });

  it('refuses every call once its time is up, and declines a replay with no tab', async () => {
    const late = new AbortController();
    const asked: string[] = [];
    const rec = recorder(tabShowing(() => 'x', asked), mkdtempSync(join(tmpdir(), 'briefy-reel-')), late.signal);
    const replay = await rec.link.ask({ type: 'replay', requests: [] });
    expect(replay.ok && replay.value.of === 'error' && replay.value.code).toBe('filmed');
    late.abort();
    const after = await rec.link.ask({ type: 'navigate', url: 'http://127.0.0.1:1/' });
    expect(after.ok && after.value.of === 'error' && after.value.code).toBe('late');
    expect(asked).not.toContain('navigate');
    await rec.stop();
  });
});

describe('inTime', () => {
  it('answers `late` for work still running when the time runs out', async () => {
    const late = new AbortController();
    const slow = inTime(late.signal, 'late', () => sleep(60_000).then(() => 'done'));
    late.abort();
    expect(await slow).toBe('late');
    expect(await inTime(new AbortController().signal, 'late', () => Promise.resolve('done'))).toBe('done');
  });
});

describe('timings', () => {
  const at = (ms: readonly number[]): readonly { readonly file: string; readonly at: number }[] => ms.map((t, i) => ({ file: `${String(i)}.jpg`, at: t }));
  const sum = (t: readonly number[]): number => t.reduce((a, b) => a + b, 0);

  it('plays a long wait as two seconds, and the last picture for one frame before the hold', () => {
    expect(timings(at([0, 30_000, 30_200]))).toEqual([2, 0.2, 0.1]);
  });

  it('lays the film out frame by frame at ten a second, the end held three seconds — a page that never moved too', () => {
    expect(framesOf([0.1])).toEqual(Array.from({ length: 31 }, () => 0));
    const shown = framesOf([1, 0.2, 0.1]);
    expect(shown).toHaveLength(43);
    expect([shown.indexOf(1), shown.indexOf(2), shown.filter((i) => i === 2).length]).toEqual([10, 12, 31]);
  });

  it('fits a long walk into twenty-seven seconds, sped up rather than cut, so the three held after make thirty', () => {
    const walk = at(Array.from({ length: 400 }, (_, i) => i * 200));
    const t = timings(walk);
    expect(t).toHaveLength(400);
    expect(sum(t)).toBeCloseTo(27, 5);
    expect(t.at(-1)).toBe(0.1);
  });
});
