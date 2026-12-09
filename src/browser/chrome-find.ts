// Where a Chrome is on this machine (T11): the binary the daemon launches when no extension is paired. A
// developer's own first (`BRIEFY_CHROME`), then what the platform installs where it installs it — Chrome,
// Chromium, Edge, Brave under `/Applications` on macOS, under `/usr/bin` and the snap on Linux, and on WSL2 the
// Linux ones the same way — and last the full Chromium build the browser installer keeps for the evals
// (`playwright-core`, the one `briefy setup browser` does not install). Nothing is installed from here: a machine
// with none says so and the card says pair the extension (D18: never an install without a word). And where the
// person's own browser keeps its live profile (T44): beside each binary, the folder the browser writes `Local
// State` and — with "Allow remote debugging for this browser instance" ticked at `chrome://inspect` — its port
// file into; the door Briefy adopts, signed in as the person.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { attempt, tryCatch } from '../core/result.js';
import { browserInstalled } from '../workers/browser.js';

const MAC_APPS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome for Testing'];
const LINUX_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
const SNAP = '/snap/bin/chromium';
/** Each browser's live profile folder, under `~/Library/Application Support` on macOS and `~/.config` on Linux —
 *  the user data dir the browser runs on with no `--user-data-dir`, where the debug toggle's file lands. */
const MAC_PROFILES: Readonly<Record<string, string>> = { 'Google Chrome': 'Google/Chrome', Chromium: 'Chromium', 'Microsoft Edge': 'Microsoft Edge', 'Brave Browser': 'BraveSoftware/Brave-Browser' };
const LINUX_PROFILES: Readonly<Record<string, string>> = { 'google-chrome': 'google-chrome', 'google-chrome-stable': 'google-chrome', chromium: 'chromium', 'chromium-browser': 'chromium', 'microsoft-edge': 'microsoft-edge', 'brave-browser': 'BraveSoftware/Brave-Browser' };

/** The binaries a platform installs, in the order a person would name them. */
export const systemChromes = (): readonly string[] => {
  const own = process.platform === 'darwin' ? MAC_APPS.map((app) => `/Applications/${app}.app/Contents/MacOS/${app}`) : [...LINUX_NAMES.map((n) => `/usr/bin/${n}`), SNAP];
  return own.filter((b) => existsSync(b));
};

/** The rest of the Chrome family a person may use (2026-09-24, "whichever browser he is using"): Briefy's extension
 *  loads in each, and each is where its host is registered — never a Chrome Briefy opens as its own. By the app on
 *  macOS (in /Applications or ~/Applications), spelled as its binary would be so the brand reads off the path. */
const MORE_MAC = ['Arc', 'Vivaldi', 'Opera', 'Opera GX', 'Comet', 'Dia', 'Google Chrome Beta', 'Google Chrome Dev', 'Google Chrome Canary', 'Microsoft Edge Beta', 'Microsoft Edge Dev', 'Microsoft Edge Canary'];
const MORE_LINUX = ['vivaldi', 'vivaldi-stable', 'opera', 'google-chrome-beta', 'google-chrome-unstable', 'microsoft-edge-beta', 'microsoft-edge-dev'];
export const personChromes = (): readonly string[] => {
  const more = process.platform === 'darwin'
    ? MORE_MAC.flatMap((app) => ['/Applications', join(homedir(), 'Applications')].filter((dir) => existsSync(join(dir, `${app}.app`))).map((dir) => join(dir, `${app}.app`, 'Contents', 'MacOS', app)))
    : MORE_LINUX.map((n) => `/usr/bin/${n}`).filter((b) => existsSync(b));
  return [...systemChromes(), ...more];
};

/** Where the browser installer keeps its browsers, from where it would run the full build. Playwright is loaded
 *  here, on the first look, never at boot: held from boot it was 35 of the idle daemon's 121 MB (2026-09-26). */
const registry = async (): Promise<{ readonly root: string; readonly wanted: string } | null> => {
  const { chromium } = await import('playwright-core');
  const wanted = attempt(() => chromium.executablePath());
  if (!wanted.ok) return null;
  const build = wanted.value.split(/[\\/]/u).find((p) => /^chromium-\d+$/u.test(p));
  if (build === undefined) return null;
  return { root: dirname(wanted.value.slice(0, wanted.value.indexOf(build) + build.length)), wanted: wanted.value };
};

const BINARY_NAMES = ['Google Chrome for Testing', 'Chromium', 'chrome'];

