// The settle script (T45, jev's rule): when a page has finished answering an act. Before it the runner waited
// for `IDLE_MS` of nothing after every act — five seconds of silence in a ten-step goal, paid before any page
// load or any model. Now `idle` is over when `SETTLE_FRAMES` animation frames pass in a row with nothing moved
// and nothing in flight, or `SETTLE_MS` pass so in a tab whose frames are not being drawn; `IDLE_MS` is the
// ceiling: the facts script's own `idle` still ends a wait, and a page moving every frame ends where it ended
// before, at the wait's own timeout. `quiet` is the old rule by name — `IDLE_MS` of nothing, nothing in flight —
// for a page that loads in pieces after its route. `options` is a combobox's wait: a visible option under what
// it controls with the typed words, `OPTIONS_MS` at most for a list to show at all, so the suggestion is clickable in the next step with no wait written. What
// is in flight is heard from the facts script as `busy` on the window — the one place `fetch` can be seen from
// — and the facts themselves as activity. A request the page had open before the last act is not waited for: a chat
// keeps one open for news and it never ends. A wait the frame rule ended is said as an `idle` fact of its own, on
// the window like the facts script's, so the daemon, the validator and a recording (T7) hear the page settle
// the moment it did and not half a second later. An act the page has not answered yet is watched for `ANSWER_MS`
// before either wait may end: a page that answers from a timer stands still for a while first, and two still frames
// after the press said that nothing had happened. An answer is something that moved or a field that took a value; a
// request alone is none, it only keeps the wait open while it runs. Beside the mirror in the isolated world; the runner reads the mark.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.

/** What the runner reads off the mark: the two waits, and the combobox's. */
type SettleMark = {
  /** A step that acts begins, named: a scroll and a hover are watched otherwise than a press. */
  readonly acting: (step: string) => void;
  /** The browser's own hands made an act, named, since the page was last read. */
  readonly acted: (step: string) => void;
  /** What moved since the last call: its `place` (a scroll, the focus, a field's value, a route, a dialog), or only its
   *  `content`, which a clock does too; null for nothing. */
  readonly looked: () => 'place' | 'content' | null;
  /** Where the boxes around an element are scrolled to now: a scroll to there is ours, and no answer of the page's. */
  readonly placed: (el: Element) => void;
  /** The page moved by most of a view: null, or why it did not move. */
  readonly scrolled: (dir: 'up' | 'down' | undefined) => string | null;
  readonly settled: (ms: number) => Promise<string | null>; readonly quiet: (ms: number) => Promise<string | null>; readonly options: (el: Element) => Promise<void>;
};

/** The wire's numbers (`protocol.ts`, on `welcome`): `idleMs` is `IDLE_MS`, `frames` `SETTLE_FRAMES`, `ms`
 *  `SETTLE_MS`, `optionsMs` `OPTIONS_MS`, `answerMs` `ANSWER_MS`. */
