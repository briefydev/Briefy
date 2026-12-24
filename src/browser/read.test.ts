import { describe, expect, it, vi } from 'vitest';
import { createCalls } from './calls.js';
import type { Answer, Asked, Fact } from './protocol.js';
import { forgetScreenshot, inTurn, landedAt, partOf, readable, readPage, screenshotOf, settled, TURN_STOPPED, waitingNow } from './read.js';
import { GOAL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { cancelBrowserWait, finishCancelledTurn, scriptedBrowser } from '../drive/fixture.js';

const TAB = 4;

/** A browser call or lane job that stays active until the test explicitly releases it. */
const heldWork = (): { readonly entered: Promise<undefined>; readonly pause: () => Promise<undefined>; readonly release: () => void } => {
  const entered = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  return { entered: entered.promise, pause: () => { entered.resolve(undefined); return released.promise; }, release: () => { released.resolve(undefined); } };
};

/** Active cancellation cases control timers and keep the work held after its caller stops waiting. */
const cancellableWork = (): { readonly held: ReturnType<typeof heldWork>; readonly stop: AbortController } => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return { held: heldWork(), stop: new AbortController() };
};

/** A link whose extension is a script: each call answered by `answers`, facts pushed by the test — `loaded` after
 *  the route (T45), or the `idle` an extension from before T45 says, or neither. */
const fakeLink = (answers: (call: Asked) => Result<Answer, string>, o: { readonly settle: 'loaded' | 'idle' | 'never' } = { settle: 'loaded' }): { readonly link: { readonly ask: (call: Asked) => Promise<Result<Answer, string>>; readonly onFact: ReturnType<typeof createCalls>['onFact'] }; readonly asked: Asked[] } => {
  const calls = createCalls();
  const asked: Asked[] = [];
  const push = (fact: Fact): void => {
    calls.pushed(TAB, fact);
  };
  return {
    asked,
    link: {
      onFact: calls.onFact,
      ask: async (call) => {
        asked.push(call);
        const a = answers(call);
        if (call.type === 'navigate' && a.ok) {
          // The page's facts, after the call is answered: the commit's route, then loaded once a frame is drawn.
          await sleep(5);
          push({ kind: 'route', data: { url: call.url } });
          if (o.settle === 'loaded') setTimeout(() => { push({ kind: 'loaded', data: { url: call.url } }); }, 10);
          if (o.settle === 'idle') setTimeout(() => { push({ kind: 'idle', data: { ms: 500 } }); }, 10);
        }
        return a;
      },
    },
  };
};

const docs = (text: string, table: string[][] | null = null): ((call: Asked) => Result<Answer, string>) => (call) => (call.type === 'navigate' ? ok({ of: 'navigate', tabId: TAB, url: call.url }) : call.type === 'get_text' ? ok({ of: 'get_text', title: 'Docs', text, table, links: [] }) : err('not asked'));

describe('readable', () => {
  it('takes a web URL, a bare host as https, and nothing of the browser\'s own', () => {
    expect(readable('https://docs.example/a?b=1')).toEqual({ ok: true, value: 'https://docs.example/a?b=1' });
    expect(readable('  example.com/x ')).toEqual({ ok: true, value: 'https://example.com/x' });
    expect(readable('http://127.0.0.1:5173')).toEqual({ ok: true, value: 'http://127.0.0.1:5173/' });
    expect(readable('chrome://settings')).toEqual({ ok: false, error: 'browser: only http and https pages are read, not chrome:' });
    expect(readable('file:///etc/passwd').ok).toBe(false);
    expect(readable('javascript:alert(1)').ok).toBe(false);
    expect(readable('not a url at all')).toEqual({ ok: false, error: 'not a URL: not a url at all' });
  });
});

describe('a page in parts', () => {
  it('holds whole lines up to its size, says where the next part starts, and reaches the last line', () => {
    const all = Array.from({ length: 3000 }, (_, i) => `line ${String(i + 1)}`);
    const first = partOf(all, 1);
    expect([first.from, first.total, first.lines[0], first.next]).toEqual([1, 3000, 'line 1', first.lines.length + 1]);
    let at = first;
    while (at.next !== undefined) at = partOf(all, at.next);
    expect(at.lines.at(-1)).toBe('line 3000');
    expect(partOf(['x'.repeat(20_000)], 1)).toEqual({ lines: ['x'.repeat(20_000)], from: 1, total: 1 });
  });

  it('gives each part the links of its own lines, weighed with them, and loses none', () => {
    const all = Array.from({ length: 300 }, (_, i) => `story ${String(i + 1)}`);
    const links = all.map((text, i) => ({ line: i + 1, text, url: `https://news.example/${'x'.repeat(80)}/${String(i + 1)}` }));
    const parts = [partOf(all, 1, links)];
    for (let next = parts[0]?.next; next !== undefined; next = parts.at(-1)?.next) parts.push(partOf(all, next, links));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.links ?? [])).toEqual(links);
    for (const p of parts) expect(p.links?.map((l) => l.line)).toEqual(p.lines.map((_, i) => p.from + i));
  });
});


