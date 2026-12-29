// The pages the daemon reads (T4): which tabs are watched, the scripts put into each of them at every commit
// — the mirror in the isolated world, the facts script in the page's own — the tabs Briefy keeps in a window of
// its own inside the user's Chrome, one per caller (T42, `tabs.ts`), and the calls: `snapshot` and `get_text`
// asked of the tab's mirror, `navigate` and `close` done here. A tab is watched from the first call that names it until its goal or read is over; the user's own tabs are never
// touched until "this tab" names one. Facts come up from the mirror with the tab they are about and go to the
// daemon as they are (`background.ts` sends; the daemon parses with the contract). The one script in every
// page before that is `content-pointed.ts` (T10), which remembers a right-click and reads nothing. `run` (T5) hands a step
// program to the tab's runner; a program whose step leaves the page — a click that loads a new document — is
// carried on in the new one, from the step after the one that left. Every frame of a tab gets the scripts and
// its number (T38, `frames.ts`), and the three calls about a document say which frame's mirror or runner they
// are for; the daemon walks the frames and merges what they answer.
import type { Answer, Box, Call, Fact, Numbers, Step } from '../src/browser/protocol.js';
import { boxesOn, boxStands, hearsDialogs, rememberDialogs, splitAtDialog, standFor } from './dialogs.js';
import { documentFailed, forgetTab, frameCommitted, frameCompleted, frameFailed, frameNamed, frameNavigating, FRAMES_POLL_MS, FRAMES_WAIT_MS, framesBelow, framesPending, LOAD_WAIT_MS, loaded, nameFrames, readOf, scriptsInto, steppedAt, steppedTo, TOP_FRAME } from './frames.js';
import { replay } from './replay.js';
import { closeTab, forgetOurs, NO_TAB, ownWindow, shown, tabFor } from './tabs.js';
import { attachFor, pressesForReal, pressFor } from './trusted.js';
import { isWoken, lingers, wakeIfHidden } from './awake.js';
import { captureTab, hasCaptureTab, hasWebRequest } from './can.js';
import { debugCall } from './debug.js';
import { actedIn, isWatched, rest, showed, work } from './working.js';


/** The wire's numbers, as the daemon said them on `welcome`; none before it, and no call comes before it. */
let numbers: Numbers | null = null;
export const welcomed = (n: Numbers): void => {
  numbers = n;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** What the mirror answers and what the facts script posts are ours; the daemon parses them with the contract. */
const isAnswer = (v: unknown): v is Answer => isRecord(v) && typeof v['of'] === 'string';
const isFact = (v: unknown): v is Fact => isRecord(v) && typeof v['kind'] === 'string' && isRecord(v['data']);

/** The scripts into the tab — every frame of it, or the frames named (T38) — and each frame below the top told
 *  its number. A page that takes no script — a `chrome://` one, a blank one — is an error the caller reads. */
export const inject = async (tabId: number, frames: { readonly allFrames: true } | { readonly frameIds: readonly number[] } = { allFrames: true }): Promise<void> => {
  if (numbers === null) throw new Error('no welcome from the daemon yet');
  // A site that refused a script's click before (T6 row 3) gets a runner that does not try one again: its
  // first click asks for a real press straight away, and the wasted one is paid once per site, ever.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  await scriptsInto(tabId, frames, numbers, { real: await pressesForReal(tab?.url ?? '') });
  await nameFrames(tabId, 'allFrames' in frames ? await framesBelow(tabId) : frames.frameIds);
};

const errorOf = (e: unknown, code: string): Answer => ({ of: 'error', code, text: e instanceof Error ? e.message : String(e) });

/** A frame's mirror asked; a frame that has none yet — a tab named for the first time, one whose worker was
 *  asleep when it loaded, a frame that committed after its tab was scripted — is given the scripts and asked
 *  again. A frame that still does not answer is one the scripts cannot go into: `no frame`. */
/** A tree of the top document waits for the frames on their way (T38), so it lists them rather than empty boxes. */
const framesSettled = async (tabId: number): Promise<void> => {
  const until = Date.now() + FRAMES_WAIT_MS;
  while (framesPending(tabId) > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, FRAMES_POLL_MS));
};
/** Before the top document's tree is read: a window the user covered after the page loaded is hidden from then on,
 *  and the look wakes it too (`awake.ts`); then the frames on their way. */
