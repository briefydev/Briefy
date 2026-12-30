// The facts script (T4, D4 "eyes = facts + a local model"): what a page *does*, said as it happens. It runs in
// the page's own world — the one place `history.pushState`, `fetch`, `XMLHttpRequest` and `console.error` can be
// seen from, since the isolated world has wrappers of its own — and posts every fact on the window, where
// `content-mirror.ts` hears it and hands it to the service worker. Five kinds from here: `route` when the URL
// moves without a load, `dialog` when a modal opens or closes, `idle` after `IDLE_MS` with no mutation and
// nothing in flight — what `quiet` waits on and the ceiling of `idle` (T45), never a sleep — `loaded` when the
// document is complete with nothing in flight and a frame has been drawn since — what a navigate settles on
// (T45): the page as a person first sees it whole, with the data it fetched as it loaded. A load waits for each request
// for `STANDING_MS` from its start: one open longer is a page listening for news, which never ends. `count` when a
// watched selector's count changes, `console` at error or warn. The seventh, `network`, is the service
// worker's (`pages.ts`, T8): a hook here misses what a page fetches before the hook is in, and the worker sees
// every request from the first byte; the hook keeps counting what is in flight, which is what idle needs — and
// what the settle script (`content-settle.ts`) hears as `busy`, posted on the window and never sent up.
// Installed once per document. The extension puts it in before every other script, since a page's own script may ask
// for its data in the first milliseconds, and again after them: that second call lets out what it kept (`frames.ts`).
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): Chrome serialises the body
// and runs it in the page, so it reaches nothing outside itself — no module constant, no other function, only
// its arguments — which is how the wire's numbers arrive without a copy of them here. Types are free: erased.
import type { Fact } from '../src/browser/protocol.js';

/** `settleMs` (T45): how long `loaded` waits for a frame before it is said without one — a tab not being drawn. `alone`:
 *  the scripts that hear it are not in the document yet, so what it has to say is kept until a second call without it. */
