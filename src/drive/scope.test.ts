import { describe, expect, it } from 'vitest';
import type { PlanStep } from './plan.js';
import { inScope, originsIn, scopeOf, scopeSaid, urlsIn, writesAfter } from './scope.js';

describe('originsIn', () => {
  it('reads the URLs and the bare hosts a goal names, once each, as origins', () => {
    expect(originsIn('open https://app.example.com/billing?x=1 and check stripe.com, then https://app.example.com/x')).toEqual(['https://app.example.com', 'https://stripe.com']);
    expect(originsIn('bump v1.2 in package.json and edit file.ts')).toEqual([]);
    expect(originsIn('mail ada@example.com about it')).toEqual([]);
    expect(urlsIn('open https://app.example.com/billing?x=1 then https://app.example.com/billing?x=1 and stripe.com')).toEqual(['https://app.example.com/billing?x=1']);
  });
});

describe('scopeOf · inScope', () => {
  it('is where the goal starts, what it names, and loopback for a run task', () => {
    const scope = scopeOf({ goal: 'check the docs at docs.example.org', start: 'https://app.example.com/home', mode: 'browse' });
    expect(inScope(scope, 'https://app.example.com/settings')).toBe(true);
    expect(inScope(scope, 'https://docs.example.org/guide')).toBe(true);
    expect(inScope(scope, 'https://evil.example/steal')).toBe(false);
    expect(inScope(scope, 'http://localhost:3000/')).toBe(false);
    // A site is known as named whatever its ending, never by a part of a name or an address in an email.
    const named = scopeOf({ goal: 'compare prices on shop.xyz, play.tv/live. Mail me@post.xyz', start: null, mode: 'browse' });
    expect(['https://shop.xyz/a', 'https://play.tv/', 'http://shop.xyz/', 'https://op.xyz/', 'https://post.xyz/', 'https://shop.xyz.evil.example/'].map((url) => inScope(named, url))).toEqual([true, true, false, false, false, false]);
    expect(scopeSaid(scope)).toBe('https://app.example.com, https://docs.example.org');
    const run = scopeOf({ goal: 'test it', start: 'http://127.0.0.1:4173/', mode: 'run' });
    expect(inScope(run, 'http://localhost:9999/api')).toBe(true);
    expect(inScope(run, 'https://app.example.com/')).toBe(false);
    expect(scopeSaid(run)).toBe('this machine, http://127.0.0.1:4173');
    expect(inScope(scopeOf({ goal: '', start: 'not a url', mode: 'browse' }), 'https://a.example')).toBe(false);
    expect(scopeSaid(scopeOf({ goal: '', start: 'not a url', mode: 'browse' }))).toBe('nowhere yet');
  });
});

describe('writesAfter', () => {
  it('sees a write after a navigate up to the next navigate, and not a read', () => {
    const steps: PlanStep[] = [{ step: 'navigate', url: 'https://x.example/' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'x' }, { step: 'navigate', url: 'https://y.example/' }, { step: 'type', name: 'Email', text: 'a' }];
    expect(writesAfter(steps, 0)).toBe(false);
    expect(writesAfter(steps, 3)).toBe(true);
    expect(writesAfter([{ step: 'navigate', url: 'https://x.example/' }, { step: 'click', ref: 'e1' }], 0)).toBe(true);
    expect(writesAfter([{ step: 'navigate', url: 'https://x.example/' }], 0)).toBe(false);
  });
});
