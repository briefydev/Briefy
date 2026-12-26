// Native dialogs (T40): `alert`, `confirm`, `prompt` and the "leave this page?" of a `beforeunload` handler
// freeze the tab until they are answered — the runner sits behind the box and a `run` would wait its whole
// timeout for nothing. Only the browser itself can hear one: the debugger the real press attaches
// (`trusted.ts`) says `Page.javascriptDialogOpening`, and `Page.handleJavaScriptDialog` answers it — as the
// plan's own `dialog` step says, standing for the program under way, or by the defaults: an alert and a
// leave-page box accepted, a confirm and a prompt dismissed, so nothing is agreed to that nobody asked for.
// Each box is two facts, as it opens and as it is answered, so the validator sees it. A tab with no attach
// says so itself (`content-frame.ts`): `pages.ts` fails the run when it has not answered past its budget, reloads the tab —
// a navigation from outside cancels the box (measured) — and remembers the site here, so the next goal on
// it attaches before its first step, as a site that wants a real press does (T6 row 3).
// The daemon spells the same defaults and facts in `src/browser/dialogs.ts`; this file cannot import it.
import type { DialogAnswer, DialogKind, Fact, Step } from '../src/browser/protocol.js';
import { attachFor, originRemembered, rememberOrigin } from './trusted.js';
import { hasDebugger } from './can.js';
import { TOP_FRAME } from './frames.js';

/** Where the sites that froze on a box are kept: the extension's own storage, across Chrome restarts. */
const KEY = 'briefy.dialogs.origins';
/** How a box is answered with no step saying otherwise (T40 row 2). */
const DEFAULT_ANSWER: Readonly<Record<DialogKind, DialogAnswer>> = { alert: 'accept', beforeunload: 'accept', confirm: 'dismiss', prompt: 'dismiss' };

export type DialogStep = Extract<Step, { step: 'dialog' }>;
/** Per tab: the step standing for the program under way, and how many boxes have opened on the tab. */
const standing = new Map<number, DialogStep>();
const opened = new Map<number, number>();

/** The documents, by tab and frame, that said a native box opened in them and not yet that it is over. */
const boxed = new Map<string, number>();
/** Whether a native box stands in the tab by its page's own word, heard with no attach. */
export const boxStands = (tabId: number): boolean => [...boxed.values()].includes(tabId);
const watchBoxes = (): void => {
  const key = (tabId: number, frameId: number | undefined): string => `${String(tabId)}:${String(frameId ?? TOP_FRAME)}`;
  chrome.runtime.onMessage.addListener((m: unknown, sender) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined || !isRecord(m) || m['type'] !== 'box') return false;
    if (m['how'] === 'opens') boxed.set(key(tabId, sender.frameId), tabId);
    else boxed.delete(key(tabId, sender.frameId));
    return false;
  });
  const forget = (tabId: number): void => { for (const [k, id] of boxed) if (id === tabId) boxed.delete(k); };
  // A new top document takes every frame below the old one with it.
  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId === TOP_FRAME) forget(d.tabId);
    else boxed.delete(key(d.tabId, d.frameId));
  });
  chrome.tabs.onRemoved.addListener(forget);
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** The kind the event names, or null for one that is none of the four. */
const kindOf = (v: unknown): DialogKind | null => (v === 'alert' || v === 'confirm' || v === 'prompt' || v === 'beforeunload' ? v : null);

/** Whether a site is one that froze on a box before: attached before the first step from then on. */
export const hearsDialogs = (url: string): Promise<boolean> => originRemembered(KEY, url);
/** The tab's site remembered as one that froze on a box. */
export const rememberDialogs = (tabId: number): Promise<void> => rememberOrigin(KEY, tabId);

/** The step standing for the program about to run in the tab, or none: what the next box is answered with.
 *  With a step, the tab is attached now — the plan says a box is coming. */
export const standFor = async (tabId: number, step: DialogStep | null): Promise<void> => {
  if (step === null) standing.delete(tabId);
  else {
    standing.set(tabId, step);
    await attachFor(tabId);
  }
};
/** How many boxes have opened on the tab so far: a run compares before and after (`pages.ts`). */
export const boxesOn = (tabId: number): number => opened.get(tabId) ?? 0;

/** A program cut at its first `dialog` step: the steps before it — the ones the runner is handed, with that
 *  step standing — the step itself, and the rest. */
export const splitAtDialog = (steps: readonly Step[]): { readonly before: readonly Step[]; readonly dialog: DialogStep | null; readonly rest: readonly Step[] } => {
  const at = steps.findIndex((s) => s.step === 'dialog');
  if (at === -1) return { before: steps, dialog: null, rest: [] };
  const found = steps[at];
  return { before: steps.slice(0, at), dialog: found?.step === 'dialog' ? found : null, rest: steps.slice(at + 1) };
};

/** The box answered: the standing step's word, consumed, else the default of its kind; the two facts pushed. */
const answer = async (tabId: number, kind: DialogKind, text: string, pushed: (tabId: number, fact: Fact) => void): Promise<void> => {
  opened.set(tabId, boxesOn(tabId) + 1);
  pushed(tabId, { kind: 'dialog', data: { open: true, text, native: true, kind } });
  const step = standing.get(tabId) ?? null;
  standing.delete(tabId);
  const said = step?.answer ?? DEFAULT_ANSWER[kind];
  const params = { accept: said === 'accept', ...(kind === 'prompt' && said === 'accept' && step?.text !== undefined ? { promptText: step.text } : {}) };
  await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', params).catch(() => undefined);
  pushed(tabId, { kind: 'dialog', data: { open: false, text, native: true, kind, answer: said } });
};

/** Every box on a tab this extension is attached to, answered as it opens. */
export const watchDialogs = (pushed: (tabId: number, fact: Fact) => void): void => {
  watchBoxes();
  // A browser with no debugger (Firefox, Safari) hears no box this way: its boxes take their defaults.
  if (hasDebugger()) {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (method !== 'Page.javascriptDialogOpening' || source.tabId === undefined || !isRecord(params)) return;
      const kind = kindOf(params['type']);
      if (kind === null) return;
      void answer(source.tabId, kind, typeof params['message'] === 'string' ? params['message'] : '', pushed);
    });
  }
  chrome.tabs.onRemoved.addListener((tabId) => {
    standing.delete(tabId);
    opened.delete(tabId);
  });
};
