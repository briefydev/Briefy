// The one step a person takes to let Briefy into their browser: spelled for whoever has never heard of Developer mode,
// in the browser they use — the Chrome family's load step, or what is wrong with an extension already loaded, Firefox's
// own, and plainly that a browser which lets no extension in cannot be one Briefy uses.
import { join } from 'node:path';
import type { Installed } from '../browser/chrome-find.js';
import type { PersonBrowser } from '../browser/default-browser.js';
import { EXTENSION_DIR, FIREFOX_DIR } from './browser-host.js';

/** The one load step, spelled for a person who has never heard of Developer mode (T33 reopened): what is missing
 *  and what it costs them, then the three clicks, with the page already open where a browser was found. No
 *  browser lets a program load an extension into it, so this is the one thing Briefy asks a person to do. */
export const loadStep = (opened: string, installed: Installed | null = null): string => {
  if (installed !== null) return fixStep(installed);
  const where = opened === '' ? 'your browser' : opened;
  const first = opened === '' ? `open chrome://extensions in ${where}` : `its extensions page is already open in ${where}`;
  return `Briefy's extension is not in ${where} yet, so Briefy cannot use your tabs and logins. One-time step, about twenty seconds — ${first}:\n  1. turn on “Developer mode” (the switch at the top right)\n  2. click “Load unpacked”\n  3. choose the folder ${EXTENSION_DIR}\nIt pairs itself from there; nothing to type.`;
};

/** Said only where Briefy has a browser to open that window in. */
const OWN_WINDOW = 'Until then a goal runs in Briefy\'s own window, signed in to nothing.';

/** The step for a person whose browser takes no Chrome extension: what it takes instead, or — a browser that lets no
 *  extension in — that plainly, and never a window of Briefy's signed in to nothing passed off as theirs. Null for the
 *  Chrome family, whose step is `loadStep`. */
export const otherStep = (b: PersonBrowser | null, found: Registered | null): string | null => {
  if (b?.kind !== 'none') return null;
  return `${b.name} lets no extension in, so Briefy cannot use its tabs and logins. Briefy works in the Chrome family (Chrome, Brave, Edge, Arc, Vivaldi, Opera), in Firefox and in Safari — use it in one you are signed in to.${found?.opens === true ? ` ${OWN_WINDOW}` : ''}`;
};

/** Firefox's one load step: its own build, loaded where Firefox loads an add-on it has not had signed — which it
 *  forgets when it quits, until the add-on is signed. */
export const firefoxStep = (opened: string, name = 'Firefox'): string => {
  const first = opened === '' ? `open about:debugging#/runtime/this-firefox in ${name}` : `its debugging page is already open in ${name}`;
  return `Briefy's add-on is not in ${name} yet, so Briefy cannot use your tabs and logins. One step, about ten seconds — ${first}:\n  1. click “Load Temporary Add-on…”\n  2. choose ${join(FIREFOX_DIR, 'manifest.json')}\nIt pairs itself from there. ${name === 'Firefox' ? name : 'The browser'} forgets a temporary add-on when it quits — load it again then, until Briefy's add-on is signed.`;
};

/** The same folder, whichever way it is spelled: a trailing slash is no other place. The run is matched from its
 *  first slash: tried from each, a path of 20k cost the square of them (row 41). */
const samePlace = (a: string, b: string): boolean => a.replace(/(?<!\/)\/+$/u, '') === b.replace(/(?<!\/)\/+$/u, '');

/** Which of two copies in one browser goes: the store keeps its own up to date. */
export const twiceStep = (i: Pick<Installed, 'browser' | 'path'>): string =>
  `Briefy's extension is in ${i.browser} twice: from the Chrome Web Store, and loaded from the folder ${i.path}. At chrome://extensions remove the one loaded from the folder; the store's copy stays connected and updates itself.`;
/** A connected browser's line, and under it which copy goes where the extension is loaded twice. */
export const withTwice = (line: string, installed: Installed | null): string => (installed?.from === 'both' ? `${line}\n${twiceStep(installed)}` : line);

/** The step for an extension that is loaded and not on the socket: what is wrong with it, and the one click. Loading it
 *  again is no answer to somebody who has loaded it. */