const beforeTree = async (tabId: number): Promise<void> => {
  await wakeIfHidden(tabId);
  await framesSettled(tabId);
};
const askMirror = async (tabId: number, frameId: number, m: Extract<Call, { type: 'snapshot' }> | { readonly type: 'get_text' }): Promise<Answer> => {
  work(tabId);
  const top = frameId === TOP_FRAME;
  if (top && m.type === 'snapshot') await beforeTree(tabId);
  const once = async (): Promise<Answer | null> => {
    const got: unknown = await chrome.tabs.sendMessage(tabId, m, { frameId }).catch(() => null);
    return isAnswer(got) ? got : null;
  };
  const first = await once();
  if (first !== null) return first;
  try {
    await inject(tabId, top ? { allFrames: true } : { frameIds: [frameId] });
  } catch (e: unknown) {
    return errorOf(e, top ? 'no tab' : 'no frame');
  }
  return (await once()) ?? { of: 'error', code: top ? 'no tab' : 'no frame', text: `tab ${String(tabId)}${top ? '' : ` frame ${String(frameId)}`} did not answer` };
};

/** A navigate: the tab named, else the caller's own (T42, `tabs.ts`) — in front of the person when they asked to
 *  watch it (`show`), else left behind their window. */
const navigate = async (tabId: number | undefined, url: string, o: { readonly caller: string | undefined; readonly show: boolean }): Promise<Answer> => {
  const id = tabId ?? (await tabFor(o.caller));
  work(id);
  // Shown, or woken before the page loads (`awake.ts`): a tab in Briefy's group is in the background, and a page
  // that loads hidden is a page throttled from its first byte.
  await (o.show ? shown(id) : wakeIfHidden(id));
  // The address it goes to, as the debug door says it: the tab's own `url` is the one before it went — `about:blank`
  // on a new tab — until the page commits, and the commit comes up as a `route` fact.
  const t = await chrome.tabs.update(id, { url }).catch(() => null);
  return t === null || t === undefined ? { of: 'error', code: 'no tab', text: `tab ${String(id)} cannot be navigated` } : { of: 'navigate', tabId: id, url };
};

type RunAnswer = Extract<Answer, { of: 'run' }>;
const isRun = (v: unknown): v is RunAnswer => isAnswer(v) && v.of === 'run';

/** A run's clock (T40 row 2): its steps' own waits, and `waitMs` past them. A tab that has not answered by then, and
 *  said that a native box opened, is behind one that nobody is attached to hear. One that said nothing is slow: it is
 *  waited for, and the daemon's own limit on the call ends that wait. */
const budgetOf = (steps: readonly Step[]): number => steps.reduce((ms, s) => ms + (s.step === 'wait' ? (s.timeoutMs ?? (numbers?.waitMs ?? 0)) : 0), numbers?.waitMs ?? 0);
const FROZEN = 'the tab does not answer — a native dialog stands in it';
const BOX_POLL_MS = 250;

/** The frame's runner asked once: its answer; null when the document is gone from under it — left by a step,
 *  or closed; `frozen` when a native box kept the tab from answering within the run's clock. */
const askRunner = async (tabId: number, frameId: number, steps: readonly Step[], observations?: Readonly<Record<string, string>>): Promise<RunAnswer | null | 'frozen'> => {
  steppedTo(tabId, frameId, 0);
  let clock: ReturnType<typeof setInterval> | undefined;
  const until = Date.now() + budgetOf(steps);
  const late = new Promise<'frozen'>((resolve) => { clock = setInterval(() => { if (Date.now() >= until && boxStands(tabId)) resolve('frozen'); }, BOX_POLL_MS); });
  const got: unknown = await Promise.race([chrome.tabs.sendMessage(tabId, { type: 'run', steps, ...(observations === undefined ? {} : { observations }) }, { frameId }).catch(() => null), late]);
  clearInterval(clock);
  return got === 'frozen' ? 'frozen' : isRun(got) ? got : null;
};

