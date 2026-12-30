// The extension's service worker (T3, D1): the daemon's end of a paired Chrome. It keeps one WebSocket open to
// `ws://127.0.0.1:<port>/browser`, proved both ways with the token the browser handed it and never sending it
// (`handshake.ts`; T33: the key asked of the native messaging host the daemon registered, kept in storage as the
// fallback for a host that answers nothing), says `hello` with the tab list,
// answers every `ping` with `pong` and the tabs again, and pushes `tabs` when one opens or closes between beats. The
// beat is what keeps this worker alive: Chrome ≥ 116 extends a service worker while its socket is talking, and
// idles it out after thirty seconds of silence. Gone, it comes back by itself — a reconnect with backoff from one
// second to thirty, and an alarm every half minute for the case where Chrome had already put the worker to sleep
// while the daemon was down. The daemon's calls (T4) — `snapshot`, `get_text`, `navigate` — are answered under
// their id by `pages.ts`, and the facts a watched tab pushes go out as they come. Nothing here retypes the wire:
// the shapes are `src/browser/protocol.ts`'s. The side panel (T10, `panel.ts`) holds a socket of its own to the
// daemon's front door; what the worker does for it is find "this tab" (`context.ts`).
import type { Box, Call, Fact, FromExtension, Step, Tab, ToExtension, ToHost } from '../src/browser/protocol.js';
import { agree, agreed, isAgreeing } from './agreed.js';
import { installContext } from './context.js';
import { watchDialogs } from './dialogs.js';
import { handle, watchCommits, welcomed } from './pages.js';
import { isWorked, opened, restAll, savedFrom } from './working.js';
import { watchDownloads, watchOpened } from './opened.js';
import { adoptTabs, answersTabs, isLedAtWork, isMine, keepFor } from './tabs.js';
import { browserName, hasDownloads } from './can.js';
import { installRecording, record } from './recording.js';
import { dropEarlier, watchTrusted } from './trusted.js';
import { sleepAll, watchAwake } from './awake.js';
import { openDoor } from './handshake.js';

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const DOUBLE = 2;
/** Chrome's floor for a periodic alarm is half a minute (120+). */
const RETRY_ALARM = 'briefy-reconnect';
const RETRY_MINUTES = 0.5;
/** Tab events come in bursts — a page load fires several — so the list is pushed once per burst. */
const PUSH_DEBOUNCE_MS = 200;
const NO_TAB = -1;
/** The daemon's host, by the name it is registered under (`protocol.ts HOST_NAME`; the wire's types are all this
 *  file imports, so the word is spelled here as `/browser` is). */
const HOST = 'com.briefy.daemon';

type Paired = { readonly port: number; readonly token: string };
type LinkState = 'connected' | 'disconnected' | 'not paired';

let socket: WebSocket | null = null;
/** The key the open socket was made with: a storage change to the same key is this worker's own write on its
 *  way to the socket, not a new pairing (measured 2026-09-20: two sessions said hello). */
let current: Paired | null = null;
/** A connect between its ask of the host and its socket, for the same reason. */
let connecting = false;
/** The socket `hello` has gone out on: nothing else is said on a socket before it (2026-09-24). A focus change right
 *  after the socket opened sent `focused` ahead of the greeting, and the daemon closes a session whose first word is
 *  not `hello` — the reload that connected, dropped and connected again. */
let greeted: WebSocket | null = null;
/** When this worker started: said in `hello`, so the daemon's log tells a restarted worker from a reconnect. */
const STARTED = Date.now();
/** What started it, for the same log line: a plain start unless the browser says otherwise, which it does before the
 *  daemon's door has answered. */
let woke = 'started anew';
/** An extension loaded by hand and loaded again is an update to the version it had. */
const wokeBy = ({ reason, previousVersion }: chrome.runtime.InstalledDetails): string => {
  if (reason === 'update') return previousVersion === chrome.runtime.getManifest().version ? 'loaded again' : 'updated';
  return reason === 'install' ? 'installed' : 'the browser was updated';
};
let backoffMs = BACKOFF_MIN_MS;
let retry: ReturnType<typeof setTimeout> | null = null;
let push: ReturnType<typeof setTimeout> | null = null;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** A step as the daemon sent it: parsed with the contract there, carried whole here. */
const isStep = (v: unknown): v is Step => isRecord(v) && typeof v['step'] === 'string';
/** A box to clip (T6): four numbers, as the contract has them. */
const isBox = (v: unknown): v is Box => isRecord(v) && typeof v['x'] === 'number' && typeof v['y'] === 'number' && typeof v['w'] === 'number' && typeof v['h'] === 'number';

