// The docked supervisor: Briefy's own conversation, at the foot of the work area, on every tab, with the
// one composer inside it and the replies directly above the line you type on.
//
// **Why it is docked and not a pane.** As a leaf of the tab's tree with a worker beside it, both would look like a chat
// with a line to type into, as if you talked to workers directly. The product's own model is that you talk to Briefy
// and Briefy runs the workers, so the composer lives in the supervisor alone. Making the supervisor a **region**
// rather than a leaf removes the ambiguity by construction instead of by a placeholder: a tab holds workers,
// every one of them a picture, and the only line on the screen you can type into is Briefy's.
//
// It is named rather than found, exactly like the diff pane, and `layout()` subtracts its rows from the work
// area — one owner of that number, because the panes, the worker's own `stty`, the hit test and the drag all
// have to agree about where the panes stop.
import { COMPOSER_COLLAPSED, COMPOSER_HELD, COMPOSER_LEAST, composerInner, composerRows, composerShape, drawComposer, INSET, SIDES, type Fit, type Strip } from './cockpit-strip.js';
import { asideAt, contentIndexAt, drawPane, windowInto, type Pane } from './cockpit-panes.js';
import { newBelow } from './pane-new.js';
import { wipe, type Canvas } from './canvas.js';
import { groundOf } from '../theme.js';
import { DIALOG_GROUND } from './dialog.js';
import { aboveHeight, aboveRows, NOTHING_ABOVE, type Above } from './dock-above.js';
import { widthOf, type Cell, type Placement, type RowHit } from '../paint/model.js';
import { clamp, gripOffset, type Rect } from './layout.js';
import { ageDue } from '../paint/living.js';
import type { FrameInput } from './frame.js';
import type { Modal } from './cockpit.js';

/** The dock, as a frame draws it: the conversation, the composer, and the status line under it. */
export type Dock = {
  /** The repo whose supervisor conversation this is — the dock's own title, and what a click on it collapses. */
  readonly title: string;
  /** Frames left of the scroll mark's light: the conversation was just scrolled (`cockpit-panes.ts Pane.glow`). */
  readonly glow?: number;
  /** Briefy's replies, wrapped to the dock's own width, newest last. */
  readonly lines: readonly (readonly Cell[])[];
  /** What each of those rows stands for, where it does (T19 rows 6–7), one per line. */
  readonly hits?: readonly (RowHit | null)[];
  /** The picture each of those rows starts, one per line. */
  readonly pictures?: readonly (Placement | null)[];
  /** Which of those rows are an open offer's (`offer-card.ts`): what a toast must not be drawn over. */
  readonly choices?: readonly number[];
  /** Which of them are its options (`statement-fit.ts` role `keys`). */
  readonly keys?: readonly number[];
  /** The conversation range, drawn by the same pane selection as worker output. */
  readonly selection?: Pane['selection'];
  /** Where the pointer is, when it is over the dock: the row under it lifts (T18 row 4). */
  readonly hover?: { readonly row: number; readonly column: number };
  readonly strip: Strip;
  /** How far back from the live end the conversation is scrolled. */
  readonly back?: number;
  /** Rows that arrived below the window while you were reading back through it (T62 row 2): the `▼ new` mark at
   *  the dock's foot, which is the only sign a reader scrolled back gets that Briefy has answered. */
  readonly unseen?: number;
  readonly focused?: boolean;
  /** Collapsed to its composer line and the bar: `^A -` on it, or a click on its title. */
  readonly collapsed?: boolean;
  /** A terminal holds the keys: no line to type on, only the bar (`cockpit-strip.ts Fit.held`). */
  readonly held?: boolean;
  /** **The line risen for a card**: the dock keeps the bar's rows — a terminal under it keeps its size, never resized —
   *  and its line, in the composer's glass, is drawn over the pane's last rows (`layout.ts rise`), for the card tray to
   *  grow out of. Read with `held`: a card summoned over a terminal (`card-home.ts summon`), or one
   *  on a worker tab whose dock is its bar alone. */
  readonly line?: true;
  /** How many rows of the card show this frame, in the composer's place (`glass-box.ts`): the conversation gives up those
   *  over the composer's own, so the chat moves up as the card rises. Absent: no card. */
  readonly tray?: number;
  /** The rows the composer's box takes with your line in it, which a card rises from. */
  readonly box?: number;
  /** A line you had begun waits for the card to go. */
  readonly kept?: true;
  /** The card a shrinking tray still shows. */
  readonly leaving?: Modal;
  /** Why the dock stands taller than you left it, in the longest words that fit after its title (`talkAside`). */
  readonly aside?: readonly string[];
};

