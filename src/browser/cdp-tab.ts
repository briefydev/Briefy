// One tab of the daemon's own Chrome (T11), attached over the DevTools wire and answering the same calls the
// extension's `pages.ts` answers for a tab of the user's: `snapshot` and `get_text` asked of the mirror in the
// tab's isolated world, `navigate`, `run` with a step program carried on across a document the program left,
// `capture` for the eye, `viewport` for a replay's pictures. The page's scripts are the extension's own
// (`page-scripts.ts`), put into every new document by Chrome itself; the facts the page pushes — and the runner's
// word on which step it is on — come up the binding the shim posts on. What the extension's worker sees with
// `webRequest` and `webNavigation` — every request from the first byte, every commit — this sees on the
// `Network` and `Page` domains, and says as the same facts. The tab is told it has focus (T50): Chrome renders
// a tab behind another as if it were in front — its frames drawn, `document.hasFocus()` true — so a goal runs
// in a tab that never has to come to the front, and its page never sleeps. Every frame of the tab has its own
// world and its own number (T38, `cdp-frames.ts`); a call says which frame's mirror or runner it is for. A
// native box — an alert, a confirm, a prompt, a leave-page question (T40) — is heard on the session as it
// opens and answered there, as the program's `dialog` step says or by the defaults (`dialogs.ts`): the daemon
// is the debugger already, so nothing is attached and no first goal freezes.
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { createFrames, scripted, TOP, type Frames, type World } from './cdp-frames.js';
import { isRecord, text, until, type Cdp, type Params } from './cdp.js';
import { answerFor, dialogAnswered, dialogOpened, kindOf, splitAtDialog, type DialogStep } from './dialogs.js';
import { POST, type Scripts } from './page-scripts.js';
import { answer, CDP_DOMAINS, fact, isBlank, type Answer, type Box, type Call, type Fact, type Step } from './protocol.js';

/** How long a page that a step left is given to commit its next document and load it: a link to a slow site. */
const LOAD_WAIT_MS = 10_000;
/** A box's centre is half its width and half its height from its corner. */
const HALF = 2;
/** How long a document is given to have its world — the scripts run at its start; a page with none is gone. */
const WORLD_WAIT_MS = 3000;
/** The commit of the document a step left arrives a beat after the world it destroyed: the grace for it. */
const LEFT_GRACE_MS = 1000;
/** How long a tree waits for a frame on its way (T38) — a target attached, a document loading — before it is
 *  read without it: the frame's scripts are in a few ms after its start; a frame that never comes is `(closed)`. */
const FRAMES_WAIT_MS = 1000;
/** Chrome answers the close of a tab just sent somewhere with success, and keeps the tab (row 21, measured: the first
 *  close dropped in 11 of 14 probes, the tab still there 8 s on; a second closed it in ~100 ms): how long a close is
 *  given to take, and how many are sent. */
const CLOSE_WAIT_MS = 500;
const CLOSE_TRIES = 3;
const JPEG_QUALITY = 80;
const FAILED = 0;
/** The requests said as facts: the document and what the page fetches — what the extension's `webRequest`
 *  filter keeps (`main_frame`, `xmlhttprequest`). */
const REQUEST_TYPES: ReadonlySet<string> = new Set(['Document', 'XHR', 'Fetch']);

export type CdpTab = {
  readonly tabId: number;
  readonly targetId: string;
  /** The tab's own session on the wire: what its events come on (`cdp-opened.ts`). */
  readonly sessionId: string;
  /** The tab's main frame, and a call on the tab's own session: what a replay (`cdp-replay.ts`) loads with. */
  readonly frameId: () => string;
  readonly call: (method: string, params?: Params) => Promise<Params>;
  readonly url: () => string;
  readonly navigate: (url: string) => Promise<Answer>;
  /** `frame` (T38): which frame's mirror or runner; the top document's when none. */
  readonly askMirror: (m: Asking, frame?: number) => Promise<Answer>;
  readonly run: (steps: readonly Step[], frame?: number, observations?: Readonly<Record<string, string>>, real?: true) => Promise<Answer>;
  readonly capture: (clips: readonly Box[]) => Promise<Answer>;
  readonly press: (box: Box | undefined, o: { readonly hover: boolean }) => Promise<Answer>;
  /** A command on the tab's own session for the hands (2026-09-24) — the domains a hand needs — and the event
   *  waited for with it, armed before it is sent. */
  readonly debug: (method: string, params: Params, wait?: { readonly event: string; readonly ms: number }) => Promise<Answer>;
  readonly viewport: (width: number, height: number) => Promise<Answer>;
  readonly close: () => Promise<void>;
};