/** The open tabs, to be counted: no address or title goes with them. Briefy asks a tab it works in for those, and they
 *  are empty here, not absent, for an older Briefy that drops a message without them. */
const tabsNow = async (): Promise<Tab[]> => (await chrome.tabs.query({})).map(({ id = NO_TAB, windowId }) => ({ id, url: '', title: '', windowId, briefy: isMine(id), ...(isLedAtWork(id) ? { led: true } : {}) }));

const pairedOf = (got: unknown): Paired | null => {
  if (!isRecord(got)) return null;
  const port = got['port'];
  const token = got['token'];
  return typeof port === 'number' && typeof token === 'string' && token !== '' ? { port, token } : null;
};

/** What the browser last kept, or null on a Chrome no host has ever answered. */
const kept = async (): Promise<Paired | null> => pairedOf(await chrome.storage.local.get(['port', 'token']));

/** The key asked of the daemon's host (T33): the port and the token, or the word on why not — no host registered
 *  in this browser, the daemon not up. The word is kept for the options page. */
const fromHost = async (): Promise<Paired | null> => {
  const ask: ToHost = { type: 'key' };
  const answer: unknown = await chrome.runtime.sendNativeMessage(HOST, ask).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  const key = pairedOf(answer);
  await chrome.storage.local.set({ host: key === null ? (isRecord(answer) && typeof answer['error'] === 'string' ? answer['error'] : 'no answer') : '' });
  return key;
};

/** The key: the host's word first, and what the browser kept when the host has none. A key the host gave is
 *  kept — only when it changed, since a change is what `repaired` listens for. */
const paired = async (): Promise<Paired | null> => {
  const was = await kept();
  const now = await fromHost();
  if (now === null) return was;
  if (was?.port !== now.port || was.token !== now.token) await chrome.storage.local.set(now);
  return now;
};

/** The link's state, kept where the options page reads it. */
const said = (state: LinkState, tabs: number): Promise<void> => chrome.storage.local.set({ link: { state, tabs, at: Date.now() } });

/** The calls on a tab's picture (T7, T11): its viewport sized, or the tab captured. */
const onPicture = (p: Record<string, unknown>, id: number, tabId: number): Call | null => {
  if (p['type'] === 'viewport' && typeof p['width'] === 'number' && typeof p['height'] === 'number') return { type: 'viewport', id, tabId, width: p['width'], height: p['height'] };
  if (p['type'] === 'press') return { type: 'press', id, tabId, ...(isBox(p['box']) ? { box: p['box'] } : {}), ...(p['hover'] === true ? { hover: true } : {}) };
  return p['type'] === 'capture' ? { type: 'capture', id, tabId, ...(Array.isArray(p['clips']) ? { clips: p['clips'].filter(isBox) } : {}) } : onDebugger(p, id, tabId);
};

/** `cdp` (2026-09-24): one command on the tab's debugger for the daemon's hands, and the event to wait for. */
const onDebugger = (p: Record<string, unknown>, id: number, tabId: number): Call | null => {
  if (p['type'] !== 'cdp' || typeof p['method'] !== 'string') return null;
  const w = p['wait'];
  const wait = isRecord(w) && typeof w['event'] === 'string' && typeof w['ms'] === 'number' ? { wait: { event: w['event'], ms: w['ms'] } } : {};
  return { type: 'cdp', id, tabId, method: p['method'], ...(isRecord(p['params']) ? { params: p['params'] } : {}), ...wait };
};

/** A malformed binding must reject the call, never turn it into an unbound legacy action. */
const isObservations = (v: unknown): v is Record<string, string> => isRecord(v) && !Array.isArray(v) && Object.values(v).every((token) => typeof token === 'string');
const observationFields = (p: Record<string, unknown>): Pick<Extract<Call, { type: 'run' }>, 'observations'> | null => {
  if (p['type'] !== 'snapshot' && p['type'] !== 'run') return {};
  const observations = p['observations'];
  return observations === undefined ? {} : isObservations(observations) ? { observations } : null;
};

