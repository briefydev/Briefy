// A reply's Markdown as nodes. The reading is `markdown-it`'s, the reader the terminal uses (`src/ui/screens/blocks.ts`),
// with the same rules off; the build puts its browser module beside this one. Only its tokens are used, never its HTML:
// each is made an element of a fixed list or a text node, so nothing a reply holds is parsed as HTML.
import MarkdownIt, { type StateInline, type Token } from 'markdown-it/browser';
import { made } from './page.js';

/** Off, each because it lets a later line change what an earlier one was drawn as, or reads a wrapped line as code. */
const READER = new MarkdownIt({ html: false, linkify: true, typographer: false }).disable(['lheading', 'reference', 'code']);
// A bare address is a link only with its scheme written: `readme.md` is a file.
READER.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });

const TILDE = '~'.charCodeAt(0);

type Mark = StateInline['delimiters'][number];

/** The other half of a `**` whose last star is `mark`, where neither star has an end; the reader takes `~~` as one. */
const halfBefore = (mark: Mark, before: Mark | undefined): Mark | null =>
  before?.marker === mark.marker && before.token === mark.token - 1 && before.open && before.end === -1 ? before : null;

const closeMark = (state: StateInline, mark: Mark): void => {
  state.push('text', '', 0);
  mark.end = state.delimiters.length;
  state.delimiters.push({ marker: mark.marker, length: 0, token: state.tokens.length - 1, end: -1, open: false, close: true });
};

/** In a reply still being written, bold and strike-through with no end yet run to the end of what there is. A lone `*`
 *  may be a star, and stays one. */
const closeOpen = (state: StateInline): void => {
  if (state.env['open'] !== true) return;
  for (const [i, mark] of [...state.delimiters.entries()].reverse()) {
    if (!mark.open || mark.end !== -1) continue;
    const half = mark.marker === TILDE ? null : halfBefore(mark, state.delimiters[i - 1]);
    if (mark.marker !== TILDE && half === null) continue;
    closeMark(state, mark);
    if (half !== null) closeMark(state, half);
  }
};
READER.inline.ruler2.after('balance_pairs', 'close_open', closeOpen);

type Walk = { readonly at: Node[]; readonly links: string[] };

const enter = (w: Walk, el: Element): void => {
  w.at.at(-1)?.appendChild(el);
  w.at.push(el);
};
const leave = (w: Walk): Node | undefined => (w.at.length > 1 ? w.at.pop() : undefined);
const say = (w: Walk, text: string): void => { w.at.at(-1)?.appendChild(document.createTextNode(text)); };
const put = (w: Walk, el: Element): void => { w.at.at(-1)?.appendChild(el); };

const webAddress = (href: string): URL | null => {
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

/** A link opens only a web address, in a tab that has no hand on this page. */
const linkOpened = (w: Walk, href: string): void => {
  const url = webAddress(href);
  w.links.push(href);
  if (url === null) {
    enter(w, made('span'));
    return;
  }
  const a = made('a');
  a.href = url.href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.title = `${url.href} (opens in a new tab)`;
  enter(w, a);
};
/** Where it goes stands after its words, unless they are the address: a site for a link, all of it for what is none. */
const linkClosed = (w: Walk): void => {
  const words = leave(w)?.textContent ?? '';
  const href = w.links.pop() ?? '';
  if (words === href || `${words}/` === href) return;
  put(w, made('span', 'where', ` (${webAddress(href)?.host ?? href})`));
};

const codeOf = (lang: string): { readonly block: HTMLElement; readonly code: HTMLElement } => {
  const block = made('pre');
  const code = made('code');
  if (lang !== '') block.dataset['lang'] = lang;
  block.append(code);
  return { block, code };
};
/** A fenced block with nothing in it yet; `info` is what its fence says after the marks. */
export const emptyCode = (info: string): { readonly block: HTMLElement; readonly code: HTMLElement } => codeOf(info.trim());

const TAGS: Readonly<Record<string, keyof HTMLElementTagNameMap>> = {
  paragraph_open: 'p', bullet_list_open: 'ul', list_item_open: 'li', blockquote_open: 'blockquote',
  thead_open: 'thead', tbody_open: 'tbody', tr_open: 'tr', th_open: 'th', td_open: 'td',
  strong_open: 'strong', em_open: 'em', s_open: 's',
};

const DRAW: Readonly<Record<string, (w: Walk, t: Token) => void>> = {
  inline: (w, t) => { walk(w, t.children ?? []); },
  // A command's answer is made of lines, so a paragraph keeps its breaks, as the terminal does.
  softbreak: (w) => { put(w, made('br')); },
  hardbreak: (w) => { put(w, made('br')); },
  hr: (w) => { put(w, made('hr')); },
  code_inline: (w, t) => { put(w, made('code', '', t.content)); },
  fence: (w, t) => {
    const { block, code } = emptyCode(t.info);
    code.textContent = t.content;
    put(w, block);
  },
  heading_open: (w) => { enter(w, made('p', 'head')); },
  ordered_list_open: (w, t) => {
    const list = made('ol');
    list.start = Number(t.attrGet('start') ?? 1);
    enter(w, list);
  },
  table_open: (w) => {
    enter(w, made('div', 'table'));
    enter(w, made('table'));
  },
  table_close: (w) => {
    leave(w);
    leave(w);
  },
  link_open: (w, t) => { linkOpened(w, String(t.attrGet('href') ?? '')); },
  link_close: linkClosed,
  // Never fetched: a picture's address is a request to whoever holds it.
  image: (w, t) => { say(w, `${t.content} (${String(t.attrGet('src') ?? '')})`); },
};

const walk = (w: Walk, tokens: readonly Token[]): void => {
  for (const t of tokens) {
    const draw = Object.hasOwn(DRAW, t.type) ? DRAW[t.type] : undefined;
    if (draw !== undefined) draw(w, t);
    else if (t.nesting === 1) enter(w, made(TAGS[t.type] ?? 'span'));
    else if (t.nesting === -1) leave(w);
    else say(w, t.content);
  }
};

/** Markdown → the nodes of its blocks. `open` is a text that still goes on. */
export const nodesOf = (text: string, o: { readonly open: boolean }): readonly HTMLElement[] => {
  const root = made('div');
  walk({ at: [root], links: [] }, READER.parse(text, { open: o.open }));
  return [...root.children].filter((el) => el instanceof HTMLElement);
};

/** Where the last block of a text begins: its line, and what stands there. A list is as many blocks as it has items. */
export type Start = { readonly line: number; readonly kind: 'fence' | 'item' | 'block'; /** The line an item's list begins on. */ readonly list: number };

/** The last block that begins on one of the first `lines` lines, or null. Reads blocks only, no words in them. */
export const lastStart = (text: string, lines: number): Start | null => {
  const tokens: Token[] = [];
  READER.block.parse(text, READER, {}, tokens);
  let list = 0;
  let last: Start | null = null;
  for (const t of tokens) {
    const line = t.map?.[0] ?? lines;
    if (line >= lines || t.nesting === -1) continue;
    if (t.level === 0) {
      list = line;
      last = { line, kind: t.type === 'fence' ? 'fence' : 'block', list };
    } else if (t.level === 1 && t.type === 'list_item_open') last = { line, kind: 'item', list };
  }
  return last;
};