/** A tab behind a box nobody could hear (T40 row 2): its site remembered — the next goal on it attaches before
 *  its first step — the tab reloaded, since a navigation from outside cancels the box (measured) and every call
 *  after would otherwise wait its whole timeout, and the run failed on the step that froze it. */
const thawed = async (tabId: number, o: { readonly at: number; readonly step: Step | undefined; readonly facts: readonly Fact[]; readonly began: number }): Promise<Answer> => {
  await rememberDialogs(tabId);
  await chrome.tabs.reload(tabId).catch(() => undefined);
  await loaded(tabId, TOP_FRAME, o.began);
  return { of: 'run', done: o.at, error: `step ${String(o.at + 1)} ${o.step?.step ?? ''}: ${FROZEN}`, facts: [...o.facts], sent: true };
};

/** One segment of a program — the steps up to its first `dialog` step, that step standing (T40) — run in the
 *  frame: the runner's answer, or the count of steps done when the document left under it and loaded again. */
type Segment = { readonly got: RunAnswer | 'frozen' | null; readonly done: number; readonly began: number; readonly left: boolean };
const segment = async (tabId: number, frameId: number, steps: readonly Step[], observations?: Readonly<Record<string, string>>): Promise<Segment | Answer> => {
  const began = Date.now();
  try {
    await inject(tabId, frameId === TOP_FRAME ? { allFrames: true } : { frameIds: [frameId] });
  } catch (e: unknown) {
    return errorOf(e, frameId === TOP_FRAME ? 'no tab' : 'no frame');
  }
  const got = await askRunner(tabId, frameId, steps, observations);
  if (got !== null) return { got, done: got === 'frozen' ? steppedAt(tabId, frameId) : got.done, began, left: false };
  const done = steppedAt(tabId, frameId) + 1;
  return { got: null, done, began, left: !(await loaded(tabId, frameId, began)) };
};

/** After a segment: the answer that ends the run — the tab frozen, a step failed, the page left for good, or a
 *  box opened (T40 row 4: the act that opened it ends the batch, a settle point, the dialog step right after it
 *  taken with it) — or the count to go on from, the dialog step taken as done when its segment ran whole. */
type Cut = ReturnType<typeof splitAtDialog>;
/** What travels with a refused click: the step, re-based to the program; and on a door where every press is the
 *  browser's own (T44), that word and the box to press. */
const refusal = (got: RunAnswer, at: number): Pick<RunAnswer, 'untrusted' | 'real' | 'box' | 'needsObservation' | 'sent'> => ({
  ...(got.untrusted === undefined ? {} : { untrusted: at + got.untrusted }),
  ...(got.real === true ? { real: true } : {}),
  ...(got.box === undefined ? {} : { box: got.box }),
  ...(got.needsObservation === true ? { needsObservation: true } : {}), ...(got.sent === true ? { sent: true } : {}),
});
const afterSegment = async (o: { readonly tabId: number; readonly at: number; readonly cut: Cut; readonly ran: Segment; readonly facts: Fact[]; readonly boxes: number; readonly steps: readonly Step[] }): Promise<Answer | number> => {
  const { ran, facts } = o;
  if (ran.got === 'frozen') return thawed(o.tabId, { at: o.at + ran.done, step: o.steps[o.at + ran.done], facts, began: ran.began });
  if (ran.got !== null) facts.push(...ran.got.facts);
  const done = o.at + ran.done;
  // The refusal travels (T6 row 3): the daemon presses for real off this one word, a hover's with no error too.
  if (ran.got !== null && (ran.got.error !== '' || ran.got.untrusted !== undefined)) return { of: 'run', done, error: ran.got.error, facts, ...refusal(ran.got, o.at) };
  if (ran.left) return { of: 'run', done, error: `step ${String(done)}: the page left and nothing loaded within ${String(LOAD_WAIT_MS)} ms`, facts, sent: true };
  const taken = done + (o.cut.dialog !== null && ran.done === o.cut.before.length ? 1 : 0);
  return boxesOn(o.tabId) > o.boxes ? { of: 'run', done: taken, error: '', facts } : taken;
};

