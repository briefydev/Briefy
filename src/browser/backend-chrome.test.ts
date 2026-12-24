// A tab that closes under a call (proof run 18, 2026-09-30): its call's rejection reached nothing that waited on it and
// took the daemon down twice. It answers now, as a tab that is not there answers. And a tab closed just after it was
// sent somewhere (row 21, 2026-09-30): Chrome answered the close with success and kept the tab — nobody's, never used
// or closed again until the daemon quit; a real Chrome, skipped on a machine with none.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus } from '../core/events.js';
import { createBrowsers } from '../workers/browsers.js';
import { startBackends } from './backend.js';
import { answeredOrClosed, createOwnChrome } from './backend-chrome.js';
import { ownChrome, playwrightBuilds, systemChromes } from './chrome-find.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromeStarted } from '../evals/chrome-start.js';
import { write } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

/** The installer's build before a browser of the person's: the test never starts their everyday browser's binary. */
const binary = ownChrome()[0] ?? (await playwrightBuilds())[0] ?? systemChromes()[0] ?? '';
const TEST_MS = 60_000;
/** Callers whose tab is closed the moment it was sent: the first close was dropped in most probes, so three all
 *  landing by luck is rare. */
const CALLERS = ['a', 'b', 'c'];

describe('a call on a tab of our own Chrome', () => {
  it('answers what the tab answered', async () => {
    expect(await answeredOrClosed(() => Promise.resolve({ of: 'press', trusted: true }))).toEqual({ of: 'press', trusted: true });
  });

  it('answers that the tab closed when it closed under the call, and throws nothing', async () => {
    expect(await answeredOrClosed(() => Promise.reject(new Error('tab 2 closed')))).toEqual({ of: 'error', code: 'tab closed', text: 'tab 2 closed' });
  });
});

describe('our own Chrome with no browser work', () => {
  it('is not started when a task ends, nor by any other close', async () => {
    const looked = vi.fn(() => Promise.resolve(null)), said: string[] = [];
    const own = createOwnChrome({ binary: looked, profile: join(tmpdir(), 'own-never-started'), log: (line) => said.push(line) });
    const b = startBackends({ extension: () => null, own, door: null, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
    const bus = createBus();
    createBrowsers({ taskOf: () => ({ brief: 'x', mode: 'implement' }), shotsFor: () => '', bus });
    bus.emit({ type: 'task.done', taskId: '1', workerId: 'w1', summary: 'done', confidence: null, kept: { facts: 0, decisions: 0 }, branch: 'work', firstDone: true, reviewOf: null });
    expect(await b.for({ choose: null, profile: null }).ask({ type: 'close', caller: 'task:1' })).toMatchObject({ ok: true, value: { of: 'error', code: 'no tab' } });
    expect(looked).not.toHaveBeenCalled();
    expect(said).toEqual([]);
    // A page to read still brings it up.
    await b.for({ choose: null, profile: null }).ask({ type: 'navigate', url: 'https://x' });
    expect(looked).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(binary === '')('a tab of our own Chrome', () => {
  onHost('is gone when its close answers, sent the moment it was sent somewhere', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<p>a page</p>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const origin = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
    const dir = await mkdtemp(join(tmpdir(), 'own-close-'));
    const own = createOwnChrome({ binary: () => Promise.resolve(binary), profile: join(dir, 'chrome'), log: () => undefined });
    try {
      expect(await chromeStarted(() => own.up({ headless: true }), write)).toEqual({ ok: true, value: undefined });
      for (const caller of CALLERS) {
        expect((await own.ask({ type: 'navigate', url: `${origin}/${caller}`, caller })).ok).toBe(true);
        expect(await own.ask({ type: 'close', caller })).toMatchObject({ ok: true, value: { of: 'closed' } });
      }
      const targets = await own.wire()?.call('Target.getTargets');
      const infos: unknown[] = Array.isArray(targets?.['targetInfos']) ? targets['targetInfos'] : [];
      expect(infos.filter((t) => typeof t === 'object' && t !== null && 'url' in t && typeof t.url === 'string' && t.url.startsWith(origin))).toEqual([]);
      expect(own.tabs()).toBe(0);
    } finally {
      await own.stop();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, TEST_MS);
});
