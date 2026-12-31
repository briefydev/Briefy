// What E104 stands on (T11; R7): the daemon's own Chrome with no extension anywhere — the link started on a
// config nobody paired, so its state is `not paired`; the own Chrome on a profile under the eval's home,
// allowed in the config as `/browser open` allows it; the picker over both, as the daemon starts it — and the
// eyes every E97 and E98 case takes are the picker's, so what those cases gated on the extension they gate
// here on the fallback. The eye on the browser is a second client of the same wire — the own Chrome has no socket
// to open another on (security pass, 2026-09-25) — so a case drives the page as a person would, the way
// `browser-stand.ts` does on the throwaway Chrome.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createOwnChrome, type OwnChrome } from '../browser/backend-chrome.js';
import { startBackends } from '../browser/backend.js';
import { waitingNow } from '../browser/read.js';
import { findChrome } from '../browser/chrome-find.js';
import { browserLink, startBrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { paths } from '../core/paths.js';
import type { Chrome } from './browser-fixture.js';
import { closedAfter, type Cases, type Eyes } from './browser-stand.js';
import { chromeStarted } from './chrome-start.js';
import { caseGroup, write, type Checks } from './kit.js';
import type { Group } from './runner.js';

/** Where the own Chrome keeps its profile here: under the eval's home, as under the daemon's. */
const PROFILE = 'chrome';

/** What every stand on a Chrome over the wire has (E104's own Chrome, E124's door): its profile, an eye on the
 *  browser made again after it was closed and brought up anew, and every line the backend said. */
type WireStand = Eyes & { readonly profile: string; readonly eye: () => Promise<Chrome>; readonly logged: string[] };
type OwnStand = WireStand & { readonly own: OwnChrome };

/** A second client of the backend's wire — the own Chrome's pipe, the door's socket (T44) — the eye a case drives a
 *  page with: its calls and its sessions ride the backend's wire, and its `close` leaves that wire up. */
const eyeOn = (own: OwnChrome, binary: string): Promise<Chrome> => {
  const wire = own.wire();
  if (wire === null) return Promise.reject(new Error('the browser is not up'));
  return Promise.resolve({ cdp: { ...wire, close: () => undefined }, binary, extensionId: '', close: () => Promise.resolve() });
};

/** The stand's log: every line the backend says, kept for the cases that read them. */
const standLog = (): { readonly logged: string[]; readonly log: (l: string) => void } => {
  const logged: string[] = [];
  return { logged, log: (l) => { logged.push(l); } };
};

/** What an eval adds to the own Chrome's launch (E116: a resolver rule, so its fixture answers under a host of its own). */
export type OwnOptions = { readonly args?: readonly string[] };

/** The extension built — its build is where the page's scripts come from — and the own Chrome up, headless,
 *  with the picker over it and a link nobody paired. */
const ownChromeUp = async (o: OwnOptions): Promise<{ readonly chrome: Chrome; readonly s: OwnStand }> => {
  execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
  const binary = await findChrome();
  if (binary === null) throw new Error('no Chrome on this machine for the own backend');
  let cfg: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: 'own' } };
  const save = (patch: Partial<Config>): Promise<void> => {
    cfg = { ...cfg, ...patch };
    return Promise.resolve();
  };
  const { logged, log } = standLog();
  const profile = join(paths.home, PROFILE);
  const own = createOwnChrome({ binary: () => Promise.resolve(binary), profile, log, changed: () => { browserLink()?.refresh(); } });
  await startBrowserLink({ config: () => cfg, save, bus: createBus(), log, register: () => Promise.resolve(ok({ browsers: ['Google Chrome'], opens: true })), own: own.tabs, waiting: waitingNow });
  const backends = startBackends({ extension: browserLink, own, door: null, config: () => cfg, save });
  const eyes = backends.for({ choose: null, profile: () => 'full-auto' });
  const up = await chromeStarted(() => own.up({ headless: true, ...(o.args === undefined ? {} : { args: o.args }) }), write);
  if (!up.ok) throw new Error(up.error);
  write(`  browser: own Chrome · ${binary} · no extension`);
  const chrome = await eyeOn(own, binary);
  return { chrome, s: { link: () => eyes, own, profile, eye: () => eyeOn(own, binary), logged } };
};

/** An eval on the own Chrome (E104): the fixture served, the cases run in order, then everything closed. */
export const onOwnChrome = async <F extends { readonly close: () => Promise<void> }>(evalId: string, serve: () => Promise<F>, cases: Cases<OwnStand, F>, o: OwnOptions = {}): Promise<Group<Checks>[]> => {
  const { chrome, s } = await ownChromeUp(o);
  let f: F | undefined;
  return closedAfter(async () => {
    const app = await serve();
    f = app;
    return [await caseGroup(evalId, 'own-chrome', cases(s, chrome, app))];
  }, [() => chrome.close(), () => s.own.stop(), () => browserLink()?.stop(), () => f?.close()]);
};
