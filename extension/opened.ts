// What a watched tab leads to (2026-09-24, "anything a human can do"): a tab or a popup it opened — a link to a new
// tab, a "Sign in with Google" window — said on the tab that opened it and watched from its first commit, so the
// daemon's hands can follow it there (`src/browser/follow.ts`); and a file the page gave the browser to save, said
// as it starts and where it went once it is done, on the tab a program last ran in — Chrome's download names no tab.
import type { Fact } from '../src/browser/protocol.js';
import { hasDownloads, hasNavigation } from './can.js';
import { openedFrom } from './tabs.js';

type Pushed = (tabId: number, fact: Fact) => void;

/** A tab or a popup window opened by a watched one — a link, `window.open` — watched too, and said on its opener.
 *  `onCreatedNavigationTarget` names the source for a popup window as for a tab, where `tabs.onCreated`'s opener
 *  does not. */
export const watchOpened = (o: { readonly watched: (tabId: number) => boolean; readonly watch: (tabId: number) => void; readonly pushed: Pushed }): void => {
  // A browser that carries no such event (Safari in part) is left without it, never thrown at.
  if (!hasNavigation()) return;
  chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
    openedFrom(d.sourceTabId, d.tabId);
    if (!o.watched(d.sourceTabId)) return;
    o.watch(d.tabId);
    o.pushed(d.sourceTabId, { kind: 'opened', data: { tabId: d.tabId, url: d.url } });
  });
};

/** A download, said on the tab a program last ran in: started, then done with its path, or failed. */
export const watchDownloads = (o: { readonly last: () => number | null; readonly pushed: Pushed }): void => {
  if (!hasDownloads()) return;
  const on = new Map<number, number>();
  const name = (path: string, url: string): string => (path === '' ? url : path).split(/[\\/]/u).at(-1) ?? url;
  chrome.downloads.onCreated.addListener((item) => {
    const tabId = o.last();
    if (tabId === null) return;
    on.set(item.id, tabId);
    o.pushed(tabId, { kind: 'download', data: { url: item.url, name: name(item.filename, item.url), state: 'started' } });
  });
  chrome.downloads.onChanged.addListener((delta) => {
    const tabId = on.get(delta.id);
    const state = delta.state?.current;
    if (tabId === undefined || (state !== 'complete' && state !== 'interrupted')) return;
    on.delete(delta.id);
    void chrome.downloads.search({ id: delta.id }).then(([item]) => {
      if (item === undefined) return;
      o.pushed(tabId, { kind: 'download', data: { url: item.url, name: name(item.filename, item.url), state: state === 'complete' ? 'done' : 'failed', ...(state === 'complete' ? { path: item.filename } : {}) } });
    });
  });
};