/** What a snapshot is asked for besides the controls. */
const wordsOf = (p: Record<string, unknown>): Pick<Extract<Call, { type: 'snapshot' }>, 'plain' | 'whole' | 'find'> => ({ ...(p['plain'] === true ? { plain: true } : {}), ...(p['whole'] === true ? { whole: true } : {}), ...(typeof p['find'] === 'string' ? { find: p['find'] } : {}) });

/** The calls on a tab: `snapshot`, `get_text`, `run` (T5) — each needs the tab it is about. */
const onTab = (p: Record<string, unknown>, id: number, tabId: number): Call | null => {
  // Which frame's mirror or runner (T38): the top document's when the call names none.
  const frame = typeof p['frame'] === 'number' ? { frame: p['frame'] } : {};
  const observations = observationFields(p);
  if (observations === null) return null;
  if (p['type'] === 'snapshot' && (p['filter'] === 'interactive' || p['filter'] === 'all')) return { type: 'snapshot', id, tabId, filter: p['filter'], ...wordsOf(p), ...frame, ...observations };
  if (p['type'] === 'get_text') return { type: 'get_text', id, tabId, ...frame };
  if (p['type'] === 'run' && Array.isArray(p['steps'])) return { type: 'run', id, tabId, steps: p['steps'].filter(isStep), ...frame, ...observations };
  return onPicture(p, id, tabId);
};

/** A request as the daemon lists one to replay: its URL. */
const isRequest = (v: unknown): v is { readonly url: string } => isRecord(v) && typeof v['url'] === 'string';

/** `record` (T7): on or off, by origin or by tab, with or without pictures. */
const recordOf = (p: Record<string, unknown>, id: number): Call | null => {
  const tabId = p['tabId'];
  const origin = p['origin'];
  if (typeof p['on'] !== 'boolean' || typeof p['shots'] !== 'boolean') return null;
  return { type: 'record', id, on: p['on'], shots: p['shots'], ...(typeof tabId === 'number' ? { tabId } : {}), ...(typeof origin === 'string' ? { origin } : {}) };
};

/** A call off the wire, or null: the daemon says each with an id and a tab, `navigate` a tab or none, `replay`
 *  (T8) no tab at all, `record` (T7) a tab or an origin. */
/** `navigate`: a tab or none, and (T42) the caller whose tab a nameless one lands in. */
const navigateOf = (p: Record<string, unknown>, id: number, url: string): Call => ({ type: 'navigate', id, url, ...(typeof p['tabId'] === 'number' ? { tabId: p['tabId'] } : {}), ...(typeof p['caller'] === 'string' ? { caller: p['caller'] } : {}), ...(p['show'] === true ? { show: true } : {}) });
const callOf = (p: Record<string, unknown>, id: number): Call | null => {
  const tabId = p['tabId'];
  const withTab = typeof tabId === 'number';
  if (p['type'] === 'navigate' && typeof p['url'] === 'string') return navigateOf(p, id, p['url']);
  if (p['type'] === 'close') return { type: 'close', id, ...(withTab ? { tabId } : {}), ...(typeof p['caller'] === 'string' ? { caller: p['caller'] } : {}) };
  if (p['type'] === 'replay' && Array.isArray(p['requests'])) return { type: 'replay', id, requests: p['requests'].filter(isRequest) };
  if (p['type'] === 'record') return recordOf(p, id);
  return withTab ? onTab(p, id, tabId) : null;
};

const isInUse = (v: unknown): v is { readonly tabId: number; readonly caller: string } => isRecord(v) && typeof v['tabId'] === 'number' && typeof v['caller'] === 'string';
/** The daemon's word once per session: the wire's numbers, and the tabs it works in. */
const NUMBERS = ['idleMs', 'snapshotRefs', 'snapshotChars', 'waitMs', 'replayChars', 'recordBatchMs', 'recordSplitMs', 'trustMs', 'settleFrames', 'settleMs', 'optionsMs'] as const;
const welcomeOf = (p: Record<string, unknown>): ToExtension | null => {
  const read: Partial<Record<(typeof NUMBERS)[number], number>> = {};
  for (const k of NUMBERS) {
    const v = p[k];
    if (typeof v !== 'number') return null;
    read[k] = v;
  }
  const n = (k: (typeof NUMBERS)[number]): number => read[k] ?? 0;
  // A Briefy from before this number says none, and its waits stay as they were.
  const { paymentField, noPay, answerMs = 0 } = p;
  if (typeof paymentField !== 'string' || typeof noPay !== 'string' || typeof answerMs !== 'number') return null;
  return { type: 'welcome', ...(Array.isArray(p['inUse']) ? { inUse: p['inUse'].filter(isInUse) } : {}), paymentField, noPay, idleMs: n('idleMs'), snapshotRefs: n('snapshotRefs'), snapshotChars: n('snapshotChars'), waitMs: n('waitMs'), replayChars: n('replayChars'), recordBatchMs: n('recordBatchMs'), recordSplitMs: n('recordSplitMs'), trustMs: n('trustMs'), settleFrames: n('settleFrames'), settleMs: n('settleMs'), optionsMs: n('optionsMs'), answerMs };
};

