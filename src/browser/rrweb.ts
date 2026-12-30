// A recording read without a browser (T7, D13 "tests you never write"): the events the vendored recorder emits in
// the page — one full snapshot of the document, then every mutation, input and click as it happened — applied
// here to a tree of the daemon's own, so the document as the user saw it at any moment is readable at no cost:
// its words as lines, the same way the mirror answers `get_text`, and any element by its role, its name and its
// place, the same print a kept flow's step carries. What a recording is made of is rrweb's shape and is read
// with rrweb's numbers, named once below; the facts the extension's worker put beside the events ride as custom
// events under the `fact` tag, and a picture of the tab under `shot`. Nothing here renders: the flight recorder
// the planner reads on a failed check (D13) is this file's lines, not a video.
import { z } from 'zod';
import { fact as factSchema, TAG, type Fact, type RecordedEvent } from './protocol.js';

/** rrweb's event types and incremental sources, as the recorder numbers them. */
const EVENT = { fullSnapshot: 2, incremental: 3, meta: 4, custom: 5 } as const;
const SOURCE = { mutation: 0, mouseInteraction: 2, input: 5 } as const;
/** `MouseInteractions.Click`: the one interaction a step is made of. */
const CLICK = 2;
const NODE = { element: 2, text: 3 } as const;
const NAME_MAX = 60;
const PATH_HOPS = 8;

type Serialized = { readonly type: number; readonly id: number; readonly tagName?: string | undefined; readonly attributes?: Record<string, unknown> | undefined; readonly childNodes?: readonly Serialized[] | undefined; readonly textContent?: string | undefined };
const serialized: z.ZodType<Serialized> = z.lazy(() => z.object({ type: z.number(), id: z.number(), tagName: z.string().optional(), attributes: z.record(z.string(), z.unknown()).optional(), childNodes: z.array(serialized).optional(), textContent: z.string().optional() }));
const metaData = z.object({ href: z.string(), width: z.number(), height: z.number() });
const snapshotData = z.object({ node: serialized });
const mutationData = z.object({ source: z.literal(SOURCE.mutation), texts: z.array(z.object({ id: z.number(), value: z.string().nullable() })).default([]), attributes: z.array(z.object({ id: z.number(), attributes: z.record(z.string(), z.unknown()) })).default([]), removes: z.array(z.object({ parentId: z.number(), id: z.number() })).default([]), adds: z.array(z.object({ parentId: z.number(), nextId: z.number().nullable(), node: serialized })).default([]) });
const interactionData = z.object({ source: z.literal(SOURCE.mouseInteraction), type: z.number(), id: z.number() });
const inputData = z.object({ source: z.literal(SOURCE.input), id: z.number(), text: z.string(), isChecked: z.boolean().default(false) });
const customData = z.object({ tag: z.string(), payload: z.unknown() });

/** What one event was, once applied: the document's start, a change applied, a click on an element, an input
 *  into one, a fact of the tab, a picture of it — or nothing this reads. */
export type Read = { readonly kind: 'meta'; readonly href: string; readonly width: number; readonly height: number } | { readonly kind: 'snapshot' } | { readonly kind: 'mutation' } | { readonly kind: 'click'; readonly id: number } | { readonly kind: 'input'; readonly id: number; readonly text: string; readonly checked: boolean } | { readonly kind: 'fact'; readonly fact: Fact } | { readonly kind: 'shot'; readonly data: string } | { readonly kind: 'other' };

/** An element of the recorded document, as a step names one: its role, its name in the short form, its place. */
export type Element_ = { readonly tag: string; readonly role: string; readonly name: string; readonly path: string };

type N = { readonly id: number; readonly type: number; readonly tag: string; readonly attrs: Map<string, string>; text: string; readonly children: N[]; parent: N | null };

const INPUT_ROLE: Readonly<Record<string, string>> = { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox' };
const TAG_ROLE: Readonly<Record<string, string>> = { a: 'link', button: 'button', textarea: 'textbox', select: 'combobox', img: 'img', main: 'main', nav: 'nav', header: 'header', footer: 'footer', aside: 'aside', form: 'form', dialog: 'dialog' };
const BLOCK: ReadonlySet<string> = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'section', 'article', 'blockquote', 'dt', 'dd', 'dl', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'hr', 'details', 'summary', 'figure', 'figcaption', 'main', 'header', 'footer', 'aside', 'form', 'fieldset']);
const SPACED: ReadonlySet<string> = new Set(['a', 'button', 'label', 'input', 'select', 'textarea', 'img', 'td', 'th', 'option']);
const NOISE: ReadonlySet<string> = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head']);
const CHROME: ReadonlySet<string> = new Set(['header', 'footer', 'aside']);
const CHROME_ROLE: ReadonlySet<string> = new Set(['banner', 'contentinfo', 'complementary']);
/** A header, footer or aside inside one of these is its content, not the page's chrome (`extension/content-words.ts`). */
const CONTENT: ReadonlySet<string> = new Set(['article', 'section', 'main']);
const HEADING = /^h[1-6]$/u;
const LANDMARK: ReadonlySet<string> = new Set(['main', 'nav', 'header', 'footer', 'aside', 'form', 'dialog']);
const PRESS: ReadonlySet<string> = new Set(['submit', 'button', 'reset']);
const FIELD: ReadonlySet<string> = new Set(['input', 'select', 'textarea']);