const fixStep = (i: Installed): string => {
  if (i.from === 'both') return twiceStep(i);
  if (i.from === 'folder' && !samePlace(i.path, EXTENSION_DIR)) return `Briefy's extension is in ${i.browser}, but loaded from ${i.path} — another Briefy's folder, not this one's. At chrome://extensions remove it, then “Load unpacked” ${EXTENSION_DIR}; it pairs itself from there.`;
  if (i.off) return `Briefy's extension is in ${i.browser} but switched off. Switch it on at chrome://extensions (the toggle on Briefy's card); it pairs itself from there.`;
  return `Briefy's extension is in ${i.browser} but has not reached Briefy. Reload it once at chrome://extensions — the ↻ on Briefy's card — or quit and reopen ${i.browser}; it connects on its own, nothing to type.`;
};

/** The step for the browser the person uses, its page opened where `open` — what `/browser pair` says. */
/** Safari's (2026-09-24): the extension lives in the Briefy app — built and put in ~/Applications by
 *  `npm run build:safari -- --install` — and is turned on in Safari's settings, for every website, as Safari wants. */
export const safariStep = (opened: string): string => {
  const first = opened === '' ? 'open Briefy in ~/Applications once' : 'the Briefy app is open';
  return `Briefy's extension is not on in Safari yet, so Briefy cannot use your tabs and logins. One step, about twenty seconds — ${first}, then:\n  1. Safari → Settings → Extensions: tick “Briefy Extension”\n  2. on its card, “Edit Websites…” → “Allow” for every website\nIt pairs itself from there. No Briefy app yet? \`npm run build:safari -- --install\` builds and opens it.`;
};

/** What `/browser pair` registered: the browsers found here, by name. `opens`: Briefy has a browser to open a window
 *  of its own in, found here or not. */
export type Registered = { readonly browsers: readonly string[]; readonly opens: boolean };

const listed = (names: readonly string[], type: 'conjunction' | 'disjunction'): string => new Intl.ListFormat('en', { type }).format(names);
/** Where browsers are looked for, and how one gets there. */
const LOOKED = process.platform === 'darwin' ? { in: 'Applications', put: 'Move it there' } : { in: '/usr/bin', put: 'Install it there' };

export const inPlace = (found: Registered | null): string => (found === null || found.browsers.length === 0 ? '' : `Briefy's helper file is in place for ${listed(found.browsers, 'conjunction')}.`);
/** The user's own browser where it is not among those found: one elsewhere may still read a folder that was written. */
const missing = (used: PersonBrowser | null, found: Registered): string => {
  if (used === null || (used.kind !== 'chromium' && used.kind !== 'firefox')) return '';
  const others = listed(found.browsers, 'disjunction');
  if (used.family === true) return `Briefy does not look for your default browser, so it may not reach it. If it does not connect, use ${others}.`;
  if (found.browsers.some((name) => name.startsWith(used.name))) return '';
  return `${used.name}, your default browser, was not found in ${LOOKED.in}, so Briefy may not reach it. ${LOOKED.put} and run /browser pair again, or use ${others}.`;
};
const noneFound = ({ opens }: Registered): string =>
  `No browser that Briefy can connect to was found in ${LOOKED.in}. Install Chrome, Brave, Edge, Arc, Vivaldi, Opera or Firefox there and run /browser pair again. ${opens ? OWN_WINDOW : 'A browser goal needs one of them.'}`;

type Steps = { readonly used?: () => PersonBrowser | null; readonly openFirefox?: () => string; readonly openSafari?: () => string; readonly openExtensions?: () => string; readonly installed?: () => Installed | null };
/** A page opened for the step when `open`, by whoever opens it: the browser it opened in, or ''. */
const openedBy = (open: (() => string) | undefined, o: { readonly open: boolean }): string => (o.open && open !== undefined ? open() : '');
export const stepFor = (d: Steps, o: { readonly open: boolean; readonly found: Registered | null }): string => {
  const used = d.used?.() ?? null, { found } = o;
  if (found === null) return ownStep(d, used, o);
  if (found.browsers.length > 0) return [inPlace(found), missing(used, found), ownStep(d, used, o)].filter((line) => line !== '').join('\n');
  // Safari takes its extension from the Briefy app and reads no helper file.
  return used?.kind === 'safari' || used?.kind === 'none' ? ownStep(d, used, o) : noneFound(found);
};
const ownStep = (d: Steps, used: PersonBrowser | null, o: { readonly open: boolean; readonly found: Registered | null }): string => {
  // Its page is opened in Firefox itself, so for a browser made from it the user opens it.
  if (used?.family === true) return firefoxStep('', 'your browser');
  if (used?.kind === 'firefox') return firefoxStep(openedBy(d.openFirefox, o));
  if (used?.kind === 'safari') return safariStep(openedBy(d.openSafari, o));
  return otherStep(used, o.found) ?? loadStep(openedBy(d.openExtensions, o), d.installed?.() ?? null);
};
