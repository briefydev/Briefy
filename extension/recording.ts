// Recording, on the worker's side (T7, D13): which origins and which tabs the recorder is in, put there when
// the daemon says `record` — into every tab of the user's on the origin that is open now, and into every one
// that commits there after — and taken out when it says so, when the tab closes, or when it leaves the origin.
// Briefy's own tabs, and those opened from them, are never recorded by origin: a session is the user's own visit,
// and a replay must not record itself. One is recorded by its id, while a session is replayed in it. What the recorder in the page sends up — its batches, and `settled` after
// a click — goes to the daemon as `recorded` messages, and beside the recorder's own events go the tab's facts
// as they are heard here, and a picture of the tab when pictures are wanted and the tab is the one on screen:
// custom events under the tags the daemon reads (`src/browser/rrweb.ts`). Nothing here retypes the wire.
import type { Answer, Call, Fact, FromExtension, Numbers } from '../src/browser/protocol.js';
import { installRecord } from './content-record.js';
import { inject } from './pages.js';
import { recordFacts } from './working.js';
import { isBriefys } from './tabs.js';

const TOP_FRAME = 0;
const VENDOR = 'vendor/rrweb-record.min.js';
/** A picture as the tab shows it, small enough to keep twenty of a session. */
const SHOT = { format: 'jpeg', quality: 60 } as const;
/** rrweb's custom event, and the tags the daemon reads beside the recorder's own — `protocol.ts TAG`, spelled
 *  here because the worker imports the contract's types and nothing else. */
const CUSTOM = 5;
const TAG = { fact: 'fact', shot: 'shot' } as const;

type Recorded = { readonly origin: string; readonly shots: boolean; readonly own: boolean };
type Send = (m: FromExtension) => void;

/** The origins on, with whether pictures are wanted; the tabs the recorder is in, by whose word. */
const origins = new Map<string, { readonly shots: boolean }>();
const tabs = new Map<number, Recorded>();
let numbers: Numbers | null = null;
let send: Send = () => undefined;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

const custom = (tag: string, payload: unknown): { readonly type: number; readonly data: unknown; readonly timestamp: number } => ({ type: CUSTOM, data: { tag, payload }, timestamp: Date.now() });
const said = (tabId: number, events: readonly { readonly type: number; readonly data: unknown; readonly timestamp: number }[], o: { readonly end: boolean }): void => {
  const r = tabs.get(tabId);
  if (r !== undefined) send({ type: 'recorded', tabId, origin: r.origin, events: [...events], end: o.end });
};

/** The recorder into a tab's document: the page's scripts first — the facts script says idle — then the vendored
 *  recorder, then the recorder's own. A page that takes no script is left alone. */
const start = async (tabId: number): Promise<void> => {
  if (numbers === null) return;
  recordFacts(tabId, { on: true });
  try {
    await inject(tabId);
    await chrome.scripting.executeScript({ target: { tabId }, files: [VENDOR], injectImmediately: true });
    await chrome.scripting.executeScript({ target: { tabId }, func: installRecord, args: [numbers.recordBatchMs, numbers.recordSplitMs], injectImmediately: true });
  } catch {
    return;
  }
};

/** A tab recorded no more, and its facts with it. */
const letGo = (tabId: number): void => {
  tabs.delete(tabId);
  recordFacts(tabId, { on: false });
};

/** The recorder out of a tab: the page told to stop — it flushes with `end` — or, when the page is gone, the end
 *  said from here. */
const stop = async (tabId: number): Promise<void> => {
  const got: unknown = await chrome.tabs.sendMessage(tabId, { type: 'stop' }).catch(() => null);
  if (!isRecord(got)) said(tabId, [], { end: true });
  letGo(tabId);
};

const tabsOn = async (origin: string): Promise<number[]> => (await chrome.tabs.query({})).flatMap((t) => (t.id !== undefined && !isBriefys(t.id) && originOf(t.url ?? '') === origin ? [t.id] : []));

