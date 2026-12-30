// Real presses (T6 row 3): a press the browser itself makes, for a page that refuses a script's. A click the
// runner dispatches in the page carries `isTrusted: false`, and a site that checks it — a bank's transfer
// button, a payment form, anything behind a bot check — does nothing at all. The way in is the browser's own
// debugger: `chrome.debugger` attached to that tab and `Input.dispatchMouseEvent` at the box's centre, which
// is a real press by every measure the page can take.
//
// It is never the first thing tried, because the attach shows the user a bar across the top of their own tab.
// The runner presses as a script first; only a click that moved nothing and fetched nothing comes here. The
// attach then lasts the goal and is dropped when the daemon says the goal is over — the bar goes with it —
// and the origin is remembered, so the next goal on that site presses for real from its first click instead
// of paying the wasted one (`pages.ts inject` reads it). The same attach is what hears a native dialog (T40,
// `dialogs.ts`): a box the plan says is coming, or a site remembered as one that froze on a box, attaches here
// before the first step.
import type { Answer, Box } from '../src/browser/protocol.js';
import { hasDebugger } from './can.js';

/** Where the remembered origins are kept: the extension's own storage, so a site that needed a real press
 *  still needs one after Chrome restarts. */
const KEY = 'briefy.trusted.origins';

const HALF = 2;
/** The protocol version `chrome.debugger` is attached with. */
const CDP = '1.3';

/** The tabs this extension is attached to, and nothing else: an attach nobody made is never detached, and a
 *  debugger another tool holds is not ours to drop. */
const attached = new Set<number>();

/** The tabs the daemon let go of, each until its next call: an attach still under way then has nobody left to drop it. */
const letGo = new Set<number>();
export const takenUp = (tabId: number): number => {
  letGo.delete(tabId);
  return tabId;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The tabs Briefy's debugger gave input that a browser counts as the user's — a press, a key, a touch, text, or page
 *  code run as a user's gesture — and so a page there may ask whether to leave it. A pointer moved over it is no such input.
 *  Kept in the session's storage, as Briefy's tabs are (`tabs.ts`): the close it is for may come after this worker
 *  started anew. */
const used = new Set<number>();
const USED = 'used';
let restored: Promise<void> | null = null;
const restore = (): Promise<void> => (restored ??= chrome.storage.session.get(USED).then((got: unknown) => {
  const list: unknown = isRecord(got) ? got[USED] : null;
  if (Array.isArray(list)) for (const tabId of list) if (typeof tabId === 'number') used.add(tabId);
}, () => undefined));
const keepUsed = (): void => { void restore().then(() => chrome.storage.session.set({ [USED]: [...used] })).catch(() => undefined); };
const ACTIVATING: Readonly<Record<string, readonly string[] | null>> = {
  'Input.dispatchMouseEvent': ['mousePressed'], 'Input.dispatchKeyEvent': ['keyDown', 'rawKeyDown', 'char'], 'Input.dispatchTouchEvent': ['touchStart'], 'Input.insertText': null,
};
/** One command sent through the debugger, kept where it was such input. */
export const gaveInput = (tabId: number, method: string, params: Readonly<Record<string, unknown>>): void => {
  const types = ACTIVATING[method];
  if (!used.has(tabId) && (types === null || types?.includes(String(params['type'])) === true || params['userGesture'] === true)) {
    used.add(tabId);
    keepUsed();
  }
};
export const hadInput = async (tabId: number): Promise<boolean> => {
  await restore();
  return used.has(tabId);
};

const origins = async (key: string): Promise<string[]> => {
  const got: unknown = await chrome.storage.local.get(key).catch(() => null);
  const list: unknown = isRecord(got) ? got[key] : null;
  return Array.isArray(list) ? list.filter((o): o is string => typeof o === 'string') : [];
};

/** The origin of a URL, or '' for a page that has none — a `chrome://` one, a blank one. */
const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

/** Whether a URL's site is among the origins kept under `key`. */
export const originRemembered = async (key: string, url: string): Promise<boolean> => {
  const origin = originOf(url);
  return origin === '' ? false : (await origins(key)).includes(origin);
};
/** The tab's site kept under `key`, once. */
export const rememberOrigin = async (key: string, tabId: number): Promise<void> => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const origin = originOf(tab?.url ?? '');
  const kept = await origins(key);
  if (origin === '' || kept.includes(origin)) return;
  await chrome.storage.local.set({ [key]: [...kept, origin] }).catch(() => undefined);
};

/** Whether a site is one that refused a script's click before. */
export const pressesForReal = (url: string): Promise<boolean> => originRemembered(KEY, url);
/** A site remembered as one that wants a real press. */
const remember = (tabId: number): Promise<void> => rememberOrigin(KEY, tabId);

/** The attach dropped, if this extension made it. Called when the goal ends and when the tab goes: a bar left
 *  across a user's own tab after Briefy has finished with it is Briefy's fault, not Chrome's. */
export const dropTrusted = async (tabId: number): Promise<void> => {
  if (!attached.has(tabId)) return;
  attached.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
};

/** The tab let go of, as the daemon lets go of it when a goal or a read is over: its attach dropped, and one still under
 *  way dropped as it comes. */
export const letGoOf = async (tabId: number): Promise<void> => {
  letGo.add(tabId);
  await dropTrusted(tabId);
};

