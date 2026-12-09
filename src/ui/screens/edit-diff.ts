// The work itself, in the worker's pane (Phase 2, #1 — the owner, 2026-09-15: the pane read as "a flat verb
// list, no diff visible"). An edit the worker makes carries the old text and the new on its own call, so the
// change is derived here and drawn as a change: the lines that go out on the red ground, the lines that come
// in on the green, the lines around them dim, the code lit by the one colourer every fence uses (R7). Bounded
// head and tail, never the middle (the addendum A4). Nothing is scraped from a screen (P1).
import { z } from 'zod';
import { inWorktree } from '../../workers/describe.js';
import { highlight } from '../paint/code.js';
import { between, cellsWide, takeCells } from '../paint/lay.js';
import { c, owned, p, row, widthOf, type Cell, type Row, type Surface } from '../paint/model.js';
import { cutCells } from './parts.js';

export type DiffLine = { readonly sign: '+' | '-' | ' '; readonly text: string };
export type Edit = { readonly file: string; readonly lang: string; readonly lines: readonly DiffLine[]; readonly added: number; readonly removed: number; /** Where the change's first changed line is, in the file before and after (the CLI's own patch, read by the worker stream): the rows number their lines. Absent, they carry no numbers. */ readonly start?: LineAt };

/** A line in the file before the change and after it, 1-based. */
export type LineAt = { readonly old: number; readonly new: number };

const replaced = z.object({ old_string: z.string(), new_string: z.string() });
const editInput = replaced.extend({ file_path: z.string() });
const writeInput = z.object({ file_path: z.string(), content: z.string() });
const multiInput = z.object({ file_path: z.string(), edits: z.array(replaced).min(1) });

/** Lines the two texts share at either end are context — this many each side — and the rest is the change. */
const CONTEXT = 2;
/** How many lines of one edit the pane draws before the cut that names `ctrl+o` (a reference CLI's twelve): a change you can
 *  read at a glance and a pane that stays a pane. */
export const EDIT_ROWS = 12;
/** `  + ` — the row's own indent, the sign, its space. */
const GUTTER = 4;

/** A text's lines. The line break that ends the last one is not a line after it: a written file of 20 lines counted
 *  `+21` here and `+20` in the Changes pane, which asks git (2026-11-27). */
