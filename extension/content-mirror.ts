// The mirror (T4): a page as data. Every interactive element — a link, a button, a field, anything with a role,
// a tabindex or `contenteditable` — gets a stable `e<n>` ref the moment it is first seen (a WeakMap: the same
// element keeps its ref for as long as it is in the document, and a page that swapped one panel keeps every
// other ref, so the tree's diff after a click is the click's change and nothing else), its role, its accessible
// name in the short form — `aria-labelledby`, `aria-label`, its label, its own text, an image's alt, a
// placeholder, a title — its box, and what a field holds (never a password). `snapshot` answers the refs and the
// tree as text, one line an element, `SNAPSHOT_REFS` at most and `+N more`; the page's own words are the words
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
// and a cover is read down through the roots; a closed root stays the host's line alone.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself — only its arguments; types are erased and free.
import type { Answer, Ref } from '../src/browser/protocol.js';
import type { Guard } from './content-guards.js';
import type { FrameMark } from './content-frame.js';
import type { LookMark } from './content-look.js';
import type { TreeMark } from './content-tree.js';

export const installMirror = (snapshotRefs: number, textChars: number): void => {
  const MARK = '__briefyMirror';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  const LOOK_MARK = '__briefyLook', TREE_MARK = '__briefyTree', PAYMENT_MARK = '__briefyPayment';
  const NAME_MAX = 60, VALUE_MAX = 60;
  const INTERACTIVE = 'a[href], button, input, select, textarea, [role], [tabindex], [contenteditable]';
  /** What gets a ref: the interactive elements, and every iframe (T38) — its line is where its frame's rows go. */
  const REFFED = `${INTERACTIVE}, iframe`;
  const LANDMARK = 'main, nav, header, footer, aside, form, dialog';
  const STRUCTURAL = `h1, h2, h3, h4, h5, h6, img[alt], ${LANDMARK}`;
  const NOISE = 'script, style, noscript, template, svg, [aria-hidden="true"], [hidden]';
  /** What a cover is named by when it is in one (T37): the dialog, not the paragraph the point happened to hit. */
  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  /** What an element stands in, for its guard (T46): the row, the form or the dialog whose words say which one
   *  it is — "the Delete in Alice's row" — read up to `GUARD_CHARS`. Nothing wider: a page's words are not one
   *  element's meaning. */
  const AROUND = 'form, dialog, [role="dialog"], article, li, tr, [role="row"]';
  const GUARD_CHARS = 2000;
  /** FNV-1a, 32 bits (Fowler–Noll–Vo): a guard's fields as one short string on the wire — a page has no
   *  synchronous digest, and a hash that is not a secret needs none. */
  const FNV_OFFSET = 0x811c9dc5, FNV_PRIME = 0x01000193, RADIX = 36;
  const HALF = 2, SCROLL_FRACTION = 0.8;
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
    if (!(el instanceof HTMLElement) || !el.checkVisibility()) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit !== null && explicit !== '') return explicit;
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
  const tree: Omit<TreeMark, 'text'> = { children: (root) => asNodes(callOn(TREE_MARK, 'children', [root])), each: (root, on) => { callOn(TREE_MARK, 'each', [root, on]); }, texts: (root) => asTexts(callOn(TREE_MARK, 'texts', [root])), parentOf: (el) => asElement(callOn(TREE_MARK, 'parentOf', [el])), at: (x, y) => asElement(callOn(TREE_MARK, 'at', [x, y])), holds: (a, b) => callOn(TREE_MARK, 'holds', [a, b]) === true, page: () => { const p = callOn(TREE_MARK, 'page', []); return typeof p === 'string' ? p : ''; } };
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
  const accessibleName = (el: Element): string => { const own = authorName(el) || collapse(labelOf(el)) || collapse(ownText(el)) || collapse(el.querySelector('img[alt]')?.getAttribute('alt') ?? '') || collapse(el.getAttribute('title') ?? ''); return cut(own, NAME_MAX); };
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
  /** The name and where it came from: the page's own, else what the app's code left (T6 row 2), else ''. */
  const namedOf = (el: Element): Pick<Ref, 'name' | 'nameFrom'> => {
    const own = accessibleName(el);
    if (own !== '') return { name: own };
    const code = looker()?.codeNameOf(el) ?? '';
    return code === '' ? { name: '' } : { name: code, nameFrom: 'code' };
  };
  const nameOf = (el: Element): string => namedOf(el).name;
  const isTick = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
  /** What a field holds, never a password; a select its chosen option's words. */
  const valueOf = (el: Element): string | undefined => {
    if (el instanceof HTMLSelectElement) return cut(collapse(el.selectedOptions[0]?.textContent ?? ''), VALUE_MAX);
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || isTick(el)) return undefined;
    return (el instanceof HTMLInputElement && el.type === 'password') || el.value === '' ? undefined : cut(el.value, VALUE_MAX);
  };
  const isDisabled = (el: Element): boolean => ((el instanceof HTMLButtonElement || isField(el)) && el.disabled) || el.getAttribute('aria-disabled') === 'true';
  const stateOf = (el: Element): Pick<Ref, 'value' | 'checked' | 'disabled'> => { const value = valueOf(el); return { ...(value === undefined ? {} : { value }), ...(isTick(el) ? { checked: el.checked } : {}), ...(isDisabled(el) ? { disabled: true } : {}) }; };
  /** The look as words on the line: colour and kind, the place, the nearest text. */
  const lookSaid = (r: Ref): string => (r.look === undefined ? '' : ` · ${r.look.colour} ${r.look.kind} · ${r.look.place}${r.look.near === '' ? '' : ` · near "${r.look.near}"`}`);
  const refLine = (r: Ref, o: { readonly shown: boolean }): string => `${r.role} "${r.name}"${r.nameFrom === undefined ? '' : ` (${r.nameFrom} name)`} [${r.ref}]${r.value === undefined ? '' : ` = "${r.value}"`}${r.checked === undefined ? '' : r.checked ? ' checked' : ' unchecked'}${r.disabled === true ? ' disabled' : ''}${o.shown ? lookSaid(r) : ''}`;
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
    for (let at: Element | null = el; at !== null && at !== document.body && hops.length < PATH_HOPS; at = tree.parentOf(at)) {
      const named = at !== el && at.id !== '';
      hops.unshift(`${named ? `#${at.id}` : hop(at)}${below}`);
      if (named) return hops.join('>');
      below = at.parentNode instanceof ShadowRoot ? '::shadow' : '';
    }
    return hops.join('>');
  };
  /** In a frame, the path starts with the frame (T38): the same words in two frames are two elements. */
  const pathOf = (el: Element): string => (frameNo() === 0 ? hopsOf(el) : `f${String(frameNo())}>${hopsOf(el)}`);
  const boxOf = (el: Element): Ref['box'] => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  /** An iframe's box is the box its document draws in — inside its border — so a frame's boxes add up to the
   *  page's when the daemon offsets them by it. */
  const innerBox = (el: Element): Ref['box'] => {
    const b = boxOf(el);
    return { x: b.x + el.clientLeft, y: b.y + el.clientTop, w: el.clientWidth, h: el.clientHeight };
  };

  /** The elements a snapshot lists, in composed order: the interactive ones, and under `all` the structural too. */
  const listed = (filter: 'interactive' | 'all'): readonly Element[] => {
    const out: Element[] = [];
    tree.each(document.body, (el) => {
      if (el.matches(NOISE) || (el instanceof HTMLInputElement && el.type === 'hidden') || !visible(el)) return;
      if (el.matches(REFFED) || (filter === 'all' && el.matches(STRUCTURAL))) out.push(el);
    });
    return out;
  };
  /** One element as a row: a ref when it is interactive and there is room for one; a line alone when it is
   *  structural — or nothing, for a landmark with nothing to call it (`skip`), or an interactive element past
   *  the cap (`more`). */
  type Row = { readonly entry: Ref; readonly el: Element } | { readonly entry: null; readonly line: string } | 'skip' | 'more';
  /** The words of the row, form or dialog an element stands in, without what is written in its editable boxes: a goal's
   *  own typing is not a change around the button it presses next. */
  const aroundOf = (el: Element): string => {
    const c = el.closest(AROUND);
    return c === null ? '' : cut(collapse(tree.texts(c).filter((n) => n.parentElement?.isContentEditable !== true).map((n) => n.nodeValue ?? '').join(' ')), GUARD_CHARS);
  };
  const guardOf = (el: Element, r: Pick<Ref, 'role' | 'name' | 'value' | 'checked' | 'disabled'>): Guard => ({ role: r.role, name: r.name, value: r.value ?? '', checked: r.checked === undefined ? '' : r.checked ? 'yes' : 'no', disabled: r.disabled === true ? 'yes' : 'no', expanded: el.getAttribute('aria-expanded') ?? '', href: el.getAttribute('href') ?? '', around: aroundOf(el) });
  const hashOf = (g: Guard): string => {
    let h = FNV_OFFSET;
    for (const ch of Object.values(g).join('\u001f')) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), FNV_PRIME) >>> 0;
    return h.toString(RADIX);
  };
  const GUARDS = '__briefyGuards';
  const fields = new WeakMap<Element, Guard>();
  /** One element as the mirror lists it: its ref, role, name, box, path, state — its look (T6), its guard (T46),
   *  its frame and, for an iframe, the frame it holds (T38). */
  const entryOf = (el: Element): Ref => {
    const named = namedOf(el), look = looker()?.lookOf(el, named.name);
    const inside = framer()?.holds(el), frame = frameNo();
    const base = { ref: refOf(el), role: roleOf(el), ...named, box: el.matches(FRAME) ? innerBox(el) : boxOf(el), path: pathOf(el), ...stateOf(el) };
    const guard = guardOf(el, base);
    fields.set(el, guard);
    return { ...base, ...(look === undefined ? {} : { look }), guard: hashOf(guard), ...(frame === 0 ? {} : { frame }), ...(inside === undefined ? {} : { holds: inside }) };
  };
  const rowOf = (el: Element, o: { readonly room: boolean }): Row => {
    if (!el.matches(REFFED)) return nameOf(el) === '' ? 'skip' : { entry: null, line: `${roleOf(el)} "${nameOf(el)}"` };
    return o.room ? { entry: entryOf(el), el } : 'more';
  };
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
  const lineOf = (row: Exclude<Row, 'skip' | 'more'>, dup: ReadonlySet<string>): string => (row.entry === null ? row.line : `${refLine(row.entry, { shown: row.entry.name === '' || row.entry.nameFrom !== undefined || dup.has(row.entry.name.toLowerCase()) })}${selectionHint(row.el)}`);
  /** Every element of the snapshot as a row, in document order: the ones past the cap as `more`. */
  const rowsOf = (filter: 'interactive' | 'all'): readonly Exclude<Row, 'skip'>[] => {
    const rows: Exclude<Row, 'skip'>[] = [];
    let refCount = 0;
    for (const el of listed(filter)) {
      const row = rowOf(el, { room: refCount < snapshotRefs });
      if (row === 'skip') continue;
      if (row !== 'more' && row.entry !== null) refCount += 1;
      rows.push(row);
    }
    return rows;
  };
  /** The names two rows or more share: what a line has to say more about (T6). */
  const duplicated = (rows: readonly Exclude<Row, 'skip'>[]): ReadonlySet<string> => {
    const seen = new Set<string>(), dup = new Set<string>();
    for (const row of rows) {
      const name = row === 'more' || row.entry === null ? '' : row.entry.name.toLowerCase();
      if (name !== '') (seen.has(name) ? dup : seen).add(name);
    }
    return dup;
  };
  /** What pressing an element pays with, off the payment script's mark (`content-payment.ts`). Without the mark nothing
   *  was read, so the press is held as one that pays. */
  const paidOf = (el: Element): Pick<Ref, 'pays' | 'form' | 'beside'> => {
    const v = callOn(PAYMENT_MARK, 'of', [el]), numbers = (list: unknown): number[] | null => (Array.isArray(list) ? list.filter((n): n is number => typeof n === 'number') : null);
    if (typeof v !== 'object' || v === null) return { pays: true };
    const form = numbers(got(v, 'form')), beside = numbers(got(v, 'beside'));
    return { ...(got(v, 'pays') === true ? { pays: true } : {}), ...(form === null ? {} : { form }), ...(beside === null ? {} : { beside }) };
  };
  const snapshot = (filter: 'interactive' | 'all'): Answer => {
    const rows = rowsOf(filter), dup = duplicated(rows);
    const refs_: Ref[] = [];
    const lines: string[] = [];
    let chars = 0, more = 0;
    const guards = new Map<string, Guard>();
    for (const row of rows) {
      const line = row === 'more' ? '' : lineOf(row, dup);
      if (row === 'more' || chars + line.length > textChars) {
        more += 1;
        continue;
      }
      if (row.entry !== null) {
        refs_.push({ ...row.entry, ...paidOf(row.el) });
        guards.set(row.entry.ref, fields.get(row.el) ?? guardOf(row.el, row.entry));
      }
      lines.push(line);
      chars += line.length + 1;
    }
    if (more > 0) lines.push(`+${String(more)} more`);
    const observation = callOn(GUARDS, 'remember', [guards, refs_]);
    if (typeof observation !== 'string') return { of: 'error', code: 'stale', text: 'the original observations are not available in this document' };
    return { of: 'snapshot', refs: refs_.map((ref) => ({ ...ref, observation })), text: lines.join('\n'), more, view: { w: window.innerWidth, h: window.innerHeight }, page: tree.page(), ...(callOn(PAYMENT_MARK, 'payment', []) !== false ? { payment: true } : {}) };
  };

  /** The element a ref names, while it is in the document — any element ever given one, a cover (T37) among
   *  them; a detached one is nobody's, which is what `stale` is. */
  const elementOf = (ref: string): Element | null => {
    const all: Element[] = [];
    tree.each(document.body, (el) => { all.push(el); });
    return all.find((el) => refs.get(el) === ref) ?? null;
  };
  /** An element as a step can name it: its role, its name, its ref — one given here if it had none. */
  const stepLine = (el: Element): string => `${roleOf(el)} "${nameOf(el)}" [${refOf(el)}]`;
  /** What is over an element's centre (T37), as a line — `dialog "Cookies" [e12]`: the dialog the point hit
   *  into, else the whole of the thing over it, given a ref here if it had none — or null when the point hits
   *  the element itself, something within it, or something around it, which is a press a person could make. */
  const coverOf = (el: Element): string | null => {
    const r = el.getBoundingClientRect();
    const hit = tree.at(r.x + r.width / HALF, r.y + r.height / HALF);
    if (hit === null || tree.holds(el, hit) || tree.holds(hit, el)) return null;
    const dialog = hit.closest(DIALOGS);
    let cover = hit;
    if (dialog !== null && !tree.holds(dialog, el)) cover = dialog;
    else for (let up = tree.parentOf(cover); up !== null && !tree.holds(up, el); up = tree.parentOf(up)) cover = up;
    return stepLine(cover);
  };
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
  const linesOf = (els: readonly Element[]): string => [...els.slice(0, CANDIDATES).map((el) => refLine(entryOf(el), { shown: true })), ...(els.length > CANDIDATES ? [`+${String(els.length - CANDIDATES)} more, in the page as read`] : [])].join('; ');
  /** The visible interactive element whose name is exactly `name`, of `role` when one is given, while one and
   *  only one is. Anything else is the author's to choose by ref, never pressed here: the several called exactly
   *  that (`same`, counted), or the ones that only resemble it — "Save" is not "Save as template". */
  const find = (role: string, name: string): Element | { readonly same: boolean; readonly said: string } => {
    const want = collapse(name).toLowerCase();
    const among = listed('interactive').filter((el) => role === '' || roleOf(el) === role);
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
  /** A plain scroll (2026-09-24: LinkedIn's "scroll down" moved nothing and said nothing): the box that scrolls under
   *  the middle of the view — a feed, an app's main pane — else the page; one that moved nothing says so. */
  const scrolled = (dir: 'up' | 'down' | undefined): string | null => {
    let el = document.elementFromPoint(window.innerWidth / HALF, window.innerHeight / HALF);
    while (el !== null && !(/auto|scroll|overlay/u.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
    const box = el ?? document.scrollingElement ?? document.documentElement;
    const was = box.scrollTop;
    box.scrollBy({ top: (dir === 'up' ? -1 : 1) * Math.min(box.clientHeight, window.innerHeight) * SCROLL_FRACTION, behavior: 'instant' });
    return box.scrollTop === was ? `scroll ${dir ?? 'down'} moved nothing: the page is at its ${dir === 'up' ? 'top' : 'end'} — scroll {ref} to an element instead` : null;
  };
  Reflect.set(globalThis, MARK, { elementOf, entryOf, find, coverOf, changed, scrolled, nameOf: accessibleName, currentGuard, heirOf: (ref: string, observation: string): unknown => callOn(GUARDS, 'heir', [ref, observation, listed('interactive').map((el) => ({ el, guard: currentGuard(el), paid: paidOf(el) }))]) });

  /** A geometry read may validate a planned target, but cannot replace the meaning it was chosen for. */
  const observedSnapshot = (filter: 'interactive' | 'all', bindings: unknown): Answer => {
    if (typeof bindings === 'object' && bindings !== null) for (const [ref, observation] of Object.entries(bindings)) {
      const el = elementOf(ref);
      const why = el === null ? 'the original target is no longer in this document' : typeof observation !== 'string' ? 'the original observation is invalid' : changed(ref, el, observation);
      if (why !== null) return { of: 'error', code: 'stale', text: `${ref} changed since it was read: ${why}` };
    }
    return snapshot(filter);
  };

  /** The worker's question of the mirror, answered: a snapshot. */
  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: Answer) => void) => {
    if (typeof m !== 'object' || m === null || !('type' in m)) return false;
    if (m.type === 'snapshot') sendResponse(observedSnapshot('filter' in m && m.filter === 'all' ? 'all' : 'interactive', got(m, 'observations')));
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