/** Every attach dropped: nobody is left to say that a goal is over. */
export const dropEvery = async (): Promise<void> => {
  for (const tabId of attaching.keys()) letGo.add(tabId);
  await Promise.all([...attached].map(dropTrusted));
};

/** An earlier worker's attach outlives it: it would keep this one off the tab, and leave its bar there. The browser
 *  detaches only what this extension attached, so a tab another tool holds is left as it is. */
export const dropEarlier = async (): Promise<void> => {
  if (!hasDebugger()) return;
  const targets = await chrome.debugger.getTargets().catch(() => []);
  const held = targets.flatMap((t) => (t.attached && t.tabId !== undefined ? [t.tabId] : []));
  await Promise.all(held.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => undefined)));
};

/** How long the browser has for each part of an attach, well inside the time the daemon waits for the call. */
const PART_MS = 10_000;
const MS_PER_S = 1000;
/** Why a tab has no debugger: `no answer` where the browser let the attach run out of time, as a frozen page makes it. */
type Unattached = Extract<Answer, { of: 'error' }>;
class Late extends Error {}
const inTime = async (part: string, done: Promise<unknown>): Promise<void> => {
  let clock: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { clock = setTimeout(() => { reject(new Late(`the browser did not answer ${part} within ${String(PART_MS / MS_PER_S)} s`)); }, PART_MS); });
  await Promise.race([done, late]).finally(() => { clearTimeout(clock); });
};
const attach = async (tabId: number): Promise<Unattached | null> => {
  try {
    await inTime('attach', chrome.debugger.attach({ tabId }, CDP).then(() => { attached.add(tabId); }));
    await inTime('Page.enable', chrome.debugger.sendCommand({ tabId }, 'Page.enable'));
    return null;
  } catch (e: unknown) {
    // Another debugger — DevTools open on that tab, or another extension — holds it, and two cannot.
    return { of: 'error', code: e instanceof Late ? 'no answer' : 'no debugger', text: e instanceof Error ? e.message : String(e) };
  }
};
/** The attaches under way: two calls at once share one, since the browser refuses the second. */
const attaching = new Map<number, Promise<Unattached | null>>();

/** An attach that ends on a tab let go of meanwhile is dropped, and made again for work that came as it was. */
const attachKept = async (tabId: number): Promise<Unattached | null> => {
  const failed = await attach(tabId);
  if (failed !== null || !letGo.has(tabId)) return failed;
  await dropTrusted(tabId);
  return letGo.has(tabId) ? { of: 'error', code: 'no debugger', text: 'the work in this tab is over' } : attachKept(tabId);
};

/** The browser's own debugger on the tab, if it is not already: null or why not. The `Page` domain is on from
 *  the attach, so a native dialog (T40) is heard from the first step after it. */
export const attachedOn = async (tabId: number): Promise<Unattached | null> => {
  if (!hasDebugger()) return { of: 'error', code: 'no debugger', text: 'this browser has no debugger for Briefy\'s hands — the Chrome family has' };
  const underWay = attaching.get(tabId);
  if (underWay !== undefined) return underWay;
  if (attached.has(tabId)) return null;
  const made = attachKept(tabId).finally(() => { attaching.delete(tabId); });
  attaching.set(tabId, made);
  return made;
};
/** The same in words: '' or why not. */
export const attachFor = async (tabId: number): Promise<string> => (await attachedOn(tabId))?.text ?? '';

const mouse = (tabId: number, type: string, box: Box): Promise<unknown> =>
  chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
    type,
    x: box.x + box.w / HALF,
    y: box.y + box.h / HALF,
    button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mousePressed' ? 1 : 0,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  }).then(() => { gaveInput(tabId, 'Input.dispatchMouseEvent', { type }); });

/** One real press at the box's centre — or, for a `hover` (T41), the pointer moved there and nothing pressed —
 *  the attach made if this is the first. The box is in CSS pixels of the viewport, which is what
 *  `Input.dispatchMouseEvent` takes and what the mirror's boxes are. */
export const pressFor = async (tabId: number, box: Box | undefined, o: { readonly hover: boolean }): Promise<Answer> => {
  if (box === undefined) {
    await letGoOf(tabId);
    return { of: 'press', trusted: false };
  }
  const failed = await attachFor(tabId);
  if (failed !== '') return { of: 'press', trusted: false };
  const sent = o.hover ? mouse(tabId, 'mouseMoved', box) : mouse(tabId, 'mousePressed', box).then(() => mouse(tabId, 'mouseReleased', box));
  const pressed = await sent.then(() => true).catch(() => false);
  // Styles alone open a menu under the pointer on many sites: that says nothing of how the site takes a click.
  if (pressed && !o.hover) await remember(tabId);
  return { of: 'press', trusted: pressed };
};

/** The attach dropped with the tab it was on, whatever ends first. */
export const watchTrusted = (): void => {
  chrome.tabs.onRemoved.addListener((tabId) => {
    attached.delete(tabId);
    letGo.delete(tabId);
    void restore().then(() => { if (used.delete(tabId)) keepUsed(); });
  });
  // A user who closes the bar by hand detaches us; the set must not go on claiming the tab.
  if (!hasDebugger()) return;
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) attached.delete(source.tabId);
  });
};
