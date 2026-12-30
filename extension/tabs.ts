// Briefy's tabs inside the user's Chrome: one per caller — the front, a task, a replay — opened on the
// caller's first `navigate`, reused after, closed when the caller is done (a task's end, a replay's); every one
// marked `briefy: true` on the tab list, so nothing above mistakes them for the user's. A tab the user closes is
// forgotten here, and the caller gets a fresh one on its next navigate. The cap on callers at once is the daemon's
// (`browser/read.ts`), not the extension's: a tab is made for whoever asks.
//
// Where they live: in one tab group, "Briefy", collapsed, in the window the user works in — one small chip on their tab
// strip that says what Briefy has open, a click away, never a window of its own stacked behind theirs. A tab in the
// background is hidden and Chrome throttles it (a flow of a second takes 2.7 s beside a neighbour), which the wake
// answers (`awake.ts`): a hidden tab of Briefy's draws like a shown one while a caller works in it. With no normal
// window to put it in, a tab still gets a window of its own.
import { hasGroups } from './can.js';
import { isRecord } from './page.js';
import { attachedOn, dropTrusted, hadInput, letGoOf, takenUp } from './trusted.js';
import { within } from '../src/core/time.js';
import type { Answer } from '../src/browser/protocol.js';

const BLANK = 'about:blank';
/** How long Chrome gets to close a tab, with its debugger on and then without. */
const REMOVED_MS = 2000;
const NO_TAB = -1;
/** The one tab a `navigate` with no caller lands in: a test's, a hand's from the panel. */
const NOBODY = '';
/** The group's name and colour on the tab strip: Briefy's clay, as near as Chrome's colours come. */
const GROUP_TITLE = 'Briefy';
const GROUP_COLOR = 'orange';

/** The tabs this extension opened for Briefy. */
const mine = new Set<number>();
/** The tabs and popups a page of Briefy's opened while a goal worked in it: the goal may be in one. */
const ledAtWork = new Set<number>();
/** Each caller's tab. */
const readers = new Map<string, number>();
/** Tabs of Briefy's found in its group when this worker started (a Chrome restart, an extension reload) and held by
 *  no caller: the next caller takes one before a tab is made, so the group never fills with orphans. */
const spare: number[] = [];

/** Where the browser keeps which tabs are Briefy's while it is open: a tab in a window of its own is in no group to be
 *  found by when the worker is started anew. An extension reload clears it, and the group is what is left. */
const KEPT = 'ours', KEPT_LED = 'led';
const keep = (): void => { void chrome.storage.session.set({ [KEPT]: [...mine], [KEPT_LED]: [...ledAtWork] }).catch(() => undefined); };
const claim = (tabId: number): void => {
  mine.add(tabId);
  keep();
};

export const isMine = (tabId: number): boolean => mine.has(tabId);

/** The tabs and popups opened from one of Briefy's, however many steps from it. */
const led = new Set<number>();
/** Whether what happens in a tab is Briefy's doing: its own tabs, and those opened from them. */
export const isBriefys = (tabId: number): boolean => mine.has(tabId) || led.has(tabId);
export const openedFrom = (sourceTabId: number, tabId: number, o: { readonly worked: boolean }): void => {
  if (!isBriefys(sourceTabId)) return;
  led.add(tabId);
  if (!o.worked) return;
  ledAtWork.add(tabId);
  keep();
};
export const isLedAtWork = (tabId: number): boolean => ledAtWork.has(tabId);

const alive = async (tabId: number | null | undefined): Promise<boolean> => tabId !== null && tabId !== undefined && (await chrome.tabs.get(tabId).catch(() => null)) !== null;

/** A window of Briefy's, behind the user's: for a Chrome with no normal window to hold the group, and for a tab
 *  that must be sized (`ownWindow`). */
const aWindow = async (): Promise<number | null> => {
  const w = await chrome.windows.create({ url: BLANK, focused: false });
  const first = w?.tabs?.[0]?.id ?? null;
  if (first !== null) claim(first);
  return first;
};

/** The window the user works in: the last focused normal one, or null when there is none. */
const theirWindow = async (): Promise<number | null> => {
  const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  return w?.id ?? null;
};

