// A reply, as blocks (§4a C1). Rich markdown without a single box: a heading is an accent tick, a quote is a bar,
// a note is a bar in its kind's ink under its name, a list is its marks with what each item holds set in under it,
// a fenced block is a sunken surface with a ghosted line-number gutter, a table is columns on a hairline. Only
// the last block is ever live — every block above it is frozen, which is what keeps the parse flat however long
// the transcript grows.
import { GLYPH } from '../../core/glyphs.js';
import { highlight } from '../paint/code.js';
import { build, cellsWide } from '../paint/lay.js';
import { bold, c, owned, p, row, type Cell, type Ink, type Row } from '../paint/model.js';
import { BODY, GLYPHS, PROSE, RIGHT } from './parts.js';
import { wrapRuns } from './wrap.js';
import { streamedBlocks } from './streamed.js';

type Runs = readonly Cell[];

/** The side a table's column is ruled to, where its rule says one. */
export type Align = 'left' | 'right' | 'center' | null;
/** A note box's kind, by the five names GitHub writes one with (`> [!WARNING]`). */
export type Tone = 'note' | 'tip' | 'important' | 'warning' | 'caution';
/** A block inside another — a list item's, a quote's — and whether its writer set a blank line above it. */
export type Inner = { readonly block: Block; readonly apart: boolean };
/** A list's item: what it holds, whether a blank line stood above it, and its box where it is a task's. */
export type Item = { readonly inner: readonly Inner[]; readonly apart: boolean; readonly checked?: boolean };

export type Block =
  | { readonly kind: 'text'; readonly runs: Runs }
  /** Consecutive lines of prose, each on its own row: a command's answer is line-oriented, and a line break the
   *  writer put there is kept (the old renderer kept it; a paragraph join turned `/help` into a wall). */
  | { readonly kind: 'lines'; readonly lines: readonly Runs[] }
  | { readonly kind: 'heading'; readonly level: number; readonly runs: Runs }
  /** Bullets or numbers. A numbered list counts on from the number it was written with, so the step after a command
   *  is `2.`; an item holds blocks of its own — a second line, a command, a list under it. */
  | { readonly kind: 'list'; readonly ordered: boolean; readonly start: number; readonly items: readonly Item[] }
  | { readonly kind: 'code'; readonly lang: string; readonly file: string; readonly firstLine: number; readonly lines: readonly string[] }
  | { readonly kind: 'quote'; readonly inner: readonly Inner[] }
  /** A note box (the owner, 2026-11-26: "decorated"): a quote that opens `[!NOTE]`, `[!WARNING]`…, under its name. */
  | { readonly kind: 'callout'; readonly tone: Tone; readonly inner: readonly Inner[] }
  | { readonly kind: 'table'; readonly head: readonly Runs[]; readonly rows: readonly (readonly Runs[])[]; readonly align: readonly Align[] };

/** How wide a reply draws: prose stops short of the margin, a table or a code block runs to the room's edge. */
export type ReplyWidth = { readonly prose: number; readonly full: number };
const SPEC: ReplyWidth = { prose: PROSE, full: RIGHT };

/** Where a code block's numbers end and where its code begins. */
const NUM_END = 8;
const CODE_AT = 10;
const MARK_GAP = 2;
const TABLE_GAP = 2;
const HALF = 2;
/** A column whose every cell reads as a quantity is set to the right; `—` counts, an absent number belongs
 *  under the numbers. */
const QUANTITY = /^[\d$—]/u;
/** A cell that opens with a state glyph wears that state's ink — the glyph and the word still say it. */
const STATE_INK: Readonly<Record<string, Ink>> = { [GLYPH.ready]: 'teal', [GLYPH.take]: 'teal', [GLYPH.failed]: 'fail', [GLYPH.working]: 'busy', [GLYPH.needsYou]: 'fail', [GLYPH.queued]: 't4' };
/** A list's marks: one bullet at every depth — the indent says the depth — and a task's box, open or done. */
const MARKS = { bullet: '•', open: '☐', done: '☑' } as const;
/** A note box's name, and the ink its bar and its name wear. */
const NOTES: Readonly<Record<Tone, { readonly name: string; readonly ink: Ink }>> = {
  note: { name: 'Note', ink: 'accent' },
  tip: { name: 'Tip', ink: 'ok' },
  important: { name: 'Important', ink: 'plan' },
  warning: { name: 'Warning', ink: 'warn' },
  caution: { name: 'Caution', ink: 'fail' },
};

