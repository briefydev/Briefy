// The visual system of the screens spec, as types (§4a): a screen is rows, a row is a surface plus inked cells.
// Nothing here draws — `paint.ts` resolves an ink to a colour for the depth the terminal admits to, and every
// screen module in `ui/screens/` is a pure function from its own view model to one of these.
//
// Two vocabularies, and they are not the same thing:
//  · a **surface** is depth without a border — the room, a raised band, a sunken block, the focused row.
//  · an **ink** is one of four type steps plus the roles a state carries, so a screen survives 16 colours.
import { cellsIn } from '../../core/width.js';
import type { Moving } from '../../core/cell.js';

/** `spot` is the accent as a ground: the one place a colour fills a block rather than inking a glyph, and the
 *  only thing on the floor that is loud on purpose — the active tab (31.4).
 *
 *  `none` is **no ground at all**: the terminal's own background shows through, and nothing is written for it.
 *  It is what the cockpit's sidebar and its pane interiors wear (§0: "the sidebar has no ground of its own …
 *  pane interiors are on the terminal default"). Painting them meant every cell of the screen carried the
 *  palette's `base` explicitly — the same colour, said 4,800 times, and a hard rectangle of it over whatever
 *  the terminal was set to. Only lifts, chips, dialogs, toasts and the tab strip carry a surface now. */
export type Surface =
  | 'none' | 'base' | 'raise' | 'sink' | 'focus' | 'bad' | 'warn' | 'good' | 'dim' | 'spot' | 'blush'
  /** Shared board grounds: selection, inspector, row menu, chips and changed lines. */
  | 'pick' | 'inspect' | 'menu' | 'chip' | 'menu-pick' | 'diff-add' | 'diff-del';

export type Ink =
  | 'plain'
  | 't1'
  | 't2'
  /** Briefy's own words in a reply: bright and never bold — the step your line is set in, so the two voices read at one
   *  weight and the band under yours tells them apart. */
  | 'prose'
  | 't3'
  | 't4'
  | 'accent'
  | 'bar'
  | 'ok'
  | 'fail'
  | 'warn'
  /** The five state hues (T17, 2026-09-17; row 67): `ok` is idle-green, `fail` is blocked-red, `busy` is
   *  working-yellow, `teal` is done and `stop` is a stop you asked for. Three are their own inks so that a state
   *  never wears the accent (which moves with the theme), `warn` (attention text) or `you` (which went mint on
   *  2026-09-17 and took the stopped mark with it). */
  | 'busy'
  | 'teal'
  | 'stop'
  | 'plan'
  | 'meter'
  | 'you'
  | 'kw'
  | 'str'
  | 'num'
  | 'cmt'
  | 'fn'
  | 'typ'
  /** The hairline between the floor's regions (M17 17.3): a colour, not a step of the ramp. */
  | 'edge'
  /** The room's own ground, as an ink: a glyph drawn in it is *there and invisible*. herdr's `surface_dim`
   *  equals its terminal background, and its sidebar edge is drawn in it — the column is spoken for, and it
   *  must not read as a line (the cockpit brief §0). Below 256 colours no ground is painted, so it degrades to
   *  the hairline: a faint rule is the honest thing to show when "the ground" is not a colour we know. */
  | 'ground'
  /** The focused row's ground, as an ink: the lips a sidebar draws on the blank rows around a focused entry. Below 256
   *  colours no ground is painted, and there a lip is not drawn at all (`paint.ts lipOrAir`): half of a ground that is
   *  not there is a stray bar. */
  | 'lift'
  /** The floating card's glass (task row 115): `raised` is the `raise` ground as an ink, for the half-cell edges that
   *  round the card off; `sheen` its lit top edge; `track` the empty part of a bar on it. Below 256 colours no ground is
   *  painted, so like `lift` they degrade to the hairline. */
  | 'raised'
  | 'sheen'
  | 'track'
  /** The failure's glass (task row 117, `screens/fault-card.ts`): its `blush` ground as an ink for the edges that round
   *  it, and its lit top edge. */
  | 'blushed'
  | 'glint'
  /** Text on the `spot` ground: the room's own colour, so the active tab reads as a filled chip. Below 256
   *  colours no surface is painted at all, so it degrades to the accent, bold — weight, not a fill. */
  | 'onaccent'
  /** The vendor's own screen inside the floor's live pane, in three inks of ours: its accent, its dim, its text. */
  | 'vaccent'
  | 'vdim'
  | 'vtext'
  /** Six hues a worker's identity is hashed onto (T18 row 8, `ui/hue.ts`): its pane's title, its timeline. Not
   *  states — the four state hues say what a worker is doing; these say which worker it is. */
  | 'hue0'
  | 'hue1'
  | 'hue2'
  | 'hue3'
  | 'hue4'
  | 'hue5'
  /** **Shell mode** (task row 85): a line that starts with `!` runs as you, on this machine, and the composer says
   *  so in this ink — its rules, its prompt, the bar's hint — so nobody runs a command thinking they asked a model. */
  | 'shell';