/** Briefy's group in a window, if it has one. */
const groupIn = async (windowId: number): Promise<number | null> => (await chrome.tabGroups.query({ windowId, title: GROUP_TITLE }).catch(() => []))[0]?.id ?? null;

/** Where a new tab goes in the strip: after the group's last tab, so nothing moves under the user's hand. */
const endOf = async (groupId: number): Promise<number | undefined> => {
  const tabs = await chrome.tabs.query({ groupId }).catch(() => []);
  return tabs.length === 0 ? undefined : Math.max(...tabs.map((t) => t.index)) + 1;
};

/** A tab in Briefy's group, in the background of the user's window — the group made, named and collapsed when it
 *  is the first. */
const aGroupedTab = async (windowId: number): Promise<number | null> => {
  // A browser with no tab groups (Safari; Firefox before 139) gives the tab a window of its own.
  if (!hasGroups()) return null;
  const group = await groupIn(windowId);
  const index = group === null ? undefined : await endOf(group);
  const tab = await chrome.tabs.create({ windowId, url: BLANK, active: false, ...(index === undefined ? {} : { index }) }).catch(() => null);
  if (tab?.id === undefined) return null;
  claim(tab.id);
  const into = await chrome.tabs.group(group === null ? { tabIds: tab.id, createProperties: { windowId } } : { tabIds: tab.id, groupId: group }).catch(() => null);
  if (into !== null && group === null) await chrome.tabGroups.update(into, { title: GROUP_TITLE, color: GROUP_COLOR, collapsed: true }).catch(() => null);
  return tab.id;
};

/** A spare tab of Briefy's still open, taken off the list. */
const aSpare = async (): Promise<number | null> => {
  for (let id = spare.shift(); id !== undefined; id = spare.shift()) if (await alive(id)) return id;
  return null;
};

/** A fresh tab for a caller: a spare, else one in the group in the user's window, else a window of its own. */
const aTab = async (): Promise<number | null> => {
  const kept = await aSpare();
  if (kept !== null) return kept;
  const windowId = await theirWindow();
  return (windowId === null ? null : await aGroupedTab(windowId)) ?? aWindow();
};

/** The caller's tab: theirs while it is open, else a fresh one. */
export const tabFor = async (caller: string | undefined): Promise<number> => {
  const who = caller ?? NOBODY;
  const kept = readers.get(who);
  if (await alive(kept)) return kept ?? NO_TAB;
  const fresh = (await aTab()) ?? NO_TAB;
  readers.set(who, fresh);
  return fresh;
};

/** The tabs in Briefy's groups. */
const grouped = async (): Promise<number[]> => {
  if (!hasGroups()) return [];
  const groups = await chrome.tabGroups.query({ title: GROUP_TITLE }).catch(() => []);
  const tabs = await Promise.all(groups.map((g) => chrome.tabs.query({ groupId: g.id }).catch(() => [])));
  return tabs.flat().flatMap((t) => (t.id === undefined ? [] : [t.id]));
};

/** The tabs in Briefy's groups when this worker starts are Briefy's: never the user's, and there for the next caller to
 *  take. One kept as Briefy's outside them is no spare: the user may have taken it out of the group for themselves. */
export const adoptTabs = async (): Promise<void> => {
  // Read before anything else: a tab gone meanwhile writes the list anew.
  const got = await chrome.storage.session.get([KEPT, KEPT_LED]).catch(() => null);
  const ids = (key: string): readonly number[] => { const list: unknown = got?.[key]; return Array.isArray(list) ? list.filter((kept) => typeof kept === 'number') : []; };
  for (const id of ids(KEPT_LED)) {
    if (!(await alive(id))) continue;
    led.add(id);
    ledAtWork.add(id);
  }
  const found = await grouped();
  for (const id of new Set([...found, ...ids(KEPT)])) {
    if (mine.has(id) || !(await alive(id))) continue;
    mine.add(id);
    if (found.includes(id)) spare.push(id);
  }
  keep();
};

/** Tabs work was under way in when this worker started stay with their callers: none is given to another. */
export const keepFor = (inUse: readonly { readonly tabId: number; readonly caller: string }[]): void => {
  for (const { tabId, caller } of inUse) {
    if (!mine.has(tabId)) continue;
    const at = spare.indexOf(tabId);
    if (at >= 0) spare.splice(at, 1);
    if (caller !== '') readers.set(caller, tabId);
  }
};

