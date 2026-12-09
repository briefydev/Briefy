// What this browser lets an extension do (2026-09-24, the owner: "the extension should be connected to any of them
// and then work smoothly"). The Chrome family has the debugger, the side panel and tab groups; Firefox has no
// debugger, a sidebar of its own, a picture of any tab (`tabs.captureTab`) and a warm-up for a tab in the
// background (`tabs.warmup`); Safari has neither the debugger nor a sidebar. Each module asks here and takes the
// nearest way its browser has — never a call into an API the browser does not carry, which throws at start-up.

/** An API namespace of the browser's, when it carries one. */
const has = (name: string): boolean => {
  const api: unknown = Reflect.get(chrome, name);
  return typeof api === 'object' && api !== null;
};

/** The debugger (the Chrome family): real presses, native dialogs, focus emulation, a picture of a background tab. */
export const hasDebugger = (): boolean => has('debugger');
/** Tab groups (Chrome; Firefox from 139). */
export const hasGroups = (): boolean => has('tabGroups');
/** Watching a tab's requests (the Chrome family, Firefox; Safari may not). */
export const hasWebRequest = (): boolean => has('webRequest');
/** The browser's own downloads (the Chrome family, Firefox; Safari has none): a file a page saved, said. */
export const hasDownloads = (): boolean => has('downloads');
/** Navigation events (the Chrome family, Firefox; Safari in part): the tab or popup a watched tab opened. */
export const hasNavigation = (): boolean => has('webNavigation') && typeof Reflect.get(chrome.webNavigation, 'onCreatedNavigationTarget') === 'object';
/** The side panel (Chrome). */
export const hasSidePanel = (): boolean => has('sidePanel');

/** A method of `chrome.tabs` this browser carries alone, called — or null where it has none. */
const tabsCall = (method: string, args: readonly unknown[]): Promise<unknown> | null => {
  const f: unknown = Reflect.get(chrome.tabs, method);
  if (typeof f !== 'function') return null;
  const got: unknown = Reflect.apply(f, chrome.tabs, args);
  return got instanceof Promise ? got : Promise.resolve(got);
};

/** Whether the browser photographs any tab by its id (Firefox): in front or behind, in any window. */
export const hasCaptureTab = (): boolean => typeof Reflect.get(chrome.tabs, 'captureTab') === 'function';

/** Firefox's picture of any tab, in front or behind, as a data URL; null where the browser has none. */
export const captureTab = async (tabId: number, o: { readonly format: string; readonly quality: number }): Promise<string | null> => {
  const once = async (): Promise<string | null> => {
    const got = await (tabsCall('captureTab', [tabId, o]) ?? Promise.resolve(null)).catch(() => null);
    return typeof got === 'string' ? got : null;
  };
  // A tab caught between two documents has no picture to give: asked once more, a moment on.
  return (await once()) ?? (await new Promise((r) => setTimeout(r, RETRY_MS)).then(once));
};
/** How long a picture a tab could not give is waited for, once. */
const RETRY_MS = 400;

/** Firefox's warm-up of a tab in the background — its layers drawn ahead of a switch: the nearest it has to the
 *  Chrome family's wake. Nothing where the browser has none. */
export const warmup = async (tabId: number): Promise<void> => {
  await (tabsCall('warmup', [tabId]) ?? Promise.resolve(null)).catch(() => null);
};

/** Firefox's sidebar, opened (a menu click is the gesture it wants). */
export const openSidebar = async (): Promise<void> => {
  const bar: unknown = Reflect.get(chrome, 'sidebarAction');
  const open: unknown = typeof bar === 'object' && bar !== null ? Reflect.get(bar, 'open') : null;
  if (typeof open === 'function') await Promise.resolve(Reflect.apply(open, bar, [])).catch(() => null);
};

/** Linux, where a hidden tab draws only for a capturer (`awake.ts`). */
export const onLinux = (): boolean => /\bLinux\b/u.test(navigator.userAgent) && !navigator.userAgent.includes('Android');

/** Which browser this is, for the daemon's log and the person's line: the Chrome family's own brand where it names
 *  one, else Firefox or Safari by their user agent. */
export const browserName = (): string => {
  const data: unknown = Reflect.get(navigator, 'userAgentData');
  const brands: unknown = typeof data === 'object' && data !== null ? Reflect.get(data, 'brands') : null;
  const names = Array.isArray(brands) ? brands.map((b: unknown) => (typeof b === 'object' && b !== null ? String(Reflect.get(b, 'brand')) : '')) : [];
  const named = names.find((n) => n !== '' && !/not.?a.?brand|chromium/iu.test(n));
  if (named !== undefined) return named;
  const ua = navigator.userAgent;
  if (/firefox\//iu.test(ua)) return 'Firefox';
  if (/safari\//iu.test(ua) && !/chrom/iu.test(ua)) return 'Safari';
  return 'Chromium';
};