const parsedOf = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isRecord(parsed) ? parsed : null;
};

const messageOf = (raw: unknown): ToExtension | null => {
  const parsed = parsedOf(raw);
  if (parsed === null) return null;
  if (parsed['type'] === 'ping' && typeof parsed['t'] === 'number') return { type: 'ping', t: parsed['t'] };
  if (parsed['type'] === 'reload') return { type: 'reload' };
  if (parsed['type'] === 'welcome') return welcomeOf(parsed);
  if (parsed['type'] === 'error' && typeof parsed['code'] === 'string' && typeof parsed['text'] === 'string') return { type: 'error', code: parsed['code'], text: parsed['text'] };
  return typeof parsed['id'] === 'number' ? callOf(parsed, parsed['id']) : null;
};

/** Whether a window of this browser is the one in front: the browser the person is in now. */
const inFront = async (): Promise<boolean> => (await chrome.windows.getLastFocused().catch(() => null))?.focused === true;

const send = (m: FromExtension): void => {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (m.type === 'hello') greeted = socket;
  else if (greeted !== socket) return;
  socket.send(JSON.stringify(m));
};

const answer = async (t: number): Promise<void> => {
  const tabs = await tabsNow();
  send({ type: 'pong', t, tabs });
  await said('connected', tabs.length);
};

const pushTabs = (): void => {
  if (push !== null) clearTimeout(push);
  push = setTimeout(() => {
    push = null;
    void tabsNow().then((tabs) => {
      send({ type: 'tabs', tabs });
    });
  }, PUSH_DEBOUNCE_MS);
};

const schedule = (): void => {
  if (retry !== null) return;
  retry = setTimeout(() => {
    retry = null;
    void connect();
  }, backoffMs);
  backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * DOUBLE);
};

/** A word of the daemon's, once its door proved itself: a beat, the numbers, or a call answered under its id. */
const obey = (e: MessageEvent): void => {
  const m = messageOf(e.data);
  if (m === null) return;
  if (m.type === 'ping') void answer(m.t);
  else if (m.type === 'reload') chrome.runtime.reload();
  else if (m.type === 'welcome') {
    welcomed(m);
    keepFor(m.inUse ?? []);
    recording.welcomed(m);
  } else if (m.type === 'record') void record(m).then((a) => { send({ type: 'answer', id: m.id, answer: a }); });
  else if (m.type !== 'error') void handle(m).then((a) => { send({ type: 'answer', id: m.id, answer: a }); });
};

/** Nobody to say a goal is over: the work ends in every tab, and each woken for one sleeps now (`awake.ts`). */
const linkGone = (): void => {
  restAll();
  void sleepAll();
};

const connect = async (): Promise<void> => {
  if (socket !== null || connecting) return;
  connecting = true;
  let p: Paired | null;
  try {
    if (!(await agreed())) return;
    p = await paired();
  } finally {
    connecting = false;
  }
  if (p === null) {
    // No key yet — the daemon not up, the host slow on a cold start — is retried on the same backoff as a
    // dropped socket, not left to the half-minute alarm: `briefy` started after Chrome connects in seconds.
    await said('not paired', 0);
    schedule();
    return;
  }
  // Nothing is said or obeyed on the socket until its door proved it is the daemon's (security pass 2026-09-25): a
  // program of another account on the kept port, while the daemon is down, hears one nonce.
  const { ws, proof } = openDoor('/browser', p);
  socket = ws;
  current = p;
  void proof.then((mine) => {
    if (mine === null || socket !== ws) return;
    ws.onmessage = obey;
    // The tabs of Briefy's from before this worker started are said as its own, and are free of its debugger, so a goal
    // can go on in one.
    void adopted.then(tabsNow).then((tabs) => {
      backoffMs = BACKOFF_MIN_MS;
      const { version, version_name: build } = chrome.runtime.getManifest();
      void inFront().then((focused) => { send({ type: 'hello', proof: mine, version, ...(build === undefined ? {} : { build }), tabs, focused, browser: browserName(), started: STARTED, woke, can: ['acts', ...(hasDownloads() ? ['downloads'] : [])] }); });
      return said('connected', tabs.length);
    });
  });
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    current = null;
    linkGone();
    void said('disconnected', 0);
    schedule();
  };
  ws.onerror = () => {
    ws.close();
  };
};