/** A cell's own paint, over whatever its ink and surface resolved to. Two callers, and no third: a worker's real
 *  terminal, whose colours are the worker's and are not ours to re-say (M17 17.9), and the one place the chrome
 *  needs a weight its ink does not carry. Colours here are only honoured where the terminal names colours at
 *  all — at sixteen and in monochrome the ink is what is left, which is the tier rule, not a special case. */
export type Pen = { readonly fg?: string; readonly bg?: string; /** A band's truecolor sheen, resolved at paint time so dim rows lose it. */ readonly sheen?: { readonly width: number; readonly at: number }; readonly bold?: boolean; readonly dim?: boolean; readonly italic?: boolean; readonly underline?: boolean; readonly inverse?: boolean; readonly blink?: boolean };

/** A cell may wear its own surface (M17 17.5): the floor puts three regions on one row — the rail's focus, the
 *  vendor's sunk rectangle, the pane you own — and each keeps its ground. Absent, the row's surface is the cell's. */
export type Icon = { readonly key: string; readonly text: string };

export type Cell = { readonly icon?: Icon; readonly ink: Ink; readonly text: string; readonly surface?: Surface; readonly paint?: Pen; /** A URL the cell links to (T18 row 7): an OSC 8 hyperlink on a terminal that takes them, nothing anywhere else. */ readonly link?: string; /** What on it moves by the clock alone (`moving.ts`): its text is that part's at the moment the row was built. */ readonly live?: CellMoving };

/** What on a cell moves by the clock alone, as a row says it: a swept letter's inks by their names, which the painter
 *  turns into the colours of the cell's surface (`paint.ts`). */
export type CellMoving = Exclude<Moving, { kind: 'sweep' }> | (Omit<Extract<Moving, { kind: 'sweep' }>, 'inks'> & { readonly inks: { readonly base: Ink; readonly half: Ink; readonly lit: Ink } });

/** The columns a hit answers to on its own row, half-open `[from, to)`. Absent on every screen where a row *is*
 *  the width; present on the cockpit, where the sidebar and a pane share a row and the sidebar's hit must stop
 *  at its own last column, or clicking a line of the conversation would move the session to another repo. */
type Span = { readonly from: number; readonly to: number };

/** What a row stands for when the pointer lands on it: a task, a group a task can be dropped into — and, in a
 *  pane, a worker's call (`open` is what was drawn under it, so a press toggles what it sees), a file a row of a
 *  change names, or a file's own row in the diff pane, which folds its change (`open` again is what was drawn).
 *  The row says it, so the hit test reads the frame that was drawn rather than an arithmetic copy of it (E35). */
export type RowHit = (
  | { readonly kind: 'task'; readonly id: string }
  | { readonly kind: 'group'; readonly group: string }
  | { readonly kind: 'call'; readonly id: string; readonly open: boolean; /** The raw command's disclosure, independent of the output fold. */ readonly disclosure?: true; /** What a press sets the fold to (T18 row 2): open, shut, or `null` for the default — a block's last five lines. Absent, a press flips `open`. */ readonly next?: boolean | null; /** A running sub-agent's row (T18 row 2): the pane turns its glyph frame by frame without laying the timeline out again. */ readonly spin?: true; /** When a running call started (design 286 slice 10): the pane ticks the clock at the row's end the same way. */ readonly since?: number; /** The row's dot blinks while its call runs (the design, 2026-10-22; the reference CLI's 600 ms). */ readonly blink?: true; /** Its clock is inside its words, the cell before the last — ` · 3s` from two seconds on — not at its end. */ readonly inline?: true }
  | { readonly kind: 'file'; readonly file: string; readonly line?: number }
  | { readonly kind: 'fold'; readonly file: string; readonly open: boolean }
  /** A code block's caption in a reply (T19 row 7): a press copies the block's lines. */
  | { readonly kind: 'copy'; readonly text: string }
  /** A row an inline picture covers, its span the picture's own columns: a press grows or shrinks it by its `fold`, and
   *  with none opens the PNG, base64 as its event carried it, in the system's image viewer. */
  | { readonly kind: 'picture'; readonly png: string; readonly fold?: { readonly id: string; readonly open: boolean } }
  /** A row of the board beside the Briefy tab (2026-09-24): a press lights it, a press on the lit row opens its
   *  task — `opens`, which for a pull request is the task that opened it. */
  | { readonly kind: 'board'; readonly key: string; readonly opens: string; readonly lit: boolean; readonly loud: boolean; readonly repo?: string }
  /** The selected item's in-pane details disclosure; its span is only the named action word. */
  | { readonly kind: 'board-details'; readonly key: string }
  /** Lane headings identify wheel ownership; a more line also pages its lane when clicked. */
  | { readonly kind: 'board-lane'; readonly section: import('../screens/board-types.js').BoardSection }
) & { readonly span?: Span };