const isPressOwed = (ran: Segment | Answer): boolean => !('of' in ran) && isRun(ran.got) && ran.got.real === true;

/** A step program in one frame of a tab (T38: the daemon runs a program frame by frame). The step under way
 *  when the document left is taken as done — it is what left — and the rest runs in the document that came,
 *  once it has loaded. A site that froze on a native box before is attached before its first step (T40); a
 *  program's `dialog` step stands for the segment before it; the act that opens a box ends the batch. */
const run = async (tabId: number, frameId: number, steps: readonly Step[], observations?: Readonly<Record<string, string>>): Promise<Answer> => {
  work(tabId);
  actedIn(tabId);
  const facts: Fact[] = [];
  let done = 0;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (await hearsDialogs(tab?.url ?? '')) await attachFor(tabId);
  while (done < steps.length) {
    const cut = splitAtDialog(steps.slice(done));
    // A dialog step with nothing before it stands for the act to come, which is the browser's own hands'.
    await standFor(tabId, cut.dialog);
    if (cut.before.length === 0) { done += 1; continue; }
    const boxes = boxesOn(tabId);
    const ran = await segment(tabId, frameId, cut.before, observations);
    // The press the daemon makes next is the one the step stands for.
    if (!isPressOwed(ran)) await standFor(tabId, null);
    if ('of' in ran) return ran;
    const next = await afterSegment({ tabId, at: done, cut, ran, facts, boxes, steps });
    if (typeof next !== 'number') return next;
    done = next;
  }
  return { of: 'run', done, error: '', facts };
};

/** The tab's viewport made the size asked (T7): its window grown or shrunk by what the viewport is short of —
 *  a tab knows its own size, a window its outer one — and the size it came to, answered. */
type Sized = { readonly windowId: number; readonly width: number; readonly height: number };
/** A tab's viewport and its window, as Chrome sizes them — or null for a tab with no size (gone, or not drawn). An id
 *  Chrome refuses outright (-1) throws before any promise, so it is asked inside one: else the call never answered. */
const sizeOf = async (tabId: number): Promise<Sized | null> => {
  const tab = await Promise.resolve(tabId).then((id) => chrome.tabs.get(id)).catch(() => null);
  return tab?.width === undefined || tab.height === undefined ? null : { windowId: tab.windowId, width: tab.width, height: tab.height };
};
const viewport = async (tabId: number, width: number, height: number): Promise<Answer> => {
  // A tab in Briefy's group sits in the user's window, and sizing that window would size theirs.
  await ownWindow(tabId);
  const tab = await sizeOf(tabId);
  if (tab === null) return { of: 'error', code: 'no tab', text: `tab ${String(tabId)} has no size` };
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  if (win?.width !== undefined && win.height !== undefined) await chrome.windows.update(tab.windowId, { state: 'normal', width: win.width + (width - tab.width), height: win.height + (height - tab.height) }).catch(() => null);
  const after = (await sizeOf(tabId)) ?? tab;
  return { of: 'viewport', width: after.width, height: after.height };
};

/** The tab as a picture (T11): the visible tab of its window as a JPEG, its data URL's head struck off, at the
 *  size the tab says it is. The tab must be the one in front of its window: `captureVisibleTab` sees no other.
 *  The clips (T6) are cut out of that one picture — Chrome allows two captures a second — each drawn at its
 *  box's CSS size, so a crop is the same picture on a retina screen and a plain one. */
