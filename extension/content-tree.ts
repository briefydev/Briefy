// The composed walk (T39): the page as it is rendered, shadow roots and all. The mirror walked the light DOM,
// so anything inside a web component with a shadow root — a Lit form, a Shoelace button, a design system's
// `<x-field>` — had no ref, no name, no words, and a goal that had to type into one stopped with "nothing
// called …". This script is the one walk the others take: every element in composed order — the light tree,
// and under each host with an open shadow root that root's, a `<slot>` standing for what was put in it; a
// closed root stays closed, the host's line alone — a parent across the boundary, the element at a point down
// through the open roots (the document alone answers the host), whether one element holds another across it,
// the text nodes under an element the same way — a design system's button is named by the words its slot was
// given — and the page's rendered words with the roots' among them. First in the isolated world, before the
// look (`content-look.ts`), the mirror (`content-mirror.ts`) and the runner (`content-runner.ts`), which read
// the mark; the words script (`content-words.ts`) walks nodes of its own and crosses the boundary the same way.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.

/** What the other scripts read off the mark. */
export type TreeMark = {
  /** Direct rendered children, with open roots and assigned slots resolved by the same walk. */
  readonly children: (root: Node) => readonly Node[];
  /** Every element under `root`, in composed order: what a person sees, in the order they see it. */
  readonly each: (root: ParentNode, on: (el: Element) => void) => void;
  /** The text nodes under an element, in composed order: a slot's are the ones put in it. */
  readonly texts: (root: Node) => readonly Text[];
  /** The parent as rendered: the light parent, or the host of the shadow root the element is in. */
  readonly parentOf: (el: Element) => Element | null;
  /** The element at a viewport point, the deepest open shadow root's — never a host standing for what is in it. */
  readonly at: (x: number, y: number) => Element | null;
  /** What is over an element's centre (T37): the dialog the point hit into, else the whole of the thing over it — or
   *  null when the point hits the element itself, something within it, or something around it, which is a press a
   *  person could make. */
  readonly cover: (el: Element) => Element | null;
  /** Every element within what the page says is open over it: a modal dialog, a popover, and what an opened control
   *  opens. Such a thing often stands at the document's end. */
  readonly onTop: () => ReadonlySet<Element>;
  /** Whether `b` is `a` or within it, shadow roots crossed: what `Node.contains` cannot say across one. */
  readonly holds: (a: Element, b: Element) => boolean;
  /** The page's rendered words: the light tree's (`innerText`), and each open shadow root's, host by host. */
  readonly text: () => string;
  /** What the page looks like that no element's line says: `page: dark · aside 64px`. */
  readonly page: () => string;
  /** Where an element stands in the document, as a selector a hop (`x-form::shadow>…` through a root). */
  readonly path: (el: Element) => string;
};

