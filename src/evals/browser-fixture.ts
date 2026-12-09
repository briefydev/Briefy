// A throwaway Chrome for the browser evals (T3; tasks 2026-09-17 §2 "Browser lane only"): the extension loaded
// from `extension/dist` into a fresh profile, headless, spoken to over its debugging pipe as the own Chrome is
// (`browser/cdp.ts`), no dependency. The user's Chrome is never touched: since 136 a debugging port on the
// default profile is ignored anyway, and an eval that reached for the owner's tabs would be the wrong eval.
//
// Which binary: a developer's own (`BRIEFY_CHROME`), then the build Playwright keeps — the full one, the one
// `briefy setup browser` does not install, because the headless shell has no extensions — then a Chromium or
// Chrome for Testing or Brave on this machine, and last a branded Chrome, which since 137 ignores
// `--load-extension` and is found out the moment no service worker appears. When none of them runs the extension
// the full build is installed through Playwright's own installer, once, the way `briefy setup browser` installs
// the shell.
import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installerOf } from '../workers/browser.js';
import { extensionId } from '../clients/browser-host.js';
import { promisify } from 'node:util';
import { exited, isRecord, launchCdp, text, type Cdp } from '../browser/cdp.js';
import { ownChrome, playwrightBuilds, systemChromes } from '../browser/chrome-find.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';

const run = promisify(execFile);
const WORKER_WAIT_MS = 15_000;
const POLL_MS = 100;
const INSTALL_LOG_BYTES = 4_000_000;

/** Branded Chrome last: since 137 it ignores `--load-extension`, and only a launch finds out. The installer's
 *  full build first: it is the one known to run an extension. */
const BRANDED = process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];

/** Chromium's DIR_USER_NATIVE_MESSAGING follows DIR_USER_DATA (chrome/common/chrome_paths.cc).
 *  Brave overrides it to the default Chrome folder (brave_main_delegate.cc, v1.96.61), so a fresh profile alone
 *  does not isolate its host. Accept discovered upstream builds, never a brand inferred from a path substring. */
const PROFILE_HOST_BINARIES = new Set(['/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/usr/bin/chromium', '/usr/bin/chromium-browser']);
const canonicalBinary = (binary: string): Promise<string> => realpath(binary).catch(() => binary);

/** Every binary worth trying, in order; the developer's own first. Stands need a host in the fresh profile. */
const candidates = async (o: Pick<LaunchOptions, 'isolatedHost'>): Promise<Result<readonly string[], string>> => {
  const system = systemChromes();
  const own = ownChrome();
  const builds = await playwrightBuilds();
  if (o.isolatedHost !== true) return ok([...own, ...builds, ...system.filter((b) => !BRANDED.includes(b)), ...system.filter((b) => BRANDED.includes(b))]);
  const compatible = [...builds, ...system.filter((b) => PROFILE_HOST_BINARIES.has(b))];
  if (own.length > 0) {
    const known = new Set(await Promise.all(compatible.map(canonicalBinary)));
    for (const binary of own) {
      if (!known.has(await canonicalBinary(binary))) return err(`BRIEFY_CHROME=${binary} is not a discovered Chromium or Chrome for Testing build with isolated native-host registration. Brave reads the user's native-host folder even with --user-data-dir. Choose a discovered Chromium build or unset BRIEFY_CHROME to use the browser installer.`);
    }
  }
  return ok([...own, ...compatible]);
};

/** The full Chromium build through the browser installer — the same door `briefy setup browser` uses for the shell. */
const installBuild = async (say: (line: string) => void): Promise<Result<string, string>> => {
  say('  no suitable browser here runs this extension fixture — installing Chromium through the browser installer (once, ~170 MB)');
  const cli = installerOf(process.cwd());
  const ran = await tryCatch(() => run(process.execPath, [cli, 'install', 'chromium'], { maxBuffer: INSTALL_LOG_BYTES }));
  if (!ran.ok) return err(`the browser installer failed: ${ran.error.message}`);
  const [built] = await playwrightBuilds();
  return built === undefined ? err('the browser installer ran and still no Chromium build is there') : ok(built);
};

export type Chrome = {
  readonly cdp: Cdp;
  readonly binary: string;
  /** The extension's id in this profile: its pages are `chrome-extension://<id>/…`. */
  readonly extensionId: string;
  readonly close: () => Promise<void>;
};

const workerOf = async (cdp: Cdp, extension: string): Promise<string | null> => {
  const end = Date.now() + WORKER_WAIT_MS;
  // Briefy's own worker, by the id its manifest key gives it: a Chromium build carries extensions of its own, and one
  // with a `background.js` of its own was taken for Briefy's — every probe then read a stranger (CI's Chromium 153).
  const id = await extensionId(extension);
  const ours = `chrome-extension://${id ?? ''}/`;
  for (;;) {
    const targets = await cdp.call('Target.getTargets');
    const infos = Array.isArray(targets['targetInfos']) ? targets['targetInfos'].filter(isRecord) : [];
    const worker = infos.find((t) => t['type'] === 'service_worker' && typeof t['url'] === 'string' && t['url'].startsWith(id === null ? 'chrome-extension://' : ours) && t['url'].endsWith('/background.js'));
    if (worker !== undefined && typeof worker['url'] === 'string') return worker['url'].slice('chrome-extension://'.length).split('/')[0] ?? null;
    if (Date.now() > end) return null;
    await sleep(POLL_MS);
    if (!existsSync(extension)) return null;
  }
};