/** What a document's own scripts are asked: a tree, as the call names it, or its words. */
export type Asking = Omit<Extract<Call, { type: 'snapshot' }>, 'id' | 'tabId' | 'frame'> | { readonly type: 'get_text' };

type TabDeps = { readonly cdp: Cdp; readonly scripts: Scripts; readonly tabId: number; readonly targetId: string; readonly pushed: (fact: Fact, frame?: number) => void };

const typeOf = (mime: string): string => {
  const t = mime.toLowerCase();
  return t.includes('json') ? 'json' : t.includes('html') ? 'html' : t.startsWith('text/') ? 'text' : 'other';
};
const errorOf = (e: unknown, code: string): Answer => ({ of: 'error', code, text: e instanceof Error ? e.message : String(e) });
/** What a program goes to its runner with, where the call names it. */
const programOf = (observations?: Readonly<Record<string, string>>, real?: true): object => ({ ...(observations === undefined ? {} : { observations }), ...(real === undefined ? {} : { real }) });
/** A segment's answer, counted from where the segment began in its program. */
const rebased = (ran: Answer, done: number): Answer => (ran.of === 'run' ? { ...ran, done: done + ran.done, ...(ran.untrusted === undefined ? {} : { untrusted: done + ran.untrusted }) } : ran);
/** Whether a run stopped for the daemon to press: the dialog step after it stands for that press. */
const isPressOwed = (ran: number | Answer): boolean => typeof ran !== 'number' && ran.of === 'run' && ran.real === true;
const isRun = (a: Answer): a is Extract<Answer, { of: 'run' }> => a.of === 'run';

/** What the page said up the binding: a fact of the facts script's, relayed by the mirror, or the runner's step. */
const heard = (payload: string): { readonly fact: Fact } | { readonly stepped: number } | null => {
  const m = attempt((): unknown => JSON.parse(payload));
  if (!m.ok || !isRecord(m.value)) return null;
  if (m.value['type'] === 'stepped' && typeof m.value['done'] === 'number') return { stepped: m.value['done'] };
  const f = m.value['type'] === 'fact' ? fact.safeParse(m.value['fact']) : null;
  return f?.success === true ? { fact: f.data } : null;
};

/** The tab's state as the wire tells it: the main frame, where it is, which step each frame's runner was on,
 *  the requests in flight. The frames' worlds, commits and loads are `Frames` (T38). `standing` (T40): the
 *  `dialog` step of the program under way, what the next box is answered with; `boxes`: how many have opened. */
type State = { frame: string; url: string; stepped: Map<number, number>; requests: Map<string, { readonly url: string; readonly method: string }>; /** Why the last document did not come, in the browser's own word. */ failed: string; gone: boolean; standing: DialogStep | null; boxes: number };

/** A native box heard on the tab (T40): said as it opens, answered on the session it opened on — the standing
 *  step's word, consumed, else its kind's default — and said again with the answer. */
const box = async (d: TabDeps, s: State, p: Params, session: string): Promise<void> => {
  const kind = kindOf(p['type']);
  if (kind === null) return;
  const message = text(p['message']);
  s.boxes += 1;
  d.pushed(dialogOpened(kind, message));
  const said = answerFor(kind, s.standing);
  s.standing = null;
  await d.cdp.call('Page.handleJavaScriptDialog', said.params, session).catch(() => undefined);
  d.pushed(dialogAnswered(kind, message, said.answer));
};

/** What a frame's world said up the binding: a fact, pushed as that frame's; the runner's step, kept for it. */
const posted = (p: Params, n: number, s: State, pushed: TabDeps['pushed']): void => {
  const h = heard(text(p['payload']));
  if (h !== null && 'fact' in h) pushed(h.fact, n === TOP ? undefined : n);
  if (h !== null && 'stepped' in h) s.stepped.set(n, h.stepped);
};