/** A tab that must be a size of its own (a replay's pictures, T7) is moved out to a window of its own first:
 *  sizing its window must never size the user's. */
export const ownWindow = async (tabId: number): Promise<void> => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab === null || !hasGroups() || tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE || !mine.has(tabId)) return;
  await chrome.windows.create({ tabId, focused: false }).catch(() => null);
};

/** A tab brought in front of the person: the tab made the one shown in its window, its group opened, and the window
 *  focused. Asked for, never done on its own. Chrome opens the group for an active tab by itself; Edge leaves it folded
 *  around the tab it was asked to show (E147, CI). */
export const shown = async (tabId: number): Promise<void> => {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (hasGroups() && tab?.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) await chrome.tabGroups.update(tab.groupId, { collapsed: false }).catch(() => null);
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => null);
};

/** The panel's "Show tab": whether a tab is Briefy's, and with `show` that tab brought in front. */
export const answersTabs = (): void => {
  chrome.runtime.onMessage.addListener((m: unknown, _sender, answer: (yes: boolean) => void) => {
    if (!isRecord(m) || m['type'] !== 'briefys-tab' || typeof m['tabId'] !== 'number') return false;
    const tabId = m['tabId'], ours = isBriefys(tabId);
    if (ours && m['show'] === true) void shown(tabId);
    answer(ours);
    return false;
  });
};

/** A tab of Briefy's closed when its caller is done — named by the tab or by the caller; a tab of the user's is
 *  never touched. The group goes with its last tab. What comes back is the tab and whether it went, or null for none. */
const closeTab = async (o: { readonly tabId?: number | undefined; readonly caller?: string | undefined }): Promise<{ readonly tabId: number; readonly closed: boolean } | null> => {
  const tabId = o.tabId ?? readers.get(o.caller ?? NOBODY);
  if (tabId === undefined || !mine.has(tabId)) return null;
  const removed = (): Promise<unknown> => chrome.tabs.remove(tabId).catch(() => undefined);
  // The debugger answers a page that asks whether to leave it (`dialogs.ts`). A browser lets a page ask only where it
  // was used for real, so in a tab Briefy pressed or typed in it is put on for that where it is off, for no longer than
  // a removal gets; any other tab is closed with no bar. With it on, Chrome waits for ever for a page that answers nothing.
  if (await hadInput(tabId)) await within(attachedOn(takenUp(tabId)), REMOVED_MS);
  if ((await within(removed().then(() => true), REMOVED_MS)) === null) {
    await dropTrusted(tabId);
    await within(removed(), REMOVED_MS);
    // A page that still holds its tab keeps it, let go of with no debugger on, also one whose attach comes late: it
    // stays Briefy's, to be closed later.
    if (await alive(tabId)) {
      await letGoOf(tabId);
      return { tabId, closed: false };
    }
  }
  forgetOurs(tabId);
  return { tabId, closed: true };
};

/** A tab of Briefy's shut when its caller is done (T42); one of the user's, or none, is refused, and one whose page did
 *  not let it go is said to stand. */
export const closedAnswer = async (o: { readonly tabId?: number | undefined; readonly caller?: string | undefined }): Promise<Answer> => {
  const shut = await closeTab(o);
  if (shut === null) return { of: 'error', code: 'no tab', text: `no tab of Briefy's for ${o.caller ?? `tab ${String(o.tabId ?? NO_TAB)}`}` };
  return shut.closed ? { of: 'closed', tabId: shut.tabId } : { of: 'error', code: 'not closed', text: `tab ${String(shut.tabId)} of Briefy's could not be closed: its page did not let it go, and it stays open` };
};

/** A tab gone — closed by us or by the user: no caller holds it any more. */
export const forgetOurs = (tabId: number): void => {
  const wasMine = mine.delete(tabId), wasLed = ledAtWork.delete(tabId);
  if (wasMine || wasLed) keep();
  led.delete(tabId);
  for (const [who, id] of readers) if (id === tabId) readers.delete(who);
};