export const installSettle = (n: { readonly idleMs: number; readonly frames: number; readonly ms: number; readonly optionsMs: number; readonly answerMs: number }): void => {
  const MARK = '__briefySettle';
  if (Reflect.has(globalThis, MARK)) return;
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

  type Flight = { readonly id: number; readonly key: string; readonly standing: boolean };
  const isFlight = (v: unknown): v is Flight => isRecord(v) && typeof v['id'] === 'number' && typeof v['key'] === 'string' && typeof v['standing'] === 'boolean';
  /** The requests the page has open, as the facts script lists them. */
  let open: readonly Flight[] = [];
  /** Those open before the last act; null before the first one here, when a load's own rule holds (`standing`). */
  let before: Set<number> | null = null;
  /** The page listens on some of them, long open: one that ends is asked again, and the next to its address, kept in
   *  `ended`, takes its place. A short one, such as a save, has no such heir. */
  const listening = new Set<number>();
  let ended: string[] = [];
  /** An act has begun that no wait has followed: a press the browser makes itself splits a batch in two. */
  let owed = false;
  /** Whether the page has answered the last act, and whether anything moved since it was last read. */
  let answered = false, stirred = false, shifted = false;
  /** How long the last act is watched for an answer: a scroll is its own, code declared to read has none to give but what
   *  it moved or set in flight, and a menu opens under the pointer at once or after a small delay. An act before it with no
   *  answer yet keeps its own time. */
  const HOVER_MS = 300;
  let watchMs = 0;
  const watchOf = (step: string): number => (step === 'scroll' || step === 'code-reads' ? 0 : step === 'hover' ? Math.min(HOVER_MS, n.answerMs) : n.answerMs);
  const acting = (step: string): void => {
    movedNow();
    const mine = watchOf(step);
    watchMs = owed && !answered ? Math.max(watchMs, mine) : mine;
    answered = false;
    if (owed) return;
    owed = true;
    before = new Set(open.map((f) => f.id));
    listening.clear();
    ended = [];
  };
  const listed = (now: readonly Flight[]): void => {
    if (before !== null) {
      for (const f of open) if (before.has(f.id) && (f.standing || listening.has(f.id)) && !now.some((x) => x.id === f.id)) ended.push(f.key);
      for (const f of now) {
        const at = before.has(f.id) ? -1 : ended.indexOf(f.key);
        if (at < 0) continue;
        ended.splice(at, 1);
        before.add(f.id);
        listening.add(f.id);
      }
    }
    open = now;
  };
  /** Another document is on its way here: the page stands still until it comes, and has not answered yet. */
  let leavingTo = 0;
  const inflight = (): boolean => performance.now() < leavingTo || open.some((f) => (before === null ? !f.standing : !before.has(f.id)));
  /** Who hears a fact, by its kind, or a `busy`. */
  const listeners = new Set<(kind: string) => void>();
  const hear = (kind: string): void => {
    if (kind === 'route' || kind === 'dialog') answered = shifted = true;
    for (const l of listeners) l(kind);
  };
  window.addEventListener('message', (e) => {
    const data: unknown = e.data;
    if (e.source !== window || !isRecord(data)) return;
    if (data['briefy'] === 'busy' && Array.isArray(data['open'])) {
      listed(data['open'].filter(isFlight));
      hear('busy');
    }
    if (data['briefy'] === 'fact' && isRecord(data['fact']) && typeof data['fact']['kind'] === 'string') hear(data['fact']['kind']);
  });

  /** Who hears a mutation. One observer for every wait; its records are also taken by hand at a frame, since
   *  the callback is a microtask and a frame is asked whether anything moved before one runs. */
  const watchers = new Set<() => void>();
  const tell = (): void => {
    answered = stirred = true;
    for (const w of watchers) w();
  };
  const observer = new MutationObserver(tell);
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const movedNow = (): boolean => {
    const taken = observer.takeRecords().length > 0;
    if (taken) tell();
    return taken;
  };
  /** A field's own value is no mutation: the event it fires is what says that it was filled or ticked. */
  for (const type of ['input', 'change']) window.addEventListener(type, () => { answered = shifted = true; }, true);

  const navigation: unknown = Reflect.get(window, 'navigation');
  const goesOut = (e: Event): boolean => {
    const to: unknown = Reflect.get(e, 'destination');
    return isRecord(Object(to)) && Reflect.get(Object(to), 'sameDocument') === false && Reflect.get(e, 'downloadRequest') === null && String(Reflect.get(Object(to), 'url')).startsWith('http');
  };
  if (navigation instanceof EventTarget) {
    navigation.addEventListener('navigate', (e) => { if (goesOut(e)) leavingTo = performance.now() + n.answerMs; });
    for (const type of ['navigateerror', 'navigatesuccess']) navigation.addEventListener(type, () => { leavingTo = 0; });
  }

  /** What had the focus and what was open when the page was last read, and what was pressed since. */
  const focused = (): Element | null => {
    let el = document.activeElement;
    for (let deeper = el?.shadowRoot?.activeElement ?? null; deeper !== null; deeper = deeper.shadowRoot?.activeElement ?? null) el = deeper;
    return el;
  };
  let focus = focused(), openThen: readonly number[] = [], pressed: Node | null = null;
  window.addEventListener('mousedown', (e) => { const at = e.composedPath()[0]; pressed = at instanceof Node ? at : null; }, true);
  /** A press leaves the focus on the control it hit, which says nothing; a field that took it is ready for typing. */
  const focusMoved = (): boolean => {
    const now = focused();
    if (now === focus || now === null || now === document.body) return false;
    return now.matches('input, textarea, select') || (now instanceof HTMLElement && now.isContentEditable) || pressed === null || !now.contains(pressed);
  };
  /** Where each box we scrolled, or were about to, stood. */
  const stood = new Map<Element, string>();
  const spot = (el: Element): string => `${String(el.scrollLeft)},${String(el.scrollTop)}`;
  const page = (): Element => document.scrollingElement ?? document.documentElement;
  const placed = (el: Element): void => {
    stood.set(page(), spot(page()));
    const above = (at: Element): Element | null => { const root = at.getRootNode(); return at.parentElement ?? (root instanceof ShadowRoot ? root.host : null); };
    for (let up: Element | null = el; up !== null; up = above(up)) stood.set(up, spot(up));
  };
  window.addEventListener('scroll', (e) => {
    const el = e.target instanceof Element ? e.target : page();
    if (stood.get(el) !== spot(el)) shifted = true;
  }, true);
  const looked = (): 'place' | 'content' | null => {
    movedNow();
    const was = focusMoved() || shifted ? 'place' : stirred ? 'content' : null;
    stirred = shifted = false;
    focus = focused();
    pressed = null;
    openThen = open.map((f) => f.id);
    for (const el of [...stood.keys()]) if (el.isConnected) stood.set(el, spot(el)); else stood.delete(el);
    return was;
  };
  const acted = (step: string): void => {
    movedNow();
    if (owed) return;
    watchMs = watchOf(step);
    answered = stirred || shifted;
    owed = true;
    before = new Set(openThen);
    listening.clear();
    ended = [];
  };
  /** The box that scrolls under the middle of the view, a feed or an app's main pane, else the page; one that moved
   *  nothing says so. */
  const HALF = 2, SCROLL_FRACTION = 0.8;
  const scrolled = (dir: 'up' | 'down' | undefined): string | null => {
    let el = document.elementFromPoint(window.innerWidth / HALF, window.innerHeight / HALF);
    while (el !== null && !(/auto|scroll|overlay/u.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
    const box = el ?? page(), was = box.scrollTop;
    placed(box);
    box.scrollBy({ top: (dir === 'up' ? -1 : 1) * Math.min(box.clientHeight, window.innerHeight) * SCROLL_FRACTION, behavior: 'instant' });
    return box.scrollTop === was ? `scroll ${dir ?? 'down'} moved nothing: the page is at its ${dir === 'up' ? 'top' : 'end'} — scroll {ref} to an element instead` : null;
  };

  /** The page settled by the frame rule, said as the fact the facts script would say `idleMs` later. */
  const settledSaid = (since: number): void => {
    window.postMessage({ briefy: 'fact', fact: { kind: 'idle', data: { ms: Math.round(performance.now() - since) } } }, '*');
  };

  /** One wait: over when `hushMs` pass with nothing moved, nothing heard and nothing in flight — or, given a
   *  frame count, when that many frames pass so in a row — or the facts script says idle; `ms` is the end. */
  const waiting = (o: { readonly ms: number; readonly hushMs: number; readonly frames: number; readonly what: string }): Promise<string | null> =>
    new Promise((resolve) => {
      let quiet = 0;
      let frame = 0;
      let since = performance.now();
      const watchedTo = since + watchMs;
      /** The last act has had no answer, and its time for one is not over. */
      const unanswered = (): boolean => owed && !answered && performance.now() < watchedTo;
      let hush: ReturnType<typeof setTimeout> | null = null;
      const done = (error: string | null): void => {
        owed = false;
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        if (hush !== null) clearTimeout(hush);
        watchers.delete(restart);
        listeners.delete(heard);
        resolve(error);
      };
      /** Settled on this script's own word: said as an idle, once, where the wait was the frame rule's. */
      const settled = (): void => {
        done(null);
        if (o.frames > 0) settledSaid(since);
      };
      const arm = (): void => {
        if (hush !== null) clearTimeout(hush);
        hush = setTimeout(() => {
          if (!inflight() && !unanswered()) settled();
          else arm();
        }, o.hushMs);
      };
      /** Something moved, or a request began or ended: the count starts over. */
      const restart = (): void => {
        quiet = 0;
        since = performance.now();
        arm();
      };
      const heard = (kind: string): void => {
        if (kind !== 'idle') restart();
        else if (!unanswered()) done(null);
      };
      const tick = (): void => {
        quiet = movedNow() || inflight() ? 0 : quiet + 1;
        if (quiet >= o.frames && !unanswered()) {
          settled();
          return;
        }
        frame = requestAnimationFrame(tick);
      };
      const timer = setTimeout(() => { done(unanswered() && !inflight() ? null : `${o.what} did not come within ${String(o.ms)} ms`); }, o.ms);
      watchers.add(restart);
      listeners.add(heard);
      arm();
      if (o.frames > 0) frame = requestAnimationFrame(tick);
    });

  const visible = (el: Element): boolean => el instanceof HTMLElement && el.checkVisibility();
  /** Where a combobox's options are listed: what `aria-controls` names, else the document. */
  const listOf = (el: Element): readonly ParentNode[] => {
    const named = (el.getAttribute('aria-controls') ?? '').split(/\s+/u).map((id) => document.getElementById(id)).filter((x) => x !== null);
    return named.length === 0 ? [document] : named;
  };
  /** Words as a field and its options are matched: one case, no accents — "Zurich" is "Zürich". */
  const plain = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  /** A combobox's options (row 2): a visible option under what it controls, within `optionsMs`; a field that
   *  shows none costs that much once. A list that stands but has no option with the typed words is the one
   *  before the typing (2026-09-24: a kept flow clicked "Zurich" on Google's old list): the new one is waited
   *  for, `MATCH_MS` at most. */
  const MATCH_MS = 2000;
  const options = (el: Element): Promise<void> =>
    new Promise((resolve) => {
      const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? plain(el.value) : '';
      const listed = (): readonly Element[] => listOf(el).flatMap((root) => [...root.querySelectorAll('[role="option"]')].filter(visible));
      const shown = (): boolean => listed().some((o) => typed === '' || plain(o.textContent).includes(typed));
      const done = (): void => {
        clearTimeout(timer);
        watchers.delete(look);
        resolve();
      };
      const look = (): void => {
        if (shown()) done();
      };
      let timer = setTimeout(() => {
        if (listed().length === 0) done();
        else timer = setTimeout(done, MATCH_MS - n.optionsMs);
      }, n.optionsMs);
      watchers.add(look);
      look();
    });

  const mark: SettleMark = {
    acting,
    acted,
    looked,
    placed,
    scrolled,
    settled: (ms) => waiting({ ms, hushMs: n.ms, frames: n.frames, what: 'idle' }),
    quiet: (ms) => waiting({ ms, hushMs: n.idleMs, frames: 0, what: 'quiet' }),
    options,
  };
  Reflect.set(globalThis, MARK, mark);
};
