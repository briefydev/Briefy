// The one composer, and it is **the dock's** (P6): a row of air, the rows you type into, and the status line
// under them, drawn into the foot of the docked supervisor and nowhere else.
//
// **It was inside the pane, and there were two of them.** A worker pane drew the vendor's own `›` box and its
// status line *and* Briefy's composer and action bar under them — and Enter in Briefy's went to the front, not
// to the worker. No orchestrator draws two: the terminal-first ones (the reference, and the tmux-pane one) show
// the agent's own terminal edge to edge and you attach to type into it; the chat-first ones run the
// agent headless and their composer is the only one. So a worker pane is a picture with no input affordance at
// all, and the line you type on lives with the replies it produces.
//
// The composer has moved twice and was redesigned on the third (2026-09-16): it was the pane's, then the work
// area's strip, and it is the dock's foot now. What it draws is the reference CLI's own composer, in our inks
// (the owner: "refer the reference CLI for modal and text, font and cleanliness") — a dim rule, `❯ ` and the
// rows you type into, a second dim rule, and the status line under it, starting where `❯` does. The row of air that
// used to sit over the draft is the first rule: a rule is what keeps the draft off Briefy's last reply, and it
// says where the conversation ends and the line you type on begins.
//
// **The draft soft-wraps** (1.37). It used to split on `\n` and cut each line at the box edge, so a sentence
// longer than the composer is wide could be neither seen nor reached and the caret could sit in a cell nobody
// could read — for a tool whose whole input is a sentence describing a task, that was most sentences. The rows
// a draft takes are the rows it wraps to, `draft.ts` owns where the breaks fall, and the window follows the
// caret rather than always ending on the last row.
import { between, cellsWide, clipWords } from '../paint/lay.js';
import { inkOf } from '../theme.js';
import { indexOfCell, NO_WRAP, placeOf, runsOf, topRow, wrapDraft, type DraftRow } from '../draft.js';
import { c, widthOf, type Caret, type Cell, type Ink } from '../paint/model.js';
import { GLYPHS } from './parts.js';
import { drawGlass } from './composer-glass.js';
import { edgeBar, type ActionBar } from './cockpit-bar.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';

/** The line you type into, and what has taken its place. A popup of one or two items replaces the rows where
 *  they are — a question about what you typed belongs where you typed it, not over a worker's output. */
export type Composer = {
  readonly text: string;
  /** Shown in the quiet step when there is nothing typed yet. */
  readonly placeholder?: string;
  /** **The guess at your next line** (task row 96): drawn where the placeholder would be, the whole row wide — it is a
   *  line you may send, not a hint, so it is never cut at the hint's cap. Tab takes it, Enter sends it. */
  readonly guess?: string;
  /** Rows that replace the line: a repo picker, a folder list. Drawn in the composer's own place. */
  readonly rows?: readonly (readonly Cell[])[];
  /** How far into `text` the caret is, **as an index** — the same number the editor holds and the same one a
   *  press resolves to (`composerIndexAt`). It was a cell count, which is a different number the moment the
   *  draft holds a wide glyph, and the caret was drawn off by the difference (1.37). Present whenever the
   *  composer has the keys, and absent while a worker holds them — then the cursor is the worker's and belongs
   *  where the worker put it. A line you type into with no cursor on it is the one affordance every terminal
   *  has always had. */
  readonly cursor?: number;
  /** What the pointer has selected, half-open in the draft's own indices (1.38). Absent is no selection; the
   *  caret stays drawn at `cursor`, which is the end the drag is at, so a range has a direction you can see. */
  readonly selection?: { readonly from: number; readonly to: number };
  /** **Shell mode** (task row 85): the line is a `!` line (`card-model.ts typingShell`), which runs as you on this
   *  machine. The two rules, the prompt and the `!` wear the `shell` ink — the reference CLI turns its composer pink
   *  for it — and the bar's hint says it in words, so the colour is never the only signal. */
  readonly shell?: boolean;
  /** **The way out, or the ways in, at the line's right end** (the design, 2026-10-22; the reference CLIs' own): `ctrl+c to
   *  stop` while Briefy works, `@ files · / commands` on an empty line at rest. Dim, on the line's first row, and only where
   *  it fits beside what is typed — a hint is never drawn over a word. */
  readonly hint?: string;
  /** A card stands in the line's place (`glass-box.ts`): one row is kept for it and nothing is drawn there. */
  readonly gone?: true;
};

export type Strip = { readonly composer: Composer; readonly bar?: ActionBar; /** The columns at the bar's right end a notice may use; all of them where nothing on the bar holds its place. */ readonly notice?: number };