/** What a launch may carry beyond the binary and the build: a hand on the fresh profile before the browser opens
 *  on it (T33 — the stand's native messaging host registered under `<profile>/NativeMessagingHosts`, which is
 *  where a Chrome on `--user-data-dir` looks; so the host it finds is this stand's and never another eval's), and
 *  switches of the eval's own (E116: a resolver rule that puts its fixture on a host of its own). */
export type LaunchOptions = { readonly prepare?: (profile: string) => Promise<void>; readonly args?: readonly string[]; /** Require native-host lookup to follow the throwaway profile. */ readonly isolatedHost?: boolean };

/** Every Chrome this eval launched and has not closed, killed as the process exits whatever ended it: a case that
 *  threw before its `close` left ten of them running for six hours (2026-09-24, e102 … e126). */
const live = new Set<ChildProcess>();
process.once('exit', () => {
  for (const c of live) c.kill('SIGKILL');
});
/** A browser this eval started, killed with the process if nothing closed it first (Firefox's stand too: five of its
 *  headless Firefoxes outlived failed runs and joined the person's daemon, 2026-09-24); `closed` when it was. */
export const killOnExit = (child: ChildProcess): { readonly closed: () => void } => {
  live.add(child);
  return { closed: () => { live.delete(child); } };
};

/** One launch of one binary: the browser up, the DevTools socket on, the extension's worker seen. */
const launchOne = async (binary: string, extension: string, o: LaunchOptions): Promise<Result<Chrome, string>> => {
  const profile = await mkdtemp(join(tmpdir(), 'briefy-chrome-'));
  await o.prepare?.(profile);
  // `BRIEFY_EVAL_HEADED=1`: a Chrome on the screen — headless draws a background tab's frames, so what a hidden tab
  // costs (E147's speed case) is only measured headed.
  // Like Playwright, keep this disposable macOS profile off the system keychain: its prompt can block cookie
  // store startup and every network request, including the extension's authenticated loopback connection.
  const keychain = process.platform === 'darwin' ? ['--use-mock-keychain'] : [];
  const up = await launchCdp(binary, profile, { headless: process.env['BRIEFY_EVAL_HEADED'] !== '1', args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, ...keychain, ...(o.args ?? [])] });
  if (!up.ok) {
    await rm(profile, { recursive: true, force: true });
    return up;
  }
  const { cdp, child } = up.value;
  if (child !== null) live.add(child);
  const stop = async (): Promise<void> => {
    cdp.close();
    child?.kill('SIGTERM');
    if (child !== null) await exited(child);
    if (child !== null) live.delete(child);
    await rm(profile, { recursive: true, force: true });
  };
  const extensionId = await workerOf(cdp, extension);
  if (extensionId === null) {
    await stop();
    return err(`${binary}: the extension's service worker never appeared — a branded Chrome ≥ 137 ignores --load-extension`);
  }
  return ok({ cdp, binary, extensionId, close: stop });
};

/** A Chrome with the extension in it, or why none could be had. Every candidate is tried in order and the
 *  reasons kept; the last resort installs a build that is known to work. */
export const launchChrome = async (extension: string, say: (line: string) => void, o: LaunchOptions = {}): Promise<Result<Chrome, string>> => {
  const failed: string[] = [];
  const found = await candidates(o);
  if (!found.ok) return found;
  for (const binary of found.value) {
    const up = await launchOne(binary, extension, o);
    if (up.ok) return up;
    failed.push(up.error);
  }
  const installed = await installBuild(say);
  if (!installed.ok) return err([...failed, installed.error].join('\n'));
  const up = await launchOne(installed.value, extension, o);
  return up.ok ? up : err([...failed, up.error].join('\n'));
};

/** A page opened in its own tab, attached flat, ready to evaluate in. */
export type Page = { readonly targetId: string; readonly sessionId: string };

export const openPage = async (chrome: Chrome, url: string): Promise<Page> => {
  const created = await chrome.cdp.call('Target.createTarget', { url });
  const targetId = text(created['targetId']);
  const attached = await chrome.cdp.call('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = text(attached['sessionId']);
  await chrome.cdp.call('Runtime.enable', {}, sessionId);
  return { targetId, sessionId };
};

export const closePage = async (chrome: Chrome, page: Page): Promise<void> => {
  await chrome.cdp.call('Target.closeTarget', { targetId: page.targetId });
};

/** An expression's value in the page, awaited when it is a promise. */
export const evaluate = async (chrome: Chrome, page: Page, expression: string): Promise<unknown> => {
  const r = await chrome.cdp.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page.sessionId);
  return isRecord(r['result']) ? r['result']['value'] : undefined;
};

/** How many tabs the browser has, as the browser counts them: every page target. */
export const pageCount = async (chrome: Chrome): Promise<number> => {
  const targets = await chrome.cdp.call('Target.getTargets');
  return Array.isArray(targets['targetInfos']) ? targets['targetInfos'].filter((t) => isRecord(t) && t['type'] === 'page').length : 0;
};

/** Whether the extension's worker is alive right now: the target is there, or it has been idled out. */
export const workerAlive = async (chrome: Chrome): Promise<boolean> => {
  const targets = await chrome.cdp.call('Target.getTargets');
  return Array.isArray(targets['targetInfos']) && targets['targetInfos'].some((t) => isRecord(t) && t['type'] === 'service_worker' && typeof t['url'] === 'string' && t['url'].startsWith(`chrome-extension://${chrome.extensionId}/`));
};