export const installTree = (): void => {
  const MARK = '__briefyTree';
  if (Reflect.has(globalThis, MARK)) return;

  /** What is rendered under a node: its open shadow root's nodes, else its own — a slot among them standing
   *  for what was put in it, its fallback when nothing was; the slot itself is never seen. */
  const under = (n: Node): readonly Node[] => (n instanceof Element && n.shadowRoot !== null ? [...n.shadowRoot.childNodes] : [...n.childNodes]).flatMap((c) => (c instanceof HTMLSlotElement ? c.assignedNodes({ flatten: true }) : [c]));
  const nodes = (root: Node, on: (n: Node) => void): void => {
    for (const n of under(root)) {
      on(n);
      nodes(n, on);
    }
  };
  const each = (root: ParentNode, on: (el: Element) => void): void => { nodes(root, (n) => { if (n instanceof Element) on(n); }); };
  const texts = (root: Node): readonly Text[] => {
    const out: Text[] = [];
    nodes(root, (n) => { if (n instanceof Text) out.push(n); });
    return out;
  };
  const parentOf = (el: Element): Element | null => el.parentElement ?? (el.parentNode instanceof ShadowRoot ? el.parentNode.host : null);
  const at = (x: number, y: number): Element | null => {
    let hit = document.elementFromPoint(x, y);
    for (let deeper = hit?.shadowRoot?.elementFromPoint(x, y) ?? null; deeper !== null && deeper !== hit; deeper = hit.shadowRoot?.elementFromPoint(x, y) ?? null) hit = deeper;
    return hit;
  };
  const holds = (a: Element, b: Element): boolean => {
    for (let up: Element | null = b; up !== null; up = parentOf(up)) if (up === a) return true;
    return false;
  };
  const text = (): string => {
    const parts = [document.body.innerText];
    each(document.body, (el) => {
      if (el.shadowRoot !== null) for (const c of el.shadowRoot.children) if (c instanceof HTMLElement) parts.push(c.innerText);
    });
    return parts.join('\n');
  };

  // **What a person sees that no element's line says** (proof run 13): a theme toggle changes nothing in the tree but
  // the colours, and a sidebar collapsed keeps every link — so the driver called both "stuck: the screen did not
  // change", and the app shell's film could not show either. Read off what is painted, whatever framework painted it:
  // the colour behind the middle of the viewport, and the widths the side regions take.
  /** How bright each of red, green and blue reads to an eye (ITU-R BT.601). */
  const RED = 0.299;
  const GREEN = 0.587;
  const BLUE = 0.114;
  const LUMA = [RED, GREEN, BLUE];
  const FULL = 255;
  const HALF = 2;
  const DARK_BELOW = 0.5;
  const GRID_PX = 16;
  const SIDES = 3;
  const painted = (el: Element | null): readonly number[] | null => {
    for (let up = el; up !== null; up = parentOf(up)) {
      const rgb = (/rgba?\(([^)]+)\)/u.exec(getComputedStyle(up).backgroundColor)?.[1] ?? '').split(',').map(Number);
      if (rgb.length >= LUMA.length && (rgb[LUMA.length] ?? 1) > 0) return rgb;
    }
    return null;
  };
  const page = (): string => {
    // Below the content the canvas shows the body's colour — CSS paints it there when the root has none of its own.
    const rgb = painted(at(window.innerWidth / HALF, window.innerHeight / HALF)) ?? painted(document.body);
    const luma = rgb === null ? 1 : LUMA.reduce((sum, w, i) => sum + w * (rgb[i] ?? FULL), 0) / FULL;
    const sides = [...document.querySelectorAll('aside, nav, [role="navigation"], [role="complementary"]')].slice(0, SIDES).map((el) => `${el.tagName.toLowerCase()} ${String(Math.round(el.getBoundingClientRect().width / GRID_PX) * GRID_PX)}px`);
    return ['page:', luma < DARK_BELOW ? 'dark' : 'light', ...sides].join(' · ').replace(': ·', ':');
  };

  /** Where the element stands (T8, D15): from the nearest ancestor with an id — or the body — down to it, a tag a
   *  hop, numbered among its same-tag siblings only when it has any, `PATH_HOPS` at most; a host is passed as
   *  `x-form::shadow` (T39). Words that match on a different path are an element that moved; the print says so,
   *  the flow stands. */
  const PATH_HOPS = 8;
  const hop = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const alike = [...(el.parentNode?.children ?? [])].filter((c) => c.tagName === el.tagName);
    return alike.length > 1 ? `${tag}:nth-of-type(${String(alike.indexOf(el) + 1)})` : tag;
  };
  const hopsOf = (el: Element): string => {
    const hops: string[] = [];
    let below = '';
    for (let at: Element | null = el; at !== null && at !== document.body && hops.length < PATH_HOPS; at = parentOf(at)) {
      const named = at !== el && at.id !== '';
      hops.unshift(`${named ? `#${at.id}` : hop(at)}${below}`);
      if (named) return hops.join('>');
      below = at.parentNode instanceof ShadowRoot ? '::shadow' : '';
    }
    return hops.join('>');
  };

  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]', MIDDLE = 2;
  const cover = (el: Element): Element | null => {
    const r = el.getBoundingClientRect(), hit = at(r.x + r.width / MIDDLE, r.y + r.height / MIDDLE);
    if (hit === null || holds(el, hit) || holds(hit, el)) return null;
    const dialog = hit.closest(DIALOGS);
    if (dialog !== null && !holds(dialog, el)) return dialog;
    let over = hit;
    for (let up = parentOf(over); up !== null && !holds(up, el); up = parentOf(up)) over = up;
    return over;
  };

  const OPENED = '[aria-expanded="true"][aria-haspopup], [role="combobox"][aria-expanded="true"]';
  const openedBy = (control: Element): readonly Element[] => {
    const scope = control.getRootNode(), ids = `${control.getAttribute('aria-controls') ?? ''} ${control.getAttribute('aria-owns') ?? ''}`.split(/\s+/u).filter((id) => id !== '');
    return scope instanceof Document || scope instanceof ShadowRoot ? ids.flatMap((id) => scope.getElementById(id) ?? []) : [];
  };
  const onTop = (): ReadonlySet<Element> => {
    const out = new Set<Element>(), over: Element[] = [];
    each(document, (el) => { if (el.matches('dialog:modal, [aria-modal="true"], :popover-open')) over.push(el); else if (el.matches(OPENED)) over.push(...openedBy(el)); });
    for (const root of over) { out.add(root); each(root, (el) => { out.add(el); }); }
    return out;
  };

  const mark: TreeMark = { cover, onTop, children: under, each, texts, parentOf, at, holds, text, page, path: hopsOf };
  Reflect.set(globalThis, MARK, mark);
};
