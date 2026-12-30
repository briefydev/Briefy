// What a watched tab leads to: a tab or a popup it opened — a link to a new tab, a "Sign in with Google" window — said
// on the tab that opened it and watched from its first commit, so the daemon's hands can follow it there
// (`src/browser/follow.ts`); and a file the page gave the browser to save, said as it starts and where it went once it
// is done, on the tab a program last ran in — Chrome's download names no tab.
import type { Fact } from '../src/browser/protocol.js';
import { hasDownloads, hasNavigation } from './can.js';
import { openedFrom } from './tabs.js';

type Pushed = (tabId: number, fact: Fact) => void;

/** A tab or a popup window opened by a watched one — a link, `window.open` — watched too, and said on its opener.
 *  `onCreatedNavigationTarget` names the source for a popup window as for a tab, where `tabs.onCreated`'s opener
 *  does not. */
export const watchOpened = (o: { readonly worked: (tabId: number) => boolean; readonly opened: (from: number, tabId: number) => void; readonly pushed: Pushed }): void => {
  // A browser that carries no such event (Safari in part) is left without it, never thrown at.
  if (!hasNavigation()) return;
  chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
    const worked = o.worked(d.sourceTabId);
    openedFrom(d.sourceTabId, d.tabId, { worked });
    if (!worked) return;
    o.opened(d.sourceTabId, d.tabId);
    o.pushed(d.sourceTabId, { kind: 'opened', data: { tabId: d.tabId, url: d.url } });
  });
};

/** A download of the work's, said on its tab (`working.ts`): started, then done with its path, or failed. */
export const watchDownloads = (o: { readonly from: (referrer: string) => Promise<number | null>; readonly pushed: Pushed }): void => {
  if (!hasDownloads()) return;
  const on = new Map<number, Promise<number | null>>();
  const name = (path: string, url: string): string => (path === '' ? url : path).split(/[\\/]/u).at(-1) ?? url;
  chrome.downloads.onCreated.addListener((item) => {
    const from = o.from(item.referrer);
    on.set(item.id, from);
    void from.then((tabId) => {
      if (tabId !== null) o.pushed(tabId, { kind: 'download', data: { url: item.url, name: name(item.filename, item.url), state: 'started' } });
    });
  });
  chrome.downloads.onChanged.addListener((delta) => {
    const from = on.get(delta.id);
    const state = delta.state?.current;
    if (from === undefined || (state !== 'complete' && state !== 'interrupted')) return;
    on.delete(delta.id);
    void Promise.all([from, chrome.downloads.search({ id: delta.id })]).then(([tabId, [item]]) => {
      if (tabId === null || item === undefined) return;
      o.pushed(tabId, { kind: 'download', data: { url: item.url, name: name(item.filename, item.url), state: state === 'complete' ? 'done' : 'failed', ...(state === 'complete' ? { path: item.filename } : {}) } });
    });
  });
};
