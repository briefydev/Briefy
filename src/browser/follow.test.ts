import { describe, expect, it } from 'vitest';
import { createCalls } from './calls.js';
import { arrived, createFollow } from './follow.js';
import { listenFacts } from './read.js';
import { openTab } from './execute.js';
import { err, ok, type Result } from '../core/result.js';
import type { Answer, Asked } from './protocol.js';

/** A page with one button, and what a click on it opens. */
const clicking = async (opens: (calls: ReturnType<typeof createCalls>, says: (tabId: number, url: string) => void) => void) => {
  const calls = createCalls();
  const captures: Asked[] = [];
  const says = (tabId: number, url: string): void => { calls.pushed(tabId, { kind: 'route', data: { url } }); calls.pushed(tabId, { kind: 'idle', data: { ms: 0 } }); };
  const link = {
    onFact: calls.onFact,
    ask: (call: Asked): Promise<Result<Answer, string>> => {
      if (call.type === 'navigate') { says(1, call.url); return Promise.resolve(ok({ of: 'navigate', tabId: 1, url: call.url })); }
      if (call.type === 'snapshot') return Promise.resolve(ok({ of: 'snapshot', refs: [{ ref: 'e1', role: 'button', name: 'Open docs', box: { x: 1, y: 1, w: 10, h: 10 } }], text: 'button "Open docs" [e1]', more: 0 }));
      if (call.type === 'get_text') return Promise.resolve(ok({ of: 'get_text', title: 'Docs', text: 'Open docs', table: null }));
      if (call.type === 'capture') { captures.push(call); return Promise.resolve(ok({ of: 'capture', image: 'cG9wdXA=', width: 10, height: 10 })); }
      if (call.type !== 'run') return Promise.resolve(err('not asked'));
      opens(calls, says);
      return Promise.resolve(ok({ of: 'run', done: call.steps.length, error: '', facts: [] }));
    },
  };
  const tab = await openTab(link, 'https://a/');
  if (!tab.ok) throw new Error(tab.error);
  return { tab: tab.value, captures };
};

describe('the tab the hands are on, followed (2026-09-24)', () => {
  it('screenshots the popup the driver followed while keeping the original replay tab id', async () => {
    const { tab, captures } = await clicking((calls, says) => {
      calls.pushed(1, { kind: 'opened', data: { tabId: 6, url: 'https://a/docs' } });
      says(6, 'https://a/docs');
    });
    try {
      expect(tab.tabId).toBe(1);
      expect((await tab.run([{ step: 'click', ref: 'e1' }])).ok).toBe(true);
      expect(tab.tabId).toBe(1);
      expect(await tab.screenshot()).toEqual(ok({ mediaType: 'image/jpeg', data: 'cG9wdXA=' }));
      expect(captures).toEqual([{ type: 'capture', tabId: 6 }]);
      expect(tab.where()).toBe('https://a/docs');
    } finally { tab.close(); }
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

  it('reads a tab that is slow to open once it says where it is', async () => {
    const { tab } = await clicking((calls, says) => {
      calls.pushed(1, { kind: 'opened', data: { tabId: 6, url: '' } });
      says(6, 'about:blank');
      setImmediate(() => { says(6, 'https://a/offer'); });
    });
    try {
      await tab.run([{ step: 'click', ref: 'e1' }]);
      const look = await tab.look();
      expect(look.ok ? look.value.where : look.error).toBe('https://a/offer');
      expect(tab.facts()).toContain('a new tab opened — the hands are on it: https://a/offer');
    } finally { tab.close(); }
  });

  it('gives up on a tab that never says where it is, and stops waiting for one when the turn is stopped', async () => {
    const calls = createCalls(), ears = listenFacts({ onFact: calls.onFact });
    calls.pushed(6, { kind: 'route', data: { url: 'about:blank' } });
    calls.pushed(6, { kind: 'idle', data: { ms: 0 } });
    expect(await arrived(ears, { tabId: 6, url: '' }, { ms: 20 })).toBeNull();
    expect(await arrived(ears, { tabId: 6, url: '' }, { ms: 60_000, signal: AbortSignal.abort() })).toBeNull();
    ears.off();
  });
});