/** The two rules the composer sits between — one over the line you type on, one under it — the reference
 *  CLI's own shape. Folded, the row over the line is **air** rather than a rule: it sits straight under the
 *  dock's top border, and a rule there draws a second line under the first. The owner found the bare fold —
 *  the line and the bar packed between the borders — congested (2026-09-25), so a fold keeps both rows. */
const RULE = 1;
const RULES = RULE + RULE;
/** The status line, under the second rule. */
const ACTION_ROWS = 1;
/** **One row to type into, growing as the draft wraps** (the owner, 2026-10-01: "the composer input is not in the
 *  center vertically between the 2 lines"): two kept an empty row under every one-line draft, so the line hugged the
 *  rule over it. Six is where a draft stops being a line and starts being a document, which is what your editor is for. */
const COMPOSER_MIN = 1;
const COMPOSER_MAX = 6;
/** Collapsed, the dock keeps **one** line to type on, its air and its rule, and the bar under them (P6) — and a
 *  draft that wraps past it grows to the same six, rising over the panes (`composerRise`). */
const COLLAPSED_LINES = 1;

/** The quiet hint on an empty line: never more than this, or it reads as content (§1). Exported because the
 *  sentence `derive.ts` writes has to fit it — a placeholder cut mid-chord is §12's "a word cut mid-token". */
export const PLACEHOLDER_MAX = 40;
/** The reference CLI's prompt glyph (the owner, 2026-09-16), and the same one every line you typed keeps in the
 *  conversation — what you typed reads as what you typed. One owner of the glyph, the screens' own table. */
const CARET = GLYPHS.prompt;
/** `❯ ` — the prompt and its space, before the first cell you type into. */
const PROMPT = 2;

/** Briefy's own content never touches an edge (the design system B1): one column of air each side. Exported
 *  because the bar's own columns are laid out against `width − INSET * SIDES` and the hit test finds a word at
 *  the dock's own inner edge — three readings of one number is how a click lands on a word the frame drew
 *  elsewhere (E35's rule, R7). */
export const INSET = 1;
export const SIDES = 2;

/** How many rows the draft itself takes: one per **visual** row it wraps to, held between one and six. It was one flat, and a
 *  draft of four lines on a worker tab showed its last word alone (the owner, 2026-09-25). A draft taller than
 *  six is windowed rather than grown; the six rows are where a draft stops being a line, and a long paste is
 *  one chip on one row (`editor.ts PASTE_CHARS`). */
const draftRows = (v: Composer, o: Fit): number => {
  if (o.held === true) return 0;
  const lines = v.rows === undefined ? wrapDraft(v.text, composerCols(o.w)).length : v.rows.length;
  return Math.min(COMPOSER_MAX, Math.max(o.collapsed === true ? COLLAPSED_LINES : COMPOSER_MIN, lines));
};

/** The rows a folded composer's draft wants past its one line: what the dock rises over the panes by
 *  (`layout.ts Cockpit.rise`). `w` is the composer's inner width, `dockField`'s — the one the draft wraps to. */
export const composerRise = (v: Composer, w: number): number => draftRows(v, { collapsed: true, w }) - COLLAPSED_LINES;

/** The rows a line risen over a terminal for a card takes over the bar (`cockpit-talk.ts risen`): its glass's two edges and
 *  the draft between them. */
export const lineRise = (v: Composer, w: number): number => RULES + draftRows(v, { collapsed: true, w });

/** How many rows of the dock the composer takes: the two rules, the draft between them and the status line. The dock's
 *  own box is the caller's — this is what sits inside it. **The status line is the dock's last row** (the owner,
 *  2026-11-26: "a lot of gap at bottom which looks unnecessary"): it kept a row of air over the bottom border, a blank
 *  row under every composer that said nothing. */
export const composerRows = (s: Strip | undefined, o: Fit = {}): number =>
  s === undefined ? 0 : (o.held === true || o.bare === true ? 0 : RULES) + draftRows(s.composer, o) + (s.bar === undefined ? 0 : ACTION_ROWS);

/** How the composer fits: folded to its one line, and to how many columns. Named rather than bare flags,
 *  because an argument at a call site should say which way round it is (R8). */
