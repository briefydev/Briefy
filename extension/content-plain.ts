// The rows no control's own line says: a page is read as a person sees it, words, headings and pictures too, and a
// control that says it is one by nothing but the pointer it shows or a handler written on it. The mirror
// (`content-mirror.ts`) lists them beside the elements that call themselves controls, through the mark this leaves,
// on the composed walk of the tree script (`content-tree.ts`). Words are listed once, by the block they stand in: a
// sentence with a link in it is one row and the link another, and words that a button's name already holds are the
// button's. What is pressed with a row stands here too: a press on a word inside a control is a press on the control.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.

/** What the mirror asks for: which elements it lists by itself, what it calls one, and whether plain rows are wanted. */
type Wanted = { readonly listed: (el: Element) => boolean; readonly nameOf: (el: Element) => string; readonly plain: boolean };
/** A row to find room for: `always` whatever the room, `onTop` before the page under it. */
type Fitted = { readonly cost: number; readonly always: boolean; readonly onTop: boolean };
export type PlainMark = {
  /** Every row's element in composed order, those the mirror lists by itself among them. */
  readonly rows: (o: Wanted) => readonly Element[];
  /** What a row found here is: its role, and for a plain one its words as they are now. Null for any other element. */
  readonly said: (el: Element) => { readonly role: string; readonly words?: string } | null;
  /** The control a plain row stands in, shown or not, whose press a press on the row is. */
  readonly controlOf: (el: Element) => Element | null;
  /** A plain row's words, uncut. */
  readonly wordsOf: (el: Element) => string;
  /** The places of the rows there is room for (`frames.ts` `capped` does the same over a page with its frames). */
  readonly fit: (rows: readonly Fitted[], room: number) => readonly number[];
  /** Between the two, while nothing else on the page runs, the words of a block are put together once. */
  readonly keep: () => void;
  readonly forget: () => void;
};