const indent = (cells: readonly Cell[]): Row => row('base', [p(' '.repeat(BODY)), ...cells]);

const textRows = (runs: Runs, w: ReplyWidth): readonly Row[] => wrapRuns(runs, w.prose - BODY).map((line) => indent(line));

const linesRows = (lines: readonly Runs[], w: ReplyWidth): readonly Row[] => lines.flatMap((runs) => textRows(runs, w));

const headingRows = (runs: Runs, w: ReplyWidth): readonly Row[] => wrapRuns([c('bar', GLYPHS.tick), ...runs], Math.max(1, w.full - BODY)).map(indent);

/** The room left to blocks set `by` columns in. */
const narrowed = (w: ReplyWidth, by: number): ReplyWidth => ({ prose: w.prose - by, full: w.full - by });

/** A row's own lead: the blanks every row of a reply opens with. A code block's rows open on their sunken ground. */
const led = (cell: Cell | undefined): boolean => cell?.ink === 'plain' && cell.text === ' '.repeat(BODY);

/** **Rows set in under a mark**: `lead` after the reply's own blanks on the first row, `under` on every other — a
 *  list's mark and the blanks below it, a quote's bar on all of them. A code block's rows keep their sunken ground
 *  from where they now start, the mark before it on the room's. Their gutter already spans the reply's own blanks — a
 *  block at the top opens its ground two columns left of the words — so under a mark they move by the mark alone, as
 *  their caption does: set in by the blanks again, an item's `1  npm test` stood two columns right of its `sh` and
 *  thirteen in (the third walk). */
const inset = (rows: readonly Row[], lead: readonly Cell[], under: readonly Cell[]): readonly Row[] =>
  rows.map((r, n) => {
    const mark = n === 0 ? lead : under;
    const [first, ...rest] = r.cells;
    if (first !== undefined && led(first)) return { ...r, cells: [first, ...mark, ...rest] };
    return { ...r, cells: [...(n === 0 ? [p(' '.repeat(BODY)), ...mark] : mark).map((cell): Cell => ({ ...cell, surface: 'base' })), ...r.cells] };
  });

/** What a container holds, one block under the other: a blank row only where its writer left a blank line. */
const innerRows = (inner: readonly Inner[], w: ReplyWidth): readonly Row[] => inner.flatMap((x, i) => [...(i > 0 && x.apart ? [indent([])] : []), ...blockRows(x.block, w)]);

/** An item's mark: its box where it is a task's, its own number — the list's first, counted on — or the bullet. */
const markOf = (list: Extract<Block, { kind: 'list' }>, item: Item, i: number): string => {
  if (item.checked !== undefined) return item.checked ? MARKS.done : MARKS.open;
  return list.ordered ? `${String(list.start + i)}.` : MARKS.bullet;
};

/** A list: each item under its own mark, what it holds set in to the mark's width — so a number never moves the
 *  items above it when the list reaches `10.` (task row 81), and a list inside an item is a list set in. */
const listRows = (list: Extract<Block, { kind: 'list' }>, w: ReplyWidth): readonly Row[] =>
  list.items.flatMap((item, i) => {
    const mark = markOf(list, item, i);
    const by = cellsWide([c('t3', mark)]) + 1;
    const rows = innerRows(item.inner, narrowed(w, by));
    return [...(item.apart ? [indent([])] : []), ...inset(rows.length === 0 ? [indent([])] : rows, [c('t3', mark), p(' ')], [p(' '.repeat(by))])];
  });

/** The caption says the language and where the block came from — the fence's own two facts, not a title. */
const caption = (block: Extract<Block, { kind: 'code' }>): string => (block.file === '' ? (block.lang === '' ? 'code' : block.lang) : `${block.lang} · ${block.file}:${String(block.firstLine)}`);