/** The dock's aside words that end before the grip on its top edge (`grips.ts`): the edge you drag never runs under words. */
const asideOf = (d: Dock, pane: Pane, rect: Rect): Pick<Pane, 'aside'> => {
  const at = asideAt(pane, rect);
  const aside = (d.aside ?? []).filter((words) => at + widthOf(words) + 1 <= gripOffset(rect.w));
  return aside.length === 0 ? {} : { aside };
};

/** Whether this dock draws folded, as the composer asks it: because `^A -` folded it, or because the rows it
 *  has cannot lay an unfolded composer out at all. A dock squeezed by a short terminal keeps the line you type
 *  on and the status line under it, which is exactly what a folded one is (the R20 review of pass 3) — bare,
 *  without the fold's air and rule, where it has not even the rows for those. Exported for the hit test, which
 *  reads the composer's shape through the same fold the frame drew it with (E35). */
export const composerFit = (d: Dock, rect: Rect): Fit => {
  // The line risen for a card is a fold with no box: its edges are the glass, the tray's foot (`Fit.glass`).
  if (d.held === true) return d.line === true ? { collapsed: true, glass: true } : { collapsed: true, held: true };
  const inside = rect.h - BORDERS;
  if (d.collapsed !== true && inside >= COMPOSER_LEAST) return {};
  if (inside < COMPOSER_COLLAPSED) return { collapsed: true, bare: true };
  return d.tray === undefined ? { collapsed: true } : { collapsed: true, glass: true };
};

/** The dock's own box, top and bottom. */
const BORDER = 1;
const BORDERS = BORDER + BORDER;
/** Collapsed, the dock is its box, one line to type on between a row of air and a rule, and the status line —
 *  and no conversation at all. */
export const DOCK_COLLAPSED = BORDERS + COMPOSER_COLLAPSED;
/** Held (a terminal has the keys): the bar alone, under the room, with no box — the room gets every row a line nobody
 *  could type on took, and nothing under it reads as a composer that is not there. */
export const DOCK_HELD = COMPOSER_HELD;
/** The rows at the dock's foot a dialog that takes the dock never covers: the unfolded composer whole — its two
 *  rules, the two lines you type into, the bar — and the dock's own bottom border. It was `DOCK_COLLAPSED`, which
 *  counted a top border the dock keeps at its *head*, and so left one line uncovered by accident; the composer's
 *  first rule and the line you answer a card on went under the box when the composer grew its rules (E90's
 *  card at 80x24, 2026-09-16). */
export const DOCK_FOOT = BORDER + COMPOSER_LEAST;
/** The blank row under the dock's top border, which every pane Briefy draws itself keeps. */
const AIR = 1;
/** Expanded, the fewest rows worth having: the box, the air under its top border, the unfolded composer whole
 *  — its two rules, the two lines, the bar — and one row of conversation. Under that the dock is a fold
 *  pretending not to be one. It was seven while the composer had a row of air over it; the rules the reference
 *  CLI's composer sits between (2026-09-16) cost one more, and a dock at the old floor drew its first rule where
 *  the air under the border belongs (E76's B3 on the live frame). */
