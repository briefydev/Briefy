// A reply as the blocks C1 draws (UITodo C): the markdown a model writes, read into headings, lists, fenced code,
// quotes, note boxes, tables and prose — the shapes `reply.ts` renders in the screens' own inks. Nothing here names a
// colour, and the reply is drawn by the same pipeline as every other row.
//
// **The reading is `markdown-it`'s, the blocks are ours** (2026-11-26). The reader this replaced took a reply one line
// at a time and knew no block that holds another: a bullet was numbered, a nested bullet was the list's next item, a
// step after a command began again at `1.`, a fence under a bullet stood as its three backticks, and a table's cell
// kept its `**`. Measured on 429 saved answers, a quarter held a list or a table. A list item holding a paragraph, a
// command and a list of its own is what the grammar says it is, so the grammar's own reader reads it.
//
// Streaming (`streamed.ts`): what is drawn stays as it was drawn, so nothing read here may change a block above the
// line being written. Three of the reader's rules could, and are off; a paragraph's marks are read a line at a time.
import MarkdownIt, { type Token } from 'markdown-it';
import { expandTabs } from '../markdown.js';
import { ID_REF } from '../links.js';
import { c, type Cell, type Ink } from '../paint/model.js';
import type { Align, Block, Inner, Item, Tone } from './reply.js';