const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
const cut = (s: string): string => (s.length <= NAME_MAX ? s : `${s.slice(0, NAME_MAX - 1)}…`);
/** An attribute as recorded: a string, a number, a boolean (`hidden: ""`), or a style object. */
const attrText = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : typeof v === 'object' && v !== null ? Object.entries(v).map(([k, x]) => `${k}:${String(x)}`).join(';') : null);
const isElement = (n: N): boolean => n.type === NODE.element;
const hidden = (n: N): boolean => n.attrs.has('hidden') || n.attrs.get('aria-hidden') === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/u.test(n.attrs.get('style') ?? '');

/** Every node of the tree read in document order, this one first. */
const walk = (n: N, visit: (x: N) => boolean): void => {
  if (!visit(n)) return;
  for (const c of n.children) walk(c, visit);
};
/** The words under a node, text node by text node, the ones under `except` left out. */
const wordsOf = (n: N, except: N | null): string => {
  const parts: string[] = [];
  walk(n, (x) => {
    if (x === except) return false;
    if (x.type === NODE.text) parts.push(x.text);
    return true;
  });
  return collapse(parts.join(' '));
};
/** The first element under `root`, in document order, that `want` says yes to. */
const find = (root: N, want: (x: N) => boolean): N | null => {
  const stack: N[] = [root];
  for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
    if (isElement(n) && want(n)) return n;
    for (let i = n.children.length - 1; i >= 0; i -= 1) {
      const c = n.children[i];
      if (c !== undefined) stack.push(c);
    }
  }
  return null;
};

/** What a press lands on, as the mirror lists it: the element itself when it is one of these, else the nearest
 *  ancestor that is — a click on the word inside a button is a click on the button. A label is not listed; a
 *  click on one is a click on its field, which is what the browser makes of it. */
const INTERACTIVE = (n: N): boolean => (n.tag === 'a' && n.attrs.has('href')) || n.tag === 'button' || FIELD.has(n.tag) || n.attrs.has('role') || n.attrs.has('tabindex') || n.attrs.has('contenteditable');

export type Doc = {
  /** One event applied, and what it was. */
  readonly apply: (e: RecordedEvent) => Read;
  /** The document's words, one line a block, without its chrome — as `get_text` answers them. */
  readonly lines: () => readonly string[];
  readonly element: (id: number) => Element_ | null;
  /** The element a press on `id` is a press on: the interactive one there, or the nearest above it. */
  readonly pressed: (id: number) => Element_ | null;
  readonly href: () => string;
};

