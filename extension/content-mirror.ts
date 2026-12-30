// The mirror (T4): a page as data. Every interactive element — a link, a button, a field, anything with a role,
// a tabindex or `contenteditable` — gets a stable `e<n>` ref the moment it is first seen (a WeakMap: the same
// element keeps its ref for as long as it is in the document, and a page that swapped one panel keeps every
// other ref, so the tree's diff after a click is the click's change and nothing else), its role, its accessible
// name in the short form — `aria-labelledby`, `aria-label`, its label, its own text, an image's alt, a
// placeholder, a title — its box, and what a field holds (never a password). `snapshot` answers the refs and the
// tree as text, one line an element, `SNAPSHOT_REFS` at most and `+N more` where rows were left out; the page's own words are the words
// script's (`content-words.ts`). It runs in the isolated world, where `chrome.runtime` is, and relays the facts
// `content-facts.ts` posts from the page's world to the service worker. Installed once per document. The runner
// (T5, `content-runner.ts`) shares the world and finds an element by its ref, or by its role and name, through
// the mark this leaves. The look of an element and its code name (T6, `content-look.ts`) come through that
// script's mark: a line carries the look where the name alone would not tell the element apart — none, a code
// name, or one another line has. What is over an element (T37) — a banner, a modal, a sticky bar at the point a
// press would land — is named through the same mark, as a line of its own, so a click the page could never get
// is refused with the cover's name. What an element *meant* when it was listed (T46) — its guard: role, name,
// state, href, and the words of the row, form or dialog around it — is kept here per snapshot, and the same
// mark says, right before the runner acts on a ref, which field of it moved since; a ref that means something
// else now is never pressed. One mirror per document (T38): a frame's gives its refs the frame's number —
// `f3.e7` — and an iframe row the number of the frame it holds, both read off the frame script's mark
// (`content-frame.ts`); the daemon walks the frames by those numbers and puts each frame's rows under its
// iframe's line, never guessing which box is which. What pressing an element pays with is the payment script's
// (`content-payment.ts`), read through its mark. What is walked (T39) is the document as rendered — open
// shadow roots and their slots as the tree script (`content-tree.ts`) walks them through its mark — so a web
// component's fields have refs and names like any other, a path crosses the boundary as `x-form::shadow>…`,
// and a cover is read down through the roots; a closed root stays the host's line alone. The page's words, headings
// and pictures, and a control only its pointer gives away, are found by the plain script (`content-plain.ts`); on a
// page past the caps the rows are the first of the document, with the frames and what stands on top.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself — only its arguments; types are erased and free.
import type { Answer, Ref } from '../src/browser/protocol.js';
import type { Guard } from './content-guards.js';
import type { FrameMark } from './content-frame.js';
import type { LookMark } from './content-look.js';
import type { PlainMark } from './content-plain.js';
import type { TreeMark } from './content-tree.js';

