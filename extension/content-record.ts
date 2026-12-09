// The recorder (T7, D13 "tests you never write"): the user's own browsing of their app, recorded as the document
// and everything that changed it — one snapshot, then every mutation, every input, every click — by rrweb's
// `record`, vendored beside this file (`vendor/rrweb-record.min.js`, `@rrweb/record` 2.1.6, MIT, its licence
// beside it; loaded into this world by the worker just before this runs, so `rrwebRecord` is a global here).
// Nothing is recorded until the daemon turned it on for this origin or this tab (`recording.ts`), and the events
// go up to the worker in batches every `batchMs`, in order. A page quiet for `splitMs` — no click, no key —
// ends its session: the recorder stops and starts again on the next input, with a fresh snapshot, so what
// comes after is another visit. After every click, once the page is idle again (the facts script says so on the
// window), the worker is told `settled` — its cue for a picture, when pictures are wanted. Passwords are masked
// by the recorder itself and never leave the page. A second injection into the same document leaves.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `recording.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself — only its arguments; types are erased and free.

export const installRecord = (batchMs: number, splitMs: number): void => {
  const MARK = '__briefyRecord';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  const VENDOR = 'rrwebRecord';
  /** A click's picture is wanted once the page is quiet; a page that never goes quiet gets it after this. */
  const SETTLE_MAX_MS = 2000;
  /** How the recorder samples: no mouse moves, scrolls at most every half second, the click and nothing else of a
   *  press — what a test is made of, and nothing a test is not. */
  const SCROLL_MS = 500;

  type Recorder = { readonly record: (o: Record<string, unknown>) => (() => void) | undefined };
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  const vendor = (): Recorder | null => {
    const v: unknown = Reflect.get(globalThis, VENDOR);
    const record: unknown = isRecord(v) ? v['record'] : undefined;
    if (typeof record !== 'function') return null;
    return {
      record: (o) => {
        const stop: unknown = Reflect.apply(record, v, [o]);
        return typeof stop === 'function' ? () => { Reflect.apply(stop, null, []); } : undefined;
      },
    };
  };

  let events: unknown[] = [];
  let stop: (() => void) | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let splitTimer: ReturnType<typeof setTimeout> | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let awaitingIdle = false;

  const send = (m: Record<string, unknown>): void => {
    void chrome.runtime.sendMessage(m).catch(() => undefined);
  };
  /** What is buffered, sent — with `end` when the session is over. */
  const flush = (o: { readonly end: boolean }): void => {
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
    if (events.length === 0 && !o.end) return;
    const batch = events;
    events = [];
    send({ type: 'recorded', events: batch, end: o.end });
  };
  const later = (): void => {
    flushTimer ??= setTimeout(() => { flush({ end: false }); }, batchMs);
  };
  const settled = (): void => {
    if (!awaitingIdle) return;
    awaitingIdle = false;
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = null;
    send({ type: 'settled' });
  };
  /** After a click: the picture once the page is idle, or after `SETTLE_MAX_MS`. */
  const clicked = (): void => {
    awaitingIdle = true;
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = setTimeout(settled, SETTLE_MAX_MS);
  };
  /** The session over: the recorder stopped and what is buffered sent with `end` — said even when nothing was
   *  recording, so a tab told to stop always answers with an end. */
  const end = (): void => {
    if (stop !== null) stop();
    stop = null;
    flush({ end: true });
  };
  /** Quiet for `splitMs`: the session ends; the next input starts another. */
  const touched = (): void => {
    if (splitTimer !== null) clearTimeout(splitTimer);
    splitTimer = setTimeout(end, splitMs);
    if (stop === null) start();
  };
  const start = (): void => {
    const r = vendor();
    if (r === null || stop !== null) return;
    stop = r.record({
      emit: (e: unknown) => {
        events.push(e);
        later();
      },
      sampling: { mousemove: false, scroll: SCROLL_MS, mouseInteraction: { MouseUp: false, MouseDown: false, Click: true, ContextMenu: false, DblClick: false, Focus: false, Blur: false, TouchStart: false, TouchEnd: false } },
      inlineStylesheet: false,
      recordCanvas: false,
      collectFonts: false,
    }) ?? null;
    if (splitTimer !== null) clearTimeout(splitTimer);
    splitTimer = setTimeout(end, splitMs);
  };

  document.addEventListener('click', () => { touched(); clicked(); }, { capture: true });
  document.addEventListener('keydown', touched, { capture: true });
  document.addEventListener('input', touched, { capture: true });
  window.addEventListener('message', (e) => {
    const data: unknown = e.data;
    if (e.source !== window || !isRecord(data) || data['briefy'] !== 'fact' || !isRecord(data['fact'])) return;
    if (data['fact']['kind'] === 'idle') settled();
  });
  window.addEventListener('pagehide', () => { flush({ end: false }); });
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: unknown) => void) => {
    if (!isRecord(m) || m['type'] !== 'stop') return false;
    end();
    sendResponse({ stopped: true });
    return false;
  });
  start();
};
