// Firefox on the stand (2026-09-24, the owner: "the extension should be connected to any of them and then work
// smoothly"): a throwaway Firefox, headless, on a profile of its own, driven over WebDriver BiDi — the add-on
// installed as a temporary one (what about:debugging does for a person), and the key the host would hand over put
// straight into its storage, so no registration of the person's own is touched (the host folder is one per
// machine for Firefox, not one per profile). Then the same stand, link and cases as the Chrome family's.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { exited } from '../browser/cdp.js';
import { killOnExit } from './browser-fixture.js';
import { caseGroup, write, type Checks } from './kit.js';
import type { Group } from './runner.js';
import { pairedWithin, standUp, type Stand } from './browser-stand.js';
import { FIREFOX_ADDON } from '../clients/browser-host.js';

/** The stand's add-on id: not the person's. Firefox reads one host folder for every profile on the machine, so an
 *  add-on under Briefy's own id in a throwaway Firefox asked the person's host for the key and joined the person's
 *  daemon (2026-09-24, twice) — under this id no host of theirs answers it, and it takes the key the stand put in
 *  its storage. The origin its pages are served from is pinned by the profile's prefs. */
const ADDON_ID = `eval-${FIREFOX_ADDON}`;
const ADDON_UUID = 'b71efe00-0000-4000-8000-00000000b71e';
const FIREFOX_BUILD = join(process.cwd(), 'extension', 'dist-firefox');

/** Firefox's build copied under the stand's add-on id: the manifest's gecko id the one thing changed. */
const standBuild = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'briefy-firefox-addon-'));
  await cp(FIREFOX_BUILD, dir, { recursive: true });
  const manifest: unknown = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  const gecko = { id: ADDON_ID, strict_min_version: '128.0' };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...(typeof manifest === 'object' && manifest !== null ? manifest : {}), browser_specific_settings: { gecko } }));
  return dir;
};
const BIDI_WAIT_MS = 30_000;
const CALL_MS = 20_000;
/** A Firefox that did not say where its BiDi socket is within this long is not up. */
const LISTENING = /WebDriver BiDi listening on (ws:\/\/[^\s]+)/u;
/** How much of Firefox's own log a failure to start quotes. */
const LOG_TAIL = 400;

const FIREFOXES = ['/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox'];
export const firefoxBinary = (): string | null => FIREFOXES.find((f) => existsSync(f)) ?? null;

/** The profile's prefs: the add-on's pages at a known origin, and nothing asked of a person at start-up. */
const USER_JS = [
  `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [ADDON_ID]: ADDON_UUID }))});`,
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
  'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
  'user_pref("browser.aboutwelcome.enabled", false);',
  'user_pref("extensions.autoDisableScopes", 0);',
].join('\n');

/** A BiDi session: one command at a time, each answered by its id. */
type Bidi = { readonly send: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>; readonly close: () => void };