const linesOf = (text: string): readonly string[] => (text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'));

/** One replacement as diff lines: what the two texts share at their head and tail is context, at most
 *  `CONTEXT` lines each side; what is left of the old text goes out and what is left of the new comes in. */
const changeOf = (from: string, to: string): readonly DiffLine[] => {
  const a = linesOf(from);
  const b = linesOf(to);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const context = (text: string): DiffLine => ({ sign: ' ', text });
  return [
    ...a.slice(Math.max(0, head - CONTEXT), head).map(context),
    ...a.slice(head, a.length - tail).map((text): DiffLine => ({ sign: '-', text })),
    ...b.slice(head, b.length - tail).map((text): DiffLine => ({ sign: '+', text })),
    ...a.slice(a.length - tail, a.length - tail + CONTEXT).map(context),
  ];
};

/** The language a file is in, by its extension — what the colourer keys its words on; '' where it has none. */
export const langOf = (file: string): string => {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

const editWith = (file: string, lines: readonly DiffLine[]): Edit => ({
  file: inWorktree(file),
  lang: langOf(file),
  lines,
  added: lines.filter((l) => l.sign === '+').length,
  removed: lines.filter((l) => l.sign === '-').length,
});

/** The change a call is, read off its own input (R9: parsed, never cast) — or null for a call that is not an
 *  edit, or one whose input does not say what it changed. */
export const editOf = (name: string, input: unknown): Edit | null => {
  if (name === 'Edit') {
    const e = editInput.safeParse(input);
    return e.success ? editWith(e.data.file_path, changeOf(e.data.old_string, e.data.new_string)) : null;
  }
  if (name === 'Write') {
    const w = writeInput.safeParse(input);
    // A write is the whole file, in from its first line.
    return w.success ? { ...editWith(w.data.file_path, changeOf('', w.data.content)), start: { old: 1, new: 1 } } : null;
  }
  if (name !== 'MultiEdit') return null;
  const m = multiInput.safeParse(input);
  return m.success ? editWith(m.data.file_path, m.data.edits.flatMap((e) => changeOf(e.old_string, e.new_string))) : null;
};

/** The change a card's call is, whichever edit it is, or null for a call that changes no file (a command). */
export const changeIn = (input: unknown): Edit | null => editOf('Edit', input) ?? editOf('MultiEdit', input) ?? editOf('Write', input);
/** Whether a change is longer than what is drawn of it before it is opened: the one cut, here and on a card. */
export const longEdit = (e: Edit): boolean => e.lines.length > EDIT_ROWS + 1;

/** A line as git writes it (`core/hunks.ts`): the sign, then the text as it is. A line with no sign — an
 *  empty one, git's own `\\ No newline` note — is context. */
export const parseDiffLine = (raw: string): DiffLine => {
  const sign = raw[0];
  if (sign === '+' || sign === '-') return { sign, text: raw.slice(1) };
  return { sign: ' ', text: sign === ' ' ? raw.slice(1) : raw };
};

/** Where a row's ground can say which way a line went (`grounded`: the worker pane's red and green fields),
 *  the code is lit either way. Where it cannot (`flat`: a pane's lines share one ground), a removed line
 *  carries the fail ink itself, so the sign is never the only thing saying it went out. */
export type DiffLook = 'grounded' | 'flat' | 'changes';

/** One line of a change, the way every diff on the screen draws one (R7): the sign in a gutter of its own, the
 *  code lit by the one colourer. Context keeps the quiet ink — it is there to place the change, not to be read. */
export const diffLineCells = (l: DiffLine, o: { readonly lang: string; readonly to: number; readonly look: DiffLook; /** Columns of the code slid out past the left edge (the diff pane, 2026-09-25): the gutter stays put. */ readonly from?: number }): readonly Cell[] => {
  const from = Math.max(0, o.from ?? 0);
  const room = codeCols(o.to);
  // Lit from the line's own start and past its right edge, then cut: a token cut before it is lit is lit wrong —
  // a string cut at the edge read as no string at all, and a slide moves the edge through every string it passes.
  const text = takeCells(l.text, from + room + LIT_PAST);
  const body = lineBody(l, text, o);
  // A line that fits and is not slid is its own cells: nothing to cut, on the rows most panes are made of.
  // **A line that runs past the edge says so** (2026-11-27): it stopped at the pane's edge with no mark, and at 38
  // columns a statement read as one that ended there. Its last column is the mark's, in the quiet ink of its line.
  const more = room > 0 && widthOf(text) > from + room;
  const shown = from === 0 && widthOf(text) <= room ? body : [...slid(body, from, more ? room - 1 : room), ...(more ? [c(l.sign === ' ' ? 't3' : 't4', CUT)] : [])];
  if (l.sign === ' ') return [p('  '), p(' '), p(' '), ...shown];
  return [p('  '), l.sign === '+' ? c('ok', '+') : c('fail', '−'), p(' '), ...shown];
};

/** What a code line cut at the right edge ends on. */
const CUT = '…';

/** Changes keeps the same parser, gutter and sliding, with quiet context and role ink on changed lines. */
const lineBody = (l: DiffLine, text: string, o: { readonly lang: string; readonly look: DiffLook }): readonly Cell[] => {
  if (l.sign === ' ') return [c('t3', text)];
  if (o.look === 'changes') return [c(l.sign === '+' ? 'ok' : 'fail', text)];
  return l.sign === '-' && o.look === 'flat' ? [c('fail', text)] : highlight(text, o.lang);
};

/** How far past the right edge a line is lit before it is cut: enough for the token the edge falls in to end, and
 *  a bound, because a minified line is thousands of columns and the pane lights its rows on every frame. */
const LIT_PAST = 120;

/** The columns a line's code has in a row laid out to `to`: what the gutter leaves. */
export const codeCols = (to: number): number => Math.max(0, to - GUTTER);

/** How many columns a line's code runs past a row laid out to `to` — how far it can slide (0: it fits). A changed line
 *  never runs past: it wraps (`diffLineRows`), so only context slides. */
export const overOf = (l: DiffLine, to: number): number => (l.sign === ' ' ? Math.max(0, widthOf(l.text) - codeCols(to)) : 0);

/** **Where a changed line's rows begin**, in columns of its code: at the room's edge, moved back to just after the last
 *  blank on the row where there is one, so a word is not split. Every character is kept — a blank where the row breaks
 *  stays at the end of the row before, on the line's ground — because a diff is read for exact text: a word wrap that
 *  dropped the blanks at a break turned `'  Trim me  '` into `'  Trim me` and `'`, the very spaces the change was about. */
const breaksOf = (text: string, cols: number): readonly number[] => {
  const starts = [0];
  let col = 0;
  let afterBlank = -1;
  for (const ch of Array.from(text)) {
    const w = widthOf(ch);
    const start = starts.at(-1) ?? 0;
    if (col + w - start > cols && col > start) starts.push(afterBlank > start ? afterBlank : col);
    col += w;
    if (ch === ' ') afterBlank = col;
  }
  return starts;
};

/** A changed line's code as it wraps: the indentation it opens on, held to half the room as a reply's code is
 *  (`reply.ts codeLine`), and the rest laid in the room after it, each row the columns `breaksOf` gives it. */
const HALF = 2;
const wrapped = (l: DiffLine, room: number, body: (text: string) => readonly Cell[]): { readonly lead: number; readonly parts: readonly (readonly Cell[])[] } => {
  const text = l.text.trimStart();
  const lead = Math.min(widthOf(l.text) - widthOf(text), Math.floor(room / HALF));
  const starts = breaksOf(text, Math.max(1, room - lead));
  const cells = body(text);
  const end = widthOf(text);
  return { lead, parts: starts.map((from, k) => between(cells, from, starts[k + 1] ?? end)) };
};
/** Whether a line keeps one row: context, and a changed line that fits. */
const oneRow = (l: DiffLine, room: number): boolean => l.sign === ' ' || room <= 0 || widthOf(l.text) <= room;

/** **A changed line is never cut: it wraps** (the owner, 2026-11-28, asked how the narrow diff pane should show a long
 *  changed line: "wrap lines there"). Cut at the edge, `+ [ "$(slug '  Trim me  ')" = trim-me ] …` said less than the
 *  change, and the review is of the change. Its rows after the first keep the gutter blank and the line's own
 *  indentation, so they read as the line going on, on the same ground; and it never slides, being whole. Context stays
 *  one row, cut and slid as before (`diffLineCells`): wrapped, the lines that only place the change would bury it. */
export const diffLineRows = (l: DiffLine, o: Parameters<typeof diffLineCells>[1]): readonly (readonly Cell[])[] => {
  const room = codeCols(o.to);
  if (oneRow(l, room)) return [diffLineCells(l, l.sign === ' ' ? o : { ...o, from: 0 })];
  const { lead, parts } = wrapped(l, room, (text) => lineBody(l, text, o));
  const air = lead > 0 ? [p(' '.repeat(lead))] : [];
  return parts.map((cells, i) => [p('  '), i > 0 ? p(' ') : l.sign === '+' ? c('ok', '+') : c('fail', '−'), p(' '), ...air, ...cells]);
};
/** How many rows `diffLineRows` lays a line on, counted off its text alone (`breaksOf`): the breaks fall between
 *  characters, never between inks, so the count needs no colouring — what a document of thousands of lines is measured by. */
export const diffLineRowCount = (l: DiffLine, to: number): number => {
  const room = codeCols(to);
  if (oneRow(l, room)) return 1;
  const text = l.text.trimStart();
  return breaksOf(text, Math.max(1, room - Math.min(widthOf(l.text) - widthOf(text), Math.floor(room / HALF)))).length;
};

/** The code's cells over the columns `[from, from + room)`. A wide glyph cut in half by the left edge is dropped
 *  and its column kept as air, so every row slid the same distance starts its code in the same column. */
const slid = (cells: readonly Cell[], from: number, room: number): readonly Cell[] => {
  const shown = between(cells, from, from + room);
  // A line that ends before the edge shows nothing, and nothing needs its column kept.
  const air = shown.length === 0 ? 0 : from - cellsWide(between(cells, 0, from));
  return air > 0 ? [p(' '.repeat(air)), ...shown] : shown;
};

/** The ground a line of the worker pane's edit wears: which way it went. */
const SURFACE: Readonly<Record<DiffLine['sign'], Surface>> = { '+': 'good', '-': 'bad', ' ': 'base' };

/** One line of the change on its own ground, the code lit — and, where the change knows where it is, its line number in
 *  a dim gutter before the sign, as the reference CLIs number a hunk's lines. */
const lineRow = (l: DiffLine, o: { readonly lang: string; readonly to: number; readonly num: string }): Row => {
  if (o.num === '') return row(SURFACE[l.sign], diffLineCells(l, { lang: o.lang, to: o.to, look: 'grounded' }));
  const [lead, ...rest] = diffLineCells(l, { lang: o.lang, to: o.to - o.num.length - 1, look: 'grounded' });
  return row(SURFACE[l.sign], [...(lead === undefined ? [] : [lead]), c('t3', o.num), p(' '), ...rest]);
};

/** Each line's number: a removed line its place in the file before, every other its place after (the reference CLI's
 *  diff), counted from the first changed line back over the context above it. '' where the change has no place. */
const numbersOf = (e: Edit): readonly string[] => {
  const start = e.start;
  if (start === undefined) return e.lines.map(() => '');
  const above = Math.max(0, e.lines.findIndex((l) => l.sign !== ' '));
  let before = start.old - above;
  let after = start.new - above;
  const nums = e.lines.map((l) => {
    if (l.sign === '-') return before++;
    if (l.sign === '+') return after++;
    before += 1;
    return after++;
  });
  const width = String(Math.max(0, ...nums)).length;
  return nums.map((n) => String(n).padStart(width));
};

/** The change as rows, laid out to `to`: its first `EDIT_ROWS` lines, then the cut that names what it holds back and
 *  the key that shows it (`… +16 lines · ctrl+o`) — every line once opened. */
export const editRows = (e: Edit, o: { readonly to: number; readonly expanded?: boolean }): readonly Row[] => {
  // Every row of the change names its file (slice #2): a press on one opens the diff pane there.
  const named = (r: Row): Row => owned(r, { kind: 'file', file: e.file });
  const nums = numbersOf(e);
  const drawn = (lines: readonly DiffLine[]): readonly Row[] => lines.map((l, i) => named(lineRow(l, { lang: e.lang, to: o.to, num: nums[i] ?? '' })));
  if (o.expanded === true || !longEdit(e)) return drawn(e.lines);
  return [...drawn(e.lines.slice(0, EDIT_ROWS)), named(row('base', [p('  '), ...cutCells(e.lines.length - EDIT_ROWS)]))];
};
