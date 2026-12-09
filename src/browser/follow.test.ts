import { describe, expect, it } from 'vitest';
import { createCalls } from './calls.js';
import { createFollow } from './follow.js';
import { listenFacts } from './read.js';
import { openTab } from './execute.js';
import { err, ok, type Result } from '../core/result.js';
import type { Answer, Asked } from './protocol.js';

describe('the tab the hands are on, followed (2026-09-24)', () => {
  it('screenshots the popup the driver followed while keeping the original replay tab id', async () => {
    const calls = createCalls();
    const captures: Asked[] = [];
    const link = {
      onFact: calls.onFact,
      ask: (call: Asked): Promise<Result<Answer, string>> => {
        if (call.type === 'navigate') {
          calls.pushed(1, { kind: 'route', data: { url: call.url } });
          calls.pushed(1, { kind: 'idle', data: { ms: 0 } });
          return Promise.resolve(ok({ of: 'navigate', tabId: 1, url: call.url }));
        }
        if (call.type === 'snapshot') return Promise.resolve(ok({ of: 'snapshot', refs: [{ ref: 'e1', role: 'button', name: 'Open docs', box: { x: 1, y: 1, w: 10, h: 10 } }], text: 'button "Open docs" [e1]', more: 0 }));
        if (call.type === 'capture') {
          captures.push(call);
          return Promise.resolve(ok({ of: 'capture', image: 'cG9wdXA=', width: 10, height: 10 }));
        }
        if (call.type === 'run') {
          calls.pushed(1, { kind: 'opened', data: { tabId: 6, url: 'https://a/docs' } });
          calls.pushed(6, { kind: 'route', data: { url: 'https://a/docs' } });
          calls.pushed(6, { kind: 'idle', data: { ms: 0 } });
          return Promise.resolve(ok({ of: 'run', done: call.steps.length, error: '', facts: [] }));
        }
        return Promise.resolve(err('not asked'));
      },
    };
    const tab = await openTab(link, 'https://a/');
    if (!tab.ok) throw new Error(tab.error);
    try {
      expect(tab.value.tabId).toBe(1);
      expect((await tab.value.run([{ step: 'click', ref: 'e1' }])).ok).toBe(true);
      expect(tab.value.tabId).toBe(1);
      expect(await tab.value.screenshot()).toEqual(ok({ mediaType: 'image/jpeg', data: 'cG9wdXA=' }));
      expect(captures).toEqual([{ type: 'capture', tabId: 6 }]);
      expect(tab.value.where()).toBe('https://a/docs');
    } finally { tab.value.close(); }
  });

  it('goes to the tab a click opened, the newest of them, and back to its opener when it closes', () => {
    const calls = createCalls();
    const ears = listenFacts({ onFact: calls.onFact });
    const follow = createFollow(ears, 1);
    expect(follow.opened({ tabId: 1, url: 'https://a/' })).toBeNull();
    calls.pushed(1, { kind: 'opened', data: { tabId: 5, url: 'https://a/docs' } });
    calls.pushed(1, { kind: 'opened', data: { tabId: 6, url: 'https://accounts/signin' } });
    // Another tab's opening is not this one's.
    calls.pushed(9, { kind: 'opened', data: { tabId: 7, url: 'https://elsewhere/' } });
    expect(follow.opened({ tabId: 1, url: 'https://a/' })).toEqual({ tabId: 6, url: 'https://accounts/signin' });
    expect([...follow.visited]).toEqual([1, 6]);
    // Said once: the next batch on the popup does not move the hands again.
    expect(follow.opened({ tabId: 6, url: 'https://accounts/signin' })).toBeNull();
    expect(follow.back()).toEqual({ tabId: 1, url: 'https://a/' });
    expect(follow.back()).toBeNull();
    follow.off();
    ears.off();
  });
});