export const createDoc = (): Doc => {
  const byId = new Map<number, N>();
  let root: N | null = null;
  let href = '';

  const nodeOf = (s: Serialized, parent: N | null): N => {
    const attrs = new Map<string, string>();
    for (const [k, v] of Object.entries(s.attributes ?? {})) {
      const t = attrText(v);
      if (t !== null) attrs.set(k, t);
    }
    const n: N = { id: s.id, type: s.type, tag: (s.tagName ?? '').toLowerCase(), attrs, text: s.textContent ?? '', children: [], parent };
    byId.set(s.id, n);
    for (const c of s.childNodes ?? []) n.children.push(nodeOf(c, n));
    return n;
  };
  const forget = (n: N): void => {
    byId.delete(n.id);
    for (const c of n.children) forget(c);
  };
  const detach = (n: N): void => {
    const at = n.parent?.children.indexOf(n) ?? -1;
    if (at >= 0) n.parent?.children.splice(at, 1);
    n.parent = null;
  };
  type Add = z.infer<typeof mutationData>['adds'][number];
  /** One add placed under its parent, before its next sibling — or false while either is not there yet. */
  const placeOne = (a: Add): boolean => {
    const parent = byId.get(a.parentId);
    const next = a.nextId === null ? null : (byId.get(a.nextId) ?? null);
    if (parent === undefined || (a.nextId !== null && next === null)) return false;
    const at = next === null ? -1 : parent.children.indexOf(next);
    parent.children.splice(at < 0 ? parent.children.length : at, 0, nodeOf(a.node, parent));
    return true;
  };
  /** The adds placed as their parents and their next siblings turn up, in as many passes as it takes. */
  const place = (adds: readonly Add[]): void => {
    let pending = adds;
    for (;;) {
      const later = pending.filter((a) => !placeOne(a));
      if (later.length === 0 || later.length === pending.length) return;
      pending = later;
    }
  };
  const mutate = (m: z.infer<typeof mutationData>): void => {
    for (const r of m.removes) {
      const n = byId.get(r.id);
      if (n === undefined) continue;
      detach(n);
      forget(n);
    }
    place(m.adds);
    for (const t of m.texts) {
      const n = byId.get(t.id);
      if (n !== undefined) n.text = t.value ?? '';
    }
    for (const a of m.attributes) {
      const n = byId.get(a.id);
      if (n === undefined) continue;
      for (const [k, v] of Object.entries(a.attributes)) {
        const t = attrText(v);
        if (t === null) n.attrs.delete(k);
        else n.attrs.set(k, t);
      }
    }
  };
  const incremental = (data: unknown): Read => {
    const m = mutationData.safeParse(data);
    if (m.success) {
      mutate(m.data);
      return { kind: 'mutation' };
    }
    const i = interactionData.safeParse(data);
    if (i.success) return i.data.type === CLICK ? { kind: 'click', id: i.data.id } : { kind: 'other' };
    const t = inputData.safeParse(data);
    return t.success ? { kind: 'input', id: t.data.id, text: t.data.text, checked: t.data.isChecked } : { kind: 'other' };
  };
  const custom = (data: unknown): Read => {
    const c = customData.safeParse(data);
    if (!c.success) return { kind: 'other' };
    if (c.data.tag === TAG.shot && typeof c.data.payload === 'string') return { kind: 'shot', data: c.data.payload };
    // The worker parsed nothing: the fact is read here with the contract, as every fact off the wire is.
    const f = c.data.tag === TAG.fact ? factSchema.safeParse(c.data.payload) : null;
    if (f?.success !== true) return { kind: 'other' };
    if (f.data.kind === 'route') href = f.data.data.url;
    return { kind: 'fact', fact: f.data };
  };
  const apply = (e: RecordedEvent): Read => {
    if (e.type === EVENT.meta) {
      const m = metaData.safeParse(e.data);
      if (!m.success) return { kind: 'other' };
      href = m.data.href;
      return { kind: 'meta', ...m.data };
    }
    if (e.type === EVENT.fullSnapshot) {
      const s = snapshotData.safeParse(e.data);
      if (!s.success) return { kind: 'other' };
      byId.clear();
      root = nodeOf(s.data.node, null);
      return { kind: 'snapshot' };
    }
    if (e.type === EVENT.incremental) return incremental(e.data);
    return e.type === EVENT.custom ? custom(e.data) : { kind: 'other' };
  };

  const byIds = (ids: string): string => collapse(ids.split(/\s+/u).map((id) => (root === null ? null : find(root, (x) => x.attrs.get('id') === id))).map((n) => (n === null ? '' : wordsOf(n, null))).join(' '));
  const labelOf = (n: N): string => {
    if (!FIELD.has(n.tag)) return '';
    const id = n.attrs.get('id');
    const labelled = root === null ? null : find(root, (x) => x.tag === 'label' && ((id !== undefined && x.attrs.get('for') === id) || (x.attrs.get('for') === undefined && isUnder(n, x))));
    const words = labelled === null ? '' : wordsOf(labelled, n);
    if (words !== '') return words;
    return n.tag === 'input' && PRESS.has(n.attrs.get('type') ?? '') ? (n.attrs.get('value') ?? '') : (n.attrs.get('placeholder') ?? '');
  };
  const isUnder = (n: N, ancestor: N): boolean => {
    for (let at = n.parent; at !== null; at = at.parent) if (at === ancestor) return true;
    return false;
  };
  const ownText = (n: N): string => {
    if (n.tag === 'img') return n.attrs.get('alt') ?? '';
    if (!LANDMARK.has(n.tag)) return wordsOf(n, null);
    const heading = find(n, (x) => HEADING.test(x.tag));
    return heading === null ? '' : wordsOf(heading, null);
  };
  const nameOf = (n: N): string => {
    const labelledBy = n.attrs.get('aria-labelledby');
    const alt = find(n, (x) => x.tag === 'img' && x.attrs.has('alt'))?.attrs.get('alt') ?? '';
    const own = [labelledBy === undefined ? '' : byIds(labelledBy), n.attrs.get('aria-label') ?? '', labelOf(n), ownText(n), alt, n.attrs.get('title') ?? ''];
    return cut(own.map(collapse).find((t) => t !== '') ?? '');
  };
  const roleOf = (n: N): string => {
    const explicit = n.attrs.get('role');
    if (explicit !== undefined && explicit !== '') return explicit;
    if (n.tag === 'input') return INPUT_ROLE[n.attrs.get('type') ?? ''] ?? 'textbox';
    if (n.tag === 'select' && n.attrs.has('multiple')) return 'listbox';
    if (n.attrs.has('contenteditable')) return 'textbox';
    return TAG_ROLE[n.tag] ?? n.tag;
  };
  /** As the mirror prints it: from the nearest ancestor with an id, or the body, down to the element. */
  const hop = (n: N): string => {
    const alike = (n.parent?.children ?? []).filter((c) => isElement(c) && c.tag === n.tag);
    return alike.length > 1 ? `${n.tag}:nth-of-type(${String(alike.indexOf(n) + 1)})` : n.tag;
  };
  const pathOf = (n: N): string => {
    const hops: string[] = [];
    for (let at: N | null = n; at !== null && at.tag !== 'body' && hops.length < PATH_HOPS; at = at.parent) {
      const id = at.attrs.get('id');
      if (at !== n && id !== undefined && id !== '') {
        hops.unshift(`#${id}`);
        return hops.join('>');
      }
      hops.unshift(hop(at));
    }
    return hops.join('>');
  };

  const cells = (row: N): string[] => row.children.filter((c) => c.tag === 'th' || c.tag === 'td').map((c) => collapse(wordsOf(c, null)));
  const inContent = (n: N): boolean => n.parent !== null && (CONTENT.has(n.parent.tag) || CONTENT.has(n.parent.attrs.get('role') ?? '') || inContent(n.parent));
  const chrome = (n: N): boolean => {
    const role = n.attrs.get('role') ?? '';
    if (NOISE.has(n.tag) || hidden(n) || n.tag === 'nav' || role === 'navigation') return true;
    return (CHROME.has(n.tag) || CHROME_ROLE.has(role)) && !inContent(n);
  };
  const lines = (): readonly string[] => {
    if (root === null) return [];
    const body = find(root, (x) => x.tag === 'body');
    if (body === null) return [];
    const main = find(body, (x) => x.tag === 'main' || x.attrs.get('role') === 'main' || x.tag === 'article');
    const from = main ?? body;
    const out: string[] = [];
    let current = '';
    const flush = (): void => {
      const t = collapse(current);
      if (t !== '') out.push(t);
      current = '';
    };
    const visit = (n: N): void => {
      if (n.type === NODE.text) {
        current += n.text;
        return;
      }
      if (!isElement(n) || chrome(n)) return;
      // A row is one line of cells, but for a table inside one of them: its rows are lines of their own.
      const whole = n.tag === 'tr' && find(n, (x) => x !== n && x.tag === 'table') === null ? [cells(n).join(' | ')] : n.tag === 'pre' ? wordsOf(n, null).split('\n').filter((l) => l.trim() !== '') : null;
      const block = whole !== null || BLOCK.has(n.tag);
      const edge = (): void => {
        if (block) flush();
        else if (SPACED.has(n.tag)) current += ' ';
      };
      edge();
      if (whole !== null) out.push(...whole);
      else for (const c of n.children) visit(c);
      edge();
    };
    visit(from);
    flush();
    return out;
  };

  const described = (n: N | null): Element_ | null => (n === null || !isElement(n) ? null : { tag: n.tag, role: roleOf(n), name: nameOf(n), path: pathOf(n) });
  /** The field a label is for: the one its `for` names, else the first inside it. */
  const fieldOf = (label: N): N | null => {
    const id = label.attrs.get('for');
    return id === undefined || root === null ? find(label, (x) => FIELD.has(x.tag)) : find(root, (x) => FIELD.has(x.tag) && x.attrs.get('id') === id);
  };
  const actionable = (n: N): N | null => {
    for (let at: N | null = n; at !== null; at = at.parent) {
      if (isElement(at) && at.tag === 'label') return fieldOf(at);
      if (isElement(at) && INTERACTIVE(at)) return at;
    }
    return null;
  };
  return {
    apply,
    lines,
    element: (id) => described(byId.get(id) ?? null),
    pressed: (id) => {
      const n = byId.get(id);
      return n === undefined ? null : described(actionable(n));
    },
    href: () => href,
  };
};
