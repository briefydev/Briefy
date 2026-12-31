// What every browser eval stands on (E96, E97; R7): the daemon's link — the process's one, as `browserLink()`
// hands it to the tools — on a config of its own with its bus and its log kept, the client's screen reduced off
// the same bus so the row an eval reads is the row a cockpit would draw, and the extension paired the way it
// pairs on a person's machine (T33): the stand has a home of its own with a socket answering `browser.key`, and
// the native messaging host is registered in the throwaway Chromium's own profile. Only builds whose host
// lookup follows `--user-data-dir` are used, so the host it finds is this stand's, and four evals at once never
// share one (T31). Brave's host lookup uses the person's Chrome folder instead and cannot serve this stand.
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve, type Route } from '../harness/serve.js';
import { extensionId, registerHost } from '../clients/browser-host.js';
import { openTab, type Driven } from '../browser/execute.js';
import { startBackends, type Backend } from '../browser/backend.js';
import { waitingNow } from '../browser/read.js';
import { browserLink, startBrowserLink, type BrowserDeps, type BrowserLink } from '../clients/browser.js';
import { ok, type Result } from '../core/result.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { doorsMap } from '../providers/openai-fixture.js';
import { sleep } from '../core/time.js';
import { initial, reduce, type Screen } from '../ui/state.js';
import { evaluate, launchChrome, type Chrome, type Page } from './browser-fixture.js';
import { caseGroup, write, type Checks } from './kit.js';
import { serveApp, type AppFixture } from './app-fixture.js';
import type { Group } from './runner.js';
const POLL_MS = 50;
/** How long the stand waits for the extension to pair itself before an eval's cases run: scaffolding, not the
 *  gate — E96 measures the five seconds itself. The host is this program on bun here, 1.7 s cold on a
 *  quiet machine and more under a run of evals; the worker retries on its backoff (T33). */
const CONNECT_WITHIN_MS = 20_000;
const EXTENSION = resolve('extension/dist');
/** Where a Chrome on `--user-data-dir` reads its hosts: under that directory. */
const HOSTS_DIR = 'NativeMessagingHosts';

/** What an eval may put on the link beyond the stand's own: a front door for the side panel (T10, E103) — and
 *  on the Chrome's launch (E116: a resolver rule, so a fixture on loopback answers under a host of its own). */
export type StandOptions = Pick<BrowserDeps, 'front'> & { readonly args?: readonly string[]; /** A build of the extension other than this checkout's. */ readonly extension?: string };

const launchedOn = (s: Pick<Stand, 'register'>, o: StandOptions): ReturnType<typeof launchChrome> =>
  launchChrome(o.extension ?? EXTENSION, write, { isolatedHost: true, prepare: (profile) => s.register(join(profile, HOSTS_DIR)), ...(o.args === undefined ? {} : { args: o.args }) });
/** One more browser with the extension in it, agreed to, that pairs with the same stand. */
export const anotherBrowser = async (s: Pick<Stand, 'register'>, o: StandOptions = {}): Promise<Chrome> => {
  const up = await launchedOn(s, o);
  if (!up.ok) throw new Error(up.error);
  await firstRun(up.value);
  return up.value;
};

/** The extension built, the stand up, and a Chrome up with the extension and the stand's host registered in its
 *  profile — the extension pairs itself from there (T33), and `pairedWithin` says how long it took. */
const browserUp = async (evalId: string, o: StandOptions = {}): Promise<{ readonly chrome: Chrome; readonly s: Stand & { readonly first: First } }> => {
  execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
  const s = await standUp(evalId, o);
  const chrome = await launchedOn(s, o);
  if (!chrome.ok) {
    await s.link().stop();
    await s.close();
    throw new Error(chrome.error);
  }
  write(`  browser: ${chrome.value.binary} · extension ${chrome.value.extensionId}`);
  return { chrome: chrome.value, s: { ...s, first: await firstRun(chrome.value) } };
};

/** What a new install did before the user agreed: what it kept, and what its page showed. */
type First = { readonly kept: unknown; readonly shown: unknown };
/** The page an install opens by itself, read, agreed to by its own button, and closed. */
export const firstRun = async (chrome: Chrome): Promise<First> => {
  const at = `chrome-extension://${chrome.extensionId}/options.html`;
  if ((await untilMs(async () => (await attachTab(chrome, at)) !== null, CONNECT_WITHIN_MS)) === null) throw new Error('the install opened no page to agree on');
  const page = await attachTab(chrome, at);
  if (page === null) throw new Error('the page an install opened is gone');
  const read = (expression: string): Promise<unknown> => evaluate(chrome, page, expression);
  if ((await untilMs(async () => (await read(`document.querySelector('#agree')?.checkVisibility()`)) === true, CONNECT_WITHIN_MS)) === null) throw new Error('the first page asks for no agreement');
  const first = { kept: await read('chrome.storage.local.get(null).then(Object.keys)'), shown: await read(`[document.querySelector('h1').textContent, document.querySelector('#link').checkVisibility()]`) };
  await read(`document.querySelector('#agree').click()`);
  if ((await untilMs(async () => (await read(`document.querySelector('#link').checkVisibility()`)) === true, CONNECT_WITHIN_MS)) === null) throw new Error('the first page did not take the agreement');
  await chrome.cdp.call('Target.closeTarget', { targetId: page.targetId });
  return first;
};