/** The browser's error page loaded, which has no script of ours to say so. */
const errorLoaded = (method: string, s: State, f: Frames, pushed: TabDeps['pushed']): void => {
  if (method === 'Page.loadEventFired' && f.isUnreachable(TOP)) pushed({ kind: 'loaded', data: { url: s.url } });
};

const listen = (d: TabDeps, s: State, f: Frames, sessionId: string): (() => void) =>
  d.cdp.on((method, p, session) => {
    if (session === undefined || !f.sessions.has(session)) return;
    f.heard(method, p, session);
    if (method === 'Runtime.bindingCalled' && p['name'] === POST) posted(p, typeof p['executionContextId'] === 'number' ? f.frameOfContext(session, p['executionContextId']) : TOP, s, d.pushed);
    if (method === 'Page.javascriptDialogOpening') void box(d, s, p, session);
    if (session === sessionId) errorLoaded(method, s, f, d.pushed);
    if (session === sessionId) network(method, p, s, d.pushed);
  });

/** The document and what the page fetches, as `network` facts: the verb kept from the request, the answer's
 *  main type read off its mime, a request that failed as status 0. */
/** A request worth a fact, as it goes out: the document or a fetch, from the main frame. */
const sent = (p: Params, s: State): { readonly url: string; readonly method: string } | null =>
  REQUEST_TYPES.has(text(p['type'])) && isRecord(p['request']) && (p['frameId'] === undefined || p['frameId'] === s.frame) ? { url: text(p['request']['url']), method: text(p['request']['method'], 'GET') } : null;

const network = (method: string, p: Params, s: State, pushed: (f: Fact) => void): void => {
  const id = text(p['requestId']);
  const going = method === 'Network.requestWillBeSent' ? sent(p, s) : null;
  if (going !== null) s.requests.set(id, going);
  const r = s.requests.get(id);
  if (r === undefined) return;
  if (method === 'Network.responseReceived' && isRecord(p['response'])) {
    s.requests.delete(id);
    pushed({ kind: 'network', data: { url: r.url, status: typeof p['response']['status'] === 'number' ? p['response']['status'] : FAILED, method: r.method, type: typeOf(text(p['response']['mimeType'])) } });
  }
  if (method === 'Network.loadingFailed') {
    s.requests.delete(id);
    if (p['type'] === 'Document') s.failed = text(p['errorText']);
    pushed({ kind: 'network', data: { url: r.url, status: FAILED, method: r.method, type: 'other' } });
  }
};

/** A page target attached flat, focus emulated so it renders wherever it sits, its domains on, the scripts
 *  registered for every document to come and run in the one that is there, the binding on the isolated world. */
