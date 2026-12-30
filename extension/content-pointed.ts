// The one script in every page before anyone asks (T10): which element the user last right-clicked, remembered
// where "Ask Briefy about this" will look for it — and, asked `pointed` by the worker, "this tab": that element
// while it is fresh, else the one holding the selection, else the field with the focus — the nearest interactive
// one up from it, or the element itself — as the mirror (`content-mirror.ts`) lists it, through the mark the
// mirror leaves in the same isolated world; and the words selected. Nothing points at the body: a page with
// nothing marked is the page, and the URL says which. Nothing leaves the page until it is asked. A classic
// script, as the manifest loads one: no import, no export (`tsconfig.json moduleDetection`), so its
// answer shape (`Pointed`) is spelled in the context receiver (`context.ts`).
(() => {
  const MARK = '__briefyPointed';
  if (Reflect.has(globalThis, MARK)) return;
  const MIRROR = '__briefyMirror';
  const FRESH_MS = 30_000;
  /** The most of a selection handed over, as `context.ts` SELECTION_MAX: more than the daemon reads, so it still sees
   *  that more was marked, and little enough for the session's storage. Its whole length goes with it. */
  const SELECTION_MAX = 2000;
  const INTERACTIVE = 'a[href], button, input, select, textarea, [role], [tabindex], [contenteditable]';
  const pointed: { el: Element | null; at: number } = { el: null, at: 0 };
  Reflect.set(globalThis, MARK, pointed);
  document.addEventListener(
    'contextmenu',
    (e) => {
      pointed.el = e.target instanceof Element ? e.target : null;
      pointed.at = Date.now();
    },
    true,
  );

  const isField = (el: Element): boolean => el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
  const rightClicked = (): Element | null => (pointed.el?.isConnected === true && Date.now() - pointed.at < FRESH_MS ? pointed.el : null);
  const holdingSelection = (): Element | null => {
    const anchor = document.getSelection()?.anchorNode ?? null;
    return anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
  };
  const focusedField = (): Element | null => (document.activeElement !== null && isField(document.activeElement) ? document.activeElement : null);
  /** The element pointed at, or none: the page itself is not an element to point at. */
  const pointedAt = (): Element | null => {
    const el = rightClicked() ?? holdingSelection() ?? focusedField();
    const target = el?.closest(INTERACTIVE) ?? el;
    return target === null || target === document.body || target === document.documentElement ? null : target;
  };
  /** The element as the mirror lists it, through its mark — null while no mirror is in the page. */
  const entryOf = (el: Element): unknown => {
    const m: unknown = Reflect.get(globalThis, MIRROR);
    const fn: unknown = typeof m === 'object' && m !== null ? Reflect.get(m, 'entryOf') : undefined;
    return typeof fn === 'function' ? Reflect.apply(fn, m, [el]) : null;
  };
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: unknown) => void) => {
    if (typeof m !== 'object' || m === null || !('type' in m) || m.type !== 'pointed') return false;
    const target = pointedAt();
    const words = (document.getSelection()?.toString() ?? '').replace(/\s+/gu, ' ').trim();
    sendResponse({ of: 'pointed', selection: words.slice(0, SELECTION_MAX), selected: words.length, ref: target === null ? null : entryOf(target) });
    return false;
  });
})();
