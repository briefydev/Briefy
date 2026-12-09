import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { device } from './device.js';
import { chatHands, handsSeed, noHands } from './hands.js';
import { browser } from './browser.js';
import { toolCtx } from './fixture.js';

describe('browser tool', () => {
  it('takes one of read, do or check — a read runs silently, a goal is a write behind the dial', async () => {
    expect(browser.permissionOf({ read: 'https://docs.example/' })).toBe('read');
    expect(browser.permissionOf({ do: 'log in', url: 'https://app.example/' })).toBe('write');
    expect(browser.permissionOf({ check: 'it lists three plans' })).toBe('write');
    expect(browser.permissionOf({})).toBe('write');
    expect(await browser.invoke({}, toolCtx())).toEqual({ ok: false, error: 'browser takes one of read, do or check' });
    expect(await browser.invoke({ read: 'https://docs.example/', do: 'x' }, toolCtx())).toEqual({ ok: false, error: 'browser takes one of read, do or check' });
    // No link in a test's process: every call says so, and a goal with nowhere to start says that first.
    expect(await browser.invoke({ read: 'https://docs.example/' }, toolCtx())).toEqual({ ok: false, error: 'browser: no link in this process' });
    expect(await browser.invoke({ do: 'log in', url: 'https://app.example/' }, toolCtx())).toEqual({ ok: false, error: 'browser: no link in this process' });
    expect(await browser.invoke({ check: 'the plans page lists three plans on app.example' }, toolCtx())).toEqual({ ok: false, error: 'browser: no link in this process' });
  });

  it('routes both chat drives to the pool when on and keeps the old door when off', async () => {
    const base = toolCtx();
    const sealed = vi.fn(() => Promise.resolve(err('supervisor called')));
    const drive = vi.fn(() => Promise.resolve(err('browse lease refused')));
    const on = { ...base, sealed, drive, tasks: { ...base.tasks, ownCalls: () => true } };
    expect(await browser.invoke({ do: 'open the page', url: 'https://app.example/' }, on)).toEqual(err('browse lease refused'));
    expect(await device.invoke({ do: 'open the app', app: 'dev.example.app' }, on)).toEqual(err('browse lease refused'));
    expect(drive).toHaveBeenCalledTimes(2);
    expect(sealed).toHaveBeenCalledTimes(0);
    const off = { ...on, tasks: { ...on.tasks, ownCalls: () => false } };
    expect(await chatHands(off, (worker) => Promise.resolve(worker === undefined ? ok('legacy') : err('unexpected worker drive')))).toEqual(ok('legacy'));
    expect(drive).toHaveBeenCalledTimes(2);
    const legacy = handsSeed(off);
    expect(legacy.once).toBe(sealed);
    expect(legacy.cheap).toBe(off.cheap);
    expect(legacy.zoom).toBe(off.zoom);
    expect(await browser.invoke({ do: 'open the page', url: 'https://app.example/' }, off)).toEqual(err('browser: no link in this process'));
  });

  it('says why a goal has no hands and the way out, and that a browser from the shell crashes', async () => {
    const base = toolCtx();
    const own = { ...base, tasks: { ...base.tasks, ownCalls: () => true } };
    const bare = await browser.invoke({ do: 'click the switch', url: 'http://127.0.0.1:8765/' }, { ...own, repo: '' });
    expect(bare).toEqual(err(noHands('')));
    expect(noHands('')).toMatch(/not a git repo.*git init.*read still works.*crashes/);
    expect(await device.invoke({ do: 'open the app', app: 'dev.example.app' }, { ...own, repo: 'acme' })).toEqual(err(noHands('acme')));
    expect(noHands('acme')).not.toMatch(/git/);
  });
});