export const attachTab = async (d: TabDeps): Promise<Result<CdpTab, string>> => {
  const attached = await d.cdp.call('Target.attachToTarget', { targetId: d.targetId, flatten: true });
  const sessionId = text(attached['sessionId']);
  if (sessionId === '') return err(`tab ${String(d.tabId)}: could not attach`);
  // A tab that closes — a popup done with its sign-in — answers nothing on its session again: every call waiting
  // on it is let go, not left to the wire's timeout.
  let closed = (): void => undefined;
  const gone = new Promise<'gone'>((resolve) => { closed = () => { resolve('gone'); }; });
  const whileOpen = <T>(p: Promise<T>): Promise<T | 'gone'> => Promise.race([p, gone]);
  const call = async (method: string, params: Params = {}): Promise<Params> => {
    const got = await whileOpen(d.cdp.call(method, params, sessionId));
    if (got === 'gone') throw new Error(`tab ${String(d.tabId)} closed`);
    return got;
  };
  // A background tab draws no frame and reports itself hidden (measured: 0 frames in 500 ms); told it has
  // focus it draws at 60 and says visible — and the emulation outlives the documents the tab moves through.
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  const s: State = { frame: '', url: '', stepped: new Map(), requests: new Map(), failed: '', gone: false, standing: null, boxes: 0 };
  const tree = await call('Page.getFrameTree');
  s.frame = isRecord(tree['frameTree']) && isRecord(tree['frameTree']['frame']) ? text(tree['frameTree']['frame']['id']) : '';
  s.url = isRecord(tree['frameTree']) && isRecord(tree['frameTree']['frame']) ? text(tree['frameTree']['frame']['url']) : '';
  // A commit in a frame is a `route` fact of that frame's, as the extension's `onCommitted` makes one.
  const f = createFrames({ cdp: d.cdp, scripts: d.scripts, session: sessionId, frame: s.frame, routed: (n, url) => { if (n === TOP) s.url = url; d.pushed({ kind: 'route', data: { url } }, n === TOP ? undefined : n); } });
  // A tab a page opened may have come to its address before this attach: no commit is left to say it.
  if (!isBlank(s.url)) d.pushed({ kind: 'route', data: { url: s.url } });
  const off = listen(d, s, f, sessionId);
  d.cdp.on((method, p) => {
    if (method !== 'Target.targetDestroyed' || p['targetId'] !== d.targetId) return;
    s.gone = true;
    closed();
  });
  await call('Network.enable');
  await scripted(call, d.scripts);

  /** Until `read` holds, or `ms` pass, or the tab is gone. */
  const held = async (read: () => boolean, ms: number): Promise<boolean> => (await until(() => (s.gone ? 'gone' : read() ? 'yes' : null), ms)) === 'yes';
  /** The isolated world of the frame's document, once its scripts have run. */
  const world = async (n: number): Promise<World | null> => ((await held(() => f.worldOf(n) !== null || f.isUnreachable(n), WORLD_WAIT_MS)) ? f.worldOf(n) : null);
  /** An expression's value in a world, awaited when it is a promise; what it threw as the error. */
  const evaluate = async (expression: string, w: World): Promise<Result<unknown, string>> => {
    // With a person's gesture (2026-09-24): a script's click carries the activation a real one has, so the new tab a
    // link opens and a sign-in popup are not blocked as a script's window would be.
    const r = await d.cdp.call('Runtime.evaluate', { expression, contextId: w.context, awaitPromise: true, returnByValue: true, userGesture: true }, w.session);
    if (isRecord(r['exceptionDetails'])) return err(text(r['exceptionDetails']['text'], 'the page threw'));
    return ok(isRecord(r['result']) ? r['result']['value'] : undefined);
  };
  /** The world asked, and let go of if the tab closes meanwhile. */
  const askWorld = async (m: object, w: World): Promise<Result<unknown, string>> => {
    const got = await whileOpen(evaluate(`__briefyAsk(${JSON.stringify(m)})`, w).catch((e: unknown) => err(e instanceof Error ? e.message : String(e))));
    return got === 'gone' ? err(`tab ${String(d.tabId)} closed`) : got;
  };
  const noAnswer = (n: number): Answer => ({ of: 'error', code: n === TOP ? 'no tab' : 'no frame', text: `tab ${String(d.tabId)}${n === TOP ? '' : ` frame ${String(n)}`} did not answer` });
  /** A message to a frame's world's listeners, its answer read with the contract — every frame with a world
   *  told its number first (T38), so the document above knows what each iframe holds. */
  const asked = async (m: object, n: number = TOP): Promise<Answer> => {
    const w = await world(n);
    if (w === null) return noAnswer(n);
    // A tree of the top document waits for the frames on their way, so it lists them rather than `(closed)`.
    if (n === TOP && 'type' in m && m.type === 'snapshot') await held(() => f.pending() === 0, FRAMES_WAIT_MS);
    const named = (x: World, e: string): Promise<unknown> => evaluate(e, x).then((r) => (r.ok ? r.value : Promise.reject(new Error(r.error))));
    for (const k of f.known()) await f.named(k, named);
    const got = await askWorld(m, w);
    if (!got.ok) return { of: 'error', code: n === TOP ? 'no tab' : 'no frame', text: got.error };
    const a = answer.safeParse(got.value);
    return a.success ? a.data : noAnswer(n);
  };
  /** What the browser says it shows where no script of ours answers: its error page, or a page that takes none. The
   *  failure stands where the browser does not say. */
  const unread = async (failure: Answer): Promise<Answer> => {
    const got = await tryCatch(() => call('Page.getFrameTree')), tree = got.ok ? got.value['frameTree'] : null, at = isRecord(tree) ? tree['frame'] : null;
    if (!isRecord(at)) return failure;
    const isError = typeof at['unreachableUrl'] === 'string';
    return { of: 'snapshot', refs: [], text: '', more: 0, url: text(at['unreachableUrl'], text(at['url'])), document: `unread ${text(at['loaderId'])}`, unread: isError ? s.failed || 'no reason given' : '' };
  };
  /** Whether the frame's document went for one that can be asked. */
  const replaced = async (n: number, was: World): Promise<boolean> => (await held(() => f.worldOf(n) !== was, LEFT_GRACE_MS)) && (await world(n)) !== null;
  const isUnanswered = (got: Answer): boolean => got.of === 'error' && (got.code === 'no tab' || got.code === 'no frame');
  /** A question that changes nothing: one the document took with it as it left is asked of the document that came, once
   *  that has loaded, for as long as a page is given to load. Whether it left is read off the frame's world, which every
   *  document has its own of. */
  const read = async (m: Asking, n: number = TOP): Promise<Answer> => {
    const until = Date.now() + LOAD_WAIT_MS;
    for (;;) {
      const was = await world(n), got = await asked(m, n);
      if (!isUnanswered(got)) return got;
      if (was === null || Date.now() >= until || !(await replaced(n, was))) return n === TOP && m.type === 'snapshot' ? unread(got) : got;
      await held(() => f.loadedAt(n) >= f.committedAt(n), LOAD_WAIT_MS);
    }
  };
  /** The frame's next document, loaded: a commit after `since`, then its load — or false when none came. */
  const loaded = (n: number, since: number): Promise<boolean> => held(() => f.committedAt(n) > since && f.loadedAt(n) > since, LOAD_WAIT_MS);
  /** Whether the frame's document left under the runner: a commit since `began`, given a beat to arrive. */
  const left = (n: number, began: number): Promise<boolean> => held(() => f.committedAt(n) > began, LEFT_GRACE_MS);

  /** One segment of a program in a frame: how many steps the runner did, or the answer that ends the run — a
   *  step failed, the page left and nothing loaded, an error of the wire's. The step under way when the document
   *  left is taken as done — it is what left — once the document that came has loaded. */
  const segment = async (steps: readonly Step[], n: number, facts: Fact[], with_: object): Promise<number | Answer> => {
    const began = Date.now();
    s.stepped.set(n, 0);
    const got = await asked({ type: 'run', steps, ...with_ }, n);
    if (isRun(got)) {
      facts.push(...got.facts);
      // The refusal travels (T6 row 3): the daemon presses for real off this one word.
      return got.error === '' ? got.done : { ...got, facts };
    }
    // The step closed the tab — a popup's Allow, its window.close — which is what it did: taken as done.
    if (s.gone) return { of: 'run', done: (s.stepped.get(n) ?? 0) + 1, error: '', facts };
    if (!(await left(n, began))) return got;
    const done = (s.stepped.get(n) ?? 0) + 1;
    return (await loaded(n, began)) ? done : { of: 'run', done, error: `step ${String(done)}: the page left and nothing loaded within ${String(LOAD_WAIT_MS)} ms`, facts, sent: true };
  };
  /** A step program in one frame of the tab, run segment by segment at its `dialog` steps (T40): each step
   *  stands for the segment before it; a segment run whole takes its step as done; the act that opens a box
   *  ends the batch — the run answers there, a settle point, the step right after it taken with it. */
  const run = async (steps: readonly Step[], n: number = TOP, observations?: Readonly<Record<string, string>>, real?: true): Promise<Answer> => {
    const facts: Fact[] = [], how = programOf(observations, real);
    let done = 0;
    while (done < steps.length) {
      const cut = splitAtDialog(steps.slice(done));
      s.standing = cut.dialog;
      // A dialog step with nothing before it stands for the act to come, which is the browser's own hands'.
      if (cut.before.length === 0) { done += 1; continue; }
      const boxes = s.boxes;
      const ran = await segment(cut.before, n, facts, how);
      if (!isPressOwed(ran)) s.standing = null;
      if (typeof ran !== 'number') return rebased(ran, done);
      done += ran + (cut.dialog !== null && ran === cut.before.length ? 1 : 0);
      if (s.boxes > boxes) return { of: 'run', done, error: '', facts };
    }
    return { of: 'run', done, error: '', facts };
  };

  /** The picture is the viewport as the tab has it — its scrollbar included, as the extension's `tab.width`
   *  counts it — which is what the page calls `innerWidth`. A clip (T6) is cut by Chrome itself, scaled down
   *  by the device's pixel ratio so it comes at its box's CSS size, as the extension's crops do. */
  const capture = async (clips: readonly Box[]): Promise<Answer> => {
    const size = await call('Runtime.evaluate', { expression: '[innerWidth, innerHeight, devicePixelRatio]', returnByValue: true });
    const [width = 0, height = 0, dpr = 1] = isRecord(size['result']) && Array.isArray(size['result']['value']) ? size['result']['value'].map((v: unknown) => (typeof v === 'number' ? v : 0)) : [];
    const shot = await call('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY });
    const none: Params = {};
    const crops: string[] = [];
    for (const c of clips) crops.push(text((await call('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY, clip: { x: c.x, y: c.y, width: c.w, height: c.h, scale: 1 / (dpr === 0 ? 1 : dpr) } }).catch(() => none))['data']));
    return { of: 'capture', image: text(shot['data']), width, height, crops };
  };

  /** A real press at the box's centre (T6 row 3) — or, for a `hover` (T41), the pointer moved there and nothing
   *  pressed. On this backend the daemon is the debugger already — the tab was attached to drive it at all — so
   *  there is nothing to attach and no bar to drop: a press with no box, which is the extension's "the goal is
   *  over", is nothing to do here. */
  const press = async (box: Box | undefined, o: { readonly hover: boolean }): Promise<Answer> => {
    if (box === undefined) return { of: 'press', trusted: false };
    const at = { x: box.x + box.w / HALF, y: box.y + box.h / HALF };
    const moved = (): Promise<unknown> => call('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none', buttons: 0 });
    const pressed = (): Promise<unknown> => call('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
      .then(() => call('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 }));
    const sent = await (o.hover ? moved() : pressed()).then(() => true).catch(() => false);
    return { of: 'press', trusted: sent };
  };

  const debug = async (method: string, params: Params, wait?: { readonly event: string; readonly ms: number }): Promise<Answer> => {
    if (!CDP_DOMAINS.includes(method.split('.')[0] ?? '')) return { of: 'error', code: 'refused', text: `${method} is not a hand's` };
    let got: Params | null = null;
    const stop = wait === undefined ? () => undefined : d.cdp.on((m, p, session) => { if (session === sessionId && m === wait.event) got = p; });
    const sent = await tryCatch(() => call(method, params));
    const event = wait === undefined ? null : await until(() => got, wait.ms);
    stop();
    return sent.ok ? { of: 'cdp', result: sent.value, event } : errorOf(sent.error, 'cdp');
  };

  return ok({
    tabId: d.tabId,
    targetId: d.targetId,
    sessionId,
    frameId: () => s.frame,
    call,
    url: () => s.url,
    navigate: async (url) => {
      // Chrome answers once the page is on its way in, with the one before it still up: whatever is asked next would meet
      // that one, and a file saved from it is never said. A download, a failure or a place on the same page brings none.
      const came = new Set<string>();
      const stop = d.cdp.on((method, p, session) => { if (session === sessionId && method === 'Page.frameNavigated' && isRecord(p['frame'])) came.add(text(p['frame']['loaderId'])); });
      const went = await tryCatch(() => call('Page.navigate', { url }));
      const coming = went.ok && went.value['errorText'] === undefined && went.value['isDownload'] !== true ? text(went.value['loaderId']) : '';
      if (coming !== '') await held(() => came.has(coming), LOAD_WAIT_MS);
      stop();
      return went.ok ? { of: 'navigate', tabId: d.tabId, url } : errorOf(went.error, 'no tab');
    },
    askMirror: read,
    run,
    capture,
    press,
    debug,
    viewport: async (width, height) => {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
      return { of: 'viewport', width, height };
    },
    close: async () => {
      off();
      for (let tries = 0; tries < CLOSE_TRIES && !s.gone; tries += 1) {
        await d.cdp.call('Target.closeTarget', { targetId: d.targetId }).catch(() => undefined);
        await until(() => (s.gone ? 'gone' : null), CLOSE_WAIT_MS);
      }
    },
  });
};