const CONVERSATION_LEAST = 1;
export const DOCK_MIN = BORDERS + AIR + COMPOSER_LEAST + CONVERSATION_LEAST;
/** What the dock opens at before anyone drags it: seven rows of conversation over the composer. */
export const DOCK_DEFAULT = 14;

/** The rows of conversation a dock at the size it opens at shows (T62 row 3): its box, the air under the border
 *  and an unfolded composer taken off `DOCK_DEFAULT`. An answer longer than this does not fit on the screen you
 *  asked it from — `/models` answered twelve to twenty lines into it on the drive — so it says how long it is,
 *  and the count is read off the same three constants the dock is laid out with rather than guessed (R7). */
export const TALK_AT_REST = DOCK_DEFAULT - BORDERS - AIR - COMPOSER_LEAST;
/** The rows of conversation a dock of `dock` rows shows, off the same three constants: what an answer is measured
 *  against before it says how long it is (`conversation.ts lengthRows`) — the dock as it stands at rest, which on the
 *  Briefy tab is the whole work area (`cockpit-tree.ts dockFills`). */
export const talkRowsAt = (dock: number): number => Math.max(0, dock - BORDERS - AIR - COMPOSER_LEAST);

/** How many rows the dock takes, given what the user dragged it to and how tall the work area is. Collapsed it
 *  is its own floor whatever the number says; zoomed it is the work area itself. The panes keep `PANE_KEEP`
 *  rows of whatever is left, because a dock dragged to the ceiling that hides every worker is a dock nobody
 *  meant to drag that far.
 *
 *  **The panes give way before the composer does.** With `PANE_KEEP` as the high bound, and `clamp` letting the high
 *  one win where they cross, a short terminal would squeeze the dock under its own collapsed floor: at six rows it
 *  would come out at three, `composerRect` would have nothing left once the two borders had theirs, and the client
 *  would draw **no composer and no status line at all**. So it never falls under what a collapsed dock needs, which is
 *  what `docked()` promises in words: a composer you cannot see is a client you cannot type into. */
export const dockRows = (o: { readonly want: number; readonly work: number; readonly collapsed?: boolean; readonly zoomed?: boolean; readonly held?: boolean }): number => {
  if (o.work <= 0) return 0;
  if (o.zoomed === true) return o.work;
  const floor = Math.min(o.work, o.held === true ? DOCK_HELD : DOCK_COLLAPSED);
  if (o.collapsed === true) return floor;
  return Math.max(floor, clamp(Math.round(o.want), Math.min(o.work, DOCK_MIN), Math.max(0, o.work - PANE_KEEP)));
};

/** The rows the panes keep above the dock however far it is dragged: a bordered pane with one row inside it. */
const PANE_KEEP = 3;

/** The dock's field: its rectangle less its box and the column of air inside it — what the composer, its bar,
 *  the `/` menu and the toasts are laid out to. The conversation is laid one column short of it (`talkCols`). */
export const dockField = (rect: Rect): number => Math.max(1, rect.w - BORDERS - INSET * SIDES);

/** A folded composer has no box, only its rule, a column of air in from each side: a card in its place keeps to it. */
const flatIn = (d: Pick<Dock, 'collapsed' | 'held'>): number => (d.collapsed === true && d.held !== true ? INSET : 0);
/** The columns a card's own rows are laid out to in a dock of this field, inside its rim. */
export const cardField = (d: Pick<Dock, 'collapsed' | 'held'>, field: number): number => Math.max(1, field - flatIn(d) * SIDES);
/** Where a card's foot stands: the composer's own columns, on the row its foot was on. */
export const cardFoot = (d: Dock, rect: Rect): Rect => {
  const at = composerRect(d, rect);
  return { x: at.x + flatIn(d), y: at.y + composerBox(d, rect) - 1, w: Math.max(0, at.w - flatIn(d) * SIDES), h: 1 };
};
/** The rows a dock under other panes grows by to hold its card whole inside its box, so no border runs through one. */
export const cardRise = (d: Dock, rect: Rect): number => (d.tray === undefined || d.held === true ? 0 : Math.max(0, d.tray + BORDERS + COMPOSER_HELD - rect.h));