/** **A code line, wrapped under its own indentation** (the first-time walk, 2026-11-28): cut at the pane's edge, a
 *  command in an answer read `node src/cli.js add https://example.com --title "Example" --tag …` and could be neither
 *  read nor copied whole — a reply's code has no slide, as a diff's has (`edit-diff.ts`, whose cut mark stays). It is
 *  lit whole, then laid in the room left after its indentation; the rows it runs on carry no number, so the numbers
 *  still count the writer's lines. An indentation past half the room is held to half, so deep code keeps words. */
const codeLine = (text: string, n: number, lang: string, room: number): readonly Row[] => {
  const flat = text.replace(/\t/gu, '  ');
  const body = flat.trimStart();
  const lead = Math.min(flat.length - body.length, Math.floor(room / HALF));
  const parts = body === '' ? [[]] : wrapRuns(highlight(body, lang), Math.max(1, room - lead));
  return parts.map((cells, i) => row('sink', [...build('sink').endAt(NUM_END, 't4', i === 0 ? String(n) : '').at(CODE_AT).row().cells, ...(lead > 0 ? [p(' '.repeat(lead))] : []), ...cells]));
};

/** The caption row is the block's handle (T19 row 7): a press on it copies the lines, byte for byte, the way
 *  `y` copies a drag in a pane — no hint on the row, because the row lifts under the pointer and the keys sheet
 *  says it; and the demo screens' paint stays what E63 recorded. */
const codeRows = (block: Extract<Block, { kind: 'code' }>, w: ReplyWidth): readonly Row[] => [
  ...wrapRuns([c('t4', caption(block))], Math.max(1, w.full - BODY)).map((cells) => owned(indent(cells), { kind: 'copy', text: block.lines.join('\n') })),
  ...block.lines.flatMap((text, i) => codeLine(text, block.firstLine + i, block.lang, Math.max(1, w.full - CODE_AT))),
];

/** A quote: what it holds behind one bar, unbroken down its rows. */
const barred = (inner: readonly Inner[], w: ReplyWidth, ink: Ink): readonly Row[] => {
  const bar = [c(ink, GLYPHS.quote), p(' ')];
  return inset(innerRows(inner, narrowed(w, MARK_GAP)), bar, bar);
};

/** A note box: its name, firm, in its kind's ink, and what it says behind a bar of the same ink. */
const calloutRows = (block: Extract<Block, { kind: 'callout' }>, w: ReplyWidth): readonly Row[] => {
  const { name, ink } = NOTES[block.tone];
  return [indent([c(ink, GLYPHS.quote), p(' '), bold(c(ink, name))]), ...barred(block.inner, w, ink)];
};

/** **A table wider than the room**, laid out as a browser lays out an automatic table: each column its `floors`, the
 *  room its longest word needs, then the room left shared in proportion to what each column wants past that. Taken
 *  from the widest column alone, the room came out of one column until it stood at eight cells: a sentence a word a row
 *  beside the other at full width (the live room, 2026-11-26). Brought down to one width between the wide columns, a
 *  short column kept the whole width of its one long cell while the sentences beside it stood twenty-three cells and
 *  six rows deep each (developer drive, 2026-12-10: 35 rows for a six-row table at 60 columns). Null where the room left
 *  is under a tenth of what the columns want (`WORD_BY_WORD`): they would fit only word by word, and the table stacks. */
const fit = (widths: readonly number[], floors: readonly number[], cols: number): readonly number[] | null => {
  const room = cols - TABLE_GAP * Math.max(0, widths.length - 1);
  const sum = (xs: readonly number[]): number => xs.reduce((n, x) => n + x, 0);
  if (sum(widths) <= room) return widths;
  const lows = widths.map((w, j) => Math.min(w, Math.max(1, floors[j] ?? 0)));
  const wants = widths.map((w, j) => w - (lows[j] ?? 0));
  const spare = Math.max(0, room - sum(lows)), wanted = Math.max(1, sum(wants));
  if (spare * WORD_BY_WORD < wanted) return null;
  const given = wants.map((want) => Math.floor((want * spare) / wanted));
  // What the rounding left, a cell at a time to the column still wanting the most.
  for (let left = spare - sum(given); left > 0; left -= 1) {
    const short = wants.map((want, k) => want - (given[k] ?? 0));
    const j = short.indexOf(Math.max(...short));
    given[j] = (given[j] ?? 0) + 1;
  }
  return lows.map((low, j) => low + (given[j] ?? 0));
};