export type Fit = {
  readonly collapsed?: boolean;
  /** Folded on a dock too short for the fold's air and rule: the line and the bar, and nothing between them.
   *  Only a terminal too short for the fold itself asks for it (`composerFit`). */
  readonly bare?: boolean;
  /** You hold a terminal's keys (a room, a worker's own): nothing here takes a key, so there is no line to type on —
   *  only the bar, which says the room's state and the way out, under the room with no box of its own. The dead `Message #N` line and the
   *  permission dial's `shift+tab` over a room's CLI were what the owner asked the point of (2026-10-01). */
  readonly held?: boolean;
  /** The composer's own inner width, the one `drawComposer` draws into. Absent is `NO_WRAP` — a caller that has
   *  not said how wide the box is gets one row per line, which is what every composer did before 1.37. */
  readonly w?: number;
  /** A card's tray stands on this composer (`glass-box.ts drawTray`): a fold wears the glass's edges too — its air the
   *  lit edge, its rule the foot — so the card and the line you answer it on are one glass. No row moves. */
  readonly glass?: boolean;
};

/** The composer's inner width, given the rectangle it is drawn in: Briefy's column of air each side. One
 *  formula, because the rows are counted before the box is drawn and drawn after (R7). */
export const composerInner = (w: number): number => Math.max(0, w - INSET * SIDES);

/** The cells one row of the draft holds: the composer's own width less the prompt, which every row spends —
 *  `› ` on the first and two spaces on the rest. The one owner of the number the wrap, the caret, the click and
 *  `↑`/`↓` all have to agree on (R7). */
export const composerCols = (w: number | undefined): number => (w === undefined ? NO_WRAP : Math.max(1, w - PROMPT));

/** The rows a folded composer takes: its air, one line, its rule and the bar, which is what a collapsed dock
 *  holds. */
export const COMPOSER_COLLAPSED = RULES + COLLAPSED_LINES + ACTION_ROWS;

/** The rows a held composer takes (`Fit.held`): the bar, and nothing else. It kept a row of air over the bar inside the
 *  dock's box, and in a room that box — `p_new collapsed`, an empty row, the bar — read as Briefy's composer still
 *  there under the CLI that had the keys (the owner's screenshot, 2026-10-05). The room's own state and the way back to
 *  Briefy are the one line it needs. */
export const COMPOSER_HELD = ACTION_ROWS;

/** The fewest an **unfolded** one can be laid out in: its two rules, the line it always keeps between
 *  them and the bar under them. Given less than that the rows are better spent folded — a line and the bar —
 *  than on a rule, half a draft and a bar pushed off the bottom of the box, which is what a terminal too short
 *  for a pane and a dock both used to draw (the R20 review of pass 3). */
export const COMPOSER_LEAST = RULES + COMPOSER_MIN + ACTION_ROWS;

/** A rule across the composer's own width, in the reference CLI's dim: the ink its status line and its tool
 *  summaries wear, one step above the pane's border so the two read as different things. */
const rule = (canvas: Canvas, at: { readonly x: number; readonly y: number; readonly w: number }, ink: Ink): void => {
  canvas.put(at.x, at.y, [c(ink, '─'.repeat(Math.max(0, at.w)))], at.w);
};

/** The composer's two edges. Unfolded they are the glass's (`composer-glass.ts`): its lit top edge, its body under the
 *  line, its foot — both edges in the shell's ink on a `!` line. A fold keeps its air and its one rule. */
const edges = (canvas: Canvas, o: { readonly shell: boolean; readonly rect: Rect; readonly shape: ReturnType<typeof composerShape>; readonly glass: boolean }): void => {
  const { over, under, draft } = o.shape;
  const ink = o.shell ? inkOf('shell') : inkOf('overlay1');
  // The foot in the glass's `track`, a step off the body (the owner, 2026-10-14: drawn in the body's own ink it was there
  // and invisible, and the glass barely showed).
  if ((over || o.glass) && under) {
    drawGlass(canvas, { box: { x: o.rect.x, y: o.rect.y, w: o.rect.w, h: draft.h + RULES }, draft, lit: o.shell ? ink : 'sheen', foot: o.shell ? ink : 'track' });
    return;
  }
  if (over) rule(canvas, { x: draft.x, y: o.rect.y, w: draft.w }, ink);
  if (under) rule(canvas, { x: draft.x, y: draft.y + draft.h, w: draft.w }, ink);
};

/** Where the composer's parts land inside the rows the dock gives it: which of its rules it wears, the rows the
 *  draft is typed into, and the row the bar is on. A fold keeps the row over the line as air. **One arithmetic** — the draw below and the hit test
 *  (`cockpit-hit.ts`) both read it, so a press lands on the row the frame drew there whatever the fold (E35's
 *  rule; the hit used to count past a row of air of its own). */