/** A new pairing, or a new port: the old socket is dropped and the new door tried at once. The key the socket
 *  already runs on, written again, is nothing new. */
const sameKey = (changes: Record<string, chrome.storage.StorageChange>): boolean => {
  if (current === null) return false;
  const port: unknown = changes['port']?.newValue ?? current.port;
  const token: unknown = changes['token']?.newValue ?? current.token;
  return port === current.port && token === current.token;
};
const repaired = (changes: Record<string, chrome.storage.StorageChange>): void => {
  if (sameKey(changes)) return;
  const old = socket;
  socket = null;
  current = null;
  if (old !== null) linkGone();
  old?.close();
  backoffMs = BACKOFF_MIN_MS;
  void connect();
};

/** The one page that says what the extension reads, opened after an install, and after an update of one that never
 *  connected. Firefox forgets what a temporary add-on kept each time it closes: that one, loaded by hand, is not asked
 *  about at every start. */
const firstRun = async (installed: chrome.runtime.InstalledDetails): Promise<void> => {
  if (Reflect.get(installed, 'temporary') === true) await agree();
  else if ((installed.reason === 'install' || installed.reason === 'update') && !(await agreed())) await chrome.runtime.openOptionsPage();
  await connect();
};
chrome.runtime.onInstalled.addListener((installed) => {
  woke = wokeBy(installed);
  void firstRun(installed);
});
chrome.runtime.onStartup.addListener(() => {
  woke = 'the browser started';
  void connect();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (isAgreeing(changes, area)) void connect();
  if (area === 'local' && ('token' in changes || 'port' in changes)) repaired(changes);
});
chrome.tabs.onCreated.addListener(pushTabs);
// The person came to this browser: with Briefy in two, this one is driven from now. A focus leaving for another app
// says nothing.
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  void tabsNow().then((tabs) => { send({ type: 'focused', tabs }); });
});
chrome.tabs.onRemoved.addListener(pushTabs);
const recording = installRecording({ send });
// The side panel's ways in (T10): the toolbar button, the right-click menu, and "this tab" asked from the panel.
installContext();
answersTabs();
// A debugger attached for a real press (T6 row 3) never outlives the tab it is on.
watchTrusted();
// A tab woken while Briefy works in it (`awake.ts`) is asleep once its attach goes.
watchAwake();
// Briefy's tabs from before this worker started (a Chrome restart, a reload).
const adopted = dropEarlier().then(adoptTabs);
// A native box on an attached tab (T40) is answered as it opens, and said as two facts of the tab's.
watchDialogs((tabId, fact) => {
  send({ type: 'fact', tabId, fact });
  recording.heard(tabId, fact);
});
watchCommits((tabId, fact, frame) => {
  send({ type: 'fact', tabId, fact, ...(frame === undefined ? {} : { frame }) });
  // A recording is the tab's own story (T7): a frame's route or idle is not the page's, and would unsettle a moment.
  if (frame === undefined) recording.heard(tabId, fact);
});
// A tab or a popup a watched tab opens, and a file a page saves (`opened.ts`): said, so the hands can follow.
const factOf = (tabId: number, fact: Fact): void => { send({ type: 'fact', tabId, fact }); };
watchOpened({ worked: isWorked, opened, pushed: factOf });
watchDownloads({ from: savedFrom, pushed: factOf });
void chrome.alarms.create(RETRY_ALARM, { periodInMinutes: RETRY_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) void connect();
});
// Every start of this worker — Chrome opening, an alarm, a tab event that woke it — is a reason to be connected.
void connect();