const SHOT = { format: 'jpeg', quality: 80 } as const;
const PERCENT = 100;
const DATA_HEAD = /^data:[^,]*,/u;
const base64Of = async (blob: Blob): Promise<string> => {
  let s = '';
  for (const b of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(b);
  return btoa(s);
};
const cropped = async (dataUrl: string, cssWidth: number, clips: readonly Box[]): Promise<string[]> => {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = bitmap.width / cssWidth;
  const out: string[] = [];
  for (const c of clips) {
    const canvas = new OffscreenCanvas(c.w, c.h);
    const ctx = canvas.getContext('2d');
    if (ctx !== null) ctx.drawImage(bitmap, c.x * scale, c.y * scale, c.w * scale, c.h * scale, 0, 0, c.w, c.h);
    out.push(ctx === null ? '' : await base64Of(await canvas.convertToBlob({ type: 'image/jpeg', quality: SHOT.quality / PERCENT })));
  }
  bitmap.close();
  return out;
};
/** Chrome allows two captures a second; a third is refused by name. Since a goal settles by signal (T45) two
 *  goals' looks can land within one second, so a refused capture is tried once more after the quota's window. */
const QUOTA = 'MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND';
const QUOTA_MS = 600;
const shot = async (windowId: number): Promise<string | null> => {
  try {
    return await chrome.tabs.captureVisibleTab(windowId, SHOT);
  } catch (e: unknown) {
    if (!(e instanceof Error) || !e.message.includes(QUOTA)) return null;
    await new Promise((r) => setTimeout(r, QUOTA_MS));
    return chrome.tabs.captureVisibleTab(windowId, SHOT).catch(() => null);
  }
};
/** A tab not in front of its window — Briefy's, in its group — is photographed through the debugger, never by
 *  `captureVisibleTab`, which takes whatever tab is in front: the person's own page would have gone to the eye.
 *  The tab is woken while a caller works in it (`awake.ts`), so it has a frame to give, and a screenshot takes it. One
 *  that is not woken is taken as one frame of a screencast: on Linux `Page.captureScreenshot` waits for a frame a tab
 *  behind another never draws, and every look stood 30 s and came back empty (E107, headless and on a display alike). */
const FRAME_MS = 3000;
const behind = async (tabId: number): Promise<string | null> => {
  if ((await attachFor(tabId)) !== '') return null;
  if (isWoken(tabId)) {
    const got: unknown = await chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: SHOT.format, quality: SHOT.quality }).catch(() => null);
    return isRecord(got) && typeof got['data'] === 'string' ? `data:image/jpeg;base64,${got['data']}` : null;
  }
  const stop = (): void => void chrome.debugger.sendCommand({ tabId }, 'Page.stopScreencast').catch(() => null);
  const frame = new Promise<string | null>((resolve) => {
    const done = (data: string | null): void => {
      chrome.debugger.onEvent.removeListener(on);
      clearTimeout(timer);
      stop();
      resolve(data);
    };
    const on = (source: chrome.debugger.Debuggee, method: string, params?: object): void => {
      if (source.tabId !== tabId || method !== 'Page.screencastFrame' || !isRecord(params)) return;
      void chrome.debugger.sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: params['sessionId'] }).catch(() => null);
      done(typeof params['data'] === 'string' ? params['data'] : null);
    };
    const timer = setTimeout(() => { done(null); }, FRAME_MS);
    chrome.debugger.onEvent.addListener(on);
  });
  await chrome.debugger.sendCommand({ tabId }, 'Page.startScreencast', { format: SHOT.format, quality: SHOT.quality, everyNthFrame: 1 }).catch(() => null);
  const data = await frame;
  return data === null ? null : `data:image/jpeg;base64,${data}`;
};
const capture = async (tabId: number, clips: readonly Box[]): Promise<Answer> => {
  const tab = await sizeOf(tabId);
  if (tab === null) return { of: 'error', code: 'no tab', text: `tab ${String(tabId)} has no size` };
  // Firefox photographs any tab by its id, in front or not, in any window: that, where the browser has it.
  const front = (await chrome.tabs.get(tabId).catch(() => null))?.active === true;
  const data = hasCaptureTab() ? await captureTab(tabId, SHOT) : front ? await shot(tab.windowId) : await behind(tabId);
  if (data === null) return { of: 'error', code: 'no tab', text: `tab ${String(tabId)} could not be captured` };
  const crops = clips.length === 0 ? [] : await cropped(data, tab.width, clips).catch(() => clips.map(() => ''));
  return { of: 'capture', image: data.replace(DATA_HEAD, ''), width: tab.width, height: tab.height, crops };
};