export const composerShape = (s: Strip, rect: Rect, o: Fit = {}): { readonly over: boolean; readonly under: boolean; readonly draft: Rect; readonly bar: number } => {
  const under = o.bare !== true && o.held !== true;
  const air = under;
  const w = composerInner(rect.w);
  // Never more rows than the box was given: a dock whose rise the panes could not spare whole windows its draft
  // on the rows it has, rather than drawing the bar under its own bottom border.
  const room = rect.h - (under ? RULES : 0) - (s.bar === undefined ? 0 : ACTION_ROWS);
  const draft: Rect = { x: rect.x + INSET, y: rect.y + (air ? RULE : 0), w, h: Math.max(0, Math.min(room, draftRows(s.composer, { ...o, w }))) };
  return { over: o.collapsed !== true && o.held !== true, under, draft, bar: draft.y + draft.h + (under ? RULE : 0) };
};

/** The composer, drawn into the rows the dock keeps for it. Returns where the caret landed and which screen row
 *  the line is on, so a keystroke can repaint one row instead of replanning the frame (2.1d ii). */
export const drawComposer = (canvas: Canvas, s: Strip, rect: Rect, o: Fit = {}): { readonly caret: Caret | null; readonly row: number } => {
  const shape = composerShape(s, rect, o);
  const { draft, bar } = shape;
  // A card has the line's place: only the bar under it is the composer's to draw.
  if (s.composer.gone === true) return { caret: barOf(canvas, s, { draft, bar }), row: draft.y };
  edges(canvas, { shell: s.composer.shell === true, rect, shape, glass: o.glass === true });
  const caret = typedRows(canvas, s.composer, draft);
  barOf(canvas, s, { draft, bar });
  return { caret, row: draft.y };
};

const barOf = (canvas: Canvas, s: Strip, at: { readonly draft: Rect; readonly bar: number }): null => {
  if (s.bar !== undefined) canvas.put(at.draft.x, at.bar, (at.bar === canvas.rows - 1 ? edgeBar(s.bar) : s.bar).cells, at.draft.w);
  return null;
};

/** The draft itself: `› ` on its first row, the rest under it at the same column, and the caret where the
 *  cursor actually is — which on a wrapped draft is a row as well as a column. A picker takes the same rows in
 *  place, so the replies stay where they are and the list fills them from the top.
 *
 *  The window is `windowOf`'s, asked once and handed to the caret, so the row a character is drawn on and the
 *  row the caret is put on are the same reading (R7). */
const typedRows = (canvas: Canvas, v: Composer, at: Rect): Caret | null => {
  const picker = v.rows;
  for (let i = 0; i < at.h; i += 1) canvas.put(at.x, at.y + i, [c('plain', ' '.repeat(Math.max(0, at.w)))], at.w);
  if (picker !== undefined) {
    for (const [i, row] of picker.slice(0, at.h).entries()) canvas.put(at.x, at.y + i, row, at.w);
    return null;
  }
  const { rows, top } = windowOf(v, at);
  // `❯ ` marks the composer's **top row**, not the draft's first character — which are the same row until a
  // draft grows past six, and on one that has, a box with no prompt in it at all would be worse than one
  // whose prompt is where the box begins. Unchanged by 1.37, and said out loud because the wrap made the two
  // readings possible to tell apart. The accent is kept on it, where the reference draws its prompt in the
  // text ink: a cockpit has several regions and one line to type into, and the accent is this project's role
  // for "the keys are here" — the one-input reference has nothing to point at. Shell mode trades it for its own.
  const ink = inkOf(v.shell === true ? 'shell' : 'accent');
  for (const [i, row] of rows.slice(top, top + at.h).entries()) {
    const lead = c(ink, i === 0 ? `${CARET} ` : '  ');
    const cells = [lead, ...rowText(v, row, { first: top + i === 0, w: at.w })];
    canvas.put(at.x, at.y + i, between(cells, 0, at.w), at.w);
    if (i === 0) hintAt(canvas, v.hint ?? '', { at, used: cellsWide(cells) });
  }
  return caretIn(v, at, { rows, top });
};

/** The columns kept between the line and its hint, so the two read as two things. */
const HINT_GAP = 3;

/** The hint at the first row's right end, where it fits beside the words. */
const hintAt = (canvas: Canvas, hint: string, o: { readonly at: Rect; readonly used: number }): void => {
  const w = widthOf(hint);
  if (hint === '' || o.used + HINT_GAP + w > o.at.w) return;
  canvas.put(o.at.x + o.at.w - w, o.at.y, [c(inkOf('overlay1'), hint)], w);
};