/** A picture placed on a row (T18 row 9): the PNG, base64, and the box of cells it fills from `column` — the
 *  rows under it are blank and the painter draws over them once the text is on screen. */
export type Placement = Boxed & { readonly column: number; /** Its box is blank cells, so what is drawn over them hides it from there down. */ readonly alone?: true };
/** A picture and its box. `height` is the picture's own, in pixels, by which a part of its rows is cut; `cut` is the part
 *  the box shows, in those pixels. */
export type Boxed = { readonly png: string; readonly cols: number; readonly rows: number; readonly height?: number; readonly cut?: { readonly y: number; readonly h: number } };

/** `rows` rows of a boxed picture from its row `from`, at the size it was — or, its height not known, the whole of it
 *  squeezed into them, and nothing where its top is gone. */
export const partOf = <T extends Boxed>(b: T, from: number, rows: number): T | null => {
  if (from === 0 && rows >= b.rows) return b;
  if (rows <= 0 || from >= b.rows) return null;
  if (b.height === undefined) return from === 0 ? { ...b, rows } : null;
  const shown = b.cut ?? { y: 0, h: b.height };
  const each = shown.h / b.rows;
  const y = Math.round(shown.y + from * each);
  return { ...b, rows, cut: { y, h: Math.max(1, Math.round(shown.y + (from + rows) * each) - y) } };
};
export type Row = { readonly surface: Surface; readonly cells: readonly Cell[]; readonly hit?: RowHit; readonly picture?: Placement; /** The conversation line whose first row this is, by its `seq`. */ readonly line?: number; /** A row of an open offer's choice (`offer-card.ts`): nothing floats over it. */ readonly choice?: true; /** What the row is to a statement that fits itself to the room (`statement-fit.ts`). */ readonly role?: Role };
/** A statement's part, by what it is to the reader; the order it gives way in is `statement-fit.ts`'s. */
export type Role = 'ask' | 'keys' | 'warns' | 'plain' | 'legend' | 'air';
/** Where the terminal's own cursor is left, in the screen's own columns. Only one screen has one: the work
 *  pane while you are attached, where the cursor is the worker's and belongs where the worker put it. */
export type Caret = { readonly row: number; readonly col: number };
export type Screen = {
  readonly id: string;
  readonly name: string;
  readonly rows: readonly Row[];
  readonly caret?: Caret;
  /** Which row the line you type into was drawn on. Only the cockpit has one, and only because a keystroke may
   *  repaint that row alone instead of replanning the frame (2.1d ii) — counting back from the last row was an
   *  arithmetic copy of the pane's own layout, and it went wrong the moment the composer grew a blank row. */
  readonly composerRow?: number;
};

/** One cell. `c('t1', '#12')` reads as what it is on the screen: bright text saying `#12`. */
export const c = (ink: Ink, text: string): Cell => ({ ink, text });

/** Plain text on whatever surface the row is: spaces, spines, the characters that carry no role of their own. */
export const p = (text: string): Cell => ({ ink: 'plain', text });

/** The same cell, in bold or out of it. Weight is not something an ink of ours says on its own (`ui/theme.ts`):
 *  `t1` is the bright step *and* bold, and herdr spends the two separately — a sidebar head is quiet and firm, a
 *  menu row is bright and light. Where the two systems disagree about weight, the cell says so. */
export const bold = (cell: Cell): Cell => ({ ...cell, paint: { ...cell.paint, bold: true } });
export const unbold = (cell: Cell): Cell => ({ ...cell, paint: { ...cell.paint, bold: false } });

export const row = (surface: Surface, cells: readonly Cell[]): Row => ({ surface, cells });

/** The same row, owned: the pointer finds `hit` under it. */
export const owned = (r: Row, hit: RowHit): Row => ({ ...r, hit });

/** Whether a column is inside what a hit answers: everywhere, when the hit spans no columns of its own. The
 *  click test and the highlight both ask this, so they cannot drift apart about where a hit ends (R7). */
export const inSpan = (hit: RowHit | null, column: number): boolean =>
  hit !== null && (hit.span === undefined || (column >= hit.span.from && column < hit.span.to));

export const textOf = (r: Row): string => r.cells.map((cell) => cell.text).join('');

/** Columns, counted in UTF-16 units — which is the same number, because every glyph these screens use is one
 *  cell wide and inside the Basic Multilingual Plane. Anything wider drifts every column after it. */
/** Terminal cells, not code units (2.1b). `text.length` was right for ASCII and wrong in three directions for
 *  everything else, which is what column drift in a terminal almost always is. */
export const widthOf = (text: string): number => cellsIn(text);