// The marks the stream asks about before a line is read as a block (`streamed.ts`): a fence, wherever a list sets it
// in, and a table's row and its rule. A reply is asked every frame it streams, and a line of it is as long as the model
// made it (row 41): a fence's blanks, or a table rule's, are never traded between two runs.
const FENCE = /^\s*```\s*(?:[\w+#.-]+\s*)?$/u;
const TABLE_ROW = /^\|.*\|\s*$/u;
const TABLE_RULE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*(?:\|\s*)?$/u;

/** **The reader.** CommonMark with GitHub's tables and strike-through. Off, each because it lets a later line change
 *  what an earlier one was drawn as: a line of `---` under a paragraph making it a heading (`lheading`), and a link's
 *  address written further down (`reference`). Off too, a model's habit and not the stream's: four blanks of indent
 *  read as code (`code`), where a model only set a wrapped line in. HTML is never HTML here: a tag is its characters. */
const READER = new MarkdownIt({ html: false, linkify: false, typographer: false }).disable(['lheading', 'reference', 'code']);

/** Every task or goal reference in a run of words (`links.ts ID_REF`), each one a run of its own. */
const REFS = new RegExp(ID_REF.source, 'gu');
/** The newest grapheme's ink by frames since it arrived: dim, then body, then bright, then its own (C1). */
const REVEAL: readonly Ink[] = ['t3', 't2', 't1'];
/** A heading's two inks: a title's, and a section's under it (levels three and down), firm in the body's step. */
const TITLE_LEVELS = 2;
/** `[ ]` or `[x]` opening a list item: a task's box. `[!WARNING]` opening a quote: a note box, by GitHub's five names. */
const BOX = /^\[([ xX])\](?:\s+|$)/u;
const NOTE = /^\[!(note|tip|important|warning|caution)\]\s*/iu;
const TONES: Readonly<Record<string, Tone>> = { note: 'note', tip: 'tip', important: 'important', warning: 'warning', caution: 'caution' };

/** What the words being read wear: the ink they stand in, how deep in bold, italic and strike-through they are, and
 *  where the link they are the words of began. */
type Wear = { readonly base: Ink; bold: number; italic: number; struck: number; from: number; href: string; readonly out: Cell[] };

/** A cell in what the words around it wear. Inline code keeps the accent and bold is bold, as the reference CLI sets
 *  them inside a reply (the owner, 2026-09-16); words struck through are the quiet step, their marks gone. */
const worn = (w: Wear, cell: Cell): Cell => {
  const inked = w.struck > 0 ? { ...cell, ink: 't4' as const } : cell;
  if (w.bold === 0 && w.italic === 0) return inked;
  return { ...inked, paint: { ...(w.bold > 0 ? { bold: true } : {}), ...(w.italic > 0 ? { italic: true } : {}) } };
};

/** Words onto the line: a task or goal reference in the accent a link wears, the rest in the line's own ink. */
const said = (w: Wear, text: string): void => {
  let at = 0;
  for (const m of text.matchAll(REFS)) {
    if (m.index > at) w.out.push(worn(w, c(w.base, text.slice(at, m.index))));
    w.out.push(worn(w, c('accent', m[0])));
    at = m.index + m[0].length;
  }
  if (at < text.length) w.out.push(worn(w, c(w.base, text.slice(at))));
};

/** A link's words are its words, and its address follows them where it says more than they do. */
const linked = (w: Wear): void => {
  const words = w.out.slice(w.from).map((cell) => cell.text).join('');
  if (w.href !== '' && w.href !== words) w.out.push(c(w.base, ` (${w.href})`));
  w.href = '';
};

/** Each inline token onto the line. One the table does not name says nothing of its own: its words come as `text`. */
const INLINE: Readonly<Record<string, (w: Wear, t: Token) => void>> = {
  text: (w, t) => { said(w, t.content); },
  text_special: (w, t) => { said(w, t.content); },
  html_inline: (w, t) => { said(w, t.content); },
  image: (w, t) => { said(w, t.content); },
  softbreak: (w) => { said(w, ' '); },
  hardbreak: (w) => { said(w, ' '); },
  code_inline: (w, t) => { w.out.push(worn(w, c('accent', t.content))); },
  strong_open: (w) => { w.bold += 1; },
  strong_close: (w) => { w.bold -= 1; },
  em_open: (w) => { w.italic += 1; },
  em_close: (w) => { w.italic -= 1; },
  s_open: (w) => { w.struck += 1; },
  s_close: (w) => { w.struck -= 1; },
  link_open: (w, t) => { w.from = w.out.length; w.href = String(t.attrGet('href') ?? ''); },
  link_close: (w) => { linked(w); },
};

/** **One line's words → runs**: code and a reference in the accent, bold in bold, italic in italic, the rest prose —
 *  bright and not bold (`prose`, the owner's glass chat, 2026-10-14: grey words on a dark room read as vague). `_` is
 *  italic only outside a word, as CommonMark has it: `OPENAI_API_KEY` keeps both underscores (task row 104). */
const runsOf = (line: string, o: { readonly base?: Ink; readonly firm?: true } = {}): readonly Cell[] => {
  const w: Wear = { base: o.base ?? 'prose', bold: o.firm === true ? 1 : 0, italic: 0, struck: 0, from: 0, href: '', out: [] };
  for (const t of READER.parseInline(line, {})[0]?.children ?? []) INLINE[t.type]?.(w, t);
  return w.out;
};

/** A paragraph: one line is a paragraph; several keep their breaks (a command's answer is line-oriented). Each line's
 *  marks are read alone, so a line already drawn is never restyled by the one under it. */
const proseOf = (content: string): Block => linesOf(content.split('\n').map((l) => runsOf(l.trim())));

/** Lines of prose as their block: one is a paragraph, several keep their breaks. */
const linesOf = (lines: readonly (readonly Cell[])[]): Block => (lines.length === 1 ? { kind: 'text', runs: lines[0] ?? [] } : { kind: 'lines', lines });

/** One reading: the reader's tokens, the one being read, and the source's lines — where a blank line stood is said
 *  by them, never by the tokens. */
type Walk = { readonly tokens: readonly Token[]; at: number; readonly lines: readonly string[] };

/** Whether a blank line (a quote's own `>` aside) stands above source line `at`: two blocks a writer set apart. */
const apartAt = (w: Walk, at: number): boolean => at > 0 && /^[\s>]*$/u.test(w.lines[at - 1] ?? 'x');

/** The words of the token after this one: a paragraph's, a heading's. Three tokens are read: open, words, close. */
const WRAPPED = 3;
const wordsAt = (w: Walk): string => {
  const words = w.tokens[w.at + 1]?.content ?? '';
  w.at += WRAPPED;
  return words;
};

const headingAt = (w: Walk, open: Token): Block => {
  const level = Number(open.tag.slice(1));
  return { kind: 'heading', level, runs: runsOf(wordsAt(w).trim(), level <= TITLE_LEVELS ? { base: 't1' } : { base: 't2', firm: true }) };
};

/** A fence: its language is its info's first word, and one still open is code to the reply's end (streaming). */
const fenceAt = (w: Walk, t: Token): Block => {
  w.at += 1;
  const code = t.content.endsWith('\n') ? t.content.slice(0, -1) : t.content;
  return { kind: 'code', lang: t.info.trim().split(/\s+/u)[0] ?? '', file: '', firstLine: 1, lines: t.content === '' ? [] : code.split('\n') };
};

/** A block's first line, where it opens with words. */
const firstLine = (b: Block): readonly Cell[] | null => (b.kind === 'text' ? b.runs : b.kind === 'lines' ? (b.lines[0] ?? null) : null);

/** The block with `runs` for its first line; a line left with nothing is gone, and a block with it. */
const relined = (b: Block, runs: readonly Cell[]): Block | null => {
  if (b.kind !== 'lines') return runs.length === 0 ? null : { kind: 'text', runs };
  return linesOf(runs.length === 0 ? b.lines.slice(1) : [runs, ...b.lines.slice(1)]);
};

/** A container's first run of words, where it opens with prose: the block, its first line, that line's first run. */
const opener = (inner: readonly Inner[]): { readonly first: Inner; readonly line: readonly Cell[]; readonly head: Cell } | null => {
  const first = inner[0];
  const line = first === undefined ? null : firstLine(first.block);
  const head = line?.[0];
  return first === undefined || line === null || head?.ink !== 'prose' ? null : { first, line, head };
};

/** What a container's first words open with, taken off them: a task's box, a note's name. Null where they do not. */
const ledBy = (inner: readonly Inner[], mark: RegExp): { readonly said: string; readonly inner: readonly Inner[] } | null => {
  const o = opener(inner);
  const m = o === null ? null : mark.exec(o.head.text);
  if (o === null || m === null) return null;
  const left = o.head.text.slice(m[0].length);
  const block = relined(o.first.block, left === '' ? o.line.slice(1) : [{ ...o.head, text: left }, ...o.line.slice(1)]);
  return { said: m[1] ?? '', inner: block === null ? inner.slice(1) : [{ ...o.first, block }, ...inner.slice(1)] };
};

/** An item: what it holds, whether a blank line stood above it (never above a list's first), and a task's box. */
const itemAt = (w: Walk, before: number): Item => {
  const apart = before > 0 && apartAt(w, w.tokens[w.at]?.map?.[0] ?? 0);
  w.at += 1;
  const inner = innerUntil(w, 'list_item_close');
  const boxed = ledBy(inner, BOX);
  return boxed === null ? { inner, apart } : { inner: boxed.inner, apart, checked: boxed.said !== ' ' };
};

/** A list: bullets or numbers, the number its first item was written with, and each item what it holds. */
const listAt = (w: Walk, open: Token): Block => {
  const items: Item[] = [];
  w.at += 1;
  while (w.tokens[w.at]?.type === 'list_item_open') items.push(itemAt(w, items.length));
  w.at += 1;
  return { kind: 'list', ordered: open.type === 'ordered_list_open', start: Number(open.attrGet('start') ?? 1), items };
};

/** A quote, or the note box GitHub writes as one: `> [!WARNING]` on its first line. */
const quoteAt = (w: Walk): Block => {
  w.at += 1;
  const inner = innerUntil(w, 'blockquote_close');
  const note = ledBy(inner, NOTE);
  const tone = note === null ? undefined : TONES[note.said.toLowerCase()];
  return note === null || tone === undefined ? { kind: 'quote', inner } : { kind: 'callout', tone, inner: note.inner };
};

const alignOf = (cell: Token): Align => {
  const side = /text-align:(left|right|center)/u.exec(String(cell.attrGet('style') ?? ''))?.[1];
  return side === 'left' || side === 'right' || side === 'center' ? side : null;
};

/** A table being read: its rows, the head first, and the side each column was ruled to. */
type Table = { readonly rows: (readonly Cell[])[][]; readonly align: Align[] };
const TABLE: Readonly<Record<string, (t: Table, token: Token) => void>> = {
  tr_open: (t) => { t.rows.push([]); },
  th_open: (t, token) => { t.align.push(alignOf(token)); },
  inline: (t, token) => { t.rows.at(-1)?.push(runsOf(token.content.trim())); },
};

/** A table: its head, its rows, and the side each column was ruled to. A cell's marks are read as a line's are. */
const tableAt = (w: Walk): Block => {
  const t: Table = { rows: [], align: [] };
  for (w.at += 1; w.at < w.tokens.length && w.tokens[w.at]?.type !== 'table_close'; w.at += 1) {
    const token = w.tokens[w.at];
    if (token !== undefined) TABLE[token.type]?.(t, token);
  }
  w.at += 1;
  const [head = [], ...body] = t.rows;
  return { kind: 'table', head, rows: body, align: t.align };
};

/** Each block the reader opens, read to its end. A rule line says nothing: it is a break between two blocks. */
const BLOCKS: Readonly<Record<string, (w: Walk, t: Token) => Block | null>> = {
  paragraph_open: (w) => proseOf(wordsAt(w)),
  heading_open: headingAt,
  fence: fenceAt,
  bullet_list_open: listAt,
  ordered_list_open: listAt,
  blockquote_open: quoteAt,
  table_open: tableAt,
};

/** The block at the walk's place, and the walk past it; null for a token that draws nothing. */
const blockAt = (w: Walk): Block | null => {
  const t = w.tokens[w.at];
  const read = t === undefined ? undefined : BLOCKS[t.type];
  if (t !== undefined && read !== undefined) return read(w, t);
  w.at += 1;
  return null;
};

/** What a container holds, to its closing token: each block, and whether a blank line stood above it. */
const innerUntil = (w: Walk, close: string): readonly Inner[] => {
  const out: Inner[] = [];
  while (w.at < w.tokens.length && w.tokens[w.at]?.type !== close) {
    const from = w.tokens[w.at]?.map?.[0] ?? 0;
    const block = blockAt(w);
    if (block !== null) out.push({ block, apart: out.length > 0 && apartAt(w, from) });
  }
  w.at += 1;
  return out;
};

/** The last run's newest word in the reveal's ink (task row 81: words arrive whole, so a word is what fades in). A
 *  reveal past its frames is no reveal. The cursor is the rows' (`reply.ts withCursor`): drawn after the words are
 *  laid out, it never takes the cell a word needed. */
const withReveal = (runs: readonly Cell[], ink: Ink): readonly Cell[] => {
  const last = runs.at(-1);
  if (last === undefined) return runs;
  const at = last.text.trimEnd().lastIndexOf(' ') + 1;
  // The run keeps its own paint — a bold run streaming in stays bold up to its newest word.
  return [...runs.slice(0, -1), ...(at > 0 ? [{ ...last, text: last.text.slice(0, at) }] : []), c(ink, last.text.slice(at))];
};

/** The newest word of the last of several runs. */
const onLast = (runs: readonly (readonly Cell[])[], ink: Ink): readonly (readonly Cell[])[] => [...runs.slice(0, -1), withReveal(runs.at(-1) ?? [], ink)];

/** The last of what a container holds, its newest word revealing. */
const innerRevealing = (inner: readonly Inner[], ink: Ink): readonly Inner[] => {
  const last = inner.at(-1);
  return last === undefined ? inner : [...inner.slice(0, -1), { ...last, block: revealing(last.block, ink) }];
};

/** The last block with its newest word revealing: a list's is its last item's, a quote's the last thing it holds. */
const revealing = (last: Block, ink: Ink): Block => {
  switch (last.kind) {
    case 'text':
      return { ...last, runs: withReveal(last.runs, ink) };
    case 'lines':
      return { ...last, lines: onLast(last.lines, ink) };
    case 'list': {
      const item = last.items.at(-1);
      return item === undefined ? last : { ...last, items: [...last.items.slice(0, -1), { ...item, inner: innerRevealing(item.inner, ink) }] };
    }
    case 'quote':
    case 'callout':
      return { ...last, inner: innerRevealing(last.inner, ink) };
    case 'heading':
    case 'code':
    case 'table':
      return last;
  }
};

/** The newest word of the last block in the reveal's ink, `reveal` frames since it came (C1): dim, body, bright. */
export const revealed = (blocks: readonly Block[], reveal: number): readonly Block[] => {
  const ink = REVEAL[reveal];
  const last = blocks.at(-1);
  return ink === undefined || last === undefined ? blocks : [...blocks.slice(0, -1), revealing(last, ink)];
};

/** Whether a line is a table's — a row or its rule — the two a table still being written is counted by. */
export const isTableLine = (raw: string): boolean => TABLE_ROW.test(raw) || TABLE_RULE.test(raw);
/** Whether a line is a table rule (`|---|---|`), which is no row of it. */
export const isTableRule = (raw: string): boolean => TABLE_RULE.test(raw);
/** Whether a line opens or closes a fence, set in under a list item or not. */
export const isFence = (raw: string): boolean => FENCE.test(raw);

/** Markdown → blocks. An unclosed fence is a code block (streaming). Only the reader's block pass runs on the whole
 *  reply: a line's marks are read by `runsOf`, a line at a time, so its inline pass over a paragraph would be thrown
 *  away. */
export const blocksOf = (source: string): readonly Block[] => {
  const text = expandTabs(source).replace(/\r\n?/gu, '\n');
  const tokens: Token[] = [];
  READER.block.parse(text, READER, {}, tokens);
  const w: Walk = { tokens, at: 0, lines: text.split('\n') };
  return innerUntil(w, '').map((x) => x.block);
};