/** The column the scrollbar takes at the right of a pane's rows (`cockpit-panes.ts lines`). */
const BAR = 1;

/** The columns the dock's **conversation** is wrapped and laid out to: its field less the column the scrollbar
 *  takes, which the bar shows in whenever the conversation outgrows the dock — every pane's own rows leave it so
 *  (`paneField`). Laid to the whole field, the dock drew `reading the dif▐`, its last cell under the bar (task
 *  row 62, 2026-10-04). One owner, because the client wraps the rows, the frame draws them, and the eval that
 *  compares the two wraps them a third time — three readings of one number is three pictures (R7, E52). */
export const talkCols = (field: number): number => Math.max(1, field - BAR);

/** Where the composer sits inside the dock: its own rows, at the foot, inside the box. How many rows the draft
 *  takes depends on how wide it is wrapped (1.37), so the width is solved first and handed to the count —
 *  `composerInner` of the same `w` the rectangle carries, which is the number `drawComposer` will draw into. */
export const composerRect = (d: Dock, rect: Rect): Rect => {
  const w = Math.max(0, rect.w - BORDERS);
  // Held: no box — the bar is the dock's whole height, at the column the box's inside would start.
  if (d.held === true) return { x: rect.x + BORDER, y: rect.y, w, h: Math.min(rect.h, composerRows(d.strip, { ...composerFit(d, rect), w: composerInner(w) })) };
  const rows = Math.min(Math.max(0, rect.h - BORDERS), composerRows(d.strip, { ...composerFit(d, rect), w: composerInner(w) }));
  return { x: rect.x + BORDER, y: rect.y + rect.h - BORDER - rows, w, h: rows };
};

/** The rows of the composer's box: all it takes but the bar. */
export const composerBox = (d: Dock, rect: Rect): number => {
  const at = composerRect(d, rect);
  return Math.max(0, composerShape(d.strip, at, composerFit(d, rect)).bar - at.y);
};

/** The dock as a pane: the box, the title, the scrollbar and the reply rows are `cockpit-panes.ts`'s — there is
 *  one pane in this codebase and the dock is not a second one (R7) — and `foot` is how many of its rows the
 *  composer has taken, **and the rows above it** (`dock-above.ts`): the `/` menu stands between
 *  the conversation and the line you type on, so the conversation gives up exactly the rows they take. */
const dockSelection = (d: Dock): Pick<Pane, 'selection'> => d.selection === undefined ? {} : { selection: d.selection };

/** What stands beside each line, padded as the lines are, so a row and what it stands for stay one index (R7). */
const besideLines = (d: Dock, room: number): Pick<Pane, 'hits' | 'pictures'> => ({
  ...(d.hits === undefined ? {} : { hits: settled(d.hits, room, null) }),
  ...(d.pictures === undefined ? {} : { pictures: settled(d.pictures, room, null) }),
});

/** The row the pointer lifts; never one of a picture, where the cells written again would erase an iTerm2 or sixel one. */
const liftOf = (d: Dock, pane: Pane, rect: Rect): number | undefined => {
  const lift = d.hover === undefined ? undefined : contentIndexAt(pane, rect, d.hover.column, d.hover.row)?.index;
  return lift === undefined || pane.hits?.[lift]?.kind === 'picture' ? undefined : lift;
};

export const dockPane = (d: Dock, rect: Rect, above: Above = NOTHING_ABOVE): Pane => {
  const foot = footOf(d, rect, aboveIn(d, rect, above));
  const room = Math.max(0, rect.h - BORDERS - AIR - foot);
  const pane: Pane = {
    id: DOCK_ID,
    title: d.title,
    ...(d.collapsed === true ? { note: 'collapsed' } : {}),
    ...(d.focused === true ? { focused: true } : {}),
    back: d.back ?? 0,
    ...(d.glow === undefined ? {} : { glow: d.glow }),
    ...dockSelection(d),
    lines: settled(d.lines, room, EMPTY_ROW),
    ...besideLines(d, room),
    foot,
  };
  const lift = liftOf(d, pane, rect);
  const told = { ...pane, ...asideOf(d, pane, rect) };
  return lift === undefined ? told : { ...told, lift };
};

