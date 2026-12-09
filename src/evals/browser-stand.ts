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
import { goalsOn, type GoalDeps, type Goals } from '../browser/goals.js';
import { startBackends, type Backend } from '../browser/backend.js';
import type { Asked } from '../browser/protocol.js';
import type { LookStore } from '../memory/store-looks.js';
import type { LocalEye } from '../browser/eye.js';
import type { Image } from '../providers/types.js';
import { waitingNow } from '../browser/read.js';
import { browserLink, startBrowserLink, type BrowserDeps, type BrowserLink } from '../clients/browser.js';
import { ok, type Result } from '../core/result.js';
import { createFlows, type Flows } from '../drive/flows.js';
import type { Sites, Workflows } from '../drive/keep.js';
import type { Profile } from '../harness/modes.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { initial, reduce, type Screen } from '../ui/state.js';
import { evaluate, launchChrome, openPage, type Chrome, type Page } from './browser-fixture.js';
import { caseGroup, PASS, write, type Checks } from './kit.js';
import type { Group } from './runner.js';

const SETTLE_MS = 3000;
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
export type StandOptions = Pick<BrowserDeps, 'front'> & { readonly args?: readonly string[] };

/** The extension built, the stand up, and a Chrome up with the extension and the stand's host registered in its
 *  profile — the extension pairs itself from there (T33), and `pairedWithin` says how long it took. */