/** What a case's calls go out on: the link to the extension, or the daemon's own Chrome (E104) — a `Backend`
 *  either way, which is the point of T11. */
export type Eyes = { readonly link: () => Backend };
export type Stand = { readonly link: () => BrowserLink; readonly restart: () => Promise<void>; readonly cfg: () => Config; readonly seen: Stamped[]; readonly screen: () => Screen; readonly logged: string[]; readonly bus: EventBus; /** The stand's home: its socket and its host script. */ readonly home: string; /** The host registered in a folder — the throwaway profile's, before its Chrome opens; and again where a case removed it. */ readonly register: (dir: string) => Promise<void>; /** The folders the host was registered in, for a case that takes it away. */ readonly registered: string[]; /** The stand down: the socket closed, the home gone. After the link and the Chrome. */ readonly close: () => Promise<void> };

/** The stand's socket: the daemon's own wire (`harness/serve.ts`) answering the one call the host makes. */
const keyDoor = (home: string, link: () => BrowserLink): Promise<Server> =>
  new Promise((resolve, reject) => {
    const route: Route = (method) => (method === 'browser.key' ? () => link().key() : null);
    const server = createServer((socket) => { serve(socket, route, { repo: '' }); });
    server.once('error', reject);
    server.listen(join(home, 'briefy.sock'), () => { resolve(server); });
  });

const standUp = async (evalId: string, o: StandOptions = {}): Promise<Stand> => {
  let cfg = DEFAULT_CONFIG;
  const bus = createBus();
  const seen: Stamped[] = [];
  const logged: string[] = [];
  let screen = initial(evalId);
  bus.subscribe((e) => {
    seen.push(e);
    screen = reduce(screen, e);
  });
  // The stand's home before its link: the host script there asks the stand's socket for the key (T33). Its token is
  // sealed in a store of the stand's own, so a restart gets the same one back.
  const home = await mkdtemp(join(tmpdir(), 'briefy-stand-'));
  const deps: BrowserDeps = { config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, bus, log: (l: string) => { logged.push(l); }, register: () => Promise.resolve(ok({ browsers: ['Google Chrome'], opens: true })), waiting: waitingNow, home, doors: doorsMap(), ...(o.front === undefined ? {} : { front: o.front }) };
  let link = await startBrowserLink(deps);
  // The process's one picker (T11), as the daemon starts it: the tools reach the link through it. No own
  // Chrome on this stand — the extension is what is gated here.
  startBackends({ extension: browserLink, own: null, door: null, config: deps.config, save: deps.save });
  const door = await keyDoor(home, () => link);
  const id = await extensionId(EXTENSION);
  if (id === null) throw new Error(`no key in ${EXTENSION}/manifest.json`);
  const registered: string[] = [];
  const register = async (dir: string): Promise<void> => {
    const wrote = await registerHost({ home, dirs: [dir], ids: [id] });
    if (!wrote.ok) throw new Error(wrote.error);
    registered.push(dir);
  };
  return { link: () => link, restart: async () => { await link.stop(); link = await startBrowserLink(deps); }, cfg: () => cfg, seen, screen: () => screen, logged, bus, home, register, registered, close: async () => { await new Promise<void>((resolve) => { door.close(() => { resolve(); }); }); await rm(home, { recursive: true, force: true }); } };
};

/** How long until `read` holds, in ms, or null when it never did within `ms` — a read of the process, or one of
 *  a page over the wire (E103). */
export const untilMs = async (read: () => boolean | Promise<boolean>, ms: number): Promise<number | null> => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await read()) return Date.now() - start;
    await sleep(POLL_MS);
  }
  return null;
};

/** Paired the way it pairs on a person's machine: nothing done — the extension asked the host and is on the socket
 *  within the wait, or an error saying how far it got. */
const pairedWithin = async (s: Stand, ms: number = CONNECT_WITHIN_MS): Promise<number> => {
  const took = await untilMs(() => s.link().status().state === 'connected', ms);
  if (took === null) throw new Error(`not connected within ${String(ms)} ms: the link says "${s.link().status().state}"; the stand logged: ${s.logged.join(' | ') || 'nothing'}`);
  return took;
};

/** A target of the browser's — a page by its URL's start, or the extension's own worker (T10) — attached to,
 *  so an eval can evaluate in it the way a person would click in it. */