const bidiOn = (url: string): Promise<Bidi> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url}/session`);
    let next = 0;
    const waiting = new Map<number, (m: Record<string, unknown>) => void>();
    ws.addEventListener('message', (e) => {
      const m: unknown = JSON.parse(String(e.data));
      if (typeof m !== 'object' || m === null) return;
      const id: unknown = Reflect.get(m, 'id');
      if (typeof id === 'number') waiting.get(id)?.(Object.fromEntries(Object.entries(m)));
    });
    ws.addEventListener('error', () => { reject(new Error(`no BiDi socket at ${url}`)); });
    ws.addEventListener('open', () => {
      resolve({
        send: (method, params) =>
          new Promise((done, fail) => {
            next += 1;
            const id = next;
            const timer = setTimeout(() => { fail(new Error(`${method}: no answer in ${String(CALL_MS)} ms`)); }, CALL_MS);
            waiting.set(id, (m) => {
              clearTimeout(timer);
              waiting.delete(id);
              if (m['type'] === 'error') fail(new Error(`${method}: ${String(m['error'])} — ${String(m['message'])}`));
              else done(typeof m['result'] === 'object' && m['result'] !== null ? Object.fromEntries(Object.entries(m['result'])) : {});
            });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        close: () => { ws.close(); },
      });
    });
  });

/** The Firefox up: its BiDi socket's address off its log, or why not. */
const listening = (child: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    let said = '';
    const timer = setTimeout(() => { reject(new Error(`Firefox said no BiDi address in ${String(BIDI_WAIT_MS)} ms: ${said.slice(-LOG_TAIL)}`)); }, BIDI_WAIT_MS);
    const hear = (b: Buffer): void => {
      said += b.toString();
      const hit = LISTENING.exec(said);
      if (hit?.[1] === undefined) return;
      clearTimeout(timer);
      resolve(hit[1]);
    };
    child.stderr?.on('data', hear);
    child.stdout?.on('data', hear);
  });

type Firefox = { readonly bidi: Bidi; readonly close: () => Promise<void> };

/** A throwaway Firefox with Briefy's add-on in it, handed the stand's key. */
const launchFirefox = async (key: { readonly port: number; readonly token: string }): Promise<Firefox> => {
  const binary = firefoxBinary();
  if (binary === null) throw new Error('no Firefox on this machine');
  const profile = await mkdtemp(join(tmpdir(), 'briefy-firefox-'));
  const addon = await standBuild();
  await writeFile(join(profile, 'user.js'), `${USER_JS}\n`);
  // System access lets BiDi open the add-on's own page, where its storage is (refused otherwise, Firefox 156).
  const child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0', '--remote-allow-system-access'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const held = killOnExit(child);
  const close = async (): Promise<void> => {
    child.kill('SIGTERM');
    await exited(child);
    held.closed();
    await rm(profile, { recursive: true, force: true });
    await rm(addon, { recursive: true, force: true });
  };
  try {
    const bidi = await bidiOn(await listening(child));
    await bidi.send('session.new', { capabilities: {} });
    await bidi.send('webExtension.install', { extensionData: { type: 'path', path: addon } });
    // The key, as the host would hand it: into the add-on's storage from its own options page.
    const tree = await bidi.send('browsingContext.getTree', {});
    const contexts: unknown = tree['contexts'];
    const first: unknown = Array.isArray(contexts) ? contexts[0] : null;
    const context: unknown = typeof first === 'object' && first !== null ? Reflect.get(first, 'context') : null;
    if (typeof context !== 'string') throw new Error('no browsing context');
    await bidi.send('browsingContext.navigate', { context, url: `moz-extension://${ADDON_UUID}/options.html`, wait: 'complete' });
    await bidi.send('script.evaluate', { expression: `browser.storage.local.set(${JSON.stringify(key)})`, target: { context }, awaitPromise: true });
    return { bidi, close: async () => { bidi.close(); await close(); } };
  } catch (e: unknown) {
    await close();
    throw e;
  }
};

export type FirefoxCases<F> = (s: Stand, ff: Firefox, f: F) => readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }>])[];

/** An eval on Firefox: the extension built, the stand up with its key, Firefox up and paired, the cases run. */
export const onFirefox = async <F extends { readonly close: () => Promise<void> }>(evalId: string, served: () => Promise<F>, cases: FirefoxCases<F>): Promise<Group<Checks>[]> => {
  execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
  const s = await standUp(evalId);
  const key = await s.link().key();
  if (!key.ok) throw new Error(key.error);
  const ff = await launchFirefox({ port: key.value.port, token: key.value.token });
  // Closed whatever the cases do: a run that threw had left its Firefox running.
  try {
    write(`  firefox: ${firefoxBinary() ?? ''} · add-on ${ADDON_ID}`);
    write(`  paired: connected ${String(await pairedWithin(s))} ms after the key was set`);
    const f = await served();
    const group = await caseGroup(evalId, 'firefox', cases(s, ff, f)).finally(() => f.close());
    return [group];
  } finally {
    await s.link().stop();
    await ff.close();
    await s.close();
  }
};