/** Below a tenth of what its columns want past their longest words, a table fits only word by word (`fit`). */
const WORD_BY_WORD = 10;

/** The widest word a cell holds, to a limit: a path or a hash longer than that is broken where it reaches the edge. */
const WORD_MAX = 24;
const wordWide = (runs: Runs | undefined): number => plain(runs).split(/\s+/u).reduce((n, word) => Math.max(n, Math.min(WORD_MAX, cellsWide([p(word)]))), 0);

const plain = (runs: Runs | undefined): string => (runs ?? []).map((cell) => cell.text).join('');

/** A cell's words in its row's ink: what it says in code or in bold keeps that, the rest takes the row's step. */
const inked = (runs: Runs | undefined, ink: Ink): Runs => (runs ?? []).map((cell) => (cell.ink === 'prose' ? { ...cell, ink } : cell));

/** A table too narrow for columns: each row as its cells under their heads, one a line. */
const stacked = (block: Extract<Block, { kind: 'table' }>, count: number, w: ReplyWidth): readonly Row[] => {
  if (block.rows.length === 0) return textRows([c('t3', block.head.map(plain).join(' · '))], w);
  return block.rows.flatMap((r, i) => [
    ...(i === 0 ? [] : [indent([])]),
    ...Array.from({ length: count }, (_, j) => textRows([...(plain(block.head[j]) === '' ? [] : [c('t3', `${plain(block.head[j])}: `)]), ...inked(r[j], 't2')], w)).flat(),
  ]);
};

/** One cell's line in its column: the blanks that fill the column on the side its words are not set to. */
const placed = (runs: Runs, wide: number, side: Align): readonly Cell[] => {
  const room = Math.max(0, wide - cellsWide(runs));
  if (side === 'right') return [p(' '.repeat(room)), ...runs];
  if (side === 'center') return [p(' '.repeat(Math.floor(room / HALF))), ...runs, p(' '.repeat(room - Math.floor(room / HALF)))];
  return [...runs, p(' '.repeat(room))];
};

/** The stacked form is taken where it is the shorter read by a third or more: its rows are under two thirds of the
 *  columns' rows. */
const STACKED = { rows: 3, under: 2 };

/** A table in columns where each column can hold its longest word, and stacked where the room cannot give them that:
 *  a column too narrow for its words drew `cart.tes` over `t.js:5` (the live room at 72 columns, 2026-11-26). Stacked
 *  too where the columns fit only word by word: four columns in a 61-cell pane left the column of sentences ten cells,
 *  and three rows of a table stood thirty-two rows deep (the same room, that evening). */
const tableRows = (block: Extract<Block, { kind: 'table' }>, w: ReplyWidth): readonly Row[] => {
  const all = [block.head, ...block.rows];
  const count = all.reduce((n, r) => Math.max(n, r.length), 0);
  const floors = Array.from({ length: count }, (_, j) => all.reduce((n, r) => Math.max(n, wordWide(r[j])), 0));
  if (floors.reduce((n, f) => n + Math.max(f, 1), 0) + Math.max(0, count - 1) * TABLE_GAP > w.full - BODY) return stacked(block, count, w);
  const widths = fit(Array.from({ length: count }, (_, j) => all.reduce((n, r) => Math.max(n, cellsWide(r[j] ?? [])), 0)), floors, w.full - BODY);
  if (widths === null) return stacked(block, count, w);
  // The side its rule set a column to; with none, quantities go to the right, under one another.
  const sides = widths.map((_, j): Align => block.align[j] ?? (block.rows.length > 0 && block.rows.every((r) => QUANTITY.test(plain(r[j]))) ? 'right' : 'left'));
  const line = (cells: readonly Runs[], ink: Ink | null): readonly Row[] => {
    const wrapped = widths.map((wide, j) => wrapRuns(inked(cells[j], ink ?? STATE_INK[plain(cells[j]).slice(0, 1)] ?? 't2'), wide));
    return Array.from({ length: Math.max(1, ...wrapped.map((parts) => parts.length)) }, (_, i) =>
      indent(widths.flatMap((wide, j) => [...(j === 0 ? [] : [p(' '.repeat(TABLE_GAP))]), ...placed(wrapped[j]?.[i] ?? [], wide, sides[j] ?? 'left')])),
    );
  };
  const grid = [...line(block.head, 't3'), indent([c('t4', widths.map((x) => '─'.repeat(x)).join(' '.repeat(TABLE_GAP)))]), ...block.rows.flatMap((r) => line(r, null))];
  // One column has the whole room either way, and a head with no rows has nothing to stack.
  const piled = block.rows.length === 0 || count === 1 ? grid : stacked(block, count, w);
  return piled.length * STACKED.rows < grid.length * STACKED.under ? piled : grid;
};