const attachTarget = async (chrome: Chrome, type: 'page' | 'service_worker' | 'iframe', urlPrefix: string): Promise<Page | null> => {
  const targets = await chrome.cdp.call('Target.getTargets');
  const infos = Array.isArray(targets['targetInfos']) ? targets['targetInfos'] : [];
  const found: unknown = infos.find((t: unknown) => typeof t === 'object' && t !== null && 'type' in t && t.type === type && 'url' in t && typeof t.url === 'string' && t.url.startsWith(urlPrefix));
  if (typeof found !== 'object' || found === null || !('targetId' in found) || typeof found.targetId !== 'string') return null;
  const attached = await chrome.cdp.call('Target.attachToTarget', { targetId: found.targetId, flatten: true });
  const sessionId = attached['sessionId'];
  if (typeof sessionId !== 'string') return null;
  await chrome.cdp.call('Runtime.enable', {}, sessionId);
  return { targetId: found.targetId, sessionId };
};
/** The tab the extension itself opened — the reader tab (T4) — found by where it is. */
export const attachTab = (chrome: Chrome, urlPrefix: string): Promise<Page | null> => attachTarget(chrome, 'page', urlPrefix);

/** The extension's own worker. */
export const attachWorker = (chrome: Chrome): Promise<Page | null> => attachTarget(chrome, 'service_worker', `chrome-extension://${chrome.extensionId}/`);

/** A tab opened on a page and read once — the tab and its tree's lines: what a runner case starts from (E115,
 *  E117; R7). */
export const tabRead = async (s: Eyes, url: string): Promise<Result<{ readonly tab: Driven; readonly lines: string }, string>> => {
  const tab = await openTab(s.link(), url);
  if (!tab.ok) return tab;
  const look = await tab.value.look();
  return ok({ tab: tab.value, lines: look.ok ? look.value.kept.lines.join('\n') : '' });
};
/** A program's failure in words — the runner's, or the wire's — or '' for one that ran (E117, E121; R7). */
export const ranError = (ran: Result<{ readonly error: string }, string>): string => (ran.ok ? ran.value.error : ran.error);

type Case = Checks & { readonly ok: boolean };
/** An eval's cases on a stand: each named, each a check of its own, run in order. */
export type Cases<S, F> = (s: S, chrome: Chrome, f: F) => readonly (readonly [string, () => Promise<Case>])[];

/** A stand's teardown, each step in order and tried though one before it failed: a Chrome left up holds its profile
 *  against the next stand. What a case threw stays what is reported, a teardown that failed after it written out. */
export const closedAfter = async <T>(run: () => Promise<T>, steps: readonly (() => unknown)[]): Promise<T> => {
  const ran = await run().then((value) => ({ ok: true as const, value }), (cause: unknown) => ({ ok: false as const, cause }));
  const failed: unknown[] = [];
  for (const step of steps) await Promise.resolve().then(step).catch((cause: unknown) => { failed.push(cause); });
  if (ran.ok && failed.length === 0) return ran.value;
  if (ran.ok) throw failed[0];
  for (const cause of failed) write(`  teardown failed after the case: ${String(cause)}`);
  throw ran.cause;
};

/** An eval on the stand (E97, E98): the extension built and Chrome up, paired by itself, the fixture app served,
 *  the cases run in order, then everything closed. */
export const onStand = async <F extends { readonly close: () => Promise<void> }>(evalId: string, served: () => Promise<F>, cases: Cases<Stand & { readonly first: First }, F>, o: StandOptions = {}): Promise<Group<Checks>[]> => {
  const { chrome, s } = await browserUp(evalId, o);
  let f: F | undefined;
  return closedAfter(async () => {
    write(`  paired: connected ${String(await pairedWithin(s))} ms after Chrome opened`);
    const app = await served();
    f = app;
    return [await caseGroup(evalId, 'browser', cases(s, chrome, app))];
  }, [() => s.link().stop(), () => f?.close(), () => chrome.close(), () => s.close()]);
};

type Look = Extract<Awaited<ReturnType<Driven['look']>>, { readonly ok: true }>['value'];
/** One case on a served app's top page: read in a tab of Briefy's, attached once it is there, looked at once, and the
 *  tab closed after. Whether each sample held. */
export const onAppPage = async (evalId: string, app: AppFixture, label: string, run: (o: { readonly tab: Driven; readonly look: Look; readonly chrome: Chrome; readonly page: Page }) => Promise<Case>): Promise<readonly boolean[]> =>
  (await onStand(evalId, () => serveApp(app), (s, chrome, f) => [[label, async () => {
    const read = await tabRead(s, `${f.origin}/`);
    if (!read.ok) throw new Error(read.error);
    const { tab } = read.value;
    await untilMs(async () => (await attachTab(chrome, `${f.origin}/`)) !== null, CONNECT_WITHIN_MS);
    const page = await attachTab(chrome, `${f.origin}/`);
    if (page === null) throw new Error('the page was not found');
    try {
      const look = await tab.look();
      if (!look.ok) throw new Error(look.error);
      return await run({ tab, look: look.value, chrome, page });
    } finally { tab.close(); }
  }] as const])).flatMap((g) => g.samples.map(({ ok }) => ok));