export const installMirror = (snapshotRefs: number, textChars: number): void => {
  const MARK = '__briefyMirror';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  const LOOK_MARK = '__briefyLook', TREE_MARK = '__briefyTree', PAYMENT_MARK = '__briefyPayment', PLAIN_MARK = '__briefyPlain';
  const NAME_MAX = 60, VALUE_MAX = 60;
  const INTERACTIVE = 'a[href], button, input, select, textarea, [role], [tabindex], [contenteditable]';
  /** What gets a ref: the interactive elements, and every iframe (T38) — its line is where its frame's rows go. */
  const REFFED = `${INTERACTIVE}, iframe`;
  const LANDMARK = 'main, nav, header, footer, aside, form, dialog';
  const STRUCTURAL = `h1, h2, h3, h4, h5, h6, img[alt], ${LANDMARK}`;
  const NOISE = 'script, style, noscript, template, svg, [aria-hidden="true"], [hidden]';
  /** What an element stands in, for its guard (T46): the row, the form or the dialog whose words say which one
   *  it is — "the Delete in Alice's row" — read up to `GUARD_CHARS`. Nothing wider: a page's words are not one
   *  element's meaning. */
  const AROUND = 'form, dialog, [role="dialog"], article, li, tr, [role="row"]';
  const GUARD_CHARS = 2000;
  /** FNV-1a, 32 bits (Fowler–Noll–Vo): a guard's fields as one short string on the wire — a page has no
   *  synchronous digest, and a hash that is not a secret needs none. */
  const FNV_OFFSET = 0x811c9dc5, FNV_PRIME = 0x01000193, RADIX = 36;
  const INPUT_ROLE: Record<string, string> = { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox' };
  const TAG_ROLE: Record<string, string> = { A: 'link', BUTTON: 'button', TEXTAREA: 'textbox', SELECT: 'combobox', IMG: 'img', MAIN: 'main', NAV: 'nav', HEADER: 'header', FOOTER: 'footer', ASIDE: 'aside', FORM: 'form', DIALOG: 'dialog' };
  const refs = new WeakMap<Element, string>();
  let next = 0;
  /** One of a mark's functions — another script's, on the window — called on it: what it answers is read as
   *  the shape wanted, never trusted. */
  const callOn = (markName: string, key: string, args: readonly unknown[]): unknown => {
    const m: unknown = Reflect.get(globalThis, markName);
    const fn: unknown = typeof m === 'object' && m !== null ? Reflect.get(m, key) : undefined;
    return typeof fn === 'function' ? Reflect.apply(fn, m, args) : undefined;
  };
  /** The frame this document is (T38), and which frame an iframe here holds, off the frame script's mark
   *  (`content-frame.ts`): 0 and nothing while that script is not in this page. */
  const FRAME = 'iframe', FRAME_MARK = '__briefyFrame';
  const framer = (): FrameMark | null => {
    if (typeof Reflect.get(globalThis, FRAME_MARK) !== 'object') return null;
    const num = (key: string, args: readonly unknown[]): number | undefined => {
      const v: unknown = callOn(FRAME_MARK, key, args);
      return typeof v === 'number' ? v : undefined;
    };
    return { frame: () => num('frame', []) ?? 0, holds: (el) => num('holds', [el]) };
  };
  const frameNo = (): number => framer()?.frame() ?? 0;

  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
  const refOf = (el: Element): string => {
    const known = refs.get(el);
    if (known !== undefined) return known;
    next += 1;
    const frame = frameNo();
    const ref = `${frame === 0 ? '' : `f${String(frame)}.`}e${String(next)}`;
    refs.set(el, ref);
    return ref;
  };
  const visible = (el: Element): boolean => {
    if (!(el instanceof HTMLElement) || !el.checkVisibility({ visibilityProperty: !el.matches(FRAME) })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit !== null && explicit !== '') return explicit;
    const found = plain.said(el);
    if (found !== null) return found.role;
    if (el instanceof HTMLInputElement) return INPUT_ROLE[el.type] ?? 'textbox';
    if (el instanceof HTMLSelectElement && el.multiple) return 'listbox';
    if (el.hasAttribute('contenteditable')) return 'textbox';
    return TAG_ROLE[el.tagName] ?? el.tagName.toLowerCase();
  };
  /** The elements `aria-labelledby` names, in the tree the element is in: a shadow root's ids are its own. */
  const byIds = (el: Element, ids: string): string => {
    const scope = el.getRootNode();
    return collapse(ids.split(/\s+/u).map((id) => (scope instanceof Document || scope instanceof ShadowRoot ? scope.getElementById(id)?.textContent : '') ?? '').join(' '));
  };
  const isField = (el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement => el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
  const isPress = (el: HTMLInputElement): boolean => el.type === 'submit' || el.type === 'button' || el.type === 'reset';
  /** The tree script's mark (T39): the composed walk. It is in every page before this script is (`pages.ts`,
   *  `page-scripts.ts`); a page without it lists nothing, which is what its absence is. */
  const asElement = (v: unknown): Element | null => (v instanceof Element ? v : null);
  const asNodes = (v: unknown): readonly Node[] => (Array.isArray(v) ? v.filter((n): n is Node => n instanceof Node) : []);
  const asTexts = (v: unknown): readonly Text[] => (Array.isArray(v) ? v.filter((n): n is Text => n instanceof Text) : []);
  const tree: Omit<TreeMark, 'text' | 'holds' | 'at'> = { children: (root) => asNodes(callOn(TREE_MARK, 'children', [root])), each: (root, on) => { callOn(TREE_MARK, 'each', [root, on]); }, texts: (root) => asTexts(callOn(TREE_MARK, 'texts', [root])), parentOf: (el) => asElement(callOn(TREE_MARK, 'parentOf', [el])), onTop: () => { const v = callOn(TREE_MARK, 'onTop', []); return new Set(v instanceof Set ? [...v].filter((el): el is Element => el instanceof Element) : []); }, cover: (el) => asElement(callOn(TREE_MARK, 'cover', [el])), page: () => { const p = callOn(TREE_MARK, 'page', []); return typeof p === 'string' ? p : ''; }, path: (el) => { const p = callOn(TREE_MARK, 'path', [el]); return typeof p === 'string' ? p : ''; } };
  /** The words under an element, text node by text node in composed order (T39: a slot's are the words put in
   *  it), the ones under `except` left out: a label's own words without the field it wraps — a select's
   *  options, a textarea's text are the field's, not its name. */
  const wordsOf = (el: Element, except: Element | null): string => collapse(tree.texts(el).filter((n) => except?.contains(n) !== true).map((n) => n.nodeValue ?? '').join(' '));
  /** A field's label: the `<label>` for it, a pressable input's value, else its placeholder. */
  const labelOf = (el: Element): string => {
    if (!isField(el)) return '';
    const labelled = [...(el.labels ?? [])].map((l) => wordsOf(l, el)).find((t) => t !== '');
    if (labelled !== undefined) return labelled;
    return el instanceof HTMLInputElement && isPress(el) ? el.value : (el.getAttribute('placeholder') ?? '');
  };
  /** AccName 1.2 name from content: a child's text alternative replaces only that child's subtree; siblings
   *  still contribute, including a price next to a labelled date. Raw context words remain `wordsOf`. */
  const contentName = (el: Element): string => collapse(tree.children(el).map((child) => { if (child instanceof Text) return child.nodeValue ?? '';
    return child instanceof Element && !child.matches(NOISE) ? accessibleName(child) : ''; }).join(' '));
  /** What the element itself says it is called: an image its alt, a landmark its first heading, the rest their content. */
  const ownText = (el: Element): string => (el instanceof HTMLImageElement ? el.alt : el.matches(LANDMARK) ? (el.querySelector('h1, h2, h3, h4, h5, h6')?.textContent ?? '') : contentName(el));
  /** An explicit label takes precedence over the element's content. */
  const authorName = (el: Element): string => { const labelledBy = el.getAttribute('aria-labelledby'); return (labelledBy === null ? '' : byIds(el, labelledBy)) || collapse(el.getAttribute('aria-label') ?? ''); };
  /** The accessible name, short form: what a person would call the element. */
  /** What a cut name's "…" stands for, by code point (a lone half of a split pair is one), said beside the name and never
   *  in it: a kept flow matches the name as it is. */
  const cutBy = new WeakMap<Element, number>(), valueCutBy = new WeakMap<Element, number>(), wholeBy = new WeakMap<Element, string>(), valueWholeBy = new WeakMap<Element, string>(), pastMax = (s: string, max = NAME_MAX): number => (s.length <= max ? 0 : Array.from(s.slice(max - 1)).length);
  const accessibleName = (el: Element): string => { const own = authorName(el) || collapse(labelOf(el)) || collapse(ownText(el)) || collapse(el.querySelector('img[alt]')?.getAttribute('alt') ?? '') || collapse(el.getAttribute('title') ?? ''); cutBy.set(el, pastMax(own)); wholeBy.set(el, own.length > NAME_MAX ? cut(own, GUARD_CHARS) : ''); return cut(own, NAME_MAX); };
  const cutSaid = (el: Element, by = cutBy): string => { const n = by.get(el) ?? 0; return n === 0 ? '' : ` (+${String(n)} characters)`; };
  /** One key of something another script handed over — a mark's answer, a message on the window — never trusted. */
  const got = (v: unknown, k: string): unknown => (typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined);
  const field = (v: unknown, k: string): string => { const value = got(v, k); return typeof value === 'string' ? value : ''; };
  const asLook = (v: unknown): NonNullable<Ref['look']> => ({ colour: field(v, 'colour'), kind: field(v, 'kind'), place: field(v, 'place'), near: field(v, 'near') });
  /** The look script's mark (T6), when it is in this page. */
  const looker = (): LookMark | null => {
    const m: unknown = Reflect.get(globalThis, LOOK_MARK);
    if (typeof m !== 'object' || m === null || typeof Reflect.get(m, 'lookOf') !== 'function' || typeof Reflect.get(m, 'codeNameOf') !== 'function') return null;
    return { lookOf: (el, name) => asLook(callOn(LOOK_MARK, 'lookOf', [el, name])), codeNameOf: (el) => field({ name: callOn(LOOK_MARK, 'codeNameOf', [el]) }, 'name') };
  };
  /** The plain script's mark: it is in every page before this script is; a page without it lists nothing. */
  const plain: PlainMark = {
    rows: (o) => { const v = callOn(PLAIN_MARK, 'rows', [o]); return Array.isArray(v) ? v.filter((el): el is Element => el instanceof Element) : []; },
    said: (el) => { const v = el.matches(REFFED) ? null : callOn(PLAIN_MARK, 'said', [el]), words = got(v, 'words'); return field(v, 'role') === '' ? null : { role: field(v, 'role'), ...(typeof words === 'string' ? { words } : {}) }; },
    controlOf: (el) => asElement(callOn(PLAIN_MARK, 'controlOf', [el])),
    fit: (rows, room) => { const v = callOn(PLAIN_MARK, 'fit', [rows, room]); return Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : []; },
    wordsOf: (el) => field({ words: callOn(PLAIN_MARK, 'wordsOf', [el]) }, 'words'),
    keep: () => { callOn(PLAIN_MARK, 'keep', []); },
    forget: () => { callOn(PLAIN_MARK, 'forget', []); },
  };
  const isPlain = (el: Element): boolean => plain.said(el)?.words !== undefined;
  /** The name and where it came from: the page's own, else what the app's code left (T6 row 2), else ''. */
  const namedOf = (el: Element): Pick<Ref, 'name' | 'nameFrom'> => {
    const words = plain.said(el)?.words, own = words ?? accessibleName(el);
    if (words !== undefined) { cutBy.delete(el); wholeBy.delete(el); }
    if (own !== '' || words !== undefined) return { name: own };
    const code = looker()?.codeNameOf(el) ?? '';
    return code === '' ? { name: '' } : { name: code, nameFrom: 'code' };
  };
  const nameOf = (el: Element): string => namedOf(el).name;
  const isTick = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
  const drawnValue = (el: Element): string | undefined => collapse(el.getAttribute('aria-valuetext') ?? el.getAttribute('aria-valuenow') ?? '') || undefined;
  /** What a field holds, never a password; a select its chosen option's words, a slider the page drew what it says. */
  const heldOf = (el: Element): string | undefined => {
    if (el instanceof HTMLSelectElement) return collapse(el.selectedOptions[0]?.textContent ?? '');
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return drawnValue(el);
    if (isTick(el)) return undefined;
    return (el instanceof HTMLInputElement && el.type === 'password') || el.value === '' ? undefined : el.value;
  };
  // Counted only where a value is shown, so a hidden one leaves no count behind.
  const valueOf = (el: Element): string | undefined => { const held = heldOf(el); valueCutBy.set(el, held === undefined ? 0 : pastMax(held, VALUE_MAX)); valueWholeBy.set(el, held !== undefined && held.length > VALUE_MAX ? cut(held, GUARD_CHARS) : ''); return held === undefined ? undefined : cut(held, VALUE_MAX); };
  const isDisabled = (el: Element): boolean => ((el instanceof HTMLButtonElement || isField(el)) && el.disabled) || el.getAttribute('aria-disabled') === 'true';
  const stateOf = (el: Element): Pick<Ref, 'value' | 'checked' | 'disabled'> => { const value = valueOf(el); return { ...(value === undefined ? {} : { value }), ...(isTick(el) ? { checked: el.checked } : {}), ...(isDisabled(el) ? { disabled: true } : {}) }; };
  /** The look as words on the line: colour and kind, the place, the nearest text. */
  const lookSaid = (r: Pick<Ref, 'look'>): string => (r.look === undefined ? '' : ` · ${r.look.colour} ${r.look.kind} · ${r.look.place}${r.look.near === '' ? '' : ` · near "${r.look.near}"`}`);
  const refLine = (r: Omit<Ref, 'box'>, o: { readonly shown: boolean; readonly cut: string; readonly valueCut: string }): string => `${r.role} "${r.name}"${o.cut}${r.nameFrom === undefined ? '' : ` (${r.nameFrom} name)`} [${r.ref}]${r.value === undefined ? '' : ` = "${r.value}"${o.valueCut}`}${r.checked === undefined ? '' : r.checked ? ' checked' : ' unchecked'}${r.disabled === true ? ' disabled' : ''}${o.shown ? lookSaid(r) : ''}`;
  /** In a frame, the path starts with the frame (T38): the same words in two frames are two elements. */
  const pathOf = (el: Element): string => (frameNo() === 0 ? tree.path(el) : `f${String(frameNo())}>${tree.path(el)}`);
  const boxOf = (el: Element): Ref['box'] => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  /** An iframe's box is the box its document draws in — inside its border and its padding — so a frame's boxes add up
   *  to the page's when the daemon offsets them by it. */
  const innerBox = (el: Element): Ref['box'] => {
    const b = boxOf(el), s = getComputedStyle(el), left = Number.parseFloat(s.paddingLeft), top = Number.parseFloat(s.paddingTop);
    return { x: Math.round(b.x + el.clientLeft + left), y: Math.round(b.y + el.clientTop + top), w: Math.round(el.clientWidth - left - Number.parseFloat(s.paddingRight)), h: Math.round(el.clientHeight - top - Number.parseFloat(s.paddingBottom)) };
  };

  /** The elements a snapshot lists, in composed order: the interactive ones, under `all` the structural too, and with
   *  `words` the page's plain rows. */
  const listed = (filter: 'interactive' | 'all', o = { words: false }): readonly Element[] => plain.rows({
    listed: (el) => (el.matches(REFFED) || (filter === 'all' && el.matches(STRUCTURAL))) && !el.matches(NOISE) && !(el instanceof HTMLInputElement && el.type === 'hidden') && visible(el),
    nameOf: accessibleName,
    plain: o.words,
  });
  /** One element as a row: a ref when it is interactive, a line alone when it is structural. */
  type Row = { readonly entry: Ref; readonly el: Element } | { readonly entry: null; readonly line: string };
  const isStructural = (el: Element): boolean => !el.matches(REFFED) && plain.said(el) === null;
  /** The words of the row, form or dialog an element stands in, without what is written in its editable boxes: a goal's
   *  own typing is not a change around the button it presses next. */
  const aroundOf = (el: Element): string => {
    const c = el.closest(AROUND);
    return c === null ? '' : cut(collapse(tree.texts(c).filter((n) => n.parentElement?.isContentEditable !== true).map((n) => n.nodeValue ?? '').join(' ')), GUARD_CHARS);
  };
  /** A cut name's and a shown value's whole words, only where they were cut: a change past the cut is a change too. */
  const uncutOf = (el: Element): Guard => { const name = wholeBy.get(el) ?? '', value = valueWholeBy.get(el) ?? ''; return { ...(name === '' ? {} : { nameWhole: name }), ...(value === '' ? {} : { valueWhole: value }) }; };
  const guardOf = (el: Element, r: Pick<Ref, 'role' | 'name' | 'value' | 'checked' | 'disabled'>): Guard => ({ role: r.role, name: r.name, value: r.value ?? '', checked: r.checked === undefined ? '' : r.checked ? 'yes' : 'no', disabled: r.disabled === true ? 'yes' : 'no', expanded: el.getAttribute('aria-expanded') ?? '', href: el.getAttribute('href') ?? '', around: aroundOf(el), ...uncutOf(el) });
  const hashOf = (g: Guard): string => {
    let h = FNV_OFFSET;
    for (const ch of Object.values(g).join('\u001f')) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), FNV_PRIME) >>> 0;
    return h.toString(RADIX);
  };
  /** The whole words' digest on the wire (`protocol.ts` `uncut`), for a check made on the daemon's side. */
  const uncutSaid = (g: Guard): { readonly uncut?: string } => (g['nameWhole'] === undefined && g['valueWhole'] === undefined ? {} : { uncut: hashOf({ name: g['nameWhole'] ?? '', value: g['valueWhole'] ?? '' }) });
  const GUARDS = '__briefyGuards';
  const fields = new WeakMap<Element, Guard>();
  /** One element as the mirror lists it: its ref, role, name, box, path, state — its look (T6), its guard (T46),
   *  its frame and, for an iframe, the frame it holds (T38). */
  const entryOf = (el: Element): Ref => {
    const named = namedOf(el), words = isPlain(el), look = words ? undefined : looker()?.lookOf(el, named.name);
    const inside = framer()?.holds(el), frame = frameNo();
    const base = { ref: refOf(el), role: roleOf(el), ...named, box: el.matches(FRAME) ? innerBox(el) : boxOf(el), path: pathOf(el), ...stateOf(el) };
    const guard = guardOf(el, base);
    fields.set(el, guard);
    return { ...base, ...(words ? { plain: true } : {}), ...(look === undefined ? {} : { look }), guard: hashOf(guard), ...uncutSaid(guard), ...(frame === 0 ? {} : { frame }), ...(inside === undefined ? {} : { holds: inside }) };
  };
  const rowOf = (el: Element, { onTop }: { readonly onTop: boolean }): Row => (isStructural(el) ? { entry: null, line: `${roleOf(el)} "${nameOf(el)}"${cutSaid(el)}` } : { entry: { ...entryOf(el), ...(onTop ? { onTop } : {}) }, el });
  /** Advertise selection only where the observed control identifies a supported popup. */
  const selectionHint = (el: Element): string => {
    if (el.matches(':disabled, [aria-disabled="true"], [readonly]') || el.closest('[inert]') !== null) return '';
    if (el instanceof HTMLSelectElement) return ' · select by exact value';
    if (el.getAttribute('role') !== 'combobox') return '';
    const kind = el.getAttribute('aria-haspopup') ?? 'listbox';
    if (kind !== 'listbox') return ` · popup ${['dialog', 'grid', 'tree', 'menu'].includes(kind) ? kind : 'unverified'}`;
    const selection = callOn('__briefyTyping', 'listboxSelection', [el]);
    if (selection === 'observe') return ' · open and observe the visible choices';
    return selection === 'exact' ? ' · select by exact value' : ' · popup listbox';
  };
  /** A line carries the look when the name alone would not tell the element apart: no name, a name from the
   *  app's code, or a name another ref on the page has too. */
  const lineOf = (row: Row, dup: ReadonlySet<string>): string => (row.entry === null ? row.line : `${refLine(row.entry, { shown: row.entry.plain !== true && (row.entry.name === '' || row.entry.nameFrom !== undefined || dup.has(row.entry.name.toLowerCase())), cut: cutSaid(row.el), valueCut: cutSaid(row.el, valueCutBy) })}${selectionHint(row.el)}`);
  /** The names two rows or more share: what a line has to say more about (T6). */
  const duplicated = (rows: readonly Row[]): ReadonlySet<string> => {
    const seen = new Set<string>(), dup = new Set<string>();
    for (const row of rows) {
      const name = row.entry === null || row.entry.plain === true ? '' : row.entry.name.toLowerCase();
      if (name !== '') (seen.has(name) ? dup : seen).add(name);
    }
    return dup;
  };
  /** What pressing an element pays with, off the payment script's mark (`content-payment.ts`). Without the mark nothing
   *  was read, so the press is held as one that pays. */
  const factOf = (el: Element): Pick<Ref, 'pays' | 'form' | 'beside'> => {
    const v = callOn(PAYMENT_MARK, 'of', [el]), numbers = (list: unknown): number[] | null => (Array.isArray(list) ? list.filter((n): n is number => typeof n === 'number') : null);
    if (typeof v !== 'object' || v === null) return { pays: true };
    const form = numbers(got(v, 'form')), beside = numbers(got(v, 'beside'));
    return { ...(got(v, 'pays') === true ? { pays: true } : {}), ...(form === null ? {} : { form }), ...(beside === null ? {} : { beside }) };
  };
  /** A word inside a control is pressed with that control: whatever either goes with. */
  const paidOf = (el: Element): Pick<Ref, 'pays' | 'form' | 'beside'> => {
    const own = factOf(el), control = plain.controlOf(el), around = control === null || !isPlain(el) ? {} : factOf(control);
    const both = (a: readonly number[] = [], b: readonly number[] = []): number[] => [...new Set([...a, ...b])];
    return around.pays === undefined && around.form === undefined ? own : { ...own, ...(around.pays === true ? { pays: true } : {}), form: both(own.form, around.form), beside: both(own.beside, around.beside) };
  };
  /** The rows there is room for (`content-plain.ts` `fit`), each with its line, and how many were left out before it. */
  type Lined = { readonly row: Row; readonly line: string; readonly before: number };
  const fitting = (els: readonly Element[], bound: ReadonlySet<string>): { readonly lined: readonly Lined[]; readonly after: number } => {
    const onTop = tree.onTop(), fits = (from: readonly Element[], room: number, cost: (el: Element) => number): readonly Element[] => { const kept = new Set(plain.fit(from.map((el) => ({ cost: cost(el), always: el.matches(FRAME) || bound.has(refOf(el)), onTop: onTop.has(el) })), room)); return from.filter((_, n) => kept.has(n)); };
    const among = fits(els, snapshotRefs, () => 1), rows = new Map(among.map((el) => [el, rowOf(el, { onTop: onTop.has(el) })] as const)), dup = duplicated([...rows.values()]);
    const lines = new Map([...rows].map(([el, row]) => [el, { row, line: lineOf(row, dup) }] as const)), kept = new Set(fits(among, textChars, (el) => (lines.get(el)?.line.length ?? 0) + 1));
    const lined: Lined[] = [];
    let before = 0;
    for (const el of els) {
      const row = kept.has(el) ? lines.get(el) : undefined;
      if (row !== undefined) lined.push({ ...row, before });
      before = row === undefined ? before + 1 : 0;
    }
    return { lined, after: before };
  };
  /** A row as code reads it: its line with no look, a plain one's words uncut. */
  const said = (el: Element): string => refLine({ ref: refOf(el), role: roleOf(el), ...namedOf(el), ...(isPlain(el) ? { name: plain.wordsOf(el) } : {}), ...stateOf(el) }, { shown: false, cut: cutSaid(el), valueCut: cutSaid(el, valueCutBy) });
  const isTyped = (el: Element): boolean => el instanceof HTMLElement && el.isContentEditable;
  /** What code reads besides (`protocol.ts` `whole`): `lines` the rows the caps kept. */
  const wholeOf = (els: readonly Element[], lines: ReadonlyMap<Element, string>): Omit<Extract<Answer, { of: 'snapshot' }>, 'of' | 'refs' | 'text' | 'more'> => ({
    all: els.map((el) => { const line = lines.get(el); return line === undefined || isPlain(el) ? said(el) : line; }),
    fields: els.filter((el) => isTyped(el) || valueOf(el) !== undefined).map((el) => { const value = valueOf(el); return { ref: refOf(el), role: roleOf(el), name: nameOf(el), ...(value === undefined ? {} : { value }), ...(isTyped(el) ? { typed: true as const } : {}) }; }),
  });
  /** `words`: the plain rows too; `whole`: with what code reads besides; `find`: only the rows that hold these words. */
  type Asked = { readonly words: boolean; readonly whole: boolean; readonly find: string; /** Refs a step is about to act on: listed whatever the caps. */ readonly bound: ReadonlySet<string> };
  const movedOf = (moved: unknown): { readonly moved?: 'place' | 'content' } => (moved === 'place' || moved === 'content' ? { moved } : {});
  const observed = (filter: 'interactive' | 'all', o: Asked): Answer => {
    const { find, bound } = o, every = listed(filter, o), sought = collapse(find).toLowerCase(), moved = movedOf(callOn('__briefySettle', 'looked', []));
    const asked = every.filter((el) => (!isStructural(el) || nameOf(el) !== '') && (sought === '' || el.matches(FRAME) || said(el).toLowerCase().includes(sought)));
    const { lined, after } = fitting(asked, bound), more = asked.length - lined.length;
    const refs_: Ref[] = [];
    const lines: string[] = [];
    const guards = new Map<string, Guard>(), shown = new Map<Element, string>();
    const leftOut = (n: number): void => { if (n > 0) lines.push(`+${String(n)} more`); };
    for (const { row, line, before } of lined) {
      leftOut(before);
      if (row.entry !== null) {
        refs_.push({ ...row.entry, ...paidOf(row.el) });
        shown.set(row.el, line);
        guards.set(row.entry.ref, fields.get(row.el) ?? guardOf(row.el, row.entry));
      }
      lines.push(line);
    }
    leftOut(after);
    const observation = callOn(GUARDS, 'remember', [guards, refs_]);
    if (typeof observation !== 'string') return { of: 'error', code: 'stale', text: 'the original observations are not available in this document' };
    return { of: 'snapshot', refs: refs_.map((ref) => ({ ...ref, observation })), text: lines.join('\n'), more, view: { w: window.innerWidth, h: window.innerHeight }, page: tree.page(), ...(o.whole ? { ...wholeOf(every, shown), document: observation.replace(/:\d+$/u, ''), url: location.href, ...moved } : {}), ...(callOn(PAYMENT_MARK, 'payment', []) !== false ? { payment: true } : {}) };
  };

  const snapshot = (filter: 'interactive' | 'all', o: Asked): Answer => {
    plain.keep();
    try { return observed(filter, o); } finally { plain.forget(); }
  };

  /** The element a ref names, while it is in the document — any element ever given one, a cover (T37) among
   *  them; a detached one is nobody's, which is what `stale` is. */
  const elementOf = (ref: string): Element | null => {
    const all: Element[] = [];
    tree.each(document.body, (el) => { all.push(el); });
    return all.find((el) => refs.get(el) === ref) ?? null;
  };
  /** An element as a step can name it: its role, its name, its ref — one given here if it had none. */
  const stepLine = (el: Element): string => `${roleOf(el)} "${nameOf(el)}"${cutSaid(el)} [${refOf(el)}]`;
  /** What is over an element's centre (T37), as a line — `dialog "Cookies" [e12]`, given a ref here if it had none. */
  const coverOf = (el: Element): string | null => { const over = tree.cover(el); return over === null ? null : stepLine(over); };
  const MIN_WORD = 3;
  const wordsIn = (s: string): readonly string[] => s.toLowerCase().split(/[^a-z0-9]+/u).filter((w) => w.length >= MIN_WORD);
  const lookWords = (el: Element): readonly string[] => { const e = entryOf(el); return wordsIn([e.name, e.look?.colour ?? '', e.look?.kind ?? '', e.look?.place ?? '', e.look?.near ?? ''].join(' ')); };
  /** The elements a person could mean by `want` when none is called exactly that: the ones whose names hold it,
   *  else the ones whose name and look (T6) hold every word of it — "blue save", "auto-renew toggle". */
  const nearOf = (among: readonly Element[], want: string): readonly Element[] => {
    const within = among.filter((el) => nameOf(el).toLowerCase().includes(want)), words = wordsIn(want);
    return within.length > 0 || words.length === 0 ? within : among.filter((el) => words.every((w) => lookWords(el).includes(w)));
  };
  /** How many candidates one answer lists; the rest are counted, and a read of the page lists them all. */
  const CANDIDATES = 12;
  /** Candidates as a step's author reads them: the snapshot's own lines, look and all — two with one name differ there. */
  const linesOf = (els: readonly Element[]): string => [...els.slice(0, CANDIDATES).map((el) => refLine(entryOf(el), { shown: true, cut: cutSaid(el), valueCut: cutSaid(el, valueCutBy) })), ...(els.length > CANDIDATES ? [`+${String(els.length - CANDIDATES)} more, in the page as read`] : [])].join('; ');
  /** The visible interactive element whose name is exactly `name`, of `role` when one is given, while one and
   *  only one is. Anything else is the author's to choose by ref, never pressed here: the several called exactly
   *  that (`same`, counted), or the ones that only resemble it — "Save" is not "Save as template". */
  const find = (role: string, name: string): Element | { readonly same: boolean; readonly said: string } => {
    const want = collapse(name).toLowerCase();
    const among = listed('interactive', { words: role !== '' }).filter((el) => role === '' || roleOf(el) === role);
    const same = among.filter((el) => nameOf(el).toLowerCase() === want);
    const [one] = same;
    if (one !== undefined && same.length === 1) return one;
    return same.length > 1 ? { same: true, said: `${String(same.length)}: ${linesOf(same)}` } : { same: false, said: linesOf(nearOf(among, want)) };
  };
  const currentGuard = (el: Element): Guard => guardOf(el, { role: roleOf(el), ...namedOf(el), ...stateOf(el) });
  /** The first field of a ref's guard that is not what it was at the last snapshot (T46), said as
   *  `name "Save" → "Saving…"` — the words around it cut to where they differ — or null while the element
   *  still means what it did, or for a ref no snapshot listed (a cover's, a name-only step's). */
  const changed = (ref: string, el: Element, observation?: string): string | null => {
    const why = callOn(GUARDS, 'changed', [ref, currentGuard(el), observation]);
    return why === null || typeof why === 'string' ? why : 'the original observations are not available in this document';
  };
  /** The control that took a gone one's place takes its ref too: whatever acts on it next finds it by that. */
  const heirOf = (ref: string, observation: string): Element | null => { const el = asElement(callOn(GUARDS, 'heir', [ref, observation, listed('interactive', { words: true }).map((x) => ({ el: x, guard: currentGuard(x), paid: paidOf(x) }))])); if (el !== null) refs.set(el, ref); return el; };
  Reflect.set(globalThis, MARK, { elementOf, entryOf, find, coverOf, changed, nameOf: accessibleName, currentGuard, heirOf, tookOver: (ref: string, observation: string): unknown => callOn(GUARDS, 'tookOver', [ref, observation]) });

  /** A geometry read may validate a planned target, but cannot replace the meaning it was chosen for. */
  const observedSnapshot = (filter: 'interactive' | 'all', o: Omit<Asked, 'bound'>, bindings: unknown): Answer => {
    const pairs: readonly (readonly [string, unknown])[] = typeof bindings === 'object' && bindings !== null ? Object.entries(bindings) : [];
    for (const [ref, observation] of pairs) {
      const el = elementOf(ref);
      const why = el === null ? 'the original target is no longer in this document' : typeof observation !== 'string' ? 'the original observation is invalid' : changed(ref, el, observation);
      if (why !== null) return { of: 'error', code: 'stale', text: `${ref} changed since it was read: ${why}` };
    }
    return snapshot(filter, { ...o, bound: new Set(pairs.map(([ref]) => ref)) });
  };

  /** The worker's question of the mirror, answered: a snapshot. */
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: Answer) => void) => {
    if (typeof m !== 'object' || m === null || !('type' in m)) return false;
    if (m.type === 'snapshot') sendResponse(observedSnapshot('filter' in m && m.filter === 'all' ? 'all' : 'interactive', { words: got(m, 'plain') === true, whole: got(m, 'whole') === true, find: field(m, 'find') }, got(m, 'observations')));
    else if (m.type === 'watch' && 'selectors' in m) window.postMessage({ briefy: 'watch', selectors: m.selectors }, '*');
    return false;
  });
  /** What the page's world may say, and all it may: a page's own script posts on this same window, so a URL is the
   *  one this world reads itself, and a request, a tab opened, a download, a native box or a hand's words are the
   *  browser's to say — a forged loopback route had turned the money gate off, a forged tab moved the hands. */
  const PAGE_SAYS = new Set(['route', 'loaded', 'idle', 'dialog', 'count', 'console']);
  window.addEventListener('message', (e) => {
    const fact = e.source === window && got(e.data, 'briefy') === 'fact' ? got(e.data, 'fact') : undefined;
    const kind = field(fact, 'kind');
    const said = PAGE_SAYS.has(kind) ? got(fact, 'data') : undefined;
    if (typeof said !== 'object' || said === null || 'native' in said) return;
    void chrome.runtime.sendMessage({ type: 'fact', fact: kind === 'route' || kind === 'loaded' ? { kind, data: { url: location.href } } : fact });
  });
};