export const browserUp = async (evalId: string, o: StandOptions = {}): Promise<{ readonly chrome: Chrome; readonly s: Stand }> => {
  execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
  const s = await standUp(evalId, o);
  const chrome = await launchChrome(EXTENSION, write, { isolatedHost: true, prepare: (profile) => s.register(join(profile, HOSTS_DIR)), ...(o.args === undefined ? {} : { args: o.args }) });
  if (!chrome.ok) {
    await s.link().stop();
    await s.close();
    throw new Error(chrome.error);
  }
  write(`  browser: ${chrome.value.binary} · extension ${chrome.value.extensionId}`);
  return { chrome: chrome.value, s };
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

export const standUp = async (evalId: string, o: StandOptions = {}): Promise<Stand> => {
  let cfg = DEFAULT_CONFIG;
  const bus = createBus();
  const seen: Stamped[] = [];
  const logged: string[] = [];
  let screen = initial(evalId);
  bus.subscribe((e) => {
    seen.push(e);
    screen = reduce(screen, e);
  });
  // The stand's home before its link: the link keeps the key file the host script answers from there (T33).
  const home = await mkdtemp(join(tmpdir(), 'briefy-stand-'));
  const deps: BrowserDeps = { config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, bus, log: (l: string) => { logged.push(l); }, waiting: waitingNow, home, ...(o.front === undefined ? {} : { front: o.front }) };
  let link = await startBrowserLink(deps);
  // The process's one picker (T11), as the daemon starts it: the tools reach the link through it. No own
  // Chrome on this stand — the extension is what is gated here.
  startBackends({ extension: browserLink, own: null, door: null, config: deps.config, save: deps.save });
  const door = await keyDoor(home, () => link);
  const id = await extensionId(EXTENSION);
  if (id === null) throw new Error(`no key in ${EXTENSION}/manifest.json`);
  const registered: string[] = [];
  const register = async (dir: string): Promise<void> => {
    const wrote = await registerHost({ home, dirs: [dir], id });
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

const readStatus = async (chrome: Chrome, page: Page): Promise<string> => {
  const v = await evaluate(chrome, page, "document.querySelector('#status').textContent");
  return typeof v === 'string' ? v : '';
};
export const options = async (chrome: Chrome): Promise<Page> => {
  const page = await openPage(chrome, `chrome-extension://${chrome.extensionId}/options.html`);
  // Its script has run once the status says a word.
  const start = Date.now();
  while (Date.now() - start < SETTLE_MS && (await readStatus(chrome, page)) === '') await sleep(POLL_MS);
  return page;
};
/** The page's status once it says what is wanted, or whatever it last said after `SETTLE_MS`. */
export const statusOf = async (chrome: Chrome, page: Page, want: (s: string) => boolean): Promise<string> => {
  let last = '';
  const start = Date.now();
  while (Date.now() - start < SETTLE_MS) {
    last = await readStatus(chrome, page);
    if (want(last)) return last;
    await sleep(POLL_MS);
  }
  return last;
};
/** What the extension itself keeps, read in a page of its own. */
export const kept = async (chrome: Chrome, page: Page, field: string): Promise<unknown> => evaluate(chrome, page, `chrome.storage.local.get(null).then((g) => ${field})`);

/** Paired the way it pairs on a person's machine: nothing done — the extension asked the host and is on the socket
 *  within the wait, or an error saying how far it got. */
export const pairedWithin = async (s: Stand, ms: number = CONNECT_WITHIN_MS): Promise<number> => {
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
/** A frame in a process of its own — a cross-site iframe (T38, E121) — is a target of its own, found by where it is. */
export const attachFrame = (chrome: Chrome, urlPrefix: string): Promise<Page | null> => attachTarget(chrome, 'iframe', urlPrefix);
/** What a fixture page says it did (its `#out`), read off the tab itself — so a check is about what the page
 *  did and not about the press (E107, E114). */
export const outOf = async (chrome: Chrome, f: { readonly origin: string }, path: string): Promise<string> => {
  const page = await attachTab(chrome, `${f.origin}${path}`);
  const got = page === null ? null : await evaluate(chrome, page, 'document.querySelector("#out").textContent');
  return typeof got === 'string' ? got : '';
};
/** The extension's service worker, to ask it what it registered (T10). */
export const attachWorker = (chrome: Chrome): Promise<Page | null> => attachTarget(chrome, 'service_worker', `chrome-extension://${chrome.extensionId}/`);
/** An expression evaluated in the extension's worker (E146, E147): its answer, or null with no worker. */
export const inWorker = async (chrome: Chrome, expression: string): Promise<unknown> => {
  const worker = await attachWorker(chrome);
  return worker === null ? null : evaluate(chrome, worker, expression);
};

/** A planner by script: the prompt in, the plan out — with the refs read off the tree the prompt carries. */
export type Script = (prompt: string) => unknown;
export type Rig = { readonly goals: Goals; readonly calls: Asked[]; readonly planned: string[]; readonly cards: PermissionRequest[]; readonly logged: string[]; /** Every picture the eye put to a model (T6): what a gate counts and measures. */ readonly looked: Image[] };
export type RigOptions = { readonly plan: Script; /** Who the goals are for (T42): a tab and a lane of its own; nameless without. */ readonly caller?: string; /** The planner's `ask` answered by script (T43): the person's words, '' for nobody. */ readonly question?: (what: string) => string; /** The store's logins (T43): what a `secret` step is filled with, and whether the planner is told one is kept. */ readonly secrets?: GoalDeps['secrets']; readonly login?: GoalDeps['login']; readonly verdict?: Result<string, string>; /** The validator by script, off the evidence it is shown; `verdict` is one word for every case. */ readonly judge?: (prompt: string) => Result<string, string>; readonly profile?: Profile; readonly card?: (req: PermissionRequest) => boolean; readonly flows?: Flows; readonly sites?: Sites | null; readonly workflows?: Workflows | null; /** The eye by script (T6): the name it answers for a crop, as slowly as the case wants. No cloud eye at all unless one is given. */ readonly look?: (prompt: string) => string | Promise<string>; /** What the eye already knows, shared between two rigs to gate "once". */ readonly looks?: LookStore | null; /** The local eye (T6 row 5), when the case turned one on. */ readonly local?: LocalEye | null };

/** The goals on the stand's link with a scripted planner and validator (E98, E100, E102; R7): every call, prompt,
 *  card and log line kept. A fresh flow cache unless one is handed in; no site modules and no workflows unless
 *  they are. */
export const goalRig = (s: Eyes, o: RigOptions): Rig => {
  const calls: Asked[] = [];
  const planned: string[] = [];
  const cards: PermissionRequest[] = [];
  const logged: string[] = [];
  const looked: Image[] = [];
  const goals = goalsOn({
    // The backend's word on where it ran travels through (T44): a goal's line on the door says so.
    link: () => ({ ask: (c, opt) => { calls.push(c); return s.link().ask(c, opt); }, onFact: (l) => s.link().onFact(l), where: () => s.link().where?.() ?? '' }),
    flows: o.flows ?? createFlows(),
    sites: o.sites ?? null,
    workflows: o.workflows ?? null,
    once: (prompt) => { planned.push(prompt); return Promise.resolve(ok(JSON.stringify(o.plan(prompt)))); },
    zoom: o.look === undefined ? null : async (prompt, image) => { looked.push(image); return ok(await (o.look?.(prompt) ?? '')); },
    looks: o.looks ?? null,
    local: o.local ?? null,
    cheap: (prompt) => Promise.resolve(o.judge?.(prompt) ?? o.verdict ?? PASS),
    profile: () => o.profile ?? 'full-auto',
    mode: 'browse',
    ...(o.caller === undefined ? {} : { caller: o.caller }),
    memory: () => [],
    card: (req) => { cards.push(req); return Promise.resolve(o.card?.(req) ?? true); },
    question: (what) => Promise.resolve(o.question?.(what) ?? ''),
    ...(o.secrets === undefined ? {} : { secrets: o.secrets }),
    ...(o.login === undefined ? {} : { login: o.login }),
    spent: () => 0,
    log: (l) => { logged.push(l); },
  });
  return { goals, calls, planned, cards, logged, looked };
};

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
/** A tab opened on a page and read once, then the case's own body on it — or the one check that says why no tab
 *  (E121; R7). */
export const withTab = async <C>(s: Eyes, url: string, body: (tab: Driven, lines: string) => Promise<C>, none: (why: string) => C): Promise<C> => {
  const read = await tabRead(s, url);
  return read.ok ? body(read.value.tab, read.value.lines) : none(`no tab on ${url}: ${read.error}`);
};
/** What a rig's calls say of the ladder it climbed (E115, E117; R7): how many programs ran, whether a step was
 *  patched to its words (text match), how many navigates were made (one is the goal's own). */
export const climbed = (r: Rig): { readonly programs: number; readonly byWords: boolean; readonly navigates: number } => {
  const runs = r.calls.filter((c) => c.type === 'run');
  return { programs: runs.length, byWords: runs.flatMap((c) => c.steps).some((x) => 'name' in x && x.name !== undefined), navigates: r.calls.filter((c) => c.type === 'navigate').length };
};

type Case = Checks & { readonly ok: boolean };
/** An eval's cases on a stand: each named, each a check of its own, run in order. */
export type Cases<S, F> = (s: S, chrome: Chrome, f: F) => readonly (readonly [string, () => Promise<Case>])[];

/** An eval on the stand (E97, E98): the extension built and Chrome up, paired by itself, the fixture app served,
 *  the cases run in order, then everything closed. */
export const onStand = async <F extends { readonly close: () => Promise<void> }>(evalId: string, served: () => Promise<F>, cases: Cases<Stand, F>, o: StandOptions = {}): Promise<Group<Checks>[]> => {
  const { chrome, s } = await browserUp(evalId, o);
  write(`  paired: connected ${String(await pairedWithin(s))} ms after Chrome opened`);
  const f = await served();
  const group = await caseGroup(evalId, 'browser', cases(s, chrome, f));
  await s.link().stop();
  await f.close();
  await chrome.close();
  await s.close();
  return [group];
};
