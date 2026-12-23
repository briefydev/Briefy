// **The browser is the daemon's, outside the jail** (tasks 2026-09-17 row 2, the design's capability table). "Run
// it in the browser" was impossible by construction: `browse` was only a permission profile, no worker had a
// browser, and the jail — `(deny network*)`, LaunchServices refused — stopped every one #77 tried to start:
// sixteen launches, a Swift WKWebView, then jsdom as a fake, on g1, g3, #73 (3.5 M tokens), #74 and #77.
//
// So one headless Chromium runs **here**, started by the daemon, and a worker drives it through a tool
// (`browser-tool.ts`): open, click, type, read the page, screenshot, console, network. The worker never runs a
// browser binary (the jail keeps it from the window server), never holds the owner's cookies — a fresh, ephemeral profile
// per task — and never reaches a host the task was not granted: loopback, the hosts its brief names, the hosts
// a permit of the owner's names (`core/hosts.ts`), and nothing else; every other request is refused at the
// page. Playwright's headless shell, installed once by `briefy setup browser` (~95 MB), is what runs it.
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, ElementHandle, FrameLocator, Locator, Page } from 'playwright-core';
import { BROWSER } from '../core/budgets.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { lookScript } from '../browser/page-scripts.js';
import { NO_PAY, PAYMENT_FIELD } from '../browser/protocol.js';
import { isLoopback } from '../core/hosts.js';
import { pageControls } from './browser-controls.js';
import { browserProxy, type Reach } from './browser-proxy.js';
import { DOORS } from './env.js';

/** What a page did, one line each, newest last: what the worker reads back and the report can quote. */
type Line = { readonly at: number; readonly text: string };

export type BrowserSession = {
  /** Navigate. The host must be granted; a refused host says which rule would permit it. */
  readonly open: (url: string) => Promise<Result<string, string>>;
  readonly click: (selector: string) => Promise<Result<string, string>>;
  readonly type: (selector: string, text: string) => Promise<Result<string, string>>;
  readonly select: (selector: string, label: string) => Promise<Result<string, string>>;
  readonly controls: () => Promise<Result<string, string>>;
  /** Where the page is now: what decides whether a press can change anything beyond this machine. */
  readonly at: () => string;
  /** The control a selector addresses, read before a press and never from the selector. */
  readonly control: (selector: string) => Promise<Result<Control, string | { readonly missing: string }>>;
  /** The page as text: its title, its URL, and the body's inner text, clipped. */
  readonly text: () => Promise<Result<string, string>>;
  /** A PNG written under `shots`, and its path: what a report shows. */
  readonly screenshot: () => Promise<Result<string, string>>;
  readonly console: () => readonly Line[];
  readonly network: () => readonly Line[];
  readonly close: () => Promise<void>;
};

/** A control by its own words — the browser's accessible name (`ariaSnapshot`), else the code name the look script
 *  gives a nameless icon (T6 row 2), else '' — and whether the part of the page its press submits holds a payment field. */
/** `place`: where the element sits in its document, '' where that could not be read: two selectors for one button share it. */
type Control = { readonly line: string; readonly pays: boolean; readonly place: string };

export type SessionOptions = {
  /** Whether a host may be reached from this task's page: loopback, the brief's hosts, the owner's permits. */
  readonly allow: (host: string) => boolean;
  /** What a refused host is told: the rule that would permit it, in the owner's grammar. */
  readonly lift: (host: string) => string;
  /** Where screenshots go: the worker's own facts directory, which its report can name. */
  readonly shots: string;
};

/** The registry Playwright keeps its browsers in, from the path it would run the full build at; the headless shell
 *  lives beside it under the same revision. `PLAYWRIGHT_BROWSERS_PATH` moves both, and `executablePath` reads it.
 *  Playwright is loaded on this first look, never at boot: 35 MB the daemon does not hold until a page is asked for. */
const registryOf = async (): Promise<{ readonly root: string; readonly revision: string } | null> => {
  const { chromium } = await import('playwright-core');
  const full = attempt(() => chromium.executablePath());
  if (!full.ok) return null;
  const build = full.value.split(/[\\/]/u).find((p) => /^chromium-\d+$/u.test(p));
  if (build === undefined) return null;
  const at = full.value.indexOf(build);
  return { root: dirname(full.value.slice(0, at + build.length)), revision: build.slice('chromium-'.length) };
};

/** Playwright's own installer, for the copy installed under `root`. Found beside its `package.json`, which the
 *  package still exports: from 1.63 its exports name no `cli.js`, so asking for that path threw and `briefy setup
 *  browser` said no installer was there — from every checkout (CI, 2026-10-02). */
