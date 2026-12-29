// The browser's own hands, for the daemon: one command on the debugger attached to the tab — the attach a real press
// makes (`trusted.ts`), bar and all, dropped with the goal — and, when asked, the event it leads to, armed before the
// command goes so it cannot be missed (the file picker a press opens). What the commands are — a pointer held along a
// path, keys, the wheel, files into a picker or dropped, a paste, code in the page — is the daemon's
// (`src/browser/hand-acts.ts`), made once for this backend and the daemon's own Chrome alike. Only the four domains a
// hand needs pass (`CDP_DOMAINS`): never the browser's cookies, storage or network.
import type { Answer } from '../src/browser/protocol.js';
import { wakeIfHidden } from './awake.js';
import { hasDebugger } from './can.js';
import { earFor } from './heard.js';
import { attachFor } from './trusted.js';

/** `CDP_DOMAINS` in `protocol.ts`, which the worker cannot import: the contract test holds the two the same. */
const DOMAINS: readonly string[] = ['Input', 'DOM', 'Page', 'Runtime'];

type Params = Record<string, unknown>;
const isRecord = (v: unknown): v is Params => typeof v === 'object' && v !== null;

/** The event a command asked to wait for on the tab, listened for from the moment this is called; none asked, none heard. */
const heard = (tabId: number, wait: { readonly event: string; readonly ms: number } | undefined): { readonly event: () => Promise<Params | null>; readonly end: () => void } => {
  if (wait === undefined) return { event: () => Promise.resolve(null), end: () => undefined };
  const ear = earFor<Params>((hear) => {
    const l = (source: chrome.debugger.Debuggee, method: string, params?: object): void => {
      if (source.tabId === tabId && method === wait.event) hear(isRecord(params) ? params : {});
    };
    chrome.debugger.onEvent.addListener(l);
    return () => { chrome.debugger.onEvent.removeListener(l); };
  });
  return { event: () => ear.within(wait.ms), end: ear.end };
};

/** One command on the tab's debugger, and the event waited for with it. */
export const debugCall = async (tabId: number, method: string, params: Params, wait: { readonly event: string; readonly ms: number } | undefined): Promise<Answer> => {
  if (!DOMAINS.includes(method.split('.')[0] ?? '')) return { of: 'error', code: 'refused', text: `${method} is not a hand's` };
  // Firefox and Safari carry no debugger: the hands are the Chrome family's, and the daemon is told so.
  if (!hasDebugger()) return { of: 'error', code: 'no debugger', text: 'this browser has no debugger for Briefy\'s hands — the Chrome family has' };
  const failed = await attachFor(tabId);
  if (failed !== '') return { of: 'error', code: 'no debugger', text: failed };
  // A hidden page's own timers may stand still, and code run in it with them; after a restart no read has woken it yet.
  // The attach comes first: a page stopped by a dialog answers nothing until that is heard.
  if (method.startsWith('Runtime.')) await wakeIfHidden(tabId);
  const ear = heard(tabId, wait);
  try {
    const result: unknown = await chrome.debugger.sendCommand({ tabId }, method, params);
    return { of: 'cdp', result: isRecord(result) ? result : {}, event: await ear.event() };
  } catch (e: unknown) {
    ear.end();
    return { of: 'error', code: 'cdp', text: e instanceof Error ? e.message : String(e) };
  }
};
