// Which frame this document is (T38), and which frame each `<iframe>` in it holds — beside the mirror in the
// isolated world, one per document. The worker names a frame by the browser's own number for it (`frames.ts`;
// the daemon's own Chrome by its numbering, `cdp-frames.ts`); named, the frame keeps the number, says it up to
// the document above — which finds the `<iframe>` whose window it came from and says it holds it — and answers
// only once the document above has said so: whoever named it can read that document's tree right after and
// find the iframe's `holds`. The mirror (`content-mirror.ts`) reads both through the mark this leaves: its refs
// carry the number (`f3.e7`), its iframe rows carry `holds`.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.

/** What the mirror reads off the mark: this document's frame number (0 at the top), and the number an iframe
 *  holds, when its frame has said. */
export type FrameMark = { readonly frame: () => number; readonly holds: (el: Element) => number | undefined };
/** What a frame answers once named: its number, said back so the namer knows the scripts are in. */
type Framed = { readonly of: 'frame'; readonly frame: number };

export const installFrame = (): void => {
  const MARK = '__briefyFrame';
  if (Reflect.has(globalThis, MARK)) return;
  /** How long a named frame waits for the document above to say it heard: a parent with no scripts never does. */
  const HELD_MS = 500;
  let frame = 0;
  const holds = new WeakMap<Element, number>();
  const heldBack = new Set<() => void>();

  /** Named: the number kept, said up, and answered once the document above says it holds this frame. */
  const framed = (id: number): Promise<void> => {
    frame = id;
    if (window.parent === window) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => { heldBack.delete(done); resolve(); };
      heldBack.add(done);
      setTimeout(done, HELD_MS);
      window.parent.postMessage({ briefy: 'frame', id }, '*');
    });
  };
  /** A frame's word up, or the parent's back, on the window: `{ briefy, id }` from another window, else null.
   *  The other window is known by identity alone — a window of another world is no `Window` of this one. */
  const framing = (e: MessageEvent): { readonly briefy: unknown; readonly id: number } | null => {
    const data: unknown = e.data;
    if (e.source === window || typeof data !== 'object' || data === null || !('briefy' in data) || !('id' in data) || typeof data.id !== 'number') return null;
    return { briefy: data.briefy, id: data.id };
  };
  /** The iframe a window is in, open shadow roots walked (`content-tree.ts`) where the document's own have none. */
  const iframeOf = (source: MessageEventSource | null): HTMLIFrameElement | undefined => {
    const own = [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === source);
    if (own !== undefined) return own;
    const tree: unknown = Reflect.get(globalThis, '__briefyTree');
    const each: unknown = typeof tree === 'object' && tree !== null ? Reflect.get(tree, 'each') : undefined;
    const inside: HTMLIFrameElement[] = [];
    if (typeof each === 'function') Reflect.apply(each, tree, [document.body, (el: unknown) => { if (el instanceof HTMLIFrameElement && el.contentWindow === source) inside.push(el); }]);
    return inside[0];
  };
  window.addEventListener('message', (e) => {
    const said = framing(e);
    if (said === null) return;
    if (said.briefy === 'held' && said.id === frame) for (const done of heldBack) done();
    const el = said.briefy === 'frame' ? iframeOf(e.source) : undefined;
    if (el === undefined) return;
    holds.set(el, said.id);
    el.contentWindow?.postMessage({ briefy: 'held', id: said.id }, '*');
  });

  const mark: FrameMark = { frame: () => frame, holds: (el) => holds.get(el) };
  Reflect.set(globalThis, MARK, mark);
  /** A native box in this document, as the facts script says it: passed on at once, since the page stops while one stands. */
  document.addEventListener('data-briefy-box', (e) => { if (e instanceof CustomEvent) void chrome.runtime.sendMessage({ type: 'box', how: e.detail === 'opens' ? 'opens' : 'over' }).catch(() => undefined); });
  /** The worker's one question here: the frame's number, taken — answered once the document above holds it. */
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: Framed) => void) => {
    if (typeof m !== 'object' || m === null || !('type' in m) || m.type !== 'frame' || !('id' in m) || typeof m.id !== 'number') return false;
    const id = m.id;
    void framed(id).then(() => { sendResponse({ of: 'frame', frame: id }); });
    return true;
  });
};