/** Which of the dock's rows `at` are on screen, as field rows. */
const drawnOf = (d: Dock, at: readonly number[], o: { readonly rect: Rect; readonly above: Above }): { readonly field: Rect; readonly rows: readonly number[] } => {
  const pane = dockPane(d, o.rect, o.above);
  const { field, top } = windowInto(pane, o.rect);
  const pad = pane.lines.length - d.lines.length;
  return { field, rows: at.map((i) => i + pad - top).filter((r) => r >= 0 && r < field.h) };
};
/** Whether every option of an open offer is on screen: a key takes only an option the reader can see (`keymap-cockpit.ts`). */
export const keysDrawn = (d: Dock, rect: Rect, above: Above = NOTHING_ABOVE): boolean => drawnOf(d, d.keys ?? [], { rect, above }).rows.length === (d.keys ?? []).length;

/** Where an open offer's rows are on screen, the dock's width across, or null where none is in view: a toast in the
 *  corner stands above them (the third walk: `3. Not now` under `● task #20 is between legs…`). */
export const choiceRect = (d: Dock, rect: Rect, above: Above = NOTHING_ABOVE): Rect | null => {
  const { field, rows } = drawnOf(d, d.choices ?? [], { rect, above });
  if (rows.length === 0) return null;
  const y = field.y + Math.min(...rows);
  return { x: rect.x, y, w: rect.w, h: field.y + Math.max(...rows) + 1 - y };
};

/** The rows under the conversation: the composer's, the rows above it (`dock-above.ts`) where they stand inside — and the
 *  card tray's as it grows: the conversation gives them up, its last words on the row over them. Notices float. */
const footOf = (d: Dock, rect: Rect, risen: ReturnType<typeof aboveIn>): number => {
  const line = composerRect(d, rect).h;
  const tray = trayLift(d, rect);
  const taken = risen.inside ? risen.at.h : 0;
  return line + (tray === 0 ? taken : Math.min(Math.max(0, rect.h - BORDERS - AIR - line), tray + taken));
};

/** `▼ 3 new · ctrl+end` — what arrived under a conversation you are reading back through (T62 row 2): a
 *  developer who has paged up has no other sign that Briefy answered at all, and the drive of 2026-09-21 had
 *  `/status`'s answer arrive under a view still on `/models`. Null at the live end and while nothing has
 *  arrived — there is nothing to say then.
 *
 *  **On the composer's own rule**, not on a row of the conversation: a mark that took a row would shrink the
 *  window the reader is anchored in, and every row they were reading would move by one the moment Briefy
 *  answered — which is the drift E77 exists to catch, arriving by the door meant to warn about it. */
const newMark = (d: Dock): readonly Cell[] | null => newBelow(d);

/** Where the rows above the composer stand, and whether they fit **inside** the dock: the dock's inner columns,
 *  ending on the row over the composer's, taken off the conversation. A block the conversation has no room for
 *  — the dock folded to its line and the bar — stands on the rows directly above the dock instead, the dock's
 *  full width, over the pane: never cut, because a menu with its rows missing is a menu whose ⏎ runs something
 *  you cannot see. One owner, because the pointer reads the same rectangle (`cockpit-dialog.ts`). */