/** The three calls about one document of a tab (T38): its frame's mirror or runner, the top's when none is named. */
const onDocument = (call: Extract<Call, { type: 'snapshot' | 'get_text' | 'run' }>): Promise<Answer> => {
  const frame = call.frame ?? TOP_FRAME;
  if (call.type === 'run') return run(call.tabId, frame, call.steps, call.observations);
  return readOf(call, () => askMirror(call.tabId, frame, call.type === 'snapshot' ? call : { type: 'get_text' }));
};
/** A press, or with no box the goal or read over: a woken tab sleeps after the burst (`awake.ts`), and a real
 *  press's attach lets go now. */
const pressed = (call: Extract<Call, { type: 'press' }>): Promise<Answer> => {
  if (call.box === undefined) rest(call.tabId);
  return call.box === undefined && lingers(call.tabId) ? Promise.resolve({ of: 'press', trusted: false }) : pressFor(call.tabId, call.box, { hover: call.hover ?? false });
};
/** The calls about one tab: the mirror's two, and the two the eye and a replay need. */
const onTab = (call: Exclude<Extract<Call, { tabId: number }>, { type: 'cdp' }>): Promise<Answer> => {
  switch (call.type) {
    case 'snapshot':
    case 'get_text':
    case 'run':
      return onDocument(call);
    case 'viewport':
      return viewport(call.tabId, call.width, call.height);
    case 'capture':
      return capture(call.tabId, call.clips ?? []);
    case 'press':
      return pressed(call);
  }
};

/** A tab of Briefy's shut when its caller is done (T42); one of the user's, or none, is refused. */
const closed = async (o: Pick<Extract<Call, { type: 'close' }>, 'tabId' | 'caller'>): Promise<Answer> => {
  const tabId = await closeTab(o);
  return tabId === null ? { of: 'error', code: 'no tab', text: `no tab of Briefy's for ${o.caller ?? `tab ${String(o.tabId ?? NO_TAB)}`}` } : { of: 'closed', tabId };
};

/** One call, answered: the three that are nobody's tab, then the tab's own. */
export const handle = (call: Call): Promise<Answer> => {
  if (call.type === 'navigate') return navigate(call.tabId, call.url, { caller: call.caller, show: call.show === true });
  if (call.type === 'close') return closed(call);
  if (call.type === 'replay') return numbers === null ? Promise.resolve({ of: 'error', code: 'no welcome', text: 'no welcome from the daemon yet' }) : replay(call.requests, numbers.replayChars);
  // The recorder's (T7, `recording.ts`); the worker dispatches it there before it comes here.
  if (call.type === 'record') return Promise.resolve({ of: 'error', code: 'not here', text: 'record is the recorder\'s call' });
  // The browser's own hands (2026-09-24): one debugger command, made by the daemon (`debug.ts`).
  if (call.type === 'cdp') actedIn(call.tabId);
  if (call.type === 'cdp') return debugCall(call.tabId, call.method, call.params ?? {}, call.wait);
  return onTab(call);
};

/** The requests a watched tab makes, as `network` facts (T4, T8): the document and what the page fetches, from
 *  the first byte — a hook in the page misses what loads before it is in. The verb and the answer's main type
 *  ride along, so a goal's requests can be made again (rung B). */