/** One tab, Briefy's own, recorded by its id while a session is replayed in it — or let go. */
const byTab = async (tabId: number, o: { readonly on: boolean; readonly shots: boolean }): Promise<void> => {
  if (!o.on) {
    if (tabs.has(tabId)) await stop(tabId);
    return;
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  tabs.set(tabId, { origin: originOf(tab?.url ?? ''), shots: o.shots, own: true });
  await start(tabId);
};

/** Every tab of the user's on the origin, now and from here — or every one of them let go. */
const byOrigin = async (origin: string, o: { readonly on: boolean; readonly shots: boolean }): Promise<void> => {
  if (!o.on) {
    origins.delete(origin);
    for (const [tabId, r] of tabs) if (!r.own && r.origin === origin) await stop(tabId);
    return;
  }
  origins.set(origin, { shots: o.shots });
  for (const tabId of await tabsOn(origin)) {
    tabs.set(tabId, { origin, shots: o.shots, own: false });
    await start(tabId);
  }
};

/** The daemon gone: it names what it records again when it is back, and until then nothing is recorded. */
export const recordNothing = (): void => {
  origins.clear();
  for (const tabId of [...tabs.keys()]) {
    letGo(tabId);
    void chrome.tabs.sendMessage(tabId, { type: 'stop' }).catch(() => null);
  }
};

/** `record`: on or off, by origin or by tab. */
export const record = async (call: Extract<Call, { type: 'record' }>): Promise<Answer> => {
  if (call.tabId !== undefined) await byTab(call.tabId, call);
  else if (call.origin !== undefined) await byOrigin(call.origin, call);
  return { of: 'record', tabs: tabs.size };
};

/** A picture of the tab, when it is the one its window shows: the recorder cannot photograph a tab behind another. */
const shot = async (tabId: number): Promise<void> => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.active !== true) return;
  const data = await chrome.tabs.captureVisibleTab(tab.windowId, SHOT).catch(() => null);
  if (data !== null) said(tabId, [custom(TAG.shot, data)], { end: false });
};

/** A tab's document committed: a recorded tab on its origin gets the recorder again — a new document has none,
 *  and the session goes on; one that left its origin is over. */
const committed = (tabId: number, url: string): void => {
  const r = tabs.get(tabId);
  const origin = originOf(url);
  if (r === undefined) {
    const on = origins.get(origin);
    if (on === undefined || isBriefys(tabId)) return;
    tabs.set(tabId, { origin, shots: on.shots, own: false });
    void start(tabId);
    return;
  }
  if (r.own || origin === r.origin) {
    void start(tabId);
    return;
  }
  said(tabId, [], { end: true });
  letGo(tabId);
};

/** What the recorder in a page says: a batch of events, with `end` when its session is over; `settled` after
 *  a click, the cue for a picture when pictures are wanted. */
const fromPage = (tabId: number, m: Record<string, unknown>): void => {
  if (m['type'] === 'recorded' && Array.isArray(m['events']) && typeof m['end'] === 'boolean') said(tabId, m['events'].filter(isEvent), { end: m['end'] });
  if (m['type'] === 'settled' && tabs.get(tabId)?.shots === true) void shot(tabId);
};

/** The worker's ears: the recorder's batches and its `settled`, every commit, every tab that goes, the wire's
 *  numbers once said, and the facts heard for a recorded tab. */
export const installRecording = (o: { readonly send: Send }): { readonly welcomed: (n: Numbers) => void; readonly heard: (tabId: number, fact: Fact) => void } => {
  send = o.send;
  chrome.runtime.onMessage.addListener((m: unknown, sender) => {
    const tabId = sender.tab?.id;
    if (tabId !== undefined && isRecord(m) && tabs.has(tabId)) fromPage(tabId, m);
    return false;
  });
  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId === TOP_FRAME) committed(d.tabId, d.url);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!tabs.has(tabId)) return;
    said(tabId, [], { end: true });
    letGo(tabId);
  });
  return {
    welcomed: (n) => {
      numbers = n;
    },
    heard: (tabId, fact) => {
      if (tabs.has(tabId)) said(tabId, [custom(TAG.fact, fact)], { end: false });
    },
  };
};

/** An event as the recorder emits one: a type, its data, the clock. */
const isEvent = (v: unknown): v is { readonly type: number; readonly data: unknown; readonly timestamp: number } => isRecord(v) && typeof v['type'] === 'number' && typeof v['timestamp'] === 'number';