const aboveIn = (d: Dock, rect: Rect, given: Above): { readonly at: Rect; readonly inside: boolean; readonly above: Above } => {
  const w = dockField(rect);
  const above = given;
  const h = aboveHeight(above);
  // Over a card's tray, never under it: a failure said while a card is up is a failure you still see (2026-10-14).
  const lift = trayLift(d, rect);
  if (h + lift <= talkRoom(d, rect)) return { at: { x: rect.x + BORDER + INSET, y: composerRect(d, rect).y - lift - h, w, h }, inside: true, above };
  return { at: { x: rect.x, y: (lift === 0 ? rect.y : Math.min(rect.y, composerRect(d, rect).y - lift)) - h, w: rect.w, h }, inside: false, above };
};

/** The rows a card stands over above the composer's own (`glass-box.ts`). */
export const trayLift = (d: Dock, rect: Rect): number => (d.tray === undefined ? 0 : Math.max(0, d.tray - composerBox(d, rect)));

export const aboveRect = (d: Dock, rect: Rect, above: Above): Rect => aboveIn(d, rect, above).at;

/** The rows the conversation has between the dock's air and its composer: what the menu is windowed to
 *  (`cockpit-modals.ts`) and what the rows above the composer are held inside. One count (R7). */
export const talkRoom = (d: Dock, rect: Rect): number => Math.max(0, rect.h - BORDERS - AIR - composerRect(d, rect).h);

/** The rows above the composer, drawn. Inside the dock they sit on its own ground like the conversation; a
 *  block that has risen above the dock wears the dialog's ground, so it reads as the panel it is over the pane
 *  it covers, its rows at the same columns the dock's own would be. */
const drawAbove = (canvas: Canvas, d: Dock, rect: Rect, given: Above): void => {
  const { at, inside, above } = aboveIn(d, rect, given);
  if (at.h <= 0) return;
  if (!inside) wipe(canvas, at, DIALOG_GROUND);
  const x = inside ? at.x : at.x + BORDER + INSET;
  for (const [i, row] of aboveRows(above).entries()) canvas.put(x, at.y + i, row, dockField(rect));
};

/** The conversation **sitting on the line you type on** (P6): a reply shorter than the box is padded above, not
 *  below, so Briefy's last words are always the row directly over the composer rather than floating at the top
 *  of an empty box. A conversation longer than the box needs none of this — it is already at its live end. */
const settled = <T>(items: readonly T[], room: number, blank: T): readonly T[] =>
  items.length >= room ? items : [...Array.from({ length: room - items.length }, () => blank), ...items];

const EMPTY_ROW: readonly Cell[] = [];

/** The id the dock answers to when it has the keys. Not a leaf of the tab's tree — the tree is the work area's,
 *  and the dock is under it — so it is named, the way `DIFF_PANE` is. */
export const DOCK_ID = 'dock';

/** The dock, drawn: the pane, the rows above the composer, then the composer over the rows the pane left it. */
export const drawDock = (canvas: Canvas, d: Dock, rect: Rect, above: Above = NOTHING_ABOVE): { readonly caret: ReturnType<typeof drawComposer>['caret']; readonly row: number | null } => {
  if (rect.w <= 0 || rect.h <= 0) return { caret: null, row: null };
  // The box is cleared to the ground under it first: a folded dock risen over the panes (`layout.ts rise`) is
  // drawn on rows a pane already drew, and the pane's last row and its bottom border showed through its air.
  // Under a card the program's last rows stay until the card is over them.
  wipe(canvas, d.line === true ? { ...rect, y: rect.y + composerBox(d, rect), h: Math.max(0, rect.h - composerBox(d, rect)) } : rect, groundOf('sidebarBg'));
  if (d.held !== true) {
    drawPane(canvas, dockPane(d, rect, above), rect);
    drawAbove(canvas, d, rect, above);
  }
  const at = composerRect(d, rect);
  if (at.h <= 0) return { caret: null, row: null };
  const fit = composerFit(d, rect);
  const drawn = drawComposer(canvas, d.strip, at, fit);
  // The mark lies on the composer's **top rule**, so a folded dock — whose top row is air, not a rule — gets
  // none: it has no conversation on screen to be behind in either.
  const mark = fit.collapsed === true ? null : newMark(d);
  if (mark !== null) canvas.put(at.x + INSET, at.y, mark, dockField(rect));
  return drawn;
};

