// The frames of a watched tab (T38): the scripts go into every frame, each frame's mirror is told its number —
// the browser's own `frameId`, 0 for the top document — so its refs carry it (`f3.e7`) and the document above
// learns which `<iframe>` holds which; and what each frame did is kept by frame: when it last committed a
// document and finished loading one, and which step its runner was on. The daemon asks by number
// (`protocol.ts`: `frame` on `snapshot`, `get_text`, `run`); `pages.ts` answers from the frame named.
import type { Answer, Fact, Numbers } from '../src/browser/protocol.js';
import { installCode } from './content-code.js';
import { installFacts } from './content-facts.js';
import { installGuards } from './content-guards.js';
import { installFrame } from './content-frame.js';
import { installLook } from './content-look.js';
import { installMirror } from './content-mirror.js';
import { installPayment } from './content-payment.js';
import { installPlain } from './content-plain.js';
import { installRunner } from './content-runner.js';
import { installSettle } from './content-settle.js';
import { installTree } from './content-tree.js';
import { installTyping } from './content-typing.js';
import { installWords } from './content-words.js';

export const TOP_FRAME = 0;

/** Per tab and frame: when the frame last committed a document, when it finished loading one, and the step
 *  its runner was on last (`stepped`). */
const committed = new Map<string, number>();
const completed = new Map<string, number>();
const stepped = new Map<string, number>();
/** When a tab's error page came. */
const failed = new Map<string, number>();
/** Why a tab's document did not come, in the browser's own word: the request's, since the navigation's may be of the
 *  error page itself. */
const reasons = new Map<string, string>();
export const documentFailed = (tabId: number, why: string): void => { reasons.set(key(tabId, TOP_FRAME), why); };
/** Frames below the top document that are between the start of a navigation and its commit or its error: a
 *  frame on its way, whose new document has no scripts yet — a tree read now would list an empty box for it. */
const navigating = new Set<string>();
const key = (tabId: number, frameId: number): string => `${String(tabId)}:${String(frameId)}`;

export const frameNavigating = (tabId: number, frameId: number): void => { if (frameId !== TOP_FRAME) navigating.add(key(tabId, frameId)); };
/** A frame's new document committed. A frame below the top stays on its way until its scripts are in and it is
 *  named (`frameNamed`): a tree read between the two listed its iframe with no frame under it, `(closed)` — the
 *  cross-site frame E121 reads, at load 40 (2026-10-13). */
export const frameCommitted = (tabId: number, frameId: number): void => { committed.set(key(tabId, frameId), Date.now()); };
/** Off its way: named, or its navigation failed. */
export const frameNamed = (tabId: number, frameId: number): void => { navigating.delete(key(tabId, frameId)); };
/** How many of the tab's frames are on their way right now. */
export const framesPending = (tabId: number): number => [...navigating].filter((k) => k.startsWith(`${String(tabId)}:`)).length;
/** How long a tree waits for the frames on their way (T38) before it is read without them; polled at `FRAMES_POLL_MS`. */
export const FRAMES_WAIT_MS = 1000;
export const FRAMES_POLL_MS = 25;
export const frameCompleted = (tabId: number, frameId: number): void => { completed.set(key(tabId, frameId), Date.now()); };
export const steppedTo = (tabId: number, frameId: number, done: number): void => { stepped.set(key(tabId, frameId), done); };
export const steppedAt = (tabId: number, frameId: number): number => stepped.get(key(tabId, frameId)) ?? 0;
export const forgetTab = (tabId: number): void => {
  for (const m of [committed, completed, stepped, navigating, failed, reasons]) for (const k of m.keys()) if (k.startsWith(`${String(tabId)}:`)) m.delete(k);
};

/** How long a document that a step left is given to commit its next one and load it: a link to a slow site. */
export const LOAD_WAIT_MS = 10_000;
const LOAD_POLL_MS = 100;
/** The frame's next document, loaded: a commit after `since`, then loaded — the tab's `status` for the top
 *  document, the frame's own `onCompleted` below it — or false when none came within `LOAD_WAIT_MS`. */
export const loaded = async (tabId: number, frameId: number, since: number): Promise<boolean> => {
  const until = Date.now() + LOAD_WAIT_MS;
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab === null) return false;
    const done = frameId === TOP_FRAME ? tab.status === 'complete' : (completed.get(key(tabId, frameId)) ?? 0) > since;
    // An error page is no commit of its own: the failure that brought it says it came.
    if (Math.max(committed.get(key(tabId, frameId)) ?? 0, failed.get(key(tabId, frameId)) ?? 0) > since && done) return true;
    await new Promise((r) => setTimeout(r, LOAD_POLL_MS));
  }
  return false;
};

/** The page scripts into the frames named — every frame of the tab, or the ones listed: the facts script first, which counts
 *  a page's requests from the moment it is in and keeps what it says until its second call, the last here; the tree script (T39)
 *  and the frame script (T38), the look (T6), the payment script, the plain rows and the mirror first so no fact is posted before anyone listens, the words script (T46), the
 *  settle script (T45), the typing script (T41) and the runner beside them in the same world; the code names' half (T6) in the page's own.
 *  Each script installs itself once; a second injection into the same document leaves. A frame that takes no
 *  script — a `chrome://` page, a blank one — is an error the caller reads. `real` (T6 row 3): a site known to
 *  refuse a script's click gets a runner whose first click asks for a real press straight away. */