const REQUEST_TYPES: ReadonlySet<string> = new Set(['main_frame', 'xmlhttprequest']);
const FAILED = 0;
const typeOf = (headers: readonly { readonly name: string; readonly value?: string | undefined }[] | undefined): string => {
  const t = (headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '').toLowerCase();
  return t.includes('json') ? 'json' : t.includes('html') ? 'html' : t.startsWith('text/') ? 'text' : 'other';
};
const isAsked = (d: { readonly tabId: number; readonly frameId: number; readonly type: string }): boolean => d.frameId === TOP_FRAME && isWatched(d.tabId) && REQUEST_TYPES.has(d.type);
const watchRequests = (pushed: (tabId: number, fact: Fact) => void): void => {
  // Safari may carry no webRequest: its pages still load and settle, with no network facts.
  if (!hasWebRequest()) return;
  const filter = { urls: ['<all_urls>'] };
  chrome.webRequest.onCompleted.addListener((d) => {
    if (isAsked(d)) pushed(d.tabId, { kind: 'network', data: { url: d.url, status: d.statusCode, method: d.method, type: typeOf(d.responseHeaders) } });
  }, filter, ['responseHeaders']);
  chrome.webRequest.onErrorOccurred.addListener((d) => {
    if (d.type === 'main_frame' && isWatched(d.tabId)) documentFailed(d.tabId, d.error);
    if (isAsked(d)) pushed(d.tabId, { kind: 'network', data: { url: d.url, status: FAILED, method: d.method, type: 'other' } });
  }, filter);
};

/** Every commit in a watched tab — in its top document or in a frame of it (T38) — gets the scripts again, a new
 *  document has none, and is a `route` fact of that frame's, since the page's own `pushState` hook cannot see a
 *  load. A fact says which frame it came from; the top document says none. */
export const watchCommits = (pushed: (tabId: number, fact: Fact, frame?: number) => void): void => {
  watchRequests(pushed);
  const framed = (frameId: number): { readonly frame?: number } => (frameId === TOP_FRAME ? {} : { frame: frameId });
  chrome.webNavigation.onBeforeNavigate.addListener((d) => {
    if (isWatched(d.tabId)) frameNavigating(d.tabId, d.frameId);
  });
  chrome.webNavigation.onErrorOccurred.addListener((d) => {
    if (isWatched(d.tabId)) void frameFailed(d).then((facts) => { for (const fact of facts) pushed(d.tabId, fact); });
  });
  chrome.webNavigation.onCommitted.addListener((d) => {
    if (!isWatched(d.tabId)) return;
    showed(d.tabId, d.url);
    frameCommitted(d.tabId, d.frameId);
    pushed(d.tabId, { kind: 'route', data: { url: d.url } }, framed(d.frameId).frame);
    void inject(d.tabId, d.frameId === TOP_FRAME ? { allFrames: true } : { frameIds: [d.frameId] })
      .catch(() => undefined)
      .finally(() => { frameNamed(d.tabId, d.frameId); });
    // A tab of Briefy's behind the user's window draws nothing (`awake.ts`): woken as its page commits, so what
    // the page loads as it comes into view loads from the start.
    if (d.frameId === TOP_FRAME) void wakeIfHidden(d.tabId);
  });
  chrome.webNavigation.onCompleted.addListener((d) => {
    if (isWatched(d.tabId)) frameCompleted(d.tabId, d.frameId);
  });
  chrome.runtime.onMessage.addListener((m: unknown, sender) => {
    const tabId = sender.tab?.id;
    // A page keeps its scripts until it is left: what they hear after the work is over goes nowhere.
    if (tabId === undefined || !isWatched(tabId) || !isRecord(m)) return false;
    const frame = sender.frameId ?? TOP_FRAME;
    if (m['type'] === 'fact' && isFact(m['fact'])) pushed(tabId, m['fact'], framed(frame).frame);
    if (m['type'] === 'stepped' && typeof m['done'] === 'number') steppedTo(tabId, frame, m['done']);
    return false;
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    rest(tabId);
    forgetOurs(tabId);
    forgetTab(tabId);
  });
};