export const installerOf = (root: string): string =>
  join(dirname(createRequire(join(root, 'package.json')).resolve('playwright-core/package.json')), 'cli.js');

/** The one thing `briefy setup browser` installs, where it is expected — or null, and the reason in words. */
export const browserInstalled = async (): Promise<Result<string, string>> => {
  const registry = await registryOf();
  if (registry === null) return err('playwright-core cannot say where its browsers live');
  const shell = join(registry.root, `chromium_headless_shell-${registry.revision}`);
  const full = join(registry.root, `chromium-${registry.revision}`);
  const found = [shell, full].find((dir) => existsSync(dir) && readdirSync(dir).length > 0);
  return found === undefined ? err(`no headless Chromium at ${shell} — \`briefy setup browser\` installs one`) : ok(found);
};

const WEB: ReadonlySet<string> = new Set(['http:', 'https:', 'ws:', 'wss:']);

/** The host a page may be asked to reach, or why not: no web address, or a port of Briefy's doors the jail closes. */
const hostOf = (url: string): Result<string, string> => {
  const parsed = attempt(() => new URL(url));
  if (!parsed.ok) return err(`not a URL: ${url}`);
  const { protocol, port, hostname } = parsed.value;
  if (!WEB.has(protocol)) return err(`only http, https, ws and wss addresses open, not ${protocol}`);
  const n = Number(port);
  return port !== '' && n >= DOORS.first && n <= DOORS.last ? err(`port ${port} is one of Briefy's own doors`) : ok(hostname);
};

const keep = (lines: Line[], text: string): void => {
  lines.push({ at: Date.now(), text });
  if (lines.length > BROWSER.keptLines) lines.splice(0, lines.length - BROWSER.keptLines);
};

const clip = (text: string): string => (text.length <= BROWSER.textChars ? text : `${text.slice(0, BROWSER.textChars)}\n… (${String(text.length - BROWSER.textChars)} more characters)`);

const said = async (act: () => Promise<string>): Promise<Result<string, string>> => {
  const r = await tryCatch(act);
  return r.ok ? ok(r.value) : err(r.error.message.split('\n')[0] ?? 'failed');
};

/** The page's state after an act, in one line: where it is and what it says. */
const where = async (page: Page): Promise<string> => `${await page.title()} — ${page.url()}`;