export const scriptsInto = async (tabId: number, frames: { readonly allFrames: true } | { readonly frameIds: readonly number[] }, n: Numbers, o: { readonly real: boolean }): Promise<void> => {
  const target = 'allFrames' in frames ? { tabId, allFrames: true } : { tabId, frameIds: [...frames.frameIds] };
  const real = o.real;
  await chrome.scripting.executeScript({ target, func: installFacts, args: [n.idleMs, n.settleMs, 'alone'], world: 'MAIN', injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installTree, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installFrame, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installLook, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installGuards, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installPayment, args: [n.paymentField, n.noPay], injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installPlain, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installMirror, args: [n.snapshotRefs, n.snapshotChars], injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installWords, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installSettle, args: [{ idleMs: n.idleMs, frames: n.settleFrames, ms: n.settleMs, optionsMs: n.optionsMs, answerMs: n.answerMs }], injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installTyping, injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installRunner, args: [n.waitMs, { ms: n.trustMs, real }], injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installCode, world: 'MAIN', injectImmediately: true });
  await chrome.scripting.executeScript({ target, func: installFacts, args: [n.idleMs, n.settleMs], world: 'MAIN', injectImmediately: true });
};

/** Every frame below the top document, as the browser lists them now — the ones showing the browser's own error
 *  page left out: no script goes in there, and asking costs a wait. */
export const framesBelow = async (tabId: number): Promise<readonly number[]> => {
  const all = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  return (all ?? []).filter((f) => f.frameId !== TOP_FRAME && f.documentLifecycle === 'active' && !f.errorOccurred).map((f) => f.frameId);
};

/** Each frame's mirror told its number (T38): it gives its refs the number and says it up to the document above,
 *  so that one's iframe rows carry `holds`. A frame with no mirror — one the scripts could not go into — does
 *  not answer, and is nobody's: its iframe row stays without `holds`, and the daemon lists it `(closed)`. */
export const nameFrames = async (tabId: number, frameIds: readonly number[]): Promise<void> => {
  await Promise.all(frameIds.map((frameId) => chrome.tabs.sendMessage(tabId, { type: 'frame', id: frameId }, { frameId }).catch(() => null)));
};

/** How long the commit of a frame's next document may be heard after the one before it stopped answering. */
const LEFT_GRACE_MS = 1000;
/** Whether the frame's document went for another since then. False at once where the tab or the frame itself is gone. */
const replaced = async (tabId: number, frameId: number, since: number): Promise<boolean> => {
  const until = Date.now() + LEFT_GRACE_MS;
  for (;;) {
    if ((committed.get(key(tabId, frameId)) ?? 0) >= since) return true;
    const isThere = (await chrome.tabs.get(tabId).catch(() => null)) !== null && (frameId === TOP_FRAME || (await framesBelow(tabId)).includes(frameId));
    if (!isThere || Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, FRAMES_POLL_MS));
  }
};
/** What the browser says it shows where no script of ours answers: its error page, or a page that takes none. The failure
 *  stands where the tab is gone. */
const unread = async (tabId: number, failure: Answer): Promise<Answer> => {
  const top = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null))?.find((f) => f.frameId === TOP_FRAME);
  if (top === undefined) return failure;
  return { of: 'snapshot', refs: [], text: '', more: 0, url: top.url, document: `unread ${top.documentId}`, unread: top.errorOccurred ? (reasons.get(key(tabId, TOP_FRAME)) ?? 'no reason given') : '' };
};
/** The page read, with the browser's own name for the load it is of. Loading the extension again starts its scripts anew
 *  in the same page and leaves that name as it was. None is said where another document came meanwhile. */
const ofLoad = async (tabId: number, since: number, got: Extract<Answer, { of: 'snapshot' }>): Promise<Answer> => {
  const top = await chrome.webNavigation.getFrame({ tabId, frameId: TOP_FRAME }).catch(() => null);
  const isAnother = (committed.get(key(tabId, TOP_FRAME)) ?? 0) >= since;
  return top?.documentId === undefined || isAnother ? got : { ...got, load: top.documentId };
};
const isGone = (a: Answer): boolean => a.of === 'error' && (a.code === 'no tab' || a.code === 'no frame');
/** A question to a frame's document that changes nothing: one the document took with it as it left is asked of the
 *  document that came, once that has loaded, for as long as a page is given to load. */
export const readOf = async (call: { readonly type: 'snapshot' | 'get_text'; readonly tabId: number; readonly frame?: number | undefined }, ask: () => Promise<Answer>): Promise<Answer> => {
  const until = Date.now() + LOAD_WAIT_MS, { tabId, frame = TOP_FRAME } = call;
  for (;;) {
    const since = Date.now(), got = await ask();
    if (!isGone(got)) return got.of === 'snapshot' && frame === TOP_FRAME ? ofLoad(tabId, since, got) : got;
    if (Date.now() >= until || !(await replaced(tabId, frame, since))) return frame === TOP_FRAME && call.type === 'snapshot' ? unread(tabId, got) : got;
    await loaded(tabId, frame, since - 1);
  }
};
/** A frame's navigation that failed. Where the browser's error page came of it, and not a page that stayed, the facts it
 *  has no script to say: that one takes none, though the page before it did. */
export const frameFailed = async (d: { readonly tabId: number; readonly frameId: number; readonly url: string }): Promise<readonly Fact[]> => {
  frameNamed(d.tabId, d.frameId);
  if (d.frameId !== TOP_FRAME) return [];
  const isStanding = await chrome.scripting.executeScript({ target: { tabId: d.tabId }, func: () => true, injectImmediately: true }).then(() => true, () => false);
  if (isStanding) return [];
  failed.set(key(d.tabId, TOP_FRAME), Date.now());
  return [{ kind: 'route', data: { url: d.url } }, { kind: 'loaded', data: { url: d.url } }];
};