describe('readPage', () => {
  it('clears the settle timer and fact subscription when cancelled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const off = vi.fn();
    const onMore = vi.fn(() => off);
    const stop = new AbortController();
    try {
      const waiting = settled({ heard: [], onMore, off: () => undefined }, TAB, { from: 0, ms: 10_000, routed: false, signal: stop.signal });
      expect(onMore).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
      stop.abort();
      expect(await waiting).toBe(false);
      expect(off).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { stop.abort(); vi.useRealTimers(); }
  });

  it.each(['settle', 'empty words'])('cancels the %s wait without another read or saved screenshot, then releases the lane', async (phase) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const off = vi.fn();
    const stop = new AbortController();
    const caller = `cancel-read-${phase}`;
    let ready = false;
    const { link, asked } = scriptedBrowser(TAB, (call) => docs(ready ? 'ready' : '')(call), { loaded: () => ready || phase === 'empty words', left: off });
    try {
      const reading = readPage(link, 'https://cancel.example/', { caller, screenshots: true, signal: stop.signal });
      await cancelBrowserWait(reading, stop);
      await inTurn(caller, () => Promise.resolve());
      expect(asked.map((call) => call.type)).toEqual(phase === 'settle' ? ['navigate', 'press'] : ['navigate', 'get_text', 'press']);
      expect(vi.getTimerCount()).toBe(0);
      expect(off).toHaveBeenCalledTimes(1);
      expect(landedAt(caller)).toBeUndefined();
      expect((await screenshotOf(caller)).ok).toBe(false);
      ready = true;
      expect(await readPage(link, 'https://ready.example/', { caller })).toEqual(ok({ url: 'https://ready.example/', title: 'Docs', settled: true, lines: ['ready'], from: 1, total: 1 }));
      expect(asked.filter((call) => call.type === 'navigate')).toHaveLength(2);
      expect(off).toHaveBeenCalledTimes(2);
    } finally { await finishCancelledTurn(stop, caller); forgetScreenshot(caller); }
  });

  it('keeps a cancelled in-flight browser call ahead of the next read until it really finishes', async () => {
    const { held, stop } = cancellableWork();
    const caller = 'cancel-active-read';
    let first = true;
    const { link, asked } = scriptedBrowser(TAB, async (call) => {
      if (call.type === 'get_text' && first) { first = false; await held.pause(); }
      return docs('ready')(call);
    }, { loaded: () => true });
    try {
      const reading = readPage(link, 'https://first.example/', { caller, signal: stop.signal });
      await held.entered;
      const next = readPage(link, 'https://next.example/', { caller });
      stop.abort();
      expect(await reading).toEqual(err(TURN_STOPPED));
      await vi.advanceTimersByTimeAsync(0);
      expect(asked.map((call) => call.type)).toEqual(['navigate', 'get_text']);
      held.release();
      expect((await next).ok).toBe(true);
      expect(asked.map((call) => call.type)).toEqual(['navigate', 'get_text', 'press', 'navigate', 'get_text', 'press']);
    } finally { await finishCancelledTurn(stop, caller, held.release); }
  });

  it.each(['navigate', 'get_text'])('does not restore released screenshot access when a pending %s finishes', async (blocked) => {
    const caller = `task released-read-${blocked}`;
    const entered = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    const f = fakeLink(docs('hello'));
    const link = { ...f.link, ask: async (call: Asked) => {
      if (call.type === blocked) { entered.resolve(undefined); await released.promise; }
      return f.link.ask(call);
    } };
    const reading = readPage(link, 'https://docs.example/', { caller, screenshots: true });
    try {
      await entered.promise;
      forgetScreenshot(caller);
      released.resolve(undefined);
      expect(await reading).toEqual(ok({ url: 'https://docs.example/', title: 'Docs', settled: true, lines: ['hello'], from: 1, total: 1 }));
      expect(await screenshotOf(caller)).toEqual(err('no paired-browser page is open for this task; use browser do/check/read first'));
      expect(f.asked.filter((call) => call.type === 'capture')).toEqual([]);
      expect(landedAt(caller)).toBe('https://docs.example/');
    } finally { released.resolve(undefined); await reading; forgetScreenshot(caller); }
  });

  it('captures only this caller’s worker-owned page without navigating again, and releases it on close or an off read', async () => {
    const caller = 'task paired-read';
    let image = 'cGFnZQ==';
    const f = fakeLink((call) => call.type === 'capture' ? ok({ of: 'capture', image, width: 10, height: 10 }) : docs('hello')(call));
    try {
      await readPage(f.link, 'https://docs.example/', { caller, screenshots: true });
      expect(f.asked.filter((c) => c.type === 'capture')).toEqual([]);
      expect(await screenshotOf('task somebody-else')).toEqual(err('no paired-browser page is open for this task; use browser do/check/read first'));
      expect(await screenshotOf(caller)).toEqual(ok({ mediaType: 'image/jpeg', data: image }));
      image = '';
      expect(await screenshotOf(caller)).toEqual(err('the browser returned an empty screenshot'));
      expect(f.asked.filter((c) => c.type === 'capture')).toEqual([{ type: 'capture', tabId: TAB }, { type: 'capture', tabId: TAB }]);
      expect(f.asked.filter((c) => c.type === 'navigate')).toHaveLength(1);
      forgetScreenshot(caller);
      expect((await screenshotOf(caller)).ok).toBe(false);
      expect(landedAt(caller)).toBe('https://docs.example/');
      await readPage(f.link, 'https://docs.example/', { caller, screenshots: true });
      await readPage(f.link, 'https://docs.example/', { caller });
      expect((await screenshotOf(caller)).ok).toBe(false);
      expect(f.asked.filter((c) => c.type === 'capture')).toHaveLength(2);
    } finally { forgetScreenshot(caller); }
  });

  it('navigates, waits for the load after the route, answers the words under the title, and lets the tab sleep', async () => {
    const f = fakeLink(docs(Array.from({ length: 43 }, (_, i) => `line ${String(i)}`).join('\n')));
    const page = await readPage(f.link, 'https://docs.example/');
    expect(page).toEqual({ ok: true, value: { url: 'https://docs.example/', title: 'Docs', settled: true, lines: Array.from({ length: 43 }, (_, i) => `line ${String(i)}`), from: 1, total: 43 } });
    // The last call lets go of a tab the extension woke to be read (`extension/awake.ts`): a press with no box.
    expect(f.asked).toEqual([{ type: 'navigate', url: 'https://docs.example/' }, { type: 'get_text', tabId: TAB }, { type: 'press', tabId: TAB }]);
  });
  it('asks a page that settled with no words again until its words come — a feed filling in after its load', async () => {
    // LinkedIn's feed settles at two seconds with an empty main and has its posts at six (2026-09-24): the read had
    // answered `lines: []`.
    let asks = 0;
    const late = (call: Asked): Result<Answer, string> => {
      if (call.type === 'navigate') return ok({ of: 'navigate', tabId: TAB, url: call.url });
      if (call.type !== 'get_text') return err('not asked');
      asks += 1;
      return ok({ of: 'get_text', title: 'Feed', text: asks < 3 ? '' : 'Ada Lovelace\nShipped the engine', table: null, links: [] });
    };
    const page = await readPage(fakeLink(late).link, 'https://feed.example/', { wordsMs: 5000 });
    expect(page).toEqual({ ok: true, value: { url: 'https://feed.example/', title: 'Feed', settled: true, lines: ['Ada Lovelace', 'Shipped the engine'], from: 1, total: 2 } });
    expect(asks).toBe(3);
  });
  it('gives a page that stays empty its words as they are, once the wait is over', async () => {
    const page = await readPage(fakeLink(docs('')).link, 'https://blank.example/', { wordsMs: 0 });
    expect(page).toEqual({ ok: true, value: { url: 'https://blank.example/', title: 'Docs', settled: true, lines: [], from: 1, total: 0 } });
  });
  it('settles on the idle an extension from before T45 says, when no loaded comes', async () => {
    const f = fakeLink(docs('old words'), { settle: 'idle' });
    const page = await readPage(f.link, 'https://x/');
    expect(page).toEqual({ ok: true, value: { url: 'https://x/', title: 'Docs', settled: true, lines: ['old words'], from: 1, total: 1 } });
  });
  it('answers a table among the page’s other words, every row, and a later part from the line asked', async () => {
    const f = fakeLink(docs('Plans\nPlan | Price\nA | 1\nAsk us for more', [['Plan', 'Price'], ['A', '1']]));
    const page = await readPage(f.link, 'https://x/');
    expect(page).toEqual({ ok: true, value: { url: 'https://x/', title: 'Docs', settled: true, lines: ['Plans', 'Plan | Price', 'A | 1', 'Ask us for more'], from: 1, total: 4 } });
    expect(await readPage(fakeLink(docs('Plans\nPlan | Price\nA | 1\nAsk us for more')).link, 'https://x/', { from: 3 })).toMatchObject({ ok: true, value: { lines: ['A | 1', 'Ask us for more'], from: 3, total: 4 } });
  });
  it('answers where the page’s links go, by the line each stands in', async () => {
    const words = docs('Top stories\nOne | Two');
    const f = fakeLink((call) => {
      const said = words(call);
      return said.ok && said.value.of === 'get_text' ? ok({ ...said.value, links: [{ line: 1, text: 'Two', url: 'https://two.example/' }] }) : said;
    });
    expect(await readPage(f.link, 'https://x/')).toMatchObject({ ok: true, value: { lines: ['Top stories', 'One | Two'], links: [{ line: 2, text: 'Two', url: 'https://two.example/' }] } });
  });
  it('says an older extension sent no links, and never of a page that has none', async () => {
    const older = fakeLink((call) => (call.type === 'get_text' ? ok({ of: 'get_text', title: 'Docs', text: 'Top stories', table: null }) : docs('')(call)));
    expect(await readPage(older.link, 'https://x/')).toMatchObject({ ok: true, value: { lines: ['Top stories'], unlinked: 'this browser extension is older and sent no links; reload it' } });
    const none = await readPage(fakeLink(docs('Top stories')).link, 'https://x/');
    expect(none.ok && [none.value.unlinked, none.value.links]).toEqual([undefined, undefined]);
  });
  it('reads a page that never settles once its patience is spent, and says so', async () => {
    const f = fakeLink(docs('slow words'), { settle: 'never' });
    const page = await readPage(f.link, 'https://x/', { settleMs: 30 });
    expect(page).toEqual({ ok: true, value: { url: 'https://x/', title: 'Docs', settled: false, lines: ['slow words'], from: 1, total: 1 } });
  });
  it('passes the link\'s refusals and the extension\'s errors on in words', async () => {
    const off = fakeLink(() => err('browser: not paired'));
    expect(await readPage(off.link, 'https://x/')).toEqual({ ok: false, error: 'browser: not paired' });
    const noTab = fakeLink(() => ok({ of: 'error', code: 'no tab', text: 'tab 4 cannot be navigated' }));
    expect(await readPage(noTab.link, 'https://x/')).toEqual({ ok: false, error: 'browser: tab 4 cannot be navigated' });
  });
  it('reads one page at a time', async () => {
    const order: string[] = [];
    const f = fakeLink((call) => {
      order.push(call.type);
      return docs('w')(call);
    });
    await Promise.all([readPage(f.link, 'https://a/'), readPage(f.link, 'https://b/')]);
    expect(order).toEqual(['navigate', 'get_text', 'press', 'navigate', 'get_text', 'press']);
  });
});

