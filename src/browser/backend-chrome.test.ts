// A tab that closes under a call (proof run 18, 2026-09-30): its call's rejection reached nothing that waited on it and
// took the daemon down twice. It answers now, as a tab that is not there answers. And a tab closed just after it was
// sent somewhere (row 21, 2026-09-30): Chrome answered the close with success and kept the tab — nobody's, never used
// or closed again until the daemon quit; a real Chrome, skipped on a machine with none.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus } from '../core/events.js';
import { createBrowsers } from '../workers/browsers.js';
import { startBackends } from './backend.js';
import { answeredOrClosed, createOwnChrome, type OwnChrome } from './backend-chrome.js';
import { ownChrome, playwrightBuilds, systemChromes } from './chrome-find.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromeStarted } from '../evals/chrome-start.js';
import { write } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

/** The installer's build before a browser of the person's: the test never starts their everyday browser's binary. */
const binary = ownChrome()[0] ?? (await playwrightBuilds())[0] ?? systemChromes()[0] ?? '';
const TEST_MS = 60_000;
const WAIT_MS = 10_000;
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

describe('the downloads of our own Chrome', () => {
  /** A stand-in on the debugging pipe that takes every call, and the downloads one only where `takes` holds: the calls it
   *  took, in order, and what was logged, once a page was opened in it. */
  const opened = async (takes: string): Promise<{ readonly took: readonly string[]; readonly said: readonly string[]; readonly reports: boolean }> => {
    const dir = await mkdtemp(join(tmpdir(), 'own-downloads-')), program = join(dir, 'browser'), calls = join(dir, 'calls'), said: string[] = [];
    await writeFile(program, `#!/usr/bin/env node
const { appendFileSync, writeSync } = require('node:fs');
const from = new (require('node:net').Socket)({ fd: 3 });
const answers = { 'Target.createTarget': { targetId: 't' }, 'Target.attachToTarget': { sessionId: 's' } };
let page = false, held = '';
from.on('data', (chunk) => {
  const parts = (held + chunk).split('\\0');
  held = parts.pop();
  for (const { id, method } of parts.map((m) => JSON.parse(m))) {
    if (method === 'Target.createTarget') page = true;
    const taken = method !== 'Browser.setDownloadBehavior' || (${takes});
    if (taken) appendFileSync(${JSON.stringify(calls)}, method + '\\n');
    const result = method === 'Target.getTargets' ? { targetInfos: page ? [{ targetId: 't', type: 'page', url: 'about:blank' }] : [] } : answers[method] ?? {};
    writeSync(4, JSON.stringify(taken ? { id, result } : { id, error: { message: 'not supported' } }) + '\\0');
  }
});
from.on('end', () => process.exit(0));
`, { mode: 0o755 });
    const own = createOwnChrome({ binary: () => Promise.resolve(program), profile: join(dir, 'chrome'), log: (line) => said.push(line) });
    try {
      expect(await own.ask({ type: 'navigate', url: 'https://x', caller: 'a' })).toMatchObject({ ok: true, value: { of: 'navigate' } });
      return { took: (await readFile(calls, 'utf8')).split('\n').filter((m) => ['Target.createTarget', 'Browser.setDownloadBehavior', 'Page.navigate'].includes(m)), said, reports: own.reportsFiles() };
    } finally {
      await own.stop();
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('are asked for once a page is open, before it goes anywhere: a browser still loading its profile refuses them', async () => {
    const { took, said, reports } = await opened('page');
    expect(reports).toBe(true);
    expect(took).toEqual(['Target.createTarget', 'Browser.setDownloadBehavior', 'Page.navigate']);
    expect(said.filter((line) => line.includes('will not save'))).toEqual([]);
  });

  it('are said to be off where the browser refuses them, and its pages still open', async () => {
    const { took, said, reports } = await opened('false');
    expect(reports).toBe(false);
    expect(took).toEqual(['Target.createTarget', 'Page.navigate']);
    expect(said.filter((line) => line.includes('will not save or report downloads — not supported'))).toHaveLength(1);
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

/** Our own Chrome beside a site of one page, both gone after. */
const withOwn = async (run: (o: { readonly own: OwnChrome; readonly origin: string; /** A page of the site opened headless in the caller's tab. */ readonly goTo: (path: string, caller?: string) => ReturnType<OwnChrome['ask']>; readonly looked: ReturnType<typeof vi.fn>; readonly said: readonly string[]; /** The cookie each page was asked for with. */ readonly cookies: readonly string[]; /** Every address the site was asked for. */ readonly asked: readonly string[]; /** Ends the file `/file` is still sending. */ readonly finishFile: () => void }) => Promise<void>): Promise<void> => {
  const cookies: string[] = [], asked: string[] = [];
  let finish = (): void => undefined;
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    if (req.url === '/file') {
      // Chrome holds a first piece this type could be guessed from; told not to guess, it begins at once.
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="a.bin"' });
      res.write('half'.repeat(1024));
      finish = () => { res.end('whole'); };
      return;
    }
    if (req.url !== '/favicon.ico') cookies.push(req.headers.cookie ?? '');
    res.writeHead(200, { 'content-type': 'text/html', ...(req.url === '/signin' ? { 'set-cookie': 'sid=kept; HttpOnly' } : {}) });
    res.end('<p>a page</p>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
  const dir = await mkdtemp(join(tmpdir(), 'own-close-'));
  const looked = vi.fn(() => Promise.resolve(binary)), said: string[] = [];
  const own = createOwnChrome({ binary: looked, profile: join(dir, 'chrome'), log: (line) => said.push(line) });
  try {
    const goTo = (path: string, caller = 'a'): ReturnType<OwnChrome['ask']> => own.ask({ type: 'navigate', url: `${origin}${path}`, caller }, { headless: true });
    await run({ own, origin, goTo, looked, said, cookies, asked, finishFile: () => { finish(); } });
  } finally {
    await own.stop();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
};

describe.skipIf(binary === '')('a tab of our own Chrome', () => {
  onHost('is gone when its close answers, sent the moment it was sent somewhere', () => withOwn(async ({ own, origin }) => {
    expect(await chromeStarted(() => own.up({ headless: true }), write)).toEqual({ ok: true, value: undefined });
    for (const caller of CALLERS) {
      expect((await own.ask({ type: 'navigate', url: `${origin}/${caller}`, caller })).ok).toBe(true);
      expect(await own.ask({ type: 'close', caller })).toMatchObject({ ok: true, value: { of: 'closed' } });
    }
    const targets = await own.wire()?.call('Target.getTargets');
    const infos: unknown[] = Array.isArray(targets?.['targetInfos']) ? targets['targetInfos'] : [];
    expect(infos.filter((t) => typeof t === 'object' && t !== null && 'url' in t && typeof t.url === 'string' && t.url.startsWith(origin))).toEqual([]);
    expect(own.tabs()).toBe(0);
    // Opened on the person's word, it stays with no page in it.
    expect(own.wire()).not.toBeNull();
  }), TEST_MS);

  onHost('takes the browser with it when it was the last in use, and the next page starts one again', () => withOwn(async ({ own, origin, goTo, looked, said }) => {
    const first = await chromeStarted(() => goTo('/a', 'a'), write);
    expect(first).toMatchObject({ ok: true, value: { of: 'navigate' } });
    expect((await goTo('/b', 'b')).ok).toBe(true);
    const launches = looked.mock.calls.length;
    // The other caller's page keeps it.
    await own.ask({ type: 'close', caller: 'a' });
    expect((await goTo('/b', 'b')).ok).toBe(true);
    expect(looked).toHaveBeenCalledTimes(launches);
    // A replay's own tab is nobody's once it answered.
    expect(await own.ask({ type: 'replay', requests: [{ url: `${origin}/r` }] })).toMatchObject({ ok: true, value: { of: 'replay' } });
    await own.ask({ type: 'close', caller: 'b' });
    await vi.waitFor(() => { expect(own.wire()).toBeNull(); }, WAIT_MS);
    expect(said.filter((line) => line.endsWith('closed — no page is open in it'))).toHaveLength(1);
    // Asked at once, while the last one is still on its way out of the profile the two share.
    const again = await goTo('/a', 'a');
    expect(again).toMatchObject({ ok: true, value: { of: 'navigate' } });
    expect(looked).toHaveBeenCalledTimes(launches + 1);
    // A tab number from the browser before names no tab in this one.
    const old = first.ok && first.value.of === 'navigate' ? first.value.tabId : 0;
    expect(await own.ask({ type: 'get_text', tabId: old })).toMatchObject({ ok: true, value: { of: 'error', code: 'no tab' } });
  }), TEST_MS);

  onHost('keeps a sign-in that lasts for the browser’s life when it closes by itself, and forgets it when it was told to close or was ended hard', () => withOwn(async ({ own, goTo, cookies, said }) => {
    expect((await chromeStarted(() => goTo('/signin'), write)).ok).toBe(true);
    await own.ask({ type: 'close', caller: 'a' });
    await vi.waitFor(() => { expect(own.wire()).toBeNull(); }, WAIT_MS);
    expect((await goTo('/after')).ok).toBe(true);
    expect([cookies.at(-1), said.filter((line) => line.includes('cookies'))]).toEqual(['sid=kept', []]);
    await own.stop();
    expect((await goTo('/told')).ok).toBe(true);
    expect(cookies.at(-1)).toBe('');
    expect((await goTo('/signin')).ok).toBe(true);
    await own.wire()?.call('Browser.crash').catch(() => undefined);
    await vi.waitFor(() => { expect(own.wire()).toBeNull(); }, WAIT_MS);
    expect([(await goTo('/crashed')).ok, cookies.at(-1)]).toEqual([true, '']);
  }), TEST_MS);

  onHost('stays while any page is open, a blank one or one no caller has', () => withOwn(async ({ own, origin, goTo }) => {
    expect((await chromeStarted(() => goTo('/a'), write)).ok).toBe(true);
    const wire = own.wire();
    if (wire === null) throw new Error('the browser is not up');
    /** Whether it is still up after it has answered often enough to have been let go. */
    const stays = async (): Promise<boolean> => { for (let i = 0; i < 20; i += 1) await wire.call('Target.getTargets'); return own.wire() === wire; };
    const others = await Promise.all(['about:blank', `${origin}/popup`].map((url) => wire.call('Target.createTarget', { url })));
    await own.ask({ type: 'close', caller: 'a' });
    expect(await stays()).toBe(true);
    await wire.call('Target.closeTarget', { targetId: others[0]?.['targetId'] });
    expect(await stays()).toBe(true);
    await wire.call('Target.closeTarget', { targetId: others[1]?.['targetId'] });
    await vi.waitFor(() => { expect(own.wire()).toBeNull(); }, WAIT_MS);
  }), TEST_MS);

  onHost('stays while a file is still being saved, and goes once it is', () => withOwn(async ({ own, goTo, said, asked, finishFile }) => {
    expect((await chromeStarted(() => goTo('/a'), write)).ok).toBe(true);
    const wire = own.wire(), states: unknown[] = [], heard: string[] = [];
    if (wire === null) throw new Error('the browser is not up');
    wire.on((method, p) => {
      heard.push([method, p['errorText'], p['state']].filter((w) => typeof w === 'string').join(' '));
      if (method.startsWith('Browser.download')) states.push(p['state'] ?? 'began');
    });
    // Not waited for: a file still being saved may hold the answer. A failed wait shows it beside what the browser did.
    void goTo('/file').then((answer) => heard.push(`answered ${JSON.stringify(answer)}`));
    const sofar = (): string => JSON.stringify({ asked, heard, said, same: own.wire() === wire });
    try {
      await vi.waitFor(() => { expect(states, sofar()).toContain('began'); }, WAIT_MS);
      expect(await own.ask({ type: 'close', caller: 'a' })).toMatchObject({ ok: true, value: { of: 'closed' } });
      for (let i = 0; i < 20; i += 1) await wire.call('Target.getTargets');
      expect(own.wire()).toBe(wire);
    } finally {
      finishFile();
    }
    await vi.waitFor(() => { expect([own.wire(), states.at(-1)], sofar()).toEqual([null, 'completed']); }, WAIT_MS);
  }), TEST_MS);
});