/** What one row of the draft shows. On an empty line, the hint — cut at a word, to its own cap or to the row it has:
 *  the dock beside a diff pane at eighty columns leaves it twenty-nine cells, and `… Enter brings it back` came out
 *  `… Enter b` (E90, §12's "a word cut mid-token"). It is dim — `overlay1`, the reference's step for a placeholder —
 *  not the structure step, which read as nothing at all on a dark ground (the owner: "for now it's just black ugly").
 *  Else the typed runs, and on the draft's first row of a shell line its `!` in the mode's ink. */
const rowText = (v: Composer, row: DraftRow, o: { readonly first: boolean; readonly w: number }): readonly Cell[] => {
  if (v.text === '' && v.guess !== undefined) return guessCells(clipWords(v.guess, o.w - PROMPT));
  if (v.text === '') return [c(inkOf('overlay1'), clipWords(v.placeholder ?? '', Math.min(PLACEHOLDER_MAX, o.w - PROMPT)))];
  const typed = runsOf(row, v.selection ?? null).map(inked);
  return o.first && v.shell === true ? bang(typed) : typed;
};

/** The guess, dim — and a shell line's `!` in the mode's ink, so a fix that runs on this machine says so before Enter
 *  sends it (task row 118). */
const guessCells = (said: string): readonly Cell[] =>
  said.startsWith('!') ? [c(inkOf('shell'), '!'), c(inkOf('overlay1'), said.slice(1))] : [c(inkOf('overlay1'), said)];

/** A run of the draft as a cell. Selected text is drawn **inverse**, not on the selection ground: a ground is a
 *  truecolor and 256 affordance — at sixteen colours `paint.ts` writes none at all, deliberately, because a
 *  block of one of eight hues over the developer's own theme reads as damage — and the state would then be
 *  invisible on exactly the terminals that have no other way to show it. Inverse is an attribute, it holds at
 *  every depth down to mono, and it is what a terminal has always done to text you have selected. */
const inked = (run: { readonly text: string; readonly on: boolean }): Cell =>
  run.on ? { ...c(inkOf('text'), run.text), paint: { inverse: true } } : c(inkOf('text'), run.text);

/** Shell mode's `!`, the draft's first cell, in the mode's ink: split off the run it opened, which keeps its paint. */
const bang = (cells: readonly Cell[]): readonly Cell[] => {
  const [first, ...rest] = cells;
  if (first === undefined) return cells;
  const tail = first.text.slice(1);
  return [{ ...first, ink: inkOf('shell'), text: first.text.slice(0, 1) }, ...(tail === '' ? [] : [{ ...first, text: tail }]), ...rest];
};

/** The draft wrapped to the box it is drawn in, and the first row the box shows. Every reader of the composer's
 *  geometry — the draw, the caret, the click — comes through here, so a press lands on the character that was
 *  drawn under it however the draft is scrolled (E35's rule). */
const windowOf = (v: Composer, at: { readonly w: number; readonly h: number }): { readonly rows: readonly DraftRow[]; readonly top: number } => {
  const rows = wrapDraft(v.text, composerCols(at.w));
  const caret = v.cursor === undefined ? null : placeOf(rows, v.cursor).row;
  return { rows, top: topRow({ total: rows.length, h: at.h, caret }) };
};

/** Where a press in the composer lands in the **text** (M1): the row picks the visual row, the column picks the
 *  character on it, and both are read off the very window `typedRows` drew with (R7) — the same wrap, the same
 *  `PROMPT`, the same first row.
 *
 *  A press past the end of a row is that row's end, and a row below the last is the end of the draft, because a
 *  caret cannot sit where there is no character. Wide glyphs are why `draft.ts` walks the string rather than
 *  indexing it: a two-cell glyph has one index, and a press on its second cell is a press on that glyph. */
export const composerIndexAt = (v: Composer, at: { readonly w: number; readonly h: number }, o: { readonly row: number; readonly column: number }): number => {
  const { rows, top } = windowOf(v, at);
  return indexOfCell(rows, top + Math.max(0, o.row), o.column - PROMPT);
};

/** Which row the cursor is on and how far into it: the draft is one string and the caret is two numbers. Null
 *  while a worker holds the keys — then the cursor is the worker's, and belongs where the worker put it.
 *
 *  **Nothing is clamped here any more.** The column used to be held under the box's last cell and the row
 *  inside the window, which drew the caret somewhere it was not: `windowOf` chooses a window that contains the
 *  caret's row, and the wrap gives every index a cell of its own, so what comes back is where the character
 *  actually is (1.37). */
const caretIn = (v: Composer, at: Rect, o: { readonly rows: readonly DraftRow[]; readonly top: number }): Caret | null => {
  if (v.cursor === undefined) return null;
  const { row, cell } = placeOf(o.rows, v.cursor);
  return { row: at.y + row - o.top, col: at.x + PROMPT + cell };
};