/** The binary inside one of the installer's `chromium-<rev>` directories, whichever revision it is. */
const insideBuild = (dir: string): string | null => {
  if (!existsSync(dir)) return null;
  for (const platform of readdirSync(dir).filter((d) => d.startsWith('chrome-'))) {
    const apps = readdirSync(join(dir, platform)).filter((f) => f.endsWith('.app'));
    const candidates = [...apps.map((app) => join(dir, platform, app, 'Contents', 'MacOS', app.replace(/\.app$/u, ''))), ...BINARY_NAMES.map((n) => join(dir, platform, n))];
    const found = candidates.find((c) => existsSync(c));
    if (found !== undefined) return found;
  }
  return null;
};

/** Every full Chromium build the installer keeps, newest first. */
export const playwrightBuilds = async (): Promise<readonly string[]> => {
  const r = await registry();
  if (r === null) return [];
  const dirs = existsSync(r.root) ? readdirSync(r.root).filter((d) => /^chromium-\d+$/u.test(d)).sort().reverse() : [];
  return [...(existsSync(r.wanted) ? [r.wanted] : []), ...dirs.map((d) => insideBuild(join(r.root, d))).filter((b): b is string => b !== null)];
};

/** The developer's own binary, when one is named. */
export const ownChrome = (): readonly string[] => {
  const own = process.env['BRIEFY_CHROME'];
  return own === undefined || own === '' ? [] : [own];
};

/** The Chrome the daemon opens as its own (T11), or null on a machine with none. */
export const findChrome = async (): Promise<string | null> => [...ownChrome(), ...systemChromes()][0] ?? (await playwrightBuilds())[0] ?? null;

/** A browser of the person's own on this machine: its name and its live profile folder (T44). */
export type LiveProfile = { readonly browser: string; readonly profile: string };

/** The live profile of every browser installed here, in the order `systemChromes` names them; `BRIEFY_PROFILE`
 *  first when a developer names one — a browser on `--user-data-dir`, a stand's throwaway. */
export const liveProfiles = (): readonly LiveProfile[] => {
  const named = process.env['BRIEFY_PROFILE'];
  const own = named === undefined || named === '' ? [] : [{ browser: 'your browser', profile: named }];
  const home = homedir();
  const known = process.platform === 'darwin' ? Object.entries(MAC_PROFILES).map(([app, dir]) => ({ browser: app, profile: join(home, 'Library', 'Application Support', dir) })) : Object.entries(LINUX_PROFILES).map(([name, dir]) => ({ browser: name, profile: join(home, '.config', dir) }));
  const installed = new Set(systemChromes().map((b) => b.split('/').at(-1) ?? ''));
  return [...own, ...known.filter((p) => installed.has(p.browser) && existsSync(p.profile))];
};

/** Whether "Allow remote debugging for this browser instance" is ticked in the profile: the browser keeps it in
 *  `Local State` as `devtools.remote_debugging.user-enabled` (measured on Brave 1.95 / Chromium 153). */
const localState = z.object({ devtools: z.object({ remote_debugging: z.object({ 'user-enabled': z.boolean() }) }) });
export const toggleOn = (profile: string): boolean => {
  const state = attempt((): unknown => JSON.parse(readFileSync(join(profile, 'Local State'), 'utf8')));
  const read = state.ok ? localState.safeParse(state.value) : null;
  return read?.success === true && read.data.devtools.remote_debugging['user-enabled'];
};

/** Where Briefy's extension is loaded in a browser of the person's — the one hand step already done: the browser,
 *  the folder it was loaded from, and whether it is switched off. Chromium keeps an unpacked extension's folder in
 *  each profile's `Secure Preferences` (or `Preferences`) under `extensions.settings.<id>`, and a `disable_reasons`
 *  only while it is off (measured on Brave 1.95). The card had said "not in Brave yet" of an extension the owner
 *  had loaded — it was loaded; it could not reach Briefy (2026-09-23). */
export type Installed = { readonly browser: string; readonly path: string; readonly off: boolean };

const extensionEntries = z.object({ extensions: z.object({ settings: z.record(z.string(), z.object({ path: z.string().optional(), disable_reasons: z.unknown().optional() }).loose()) }) });
const PREFERENCE_FILES = ['Secure Preferences', 'Preferences'];

/** A profile's own folders: `Default`, then `Profile <n>` by number. In that order, not the directory's: Linux lists a
 *  folder unsorted, and the profile named first was another one than on macOS (CI, ubuntu). */
const profileDirs = (root: string): readonly string[] => {
  const all = attempt(() => readdirSync(root));
  const rank = (d: string): number => (d === 'Default' ? -1 : Number(d.slice('Profile '.length)));
  return all.ok ? all.value.filter((d) => d === 'Default' || /^Profile \d+$/u.test(d)).sort((a, b) => rank(a) - rank(b)) : [];
};

