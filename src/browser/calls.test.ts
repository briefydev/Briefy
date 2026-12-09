import { describe, expect, it } from 'vitest';
import { createCalls } from './calls.js';
import type { Call, Fact } from './protocol.js';

const NEXT = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
const route: Fact = { kind: 'route', data: { url: 'https://x/' } };

describe('createCalls', () => {
  it('sends each call under its own id and settles it by the answer that carries the id back', async () => {
    const c = createCalls();
    const sent: Call[] = [];
    const send = (m: Call): void => {
      sent.push(m);
    };
    const first = c.ask(send, { type: 'get_text', tabId: 7 }, 1000);
    const second = c.ask(send, { type: 'navigate', url: 'https://x/' }, 1000);
    expect(sent).toEqual([{ type: 'get_text', id: 1, tabId: 7 }, { type: 'navigate', id: 2, url: 'https://x/' }]);
    c.answered(2, { of: 'navigate', tabId: 7, url: 'https://x/' });
    c.answered(1, { of: 'get_text', title: 't', text: 'words', table: null });
    // An id nobody waits on is nothing.
    c.answered(9, { of: 'error', code: 'x', text: 'y' });
    expect(await first).toEqual({ ok: true, value: { of: 'get_text', title: 't', text: 'words', table: null } });
    expect(await second).toEqual({ ok: true, value: { of: 'navigate', tabId: 7, url: 'https://x/' } });
  });
  it('is an error in words when the answer does not come in time, and when the session ends first', async () => {
    const c = createCalls();
    const late = await c.ask(() => undefined, { type: 'snapshot', tabId: 1, filter: 'all' }, 10);
    expect(late).toEqual({ ok: false, error: 'the browser did not answer snapshot within 0 s' });
    const open = c.ask(() => undefined, { type: 'get_text', tabId: 1 }, 1000);
    c.dropAll('the extension closed the socket');
    expect(await open).toEqual({ ok: false, error: 'the browser went away — the extension closed the socket' });
    // Settled once: the timer is gone with it, and a late answer changes nothing.
    c.answered(2, { of: 'get_text', title: '', text: '', table: null });
    await NEXT();
  });
  it('fans a fact to every listener until it unsubscribes', () => {
    const c = createCalls();
    const heard: string[] = [];
    const off = c.onFact((tabId, f) => {
      heard.push(`a:${String(tabId)}:${f.kind}`);
    });
    c.onFact((tabId, f) => {
      heard.push(`b:${String(tabId)}:${f.kind}`);
    });
    c.pushed(3, route);
    off();
    c.pushed(4, route);
    expect(heard).toEqual(['a:3:route', 'b:3:route', 'b:4:route']);
  });
});
