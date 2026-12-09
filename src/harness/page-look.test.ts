// The owner's plan, 2026-10-14, step 5 S4: a page in a repo with no checks is tried in the browser against the task's own
// words (`page-look.ts`), on its arm — refusing the first time it fails, warning after.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureRepo } from '../workers/fixture.js';
import { goalsSaying } from './fixture.js';
import { pageLook, servedStatic } from './page-look.js';

const PAGE = { 'index.html': '<!doctype html><title>Tip</title><label>Bill <input></label>\n', 'secret.txt': 'kept\n' };
const LINE = 'build a tip calculator page\nDone when: the tip shows with two decimals';
const FAILS = [{ check: 'the tip shows with two decimals', ok: false, why: 'no amount appeared after typing 50' }];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a page with no checks of its own', () => {
  it('off its arm, or with no index.html, is not looked at', async () => {
    const calls: string[] = [];
    const cwd = await fixtureRepo(PAGE, 'base');
    expect(await pageLook({ goals: goalsSaying(calls, FAILS), cwd, brief: LINE, first: true })).toEqual([]);
    vi.stubEnv('BRIEFY_BEHAVIOUR', '1');
    expect(await pageLook({ goals: goalsSaying(calls, FAILS), cwd: await fixtureRepo({ 'README.md': 'x\n' }, 'base'), brief: LINE, first: true })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('is tried against the task’s own words, served from its checkout: the first failure refuses, the next warns', async () => {
    vi.stubEnv('BRIEFY_BEHAVIOUR', '1');
    const calls: string[] = [];
    const cwd = await fixtureRepo(PAGE, 'base');
    const first = await pageLook({ goals: goalsSaying(calls, FAILS), cwd, brief: LINE, first: true });
    expect(first).toEqual([{ name: 'page: the tip shows with two decimals', ok: false, evidence: 'no amount appeared after typing 50' }]);
    expect(calls[0]).toMatch(/^check the page at http:\/\/127\.0\.0\.1:\d+\/index\.html does this: build a tip calculator page; done when: the tip shows with two decimals @ http/u);
    const again = await pageLook({ goals: goalsSaying(calls, FAILS), cwd, brief: LINE, first: false });
    expect(again[0]?.ok).toBe(true);
    expect(again[0]?.evidence).toBe('warning: no amount appeared after typing 50');
  });

  it('serves the checkout read-only on loopback, and nothing outside it', async () => {
    const cwd = await fixtureRepo(PAGE, 'base');
    const page = await servedStatic(cwd);
    try {
      const home = await fetch(page.url);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('<title>Tip</title>');
      expect((await fetch(new URL('/../../etc/hosts', page.url))).status).toBe(404);
      expect((await fetch(new URL('/missing.js', page.url))).status).toBe(404);
    } finally {
      page.stop();
    }
  });
});