export const installPlain = (): void => {
  const MARK = '__briefyPlain', TREE_MARK = '__briefyTree';
  if (Reflect.has(globalThis, MARK)) return;
  const NOISE = 'script, style, noscript, template, svg, [aria-hidden="true"], [hidden]';
  const PRESS = ['a[href]', 'button', 'input', 'select', 'textarea', 'summary', 'label', ...['button', 'link', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio', 'switch', 'treeitem'].map((r) => `[role="${r}" i]`)].join(', ');
  const HANDLED = '[onclick], [onmousedown], [onmouseup], [onpointerdown], [onpointerup]';
  const CLICKABLE = 'clickable', TEXT = 'text';
  const WORDS_MAX = 120;
  const kinds = new WeakMap<Element, string>(), controls = new WeakMap<Element, Element>();
  const children = (n: Node): readonly Node[] => {
    const tree: unknown = Reflect.get(globalThis, TREE_MARK);
    const fn: unknown = typeof tree === 'object' && tree !== null ? Reflect.get(tree, 'children') : undefined;
    const got: unknown = typeof fn === 'function' ? Reflect.apply(fn, tree, [n]) : [];
    return Array.isArray(got) ? got.filter((c): c is Node => c instanceof Node) : [];
  };
  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  /** A row's own ref is the only one read. */
  const unref = (s: string): string => s.replace(/\[(?=(?:f\d+\.)?e\d+\])/gu, '(');
  const cut = (s: string): string => (s.length <= WORDS_MAX ? s : `${s.slice(0, WORDS_MAX - 1)}…`);
  const displayOf = (el: Element): string => getComputedStyle(el).display;
  /** Whether an element is a part of the line around it, and no block of its own. */
  const inLine = (el: Element): boolean => ['inline', 'contents'].includes(displayOf(el));
  const seen = (el: Element): boolean => {
    if (!(el instanceof HTMLElement) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  /** The words of the block an element is: its own, and those of the elements in its lines but for the controls given;
   *  a button or a field in the line says its own. */
  const PART = 'a, label';
  const isPart = (c: Element, o: { readonly links: boolean }): boolean => !c.matches(NOISE) && inLine(c) && (!c.matches(PRESS) || (o.links && c.matches(PART))) && (displayOf(c) === 'contents' || seen(c));
  type Words = { readonly all: Map<Element, string>; readonly bare: Map<Element, string> };
  let kept: Words | null = null;
  const wordsNow = (el: Element, o: { readonly links: boolean }): string => collapse(children(el).map((c) => (c instanceof Text ? c.nodeValue ?? '' : c instanceof Element && isPart(c, o) ? wordsOf(c, o) : ' ')).join(''));
  const wordsOf = (el: Element, o = { links: true }): string => {
    const known = o.links ? kept?.all : kept?.bare, words = known?.get(el) ?? wordsNow(el, o);
    known?.set(el, words);
    return words;
  };
  /** Whether a block is nothing but links, with or without marks between them: each of them is a row, and it is none. */
  const isLinks = (el: Element): boolean => children(el).length > 0 && wordsOf(el) !== '' && wordsOf(el) !== wordsOf(el, { links: false }) && !/[\p{L}\p{N}]/u.test(wordsOf(el, { links: false }));
  const isPicture = (el: Element): boolean => el instanceof HTMLCanvasElement || (el instanceof HTMLImageElement && el.alt.trim() !== '');
  const plainRole = (el: Element): string => (isPicture(el) || /^H[1-6]$/u.test(el.tagName) ? el.tagName.toLowerCase() : TEXT);
  const allWords = (el: Element): string => unref(el instanceof HTMLImageElement ? collapse(el.alt) : el instanceof HTMLCanvasElement ? collapse(el.getAttribute('aria-label') ?? '') : wordsOf(el));
  const plainWords = (el: Element): string => cut(allWords(el));

  /** What stands around an element: the control a press on it is, the row whose name may say its words already, whether
   *  the pointer is a control's from further up, whether nobody sees it, and whether the block around it took its words. */
  type Around = { readonly control: Element | null; readonly row: { readonly press: boolean; readonly name: () => string } | null; readonly pointer: boolean; readonly hidden: boolean; readonly taken: boolean };
  const once = (read: () => string): (() => string) => { let kept: string | null = null; return () => (kept ??= read()); };
  const isSaid = (words: string, { row }: Around): boolean => row !== null && (row.press ? row.name().includes(words) : row.name() === words);

  const rows = (o: Wanted): readonly Element[] => {
    const out: Element[] = [];
    /** A control that says so by its pointer or a handler alone: the outermost that shows the pointer, and no label of
     *  a field that has a row. */
    const isListed = (el: Element): boolean => (el instanceof HTMLLabelElement ? el.control !== null && o.listed(el.control) : el.matches(PRESS));
    const handles = (el: Element, a: Around): boolean => (a.pointer ? false : getComputedStyle(el).cursor === 'pointer') || (a.row?.press !== true && el.matches(HANDLED));
    const isClickable = (el: Element, a: Around): boolean => !a.hidden && el !== document.body && !isListed(el) && handles(el, a) && seen(el);
    /** A plain row for an element, when it has one to give; whether the words of its lines are spoken for. */
    const plain = (el: Element, a: Around): boolean => {
      if (!o.plain || a.hidden || (a.taken && !isPicture(el)) || !seen(el)) return a.taken;
      const words = plainWords(el);
      if (words === '' ? !(el instanceof HTMLCanvasElement) : isSaid(words, a) || isLinks(el)) return words !== '';
      kinds.set(el, plainRole(el));
      if (a.control === null) controls.delete(el);
      else controls.set(el, a.control);
      out.push(el);
      return true;
    };
    /** What a control is to what stands in it; a label is its field. */
    const within = (el: Element, a: Around, is: { readonly own: boolean; readonly found: boolean }): Pick<Around, 'control' | 'row'> => {
      const { own, found } = is, of = el instanceof HTMLLabelElement ? el.control ?? el : el, press = el.matches(PRESS);
      const row = own || found || (of !== el && o.listed(of)) ? { press, name: once(() => o.nameOf(of)) } : a.row;
      return { control: press || found ? of : a.control, row };
    };
    /** A box that shows the pointer around one control of the same name is that control. */
    const isDouble = (el: Element, under: readonly Element[]): boolean => under.some((c) => o.listed(c) && o.nameOf(c) === o.nameOf(el));
    /** An element's own row, when it is a control; whether it says that itself or was found out. */
    const controlled = (el: Element, a: Around): { readonly own: boolean; readonly found: boolean } => {
      const own = o.listed(el), found = !own && isClickable(el, a);
      if (found) kinds.set(el, CLICKABLE);
      if (own || found) out.push(el);
      return { own, found };
    };
    const visit = (el: Element, a: Around): void => {
      const at = out.length, is = controlled(el, a);
      const inside = { ...within(el, a, is), pointer: getComputedStyle(el).cursor === 'pointer', hidden: a.hidden || el.matches(NOISE) };
      const taken = is.own || is.found ? wordsOf(el) === inside.row?.name() : plain(el, { ...a, ...inside });
      for (const c of children(el)) if (c instanceof Element) visit(c, { ...inside, taken: taken && inLine(c) });
      if (is.found && isDouble(el, out.slice(at + 1))) out.splice(at, 1);
    };
    visit(document.body, { control: null, row: null, pointer: false, hidden: false, taken: false });
    return out;
  };
  /** What stands on top has up to half the room, then the page from its start to the first row that does not fit. */
  const HALF = 0.5;
  const fit = (rows: readonly Fitted[], room: number): readonly number[] => {
    const kept = new Set(rows.flatMap((r, n) => (r.always ? [n] : [])));
    let left = rows.reduce((sum, r) => (r.always ? sum - r.cost : sum), room);
    const fill = (share: number, o: { readonly onTop: boolean }): void => {
      let own = share;
      for (const [n, r] of rows.entries()) {
        if (kept.has(n) || (o.onTop && !r.onTop)) continue;
        own -= r.cost;
        if (own < 0) return;
        kept.add(n);
        left -= r.cost;
      }
    };
    fill(Math.min(left, room * HALF), { onTop: true });
    fill(left, { onTop: false });
    return [...kept];
  };

  const mark: PlainMark = {
    rows,
    fit,
    keep: () => { kept = { all: new Map(), bare: new Map() }; },
    forget: () => { kept = null; },
    said: (el) => { const role = kinds.get(el); return role === undefined ? null : role === CLICKABLE ? { role } : { role, words: plainWords(el) }; },
    controlOf: (el) => controls.get(el) ?? null,
    wordsOf: allWords,
  };
  Reflect.set(globalThis, MARK, mark);
};
