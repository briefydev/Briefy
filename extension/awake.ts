// A tab of Briefy's own that nobody can see (2026-09-24). Briefy's window stands behind the user's, the OS says it
// is covered, and Chrome draws it no frames — measured: no animation frame in half a second — so a page that loads
// what it shows as it comes into view never loads it: LinkedIn's Featured list stayed a spinner for eleven seconds
// and more, and the goal said "only the profile shell". `captureVisibleTab` does not wake it (Chromium copies the
// last frame and counts no capturer); the debugger's focus emulation does — Chromium counts the tab as captured
// and shown (`EmulationHandler::SetFocusEmulationEnabled`), T50's 0 → 31 frames. So a tab of Briefy's that says it
// is hidden is woken so while a caller works in it, on the attach a real press makes (`trusted.ts`); the daemon
// drops it when the goal or the read is over, and the link going drops them all. A tab of the user's is never woken.
import { isMine } from './tabs.js';
import { attachFor, dropTrusted } from './trusted.js';
import { hasDebugger, onLinux, warmup } from './can.js';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The tabs woken now: each is asked about once, until its attach is dropped. */
const woken = new Set<number>();

/** Whether the tab is hidden: one in the background of its window always is — Briefy's tabs in its group are,
 *  and are known so before a page is in them — and the one in front is asked, since its window may be covered.
 *  A page that takes no script says nothing, and is left. */
const hidden = async (tabId: number): Promise<boolean> => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab === null) return false;
  if (!tab.active) return true;
  const got = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.visibilityState }).catch(() => null);
  return got?.[0]?.result === 'hidden';
};

/** How long a woken tab stays awake after the daemon's last word on it. A chat turn is a burst — a read, a goal,
 *  another goal, seconds apart — and the debugger's bar comes and goes with the attach, pushing every page of the
 *  user's down and back: one bar for the burst, not one per call, and no attach paid again inside it. */
const LINGER_MS = 15_000;
const sleeping = new Map<number, ReturnType<typeof setTimeout>>();
const stopSleep = (tabId: number): void => {
  clearTimeout(sleeping.get(tabId));
  sleeping.delete(tabId);
};

/** A hidden tab of Briefy's made to draw, as a shown tab does. Its focus emulation lasts through its navigates. */
export const wakeIfHidden = async (tabId: number): Promise<void> => {
  stopSleep(tabId);
  if (!isMine(tabId) || woken.has(tabId) || !(await hidden(tabId))) return;
  // A browser with no debugger (Firefox) has its warm-up: the tab's layers drawn in the background, once.
  if (!hasDebugger()) {
    await warmup(tabId);
    return;
  }
  if ((await attachFor(tabId)) !== '') return;
  const on = await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).then(() => true).catch(() => false);
  if (on) woken.add(tabId);
  // On Linux the focus emulation draws no frame (requestAnimationFrame never ran, a screenshot waited for ever: E151,
  // E107 on CI's Chromium, 2026-10-02); a screencast does — the compositor draws for its capturer. A thumbnail, one
  // frame in thirty, each acknowledged (`watchAwake`): the cost of keeping a page alive, not of watching it. It
  // ends with the attach. Elsewhere the emulation draws already, and nothing is added.
  if (onLinux()) await chrome.debugger.sendCommand({ tabId }, 'Page.startScreencast', KEEP_DRAWING).catch(() => null);
};
/** The screencast that keeps a woken tab drawing: the smallest picture, rarely sent. */
const KEEP_DRAWING = { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 30 } as const;

/** Whether the tab is woken now: it draws, so a screenshot of it has a frame to take. */
export const isWoken = (tabId: number): boolean => woken.has(tabId);

/** Every woken tab let sleep: the daemon is gone, and a bar left across the user's browser would be Briefy's. */
export const sleepAll = async (): Promise<void> => {
  const all = [...woken];
  woken.clear();
  for (const tabId of all) stopSleep(tabId);
  await Promise.all(all.map((tabId) => dropTrusted(tabId)));
};

/** A tab whose attach went — dropped by the daemon, cancelled on the bar, or the tab closed — is asleep. */
export const watchAwake = (): void => {
  if (hasDebugger()) {
    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId !== undefined) woken.delete(source.tabId);
    });
    // A screencast sends its next frame only once the last is acknowledged: every frame is, so a woken tab keeps drawing.
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (method !== 'Page.screencastFrame' || source.tabId === undefined || !isRecord(params)) return;
      void chrome.debugger.sendCommand({ tabId: source.tabId }, 'Page.screencastFrameAck', { sessionId: params['sessionId'] }).catch(() => null);
    });
  }
  chrome.tabs.onRemoved.addListener((tabId) => {
    woken.delete(tabId);
    stopSleep(tabId);
  });
};

/** The daemon's drop (`press` with no box) on a woken tab: it sleeps `LINGER_MS` later unless a call comes first —
 *  then the attach goes (`dropTrusted`). True when the tab was woken and the drop is this module's; false leaves
 *  a real press's attach to be dropped at once, as before. A detach this extension makes is heard by no `onDetach`. */
export const lingers = (tabId: number): boolean => {
  if (!woken.has(tabId)) return false;
  stopSleep(tabId);
  sleeping.set(tabId, setTimeout(() => {
    sleeping.delete(tabId);
    woken.delete(tabId);
    void dropTrusted(tabId);
  }, LINGER_MS));
  return true;
};
