// "This tab" and "Ask Briefy about this" (T10): the page beside the panel, made context. Two ways in, one
// answer. The panel's button asks for the active tab of its window; the right-click menu names the tab the menu
// was opened over and opens the panel beside it. Either way the tab's mirror is asked what was pointed at
// (`content-mirror.ts pointed`: the element right-clicked, the one holding the selection, the field with the
// focus — and the words selected), and the context — URL, title, selection, element — is kept in the session's
// storage, which is what the panel draws its chip from and sends to the daemon (`panel.ts`). A page that takes
// no script — `chrome://`, a blank tab — is context by its URL and the menu's own words. The toolbar button
// opens the panel too.
import type { TabContext } from '../src/browser/protocol.js';
import { agreed } from './agreed.js';
import { inject } from './pages.js';
import { hasSidePanel, openSidebar } from './can.js';

/** The pointed script's answer, read only by the context receiver. */
type Pointed = { readonly of: 'pointed'; readonly selection: string; readonly ref: TabContext['ref'] };

const MENU = 'briefy-ask';
const NO_TAB = -1;
/** What the panel keeps and reads: the tab and its context, or null once let go. */
export type Named = { readonly tabId: number; readonly context: TabContext };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isPointed = (v: unknown): v is Pointed => isRecord(v) && v['of'] === 'pointed' && typeof v['selection'] === 'string';

/** The mirror's word on the tab, or nothing from a page that takes no script or a worker not yet welcomed. */
const pointedIn = async (tabId: number): Promise<Pointed> => {
  const none: Pointed = { of: 'pointed', selection: '', ref: null };
  try {
    await inject(tabId);
  } catch {
    return none;
  }
  const got: unknown = await chrome.tabs.sendMessage(tabId, { type: 'pointed' }).catch(() => null);
  return isPointed(got) ? got : none;
};

/** A tab as context: what the mirror found on it, and what the menu itself knew — the words under the
 *  right-click when the page could not be asked. */
const contextOf = async (tab: chrome.tabs.Tab, info?: chrome.contextMenus.OnClickData): Promise<Named> => {
  const tabId = tab.id ?? NO_TAB;
  const p = await pointedIn(tabId);
  return { tabId, context: { url: tab.url ?? info?.pageUrl ?? '', title: tab.title ?? '', selection: p.selection === '' ? (info?.selectionText ?? '') : p.selection, ref: p.ref } };
};

/** The tab beside the panel: the active one of the window last focused, which is the panel's own. */
const activeTab = async (): Promise<chrome.tabs.Tab | null> => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] ?? null;

/** Whether a tab shows a page, and not the browser's own screens or an empty tab. */
const isPage = (tab: chrome.tabs.Tab): boolean => /^(?:https?|file):/u.test(tab.url ?? '');

const keep = (named: Named | null): Promise<void> => chrome.storage.session.set({ context: named });

export const installContext = (): void => {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({ id: MENU, title: 'Ask Briefy about this', contexts: ['all'] });
  });
  // The Chrome family's side panel; Firefox's sidebar (the toolbar button is its own there).
  if (hasSidePanel()) void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU || tab === undefined) return;
    // First, inside the gesture: the panel opens only on one.
    void (hasSidePanel() ? chrome.sidePanel.open({ windowId: tab.windowId }) : openSidebar());
    void agreed().then((yes) => (yes ? contextOf(tab, info).then(keep) : undefined));
  });
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (r: Named | null) => void) => {
    if (!isRecord(m) || m['type'] !== 'this-tab') return false;
    // A starting line names a page or nothing, and lets go of no tab named before it.
    const pageOnly = m['pageOnly'] === true;
    void agreed()
      .then((yes) => (yes ? activeTab() : null))
      .then(async (tab) => (tab === null || (pageOnly && !isPage(tab)) ? null : contextOf(tab)))
      .then(async (named) => {
        if (named !== null || !pageOnly) await keep(named);
        sendResponse(named);
      });
    return true;
  });
};