/** How long the dock stays open after your turn's answer lands, so the answer is read before it goes back. */
const TALK_LINGER_MS = 20_000;

/** The share of the work area the dock opens to while you are talking to Briefy (`talking`). */
const TALK_SHARE = 0.5;

/** The rows the dock asks for while you talk: half the work area, never less than the size you gave it. */
export const talkingRows = (given: number, work: number): number => Math.max(given, Math.round(work * TALK_SHARE));

/** **The conversation is what you are doing** (the terminals of the panes are told the resting size,
 *  `resize-effect.ts`, so a turn never resizes a vendor CLI in a pane): while a turn of yours runs, or a draft is in
 *  the composer, the dock opens to half the work area — in the reference CLIs the conversation is the screen — and stays
 *  so while its answer is read (`TALK_LINGER_MS`), then goes back to the size you gave it. The daemon's own news turns
 *  never move it: their opening line is the news, not yours. A dock you collapsed stays collapsed. */
const yourText = (f: FrameInput): string => (f.draft ?? f.editor).text.trim();
export const talking = (f: FrameInput): boolean => {
  if (yourText(f) !== '') return true;
  const s = f.conversation.screen;
  const opened = s.lines.findLastIndex((l) => l.kind === 'you' || (l.kind === 'note' && l.news !== undefined));
  if (s.lines[opened]?.kind !== 'you') return false;
  return s.busy ? s.quiet === null : answerRead(s.lines.slice(opened), f.conversation.now);
};

/** Whether your turn's answer landed under `TALK_LINGER_MS` ago: the frame is drawn again when it has not any more. */
const answerRead = (lines: FrameInput['conversation']['screen']['lines'], now: number): boolean => {
  const left = lingerLeft(lines, now);
  return left !== null && left > 0;
};

/** How long the dock stays open after your answer, or null with no answer to read. */
const lingerLeft = (lines: FrameInput['conversation']['screen']['lines'], now: number): number | null => {
  const end = lines.findLast((l) => l.kind === 'ended');
  if (end?.kind !== 'ended') return null;
  const left = end.at + TALK_LINGER_MS - now;
  // Asked only while it is ahead: a linger long over is no change to draw, and a past due masks the ones still to come.
  if (left > 0) ageDue(end.at + TALK_LINGER_MS);
  return left;
};

/** **Why the dock is taller now, on its own edge** (the design, 2026-10-22): `open to half the screen while you talk`, and
 *  once Briefy has answered, `answered · shrinks back to the size you set in 12s`, counting down a second at a time — only
 *  while the dock stands taller than the size you gave it, never on a dock that fills the work area anyway
 *  (`cockpit-talk.ts`). "back to your size" said nothing to a new user of what would go back (the first-time walk,
 *  2026-11-28). The countdown moves on an idle client too (`engine/clock-pace.ts`). The longest words that fit are drawn
 *  (`cockpit-panes.ts asideOf`). */
export const talkAside = (f: FrameInput, h: number): readonly string[] => {
  if (!talking(f) || h <= f.ui.cockpitAt.dock) return [];
  const s = f.conversation.screen;
  const left = s.busy || yourText(f) !== '' ? null : lingerLeft(s.lines, f.conversation.now);
  if (left === null || left <= 0) return ['· open to half the screen while you talk', '· half the screen while you talk'];
  // Never more than the linger itself: a still frame reads the clock to its wall second, a moment before the answer.
  const secs = Math.min(TALK_LINGER_MS / SECOND_MS, Math.ceil(left / SECOND_MS));
  ageDue(f.conversation.now + left - (secs - 1) * SECOND_MS);
  return [`· answered · shrinks back to the size you set in ${String(secs)}s`, `· shrinks back in ${String(secs)}s`];
};
const SECOND_MS = 1000;