const wire = (page: Page, logs: { readonly console: Line[]; readonly network: Line[] }): void => {
  page.on('console', (m) => {
    keep(logs.console, `${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    keep(logs.console, `error: ${e.message}`);
  });
  page.on('response', (r) => {
    keep(logs.network, `${String(r.status())} ${r.request().method()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    keep(logs.network, `failed ${r.method()} ${r.url()} — ${r.failure()?.errorText ?? ''}`);
  });
};

/** Whether this session may reach an address — loopback, a host the task was granted, never a port of Briefy's doors —
 *  and a refusal kept in the network log with the rule that would lift it. The page's routes and the proxy both ask it. */
export const reachOf = (o: Pick<SessionOptions, 'allow' | 'lift'>, network: Line[]): Reach => (what, url) => {
  const host = hostOf(url);
  if (host.ok && (isLoopback(host.value) || o.allow(host.value))) return true;
  keep(network, `refused ${what} ${url} — ${host.ok ? o.lift(host.value) : host.error}`);
  return false;
};

/** Every request the browser makes, not only the ones the worker asked for: a script, a window it opens or a socket that
 *  reaches a host the task was not granted is refused at the page, with the reason. A redirect's next hop is not asked
 *  of a route; the proxy the browser is started behind judges that one, and every other (`browser-proxy.ts`). Service
 *  workers are off, whose own requests no route sees. */
const onlyAllowed = async (context: BrowserContext, open: Reach): Promise<void> => {
  await context.route('**/*', (route) => (open(route.request().method(), route.request().url()) ? route.continue() : route.abort('blockedbyclient')));
  await context.routeWebSocket(/./u, (socket) => { if (open('WS', socket.url())) socket.connectToServer(); else void socket.close(); });
};

/** Whether a frame, or a frame inside it at any depth and of any origin, holds a payment field. */
const holdsPaymentField = async (scope: FrameLocator): Promise<boolean> => {
  if (await scope.locator(PAYMENT_FIELD).count() > 0) return true;
  for (const frame of await scope.locator('iframe, frame').all()) {
    if (await holdsPaymentField(frame.contentFrame())) return true;
  }
  return false;
};

/** An element's place in its document: its index among its parent's elements, and each ancestor's, from the root. Run in
 *  the page, so it reads the DOM through `Reflect`. */
const placeIn = (node: unknown): string => {
  const at: number[] = [];
  for (let n = node, up: unknown = Reflect.get(Object(n), 'parentElement'); typeof up === 'object' && up !== null; n = up, up = Reflect.get(up, 'parentElement')) at.unshift(Array.prototype.indexOf.call(Reflect.get(up, 'children'), n));
  return at.join('.');
};

/** Which of these payment fields or frames a press submits. A press's form is its owner, as the platform names it —
 *  the form its `form=` attribute names, else the form around a form-associated control — and, for a press with no
 *  owner (a `role=button`, a button in a shadow root), the form it stands in, whose submit its script calls. A field or
 *  frame goes with its own form owner where the platform names one; a frame never has one, nor a field in a shadow
 *  root, so either goes with the form it stands in, shadow roots crossed. A press submits what goes with its form;
 *  one that stands in no form, as a `form=` button may, also anything no form owns, which its script collects. A press
 *  with no form at all submits what no form owns and stands in no form: a checkout's script collects it the same way.
 *  A form with no submit control a person can press is sent from outside it, so a press that stands in no form submits
 *  what goes with such a form too; a submit hidden in a form that shows is there for the Enter key alone. The page's
 *  script may also pay from a press outside every form with a card field another form shows, so such a press goes with
 *  every field and frame that shows, unless its element says it opens, moves or fills something (`noPay`), or it is a
 *  link that goes somewhere.
 *  Run in the page, so whole in itself. */
const submittedWith = (nodes: readonly unknown[], { press, noPay }: { readonly press: unknown; readonly noPay: string }): readonly boolean[] => {
  const formType: unknown = Reflect.get(globalThis, 'HTMLFormElement');
  const isForm = (n: unknown): boolean => typeof formType === 'function' && n instanceof formType;
  const standsIn = (node: unknown): unknown => {
    for (let n: unknown = Reflect.get(Object(node), 'parentNode'); typeof n === 'object' && n !== null; n = Reflect.get(n, 'parentNode') ?? Reflect.get(n, 'host')) if (isForm(n)) return n;
    return null;
  };
  const ownerOf = (n: unknown): unknown => { const form: unknown = Reflect.get(Object(n), 'form'); return isForm(form) ? form : null; };
  const call = (on: unknown, key: string, args: readonly unknown[]): unknown => { const fn: unknown = Reflect.get(Object(on), key); return typeof fn === 'function' ? Reflect.apply(fn, on, args) : undefined; };
  const shown = (n: unknown): boolean => call(n, 'checkVisibility', []) === true;
  const sent = (form: unknown): boolean => {
    const controls = call(call(form, 'getRootNode', []), 'querySelectorAll', ['button, input']);
    return typeof controls === 'object' && controls !== null && Array.prototype.some.call(controls, (c: unknown) => ownerOf(c) === form && ['submit', 'image'].includes(String(Reflect.get(Object(c), 'type'))) && (shown(c) || !shown(form)));
  };
  /** A link that leaves this page, or moves to a named place in it: one that does neither is a button to its script. */
  const goesSomewhere = (): boolean => {
    const link = call(press, 'closest', ['a[href]:not([role="button" i])']), read = (key: string): string => String(Reflect.get(Object(link), key));
    if (typeof link !== 'object' || link === null || typeof Reflect.get(link, 'href') !== 'string' || read('protocol') === 'javascript:') return false;
    return read('hash') !== '' || read('href').split('#')[0] !== String(Reflect.get(Object(Reflect.get(link, 'ownerDocument')), 'URL')).split('#')[0];
  };
  const around = standsIn(press), owner = ownerOf(press) ?? around;
  const mayPay = owner === null && call(press, 'matches', [noPay]) !== true && !goesSomewhere();
  return nodes.map((n) => {
    const own = ownerOf(n), form = own ?? standsIn(n);
    if ((around === null && form !== null && !sent(form)) || (mayPay && shown(n))) return true;
    return own !== null ? own === owner : (around === null && owner !== null) || form === owner;
  });
};

/** Whether a press submits a payment field: one in what goes with its form, or in a frame that does. */
const formPays = async (page: Page, press: ElementHandle): Promise<boolean> => {
  if ((await page.locator(PAYMENT_FIELD).evaluateAll(submittedWith, { press, noPay: NO_PAY })).some(Boolean)) return true;
  const frames = page.locator('iframe, frame');
  for (const [i, submitted] of (await frames.evaluateAll(submittedWith, { press, noPay: NO_PAY })).entries()) {
    if (submitted && await holdsPaymentField(frames.nth(i).contentFrame())) return true;
  }
  return false;
};
const submitsPayment = async (control: Locator): Promise<boolean> => {
  const press = await control.elementHandle({ timeout: BROWSER.actMs });
  try {
    return await formPays(control.page(), press);
  } finally {
    await press.dispose();
  }
};

/** One session: one browser, one ephemeral context, one page. Opened on the first act, closed with the task. */
export const openBrowserSession = async (o: SessionOptions): Promise<Result<BrowserSession, string>> => {
  const installed = await browserInstalled();
  if (!installed.ok) return installed;
  const { chromium } = await import('playwright-core');
  const logs: { readonly console: Line[]; readonly network: Line[] } = { console: [], network: [] };
  const open = reachOf(o, logs.network);
  const proxy = await tryCatch(() => browserProxy(open));
  if (!proxy.ok) return err(`the browser did not start: ${proxy.error.message}`);
  const launched = await tryCatch(async (): Promise<{ readonly browser: Browser; readonly context: BrowserContext; readonly page: Page }> => {
    // No bypass is named, so loopback goes through the proxy too.
    const browser = await chromium.launch({ headless: true, proxy: { server: `http://127.0.0.1:${String(proxy.value.port)}` } });
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: BROWSER.width, height: BROWSER.height } });
    return { browser, context, page: await context.newPage() };
  });
  if (!launched.ok) {
    proxy.value.close();
    return err(`the browser did not start: ${launched.error.message.split('\n')[0] ?? ''}`);
  }
  const { browser, context, page } = launched.value;
  wire(page, logs);
  await onlyAllowed(context, open);
  // The look script on every document, so a nameless control can still be named; a build without it names none.
  const look = await lookScript();
  if (look.ok) await page.addInitScript(look.value);
  let shots = 0;
  const controls = () => said(() => pageControls(page));
  return ok({
    open: (url) => {
      const host = hostOf(url);
      if (!host.ok) return Promise.resolve(host);
      if (!isLoopback(host.value) && !o.allow(host.value)) return Promise.resolve(err(`${host.value} is not a host this task may reach — ${o.lift(host.value)}`));
      return said(async () => {
        await page.goto(url, { waitUntil: 'load', timeout: BROWSER.navigateMs });
        return where(page);
      });
    },
    click: (selector) => said(async () => {
      await page.click(selector, { timeout: BROWSER.actMs, strict: selector.startsWith('role=') });
      return where(page);
    }),
    at: () => page.url(),
    control: async (selector) => {
      const el = page.locator(selector).first();
      const named = await said(async () => {
        const aria = (await el.ariaSnapshot({ timeout: BROWSER.actMs })).split('\n')[0] ?? '';
        const own = aria.replace(/^-\s*/u, '').trim();
        if (/"[^"]+"/u.test(own)) return own;
        const code = await el.evaluate((node) => {
          const mark: unknown = Reflect.get(globalThis, '__briefyLook');
          const fn: unknown = typeof mark === 'object' && mark !== null ? Reflect.get(mark, 'codeNameOf') : undefined;
          const name: unknown = typeof fn === 'function' ? Reflect.apply(fn, mark, [node]) : '';
          return typeof name === 'string' ? name : '';
        });
        return code === '' ? own : `${own.replace(/:$/u, '')} "${code}"`;
      });
      // A name that cannot be read still goes through the ordinary permission check.
      // An absent target already had its full wait. A count is an immediate check.
      if (!named.ok && await el.count().catch(() => undefined) === 0) return err({ missing: named.error });
      if (!named.ok) return named;
      // A press whose page cannot be read for payment fields is held as one that pays: nothing shows it does not.
      const pays = await tryCatch(() => submitsPayment(el)), place = await tryCatch(() => el.evaluate(placeIn));
      return ok({ line: named.value, pays: !pays.ok || pays.value, place: place.ok ? place.value : '' });
    },
    type: (selector, text) => said(async () => {
      await page.fill(selector, text, { timeout: BROWSER.actMs, strict: selector.startsWith('role=') });
      return where(page);
    }),
    select: (selector, label) => said(async () => {
      const chosen = await page.selectOption(selector, { label }, { timeout: BROWSER.actMs, strict: true });
      return `${await where(page)}\nSelected ${JSON.stringify(label)} (value ${JSON.stringify(chosen[0])})`;
    }),
    controls,
    text: () => said(async () => {
      const [heading, body, choices] = await Promise.all([where(page), page.innerText('body'), controls()]);
      return [heading, clip(body), choices.ok ? choices.value : ''].filter(Boolean).join('\n');
    }),
    screenshot: () => said(async () => {
      shots += 1;
      const path = join(o.shots, `shot-${String(shots)}.png`);
      await page.screenshot({ path, fullPage: false });
      return path;
    }),
    console: () => logs.console,
    network: () => logs.network,
    close: async () => {
      await tryCatch(() => browser.close());
      proxy.value.close();
    },
  });
};