/** One block → its rows. A blank row between blocks is the caller's business, because a stream adds them. */
const blockRows = (block: Block, w: ReplyWidth): readonly Row[] => {
  switch (block.kind) {
    case 'text':
      return textRows(block.runs, w);
    case 'lines':
      return linesRows(block.lines, w);
    case 'heading':
      return headingRows(block.runs, w);
    case 'list':
      return listRows(block, w);
    case 'code':
      return codeRows(block, w);
    case 'quote':
      return barred(block.inner, w, 'bar');
    case 'callout':
      return calloutRows(block, w);
    case 'table':
      return tableRows(block, w);
  }
};

/** The reply: blocks, one blank row between them, in the order they streamed. */
export const replyRows = (blocks: readonly Block[], w: ReplyWidth = SPEC): readonly Row[] => blocks.flatMap((b, i) => (i === 0 ? blockRows(b, w) : [row('base', [p(' ')]), ...blockRows(b, w)]));

/** **The cursor where the reply is being written** (C1), on its last row — drawn after the words are laid out, so it
 *  never takes the cell a word needed (task row 81): appended before the wrap, `so▍` did not fit where `so` did, went
 *  down a row, and came back up when the cursor moved on. */
export const withCursor = (rows: readonly Row[]): readonly Row[] => {
  const last = rows.at(-1);
  return last === undefined ? [row('base', [p(' '.repeat(BODY)), c('t1', GLYPH.cursor)])] : [...rows.slice(0, -1), { ...last, cells: [...last.cells, c('t1', GLYPH.cursor)] }];
};

/** **A reply while it streams** (A1, task row 81): its blocks as far as they are written, the newest word revealing,
 *  the cursor. The chat's answer and a worker's words being written are laid out by this one owner (R7), from the one
 *  reading the finished reply gets, so what either draws is taken back by neither when the words land. */
export const streamingReplyRows = (source: string, w: ReplyWidth, reveal?: number): readonly Row[] => withCursor(replyRows(streamedBlocks(source, reveal === undefined ? {} : { reveal }), w));

/** The glyph a reply opens with, and the column its rows sit under. */
export const SPEAKS = `${GLYPHS.tool} `;

/** A reply as the reference CLI sets one: `⏺ text`, the glyph in the accent — Briefy's own mark, the one warm thing on
 *  its line (the glass chat, 2026-10-14) — at the first column and every
 *  row of the reply under the text (the owner, 2026-09-16). The rows come indented by `BODY` already, so the
 *  first row's indent becomes the glyph and nothing else moves — which is what lets a streaming reply put the
 *  glyph on its first row once and never on the tail's (`conversation.ts`). */
export const spoken = (rows: readonly Row[]): readonly Row[] => {
  const [first, ...rest] = rows;
  if (first === undefined) return rows;
  const [lead, ...cells] = first.cells;
  return lead?.ink === 'plain' && lead.text === ' '.repeat(BODY) ? [{ ...first, cells: [c('accent', SPEAKS), ...cells] }, ...rest] : rows;
};

/** Inline code and a task reference are the two runs a reply can carry that are not prose. Both wear the
 *  accent: it is the reference CLI's role for a path or a code span inside prose (the owner, 2026-09-16), where
 *  `t1` made them read as emphasis rather than as a thing you could type. */
export const t = (text: string): Cell => c('prose', text);
export const code = (text: string): Cell => c('accent', text);
export const ref = (text: string): Cell => c('accent', text);
