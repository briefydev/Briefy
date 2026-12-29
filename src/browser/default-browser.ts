// The browser the person uses: the one the system opens a link in. It decides where Briefy's load step is opened and
// what the step says — the Chrome family loads the extension, Firefox and Safari take their own builds, and a browser
// that lets no extension in (DuckDuckGo) is told so plainly, never met with a window signed in to nothing.
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { attempt } from '../core/result.js';

/** What a browser can take: the Chrome family's extension, Firefox's, Safari's, or none at all. */
type BrowserKind = 'chromium' | 'firefox' | 'safari' | 'none';
/** `family`: a browser Briefy knows only as one of the kind its `name` says, and looks for nowhere. */
export type PersonBrowser = { readonly id: string; readonly name: string; readonly kind: BrowserKind; readonly family?: true };

/** Known browsers by the id the system keeps for them — a macOS bundle id, a Linux desktop file — lower case. */
const KNOWN: readonly (readonly [RegExp, string, BrowserKind])[] = [
  [/^com\.google\.chrome/u, 'Google Chrome', 'chromium'],
  [/^google-chrome/u, 'Google Chrome', 'chromium'],
  [/^com\.brave\.browser|^brave/u, 'Brave', 'chromium'],
  [/^com\.microsoft\.edge|^microsoft-edge/u, 'Microsoft Edge', 'chromium'],
  [/^company\.thebrowser\.browser/u, 'Arc', 'chromium'],
  [/^company\.thebrowser\.dia/u, 'Dia', 'chromium'],
  [/^com\.vivaldi\.vivaldi|^vivaldi/u, 'Vivaldi', 'chromium'],
  [/^com\.operasoftware\.operagx/u, 'Opera GX', 'chromium'],
  [/^com\.operasoftware\.opera|^opera/u, 'Opera', 'chromium'],
  [/^ai\.perplexity\.comet/u, 'Comet', 'chromium'],
  [/^org\.chromium\.chromium|^chromium/u, 'Chromium', 'chromium'],
  [/^org\.mozilla\.|^firefox/u, 'Firefox', 'firefox'],
  [/^com\.apple\.safari/u, 'Safari', 'safari'],
  [/^com\.duckduckgo\./u, 'DuckDuckGo', 'none'],
];

/** Browsers made from Firefox: they take its add-on, and each has a name of its own. */
const FROM_FIREFOX = /^app\.zen-browser|^librewolf|^net\.waterfox/u;

/** A browser by its system id: its name and what it can take; an id nobody knows is its own name, kind unknown. */
export const browserOf = (id: string): PersonBrowser | null => {
  const low = id.toLowerCase();
  if (FROM_FIREFOX.test(low)) return { id: low, name: 'Firefox', kind: 'firefox', family: true };
  const hit = KNOWN.find(([re]) => re.test(low));
  return hit === undefined ? null : { id: low, name: hit[1], kind: hit[2] };
};

/** LaunchServices' handlers, as JSON: which app opens which scheme. */
const handlers = z.object({ LSHandlers: z.array(z.object({ LSHandlerURLScheme: z.string().optional(), LSHandlerRoleAll: z.string().optional() })) });

/** The macOS default for web links: LaunchServices' handler for https. */
const macDefault = (): string | null => {
  const plist = join(homedir(), 'Library', 'Preferences', 'com.apple.LaunchServices', 'com.apple.launchservices.secure.plist');
  const json = attempt(() => execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const read = json.ok ? attempt((): unknown => JSON.parse(json.value)) : null;
  const parsed = read?.ok === true ? handlers.safeParse(read.value) : null;
  return parsed?.success === true ? (parsed.data.LSHandlers.find((h) => h.LSHandlerURLScheme === 'https')?.LSHandlerRoleAll ?? null) : null;
};

/** The Linux default: the desktop file `xdg-settings` names. */
const linuxDefault = (): string | null => {
  const got = attempt(() => execFileSync('xdg-settings', ['get', 'default-web-browser'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  return got.ok && got.value !== '' ? got.value : null;
};

/** The person's default browser, or null where the system does not say (Safari is macOS's when nothing was chosen). */
export const defaultBrowser = (): PersonBrowser | null => {
  if (process.platform === 'darwin') return browserOf(macDefault() ?? 'com.apple.safari');
  const id = linuxDefault();
  return id === null ? null : browserOf(id);
};