export const installFacts = (idleMs: number, settleMs: number, alone?: 'alone'): void => {
  const MARK = '__briefyFacts';
  const heard = (): void => {
    const there: unknown = Reflect.get(globalThis, MARK);
    if (alone === undefined && typeof there === 'function') Reflect.apply(there, null, []);
  };
  if (Reflect.has(globalThis, MARK)) { heard(); return; }
  let kept: unknown[] | null = alone === undefined ? null : [];
  const tell = (message: unknown): void => { if (kept === null) window.postMessage(message, '*'); else kept.push(message); };
  Reflect.set(globalThis, MARK, () => {
    const said = kept ?? [];
    kept = null;
    said.forEach(tell);
  });
  const TEXT_MAX = 200;
  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const LEVELS = ['error', 'warn'] as const;
  /** The mark a native box leaves on the document (T40); the runner spells it the same. */
  const BOX = 'data-briefy-box';

  /** Longer than a slow list takes, and well under the time a navigate is given. */
  const STANDING_MS = 4000;
  type Flight = { readonly id: number; /** Method and address, without the query: a page that listens asks the same one again. Its own number when not known, so no other is taken for it. */ readonly key: string; standing: boolean };
  const open = new Map<number, Flight>();
  let flights = 0;
  let last = performance.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleSaid = false;
  /** A `loaded` is owed: once per document, and again after a route the page changed by hand. */
  let loadOwed = true;
  let dialogSaid = '';
  const watched = new Set<string>();
  const counted = new Map<string, number>();

  const post = (fact: Fact): void => {
    tell({ briefy: 'fact', fact });
  };
  /** The words cut to `TEXT_MAX`, and beside them how many code points the cut left out, so a reader can say so;
   *  the text stays as a kept recording holds it. */
  const short = (s: string): { readonly text: string; readonly cut?: number } => {
    const all = s.replace(/\s+/gu, ' ').trim(), cut = all.length > TEXT_MAX ? Array.from(all.slice(TEXT_MAX)).length : 0;
    return cut > 0 ? { text: all.slice(0, TEXT_MAX), cut } : { text: all };
  };
  /** The words under an element, text node by text node: "Are you sure? Yes No", whatever the markup put between. */
  const wordsOf = (el: Element): ReturnType<typeof short> => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) parts.push(n.nodeValue ?? '');
    return short(parts.join(' '));
  };

  /** Every watched selector counted again; a count that moved is a fact. */
  const counts = (): void => {
    for (const selector of watched) {
      const n = document.querySelectorAll(selector).length;
      if (counted.get(selector) === n) continue;
      counted.set(selector, n);
      post({ kind: 'count', data: { selector, n } });
    }
  };

  /** The idle check: the page loaded, nothing in flight, and this is the first quiet since the last activity. */
  const check = (): void => {
    timer = null;
    if (open.size > 0 || idleSaid || document.readyState !== 'complete') return;
    idleSaid = true;
    post({ kind: 'idle', data: { ms: Math.round(performance.now() - last) } });
  };
  /** Something happened: the quiet starts over. */
  const active = (): void => {
    last = performance.now();
    idleSaid = false;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(check, idleMs);
  };

  const dialogs = (): void => {
    const open = [...document.querySelectorAll(DIALOGS)].find((d) => d instanceof HTMLElement && d.checkVisibility());
    const words = open === undefined ? { text: '' } : wordsOf(open);
    // The words alone decide whether this is news: a count that moves past the cut posts nothing more.
    const now = open === undefined ? '' : `open:${words.text}`;
    if (now === dialogSaid) return;
    dialogSaid = now;
    post({ kind: 'dialog', data: { open: open !== undefined, ...words } });
  };

  /** Once: after the next frame, or after `settleMs` when no frame is being drawn. */
  const afterFrame = (then: () => void): void => {
    let said = false;
    const once = (): void => {
      if (said) return;
      said = true;
      then();
    };
    requestAnimationFrame(once);
    setTimeout(once, settleMs);
  };
  /** The document complete, nothing in flight, and a frame drawn since (T45): what a navigate settles on. Said
   *  once the load's own requests are answered — a request still going at the frame owes it to the next — and
   *  again after a route the page changed by hand, where the document is complete already. */
  const awaited = (): boolean => [...open.values()].some((f) => !f.standing);
  const loaded = (): void => {
    if (!loadOwed || document.readyState !== 'complete' || awaited()) return;
    loadOwed = false;
    afterFrame(() => {
      if (!awaited()) post({ kind: 'loaded', data: { url: location.href } });
      else loadOwed = true;
    });
  };

  const routed = (): void => {
    post({ kind: 'route', data: { url: location.href } });
    active();
    loadOwed = true;
    loaded();
  };
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name].bind(history);
    history[name] = (data: unknown, unused: string, url?: string | URL | null): void => {
      original(data, unused, url);
      routed();
    };
  }
  window.addEventListener('popstate', routed);
  window.addEventListener('hashchange', routed);

  /** What is in flight, said on the window for the settle script (T45) — never a fact, never sent up. */
  const busy = (): void => {
    tell({ briefy: 'busy', open: [...open.values()] });
  };
  /** What the page passes is its own: a string, or any object with a string form, of this window or a frame's. '' for one
   *  with no address to read. */
  const keyOf = (method: unknown, asked: unknown): string => {
    try {
      const url: unknown = typeof asked === 'object' && asked !== null && 'url' in asked ? asked.url : asked;
      const address = String(url).split(/[?#]/u)[0] ?? '';
      return address === '' ? '' : `${String(method).toUpperCase()} ${address}`;
    } catch { return ''; }
  };
  const methodOf = (asked: unknown, init: unknown): unknown => {
    for (const from of [init, asked]) if (typeof from === 'object' && from !== null && 'method' in from && from.method !== undefined) return from.method;
    return 'GET';
  };
  /** Counting is Briefy's, the request the page's: nothing that fails here reaches it. */
  const quietly = <T>(count: () => T, otherwise: T): T => {
    try { return count(); } catch { return otherwise; }
  };
  /** A request counted from its start; what ends it is handed back. */
  const started = (key: string): (() => void) => {
    const id = flights += 1, flight: Flight = { id, key: key === '' ? `request ${String(id)}` : key, standing: false };
    open.set(flight.id, flight);
    active();
    busy();
    const stands = setTimeout(() => {
      flight.standing = true;
      busy();
      loaded();
    }, STANDING_MS);
    return () => {
      clearTimeout(stands);
      open.delete(flight.id);
      active();
      busy();
      loaded();
    };
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const finished = quietly(() => started(keyOf(quietly(() => methodOf(input, init), ''), input)), () => undefined);
    try {
      return await nativeFetch(input, init);
    } finally {
      quietly(finished, undefined);
    }
  };
  const addressed = new WeakMap<XMLHttpRequest, string>();
  const openXhr: unknown = Reflect.get(XMLHttpRequest.prototype, 'open');
  if (typeof openXhr === 'function') {
    Reflect.set(XMLHttpRequest.prototype, 'open', function (this: XMLHttpRequest, ...args: unknown[]): void {
      quietly(() => { addressed.set(this, keyOf(args[0], args[1])); }, undefined);
      Reflect.apply(openXhr, this, args);
    });
  }
  const send: unknown = Reflect.get(XMLHttpRequest.prototype, 'send');
  if (typeof send === 'function') {
    Reflect.set(XMLHttpRequest.prototype, 'send', function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
      quietly(() => { this.addEventListener('loadend', started(addressed.get(this) ?? ''), { once: true }); }, undefined);
      Reflect.apply(send, this, [body]);
    });
  }

  // A native box (T40): `alert`, `confirm` and `prompt` freeze the page until the browser answers them, and the
  // runner cannot see one — so each is marked on the document as it is called, and the runner reads the mark
  // after its act (`content-runner.ts`): the act that opened a box ends its batch. The box itself is the
  // browser's to hear and answer (`dialogs.ts`); `beforeunload` is not a call, and leaves no mark. That a box may stand
  // is also said while it opens, by an event a listener hears before the page stops: silence alone is a slow page.
  const standing = (how: 'opens' | 'over'): void => { document.dispatchEvent(new CustomEvent(BOX, { detail: how })); };
  window.addEventListener('beforeunload', () => {
    standing('opens');
    setTimeout(() => { standing('over'); });
  });
  for (const name of ['alert', 'confirm', 'prompt'] as const) {
    const native: unknown = Reflect.get(window, name);
    if (typeof native !== 'function') continue;
    Reflect.set(window, name, (...args: unknown[]): unknown => {
      document.documentElement.setAttribute(BOX, name);
      standing('opens');
      try {
        const said: unknown = Reflect.apply(native, window, args);
        return said;
      } finally {
        standing('over');
      }
    });
  }

  for (const level of LEVELS) {
    const original: unknown = Reflect.get(console, level);
    if (typeof original !== 'function') continue;
    Reflect.set(console, level, (...args: unknown[]): void => {
      post({ kind: 'console', data: { level, ...short(args.map(String).join(' ')) } });
      Reflect.apply(original, console, args);
    });
  }
  window.addEventListener('error', (e) => {
    post({ kind: 'console', data: { level: 'error', ...short(e.message) } });
  });
  window.addEventListener('unhandledrejection', (e) => {
    post({ kind: 'console', data: { level: 'error', ...short(String(e.reason)) } });
  });

  /** `watch`: the selectors whose counts are facts from here — the mirror relays the ask, a step program (T5) makes it. */
  window.addEventListener('message', (e) => {
    const data: unknown = e.data;
    if (e.source !== window || typeof data !== 'object' || data === null || !('briefy' in data) || data.briefy !== 'watch' || !('selectors' in data) || !Array.isArray(data.selectors)) return;
    for (const s of data.selectors) if (typeof s === 'string') watched.add(s);
    counts();
  });

  new MutationObserver(() => {
    active();
    dialogs();
    counts();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener('load', () => {
    active();
    loaded();
  });
  active();
  loaded();
};