/** A disable reason that says something: a non-empty list, or a non-zero bitmask. */
const saysOff = (reasons: unknown): boolean => (Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === 'number' ? reasons !== 0 : false);

/** The extension's entry in one preferences file, or null. */
const entryIn = (file: string, id: string): { readonly path: string; readonly off: boolean } | null => {
  const read = attempt((): unknown => JSON.parse(readFileSync(file, 'utf8')));
  const parsed = read.ok ? extensionEntries.safeParse(read.value) : null;
  const entry = parsed?.success === true ? parsed.data.extensions.settings[id] : undefined;
  return entry?.path === undefined ? null : { path: entry.path, off: saysOff(entry.disable_reasons) };
};

/** The first browser profile of the person's with the extension `id` loaded in it, or null. */
export const installedIn = (id: string, profiles: readonly LiveProfile[] = liveProfiles()): Installed | null => {
  for (const p of profiles) {
    const files = profileDirs(p.profile).flatMap((dir) => PREFERENCE_FILES.map((name) => join(p.profile, dir, name)));
    for (const file of files) {
      const found = entryIn(file, id);
      if (found !== null) return { browser: p.browser, ...found };
    }
  }
  return null;
};

/** **Every browser on this machine, by its name, looked for by Briefy outside any jail** (the 17-job matrix, 2026-11-30:
 *  a reviewer wrote "this machine has no browser at all — no /Applications and no ~/Library" with Brave installed; a
 *  worker's jail and gate keep both from it, so its own look can only come back empty). Chrome's family as the person
 *  uses it (`personChromes`), Firefox and Safari, each in `/Applications` or `~/Applications` on macOS, and last the
 *  headless Chromium `briefy setup browser` installs (`workers/browser.ts browserInstalled`). Looked for without a sync
 *  call: the daemon asks. */
const MAC_OTHERS = ['Firefox', 'Firefox Developer Edition', 'Firefox Nightly', 'Safari', ...MAC_APPS, ...MORE_MAC];
const LINUX_OTHERS = ['firefox', 'firefox-esr', ...LINUX_NAMES, ...MORE_LINUX];
const setUp = async (): Promise<readonly string[]> => {
  const installed = await browserInstalled();
  return installed.ok ? [installed.value] : [];
};
const there = async (path: string): Promise<boolean> => (await tryCatch(() => access(path))).ok;
type Browser = { readonly name: string; readonly path: string };
export const browsersHere = async (o: { readonly dirs?: readonly string[]; readonly mac?: boolean; readonly builds?: () => Promise<readonly string[]> } = {}): Promise<readonly Browser[]> => {
  const mac = o.mac ?? process.platform === 'darwin';
  const dirs = o.dirs ?? ['/Applications', join(homedir(), 'Applications')];
  const wanted = mac
    ? MAC_OTHERS.flatMap((app) => dirs.map((dir) => ({ name: app, path: join(dir, `${app}.app`) })))
    : [...LINUX_OTHERS.map((n) => ({ name: n, path: `/usr/bin/${n}` })), { name: 'chromium', path: SNAP }, { name: 'firefox', path: '/snap/bin/firefox' }];
  const found = (await Promise.all(wanted.map(async (b) => ((await there(b.path)) ? [b] : [])))).flat();
  const builds = await (o.builds ?? setUp)().catch((): readonly string[] => []);
  const headless = builds.slice(0, 1).map((path) => ({ name: 'the headless Chromium `briefy setup browser` installs', path }));
  return [...found.filter((b, i) => found.findIndex((x) => x.name === b.name) === i), ...headless];
};

/** **A reason that says there is no browser, put beside Briefy's own look** (the same review, 2026-11-30): a review's
 *  "no check can run" that speaks of a browser gets what this machine has — or, with none, what installs one. A reason
 *  that says nothing of a browser stands as it was. */
const SAYS_BROWSER = /\bbrowsers?\b|\bchrom(?:e|ium)\b|\bpuppeteer\b|\bplaywright\b/iu;
const NAMED = 4;
export const browserTruth = async (reason: string, look: () => Promise<readonly Browser[]> = browsersHere): Promise<string> => {
  if (!SAYS_BROWSER.test(reason)) return reason;
  const found = await look();
  if (found.length === 0) return `${reason}\nBriefy looked outside the jail too: no browser is installed on this machine — \`briefy setup browser\` installs the headless Chromium Briefy opens pages in (~95 MB, once).`;
  const more = found.length - NAMED;
  const names = found.slice(0, NAMED).map((b) => `${b.name} (${b.path})`).join(', ');
  return `${reason}\nBriefy looked outside the jail: this machine has ${names}${more > 0 ? ` and ${String(more)} more` : ''} — a worker's jail keeps /Applications and ~/Library from it, so a look from inside finds none.`;
};
