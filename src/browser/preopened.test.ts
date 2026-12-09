import { describe, expect, it } from 'vitest';
import { addressIn } from '../drive/scope.js';
import { pageAsked } from './ahead.js';
import { aheadVersion, forgetAhead, keepAhead, takeAhead } from './preopened.js';

const TAB = 9;

describe('a page loaded ahead of its goal', () => {
  it('is taken once, fresh, by its caller, for its own address — a fragment or a trailing slash is the same page', () => {
    const X = 'https://a.example/x';
    const ahead = (caller = 'front'): void => { keepAhead(caller, { url: X, tabId: TAB, landed: X }, aheadVersion(), 0); };
    ahead();
    expect(takeAhead('front', `${X}/#top`, 1000)).toEqual({ tabId: TAB, url: X });
    expect(takeAhead('front', X, 1000)).toBeNull();
    ahead();
    expect(takeAhead('front', 'https://a.example/y', 1000)).toBeNull();
    expect(takeAhead('front', X, 1000)).toBeNull();
    ahead();
    expect(takeAhead('front', X, 91_000)).toBeNull();
    ahead('task-1');
    expect(takeAhead('front', X, 1000)).toBeNull();
  });

  it('forgets old tabs and refuses an old preload that finishes after the connection changes', () => {
    const url = 'https://reconnected.example/';
    const page = { url, tabId: TAB, landed: url };
    const before = aheadVersion();
    keepAhead('front', page, before, 0);
    forgetAhead();
    expect(aheadVersion()).toBe(before + 1);
    expect(takeAhead('front', url, 1000)).toBeNull();
    keepAhead('front', page, before, 0);
    expect(takeAhead('front', url, 1000)).toBeNull();
    keepAhead('front', { ...page, tabId: TAB + 1 }, aheadVersion(), 0);
    keepAhead('front', page, before, 0);
    expect(takeAhead('front', url, 1000)).toEqual({ tabId: TAB + 1, url });
    expect(takeAhead('front', url, 1000)).toBeNull();
  });

  it('finds the address a line names: a URL as written, else a bare host, else none', () => {
    expect(addressIn('check that https://app.example/pricing lists three plans.')).toBe('https://app.example/pricing');
    expect(addressIn('open github.com and star the repo')).toBe('https://github.com');
    expect(addressIn('what did I say yesterday')).toBeNull();
  });

  it.each([
    ['check that https://app.example/pricing lists three plans.', 'https://app.example/pricing'],
    ['open github.com and star the repo', 'https://github.com'],
    ['please go to https://docs.example.org/guide', 'https://docs.example.org/guide'],
  ])('is loaded for a line that asks for it: %s', (line, url) => { expect(pageAsked(line)).toBe(url); });

  it.each([
    'the gate.sh script fails on line 4',
    'read gate.sh and tell me what it does',
    'fix the crash: the mail says https://app.example/invite/accept',
    'open https://app.example/reset/8f3a91c2d4e5b6a7c8d9',
    'open https://app.example/page?code=81234',
    'open https://app.example/#access',
    'open https://me:secret@app.example/',
    'port the parser of https://github.com/colinhacks/zod to our repo',
    'what did I say yesterday',
  ])('is not loaded for: %s', (line) => { expect(pageAsked(line)).toBeNull(); });

});