describe('inTurn (T42)', () => {
  it('keeps an active write in its lane after its caller stops waiting', async () => {
    const { held, stop } = cancellableWork();
    const log: string[] = [];
    const active = inTurn('active-write', async () => {
      log.push('write started');
      await held.pause();
      log.push('write finished');
    }, stop.signal).catch(() => 'cancelled');
    try {
      await held.entered;
      const next = inTurn('active-write', () => { log.push('next write'); return Promise.resolve(); });
      stop.abort();
      expect(await active).toBe('cancelled');
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['write started']);
      held.release();
      await next;
      expect(log).toEqual(['write started', 'write finished', 'next write']);
    } finally { await finishCancelledTurn(stop, 'active-write', held.release); }
  });

  it('cancels queued admission without letting a later job overtake active work', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const held = heldWork();
    const log: string[] = [];
    const skipped = vi.fn(() => Promise.resolve('wrong'));
    const stop = new AbortController();
    const active = inTurn('queued-cancel', async () => { log.push('active in'); await held.pause(); log.push('active out'); });
    try {
      await held.entered;
      const cancelled = inTurn('queued-cancel', skipped, stop.signal).catch(() => 'cancelled');
      const later = inTurn('queued-cancel', () => { log.push('later in'); return Promise.resolve('later'); });
      stop.abort();
      expect(await cancelled).toBe('cancelled');
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['active in']);
      expect(skipped).toHaveBeenCalledTimes(0);
      held.release();
      expect(await later).toBe('later');
      expect(log).toEqual(['active in', 'active out', 'later in']);
      expect(skipped).toHaveBeenCalledTimes(0);
    } finally { await finishCancelledTurn(stop, 'queued-cancel', held.release); await active; }
  });

  it('removes a cancelled global-slot waiter without releasing another caller’s slot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const releases = Array.from({ length: GOAL.tabs }, () => Promise.withResolvers<undefined>());
    const entered = releases.map(() => Promise.withResolvers<undefined>());
    const holders = releases.map((release, i) => inTurn(`slot-held-${String(i)}`, async () => { entered[i]?.resolve(undefined); await release.promise; }));
    const skipped = vi.fn(() => Promise.resolve('wrong'));
    const nextJob = vi.fn(() => Promise.resolve('next'));
    const stop = new AbortController();
    try {
      await Promise.all(entered.map((entry) => entry.promise));
      const cancelled = inTurn('slot-cancelled', skipped, stop.signal).catch(() => 'cancelled');
      await vi.advanceTimersByTimeAsync(0);
      expect(waitingNow()).toBe(1);
      stop.abort();
      expect(await cancelled).toBe('cancelled');
      expect(waitingNow()).toBe(0);
      const next = inTurn('slot-next', nextJob);
      await vi.advanceTimersByTimeAsync(0);
      expect(waitingNow()).toBe(1);
      expect(nextJob).toHaveBeenCalledTimes(0);
      releases[0]?.resolve(undefined);
      expect(await next).toBe('next');
      expect(nextJob).toHaveBeenCalledTimes(1);
      expect(skipped).toHaveBeenCalledTimes(0);
      expect(waitingNow()).toBe(0);
    } finally { stop.abort(); releases.forEach((release) => { release.resolve(undefined); }); await Promise.all(holders); vi.useRealTimers(); }
  });

  /** A job that notes when it starts and ends, and takes `ms`. */
  const job = (log: string[], name: string, ms: number) => async (): Promise<string> => {
    log.push(`${name} in`);
    await sleep(ms);
    log.push(`${name} out`);
    return name;
  };

  it('runs one caller\'s jobs one after another, and different callers side by side', async () => {
    const log: string[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const all = Promise.all([inTurn('a', job(log, 'a1', 60)), inTurn('a', job(log, 'a2', 60)), inTurn('b', job(log, 'b1', 60))]);
      // Two lanes at once: two jobs' worth of the clock for three, not three.
      await vi.advanceTimersByTimeAsync(60);
      expect(new Set(log)).toEqual(new Set(['a1 in', 'b1 in', 'a1 out', 'b1 out', 'a2 in']));
      expect(log.indexOf('a2 in')).toBeGreaterThan(log.indexOf('a1 out'));
      expect(log.indexOf('b1 in')).toBeLessThan(log.indexOf('a1 out'));
      await vi.advanceTimersByTimeAsync(60);
      expect(await all).toEqual(['a1', 'a2', 'b1']);
      expect(log.at(-1)).toBe('a2 out');
    } finally {
      vi.useRealTimers();
    }
    expect(waitingNow()).toBe(0);
  });

  it(`lets ${String(GOAL.tabs)} callers in at once; the next waits, and is counted waiting, until one is done`, async () => {
    const log: string[] = [];
    const callers = Array.from({ length: GOAL.tabs + 1 }, (_, i) => `c${String(i)}`);
    const all = Promise.all(callers.map((c) => inTurn(c, job(log, c, 40))));
    await sleep(10);
    expect(log.filter((l) => l.endsWith(' in'))).toHaveLength(GOAL.tabs);
    expect(waitingNow()).toBe(1);
    await all;
    expect(log.indexOf(`c${String(GOAL.tabs)} in`)).toBeGreaterThan(log.indexOf('c0 out'));
    expect(waitingNow()).toBe(0);
  });

  it('a job that throws frees its turn and its lane; the caller\'s next job runs', async () => {
    const log: string[] = [];
    await expect(inTurn('x', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await inTurn('x', job(log, 'x2', 1))).toBe('x2');
    expect(waitingNow()).toBe(0);
  });
});
