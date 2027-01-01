// The dock's own view model (P6, T19): the conversation as the dock draws it — the wrapped rows and the tail
// that moves — the one composer with the popup that may stand in its place, and the bar under it. Split from `cockpit-live.ts` at the 300-line cap (R6): that
// file maps the client's state onto the cockpit's regions, and this one maps it onto the dock alone.
import { UI } from '../../core/budgets.js';
import { blankDraft, typingShell } from '../card-model.js';
import { inviting } from '../derive.js';
import { rangeOf, type Editor } from '../editor.js';
import { c, partOf, row, type Row, type RowHit } from '../paint/model.js';
import { inkOf } from '../theme.js';
import type { FrameInput } from './frame.js';
import { composerBox, dockField, DOCK_ID, talkAside, talkCols, type Dock } from './cockpit-dock.js';
import { INLINE_ITEMS, trayUp } from '../modal-stack.js';
import { barAlone, holdingKeys, keysAt, lineRises } from '../breakpoint.js';
import { actionBar, type ActionBar } from './cockpit-bar.js';
import { workersOf } from './live-sidebar.js';
import { countsOf } from './sidebar-crew.js';
import { dockFills, type CockpitTab } from '../cockpit-tree.js';
import { composerRise, lineRise, type Composer, type Strip } from './cockpit-strip.js';
import { GLYPHS } from './parts.js';
import { selectionIn } from './cockpit-own.js';
import { tailRows } from '../conversation.js';
import type { Rect } from './layout.js';

/** The line you type into, or the picker that has taken its place. A popup of at most `INLINE_ITEMS` replaces
 *  the composer's rows where they are: the question about what you typed belongs where you typed it, not over
 *  the worker's output. Anything larger is the dialog (`cockpit-modals.ts`).  */
const labelsOf = (popup: NonNullable<FrameInput['popup']>): readonly string[] =>
  popup.items.map((item) => (typeof item === 'string' ? item : item.label));

/** Whether a card has the keys (`engine/card-line.ts`): your own line is put aside until it goes. */
const inCard = (f: FrameInput): boolean => f.draft !== undefined;

/** Your own line, whoever has the keys. */
const yours = (f: FrameInput): Editor => f.draft ?? f.editor;

/** The dock is its bar alone (`breakpoint.ts barAlone`): no line drawn, and so no caret — it would sit on the bar. One
 *  reading for the dock's rows, its drawing and the pointer (R7). */
export const alone = (f: FrameInput): boolean => barAlone(f.ui, { quiet: yours(f).text === '' && inviting(f.placeholder), tasks: f.live.tree.tasks }) || risen(f);

/** The dock is its bar alone (`held`), and its line risen over the pane for a card (`line`). */
const heldOf = (f: FrameInput): Pick<Dock, 'held' | 'line'> => (alone(f) ? { held: true, ...(risen(f) ? { line: true } : {}) } : {});

/** The dock's line risen over the pane for a card in the tray (`breakpoint.ts lineRises`): the dock keeps the bar's rows,
 *  and its line is drawn over the pane's last rows, with its caret. */
const risen = (f: FrameInput): boolean => lineRises(f.ui, f.live.tree.tasks) && trayUp(f);

/** The line the composer draws, what it says while empty, and its caret — the caret the composer's whenever it has the
 *  keys, and the worker's while you are attached. Put aside for a card it has none. The editor's
 *  own **index**, not a count of cells: the composer resolves a press to an index and draws the caret from one, and a
 *  draft holding a wide glyph makes those two different numbers (1.37). */
const lineOf = (f: FrameInput): { readonly text: string; readonly placeholder: string; readonly cursor?: number } =>
  ({ text: yours(f).text, placeholder: f.placeholder, ...(inCard(f) || alone(f) ? {} : { cursor: f.editor.cursor }) });

/** The guess at your next line, where the frame has one (task row 96): the composer draws it in the placeholder's place. */
const guessPart = (f: FrameInput): { readonly guess?: string } => (typeof f.guess === 'string' ? { guess: f.guess } : {});

/** The hint at the line's right end (the design, 2026-10-22): `^C` stops Briefy's turn whatever is typed (`keymap-cockpit.ts
 *  ctrlC`), and an empty line that only invites says the two ways in. Nowhere else: a line addressed to a worker or a card
 *  has its own words. */
const STOP_HINT = 'ctrl+c to stop';
const WAYS_IN = '@ files · / commands';
const hintPart = (f: FrameInput): { readonly hint?: string } => {
  if (f.conversation.screen.busy) return { hint: STOP_HINT };
  if (inCard(f)) return {};
  return yours(f).text === '' && inviting(f.placeholder) ? { hint: WAYS_IN } : {};
};

const pickedIn = (f: FrameInput): Pick<Composer, 'selection'> => {
  const range = holdingKeys(f.ui) ? null : rangeOf(f.editor);
  return range === null ? {} : { selection: range };
};

/** The line, or the place a card has taken. */
const composerOf = (f: FrameInput): Composer => (trayUp(f) ? { text: '', gone: true } : ownLine(f));

const ownLine = (f: FrameInput): Composer => {
  // The `/` menu is a dialog whatever its size (§4.10), so the composer keeps the line you are typing on and
  // the list opens above it — you can still see what you typed while you choose.
  const own = !inCard(f);
  const popup = f.popup?.kind === 'menu' || !own ? null : f.popup;
  // The range the pointer made, derived from the editor's two ends rather than stored beside them, and only
  // while the composer has the keys: a highlight in a box whose caret belongs to a worker says nothing (1.38).
  const picked = own ? pickedIn(f) : {};
  const line = lineOf(f);
  // Shell mode holds through a picker: `!c` lists your past `!` lines on these rows, and the rules stay its colour.
  const shell = typingShell(yours(f).text, f.ui, null) ? { shell: true } : {};
  const guess = guessPart(f);
  if (popup === null) return { ...line, ...guess, ...picked, ...shell, ...hintPart(f) };
  const labels = labelsOf(popup);
  if (labels.length > INLINE_ITEMS) return { ...line, ...picked, ...shell };
  // One or two items, on the composer's own rows, named by what kind of list they are: a picker that does not
  // say what it is is a word appearing where you were typing.
  const mark = inkOf(shell.shell === true ? 'shell' : 'accent');
  return {
    text: '',
    rows: labels.map((label, i) => [c(mark, i === popup.index ? `${GLYPHS.prompt} ` : '  '), c(inkOf('text'), label), c(inkOf('overlay0'), `  ${popup.kind}`)]),
    ...shell,
  };
};

/** Folded on a worker tab only: on the Briefy tab the conversation is the tab, and is never folded away. */
export const folded = (f: FrameInput): boolean => f.ui.cockpit.dockCollapsed && !f.ui.cockpit.front;

/** The rows a folded dock rises over the panes to show its whole draft, up to the composer's six
 *  (`layout.ts Cockpit.rise`) — or, for a card in the tray over a terminal, the line's glass whole (`risen`). `width` is
 *  `dockField`'s, the columns the draft wraps to. */
export const riseOf = (f: FrameInput, width: number): number => {
  if (risen(f)) return lineRise(composerOf(f), width);
  return folded(f) && !holdingKeys(f.ui) ? composerRise(composerOf(f), width) : 0;
};

/** The rows your line's box takes with no card up, which the card in its place rises from: none where the dock is its bar
 *  alone, the whole draft where a fold rises to show it. */
const boxOf = (f: FrameInput, rect: Rect): number => {
  if (barAlone(f.ui, { quiet: yours(f).text === '', tasks: f.live.tree.tasks })) return 0;
  const composer = ownLine(f);
  const rise = folded(f) ? composerRise(composer, dockField(rect)) : 0;
  return composerBox({ title: '', lines: [], strip: stripWith(f, dockField(rect), composer), ...(folded(f) ? { collapsed: true } : {}) }, { ...rect, h: rect.h + rise });
};

/** What the dock knows of the line a card has taken the place of. */
const underCard = (f: FrameInput, rect: Rect): Pick<Dock, 'box' | 'kept'> =>
  (trayUp(f) ? { box: boxOf(f, rect), ...(!blankDraft(yours(f).text) ? { kept: true } : {}) } : {});

/** The one composer and the status line, inside the dock (P6). The line the bar says is derived once, off the
 *  same focused pane the composer's placeholder reads (`engine/session.ts`), so what the row says and what
 *  `ctrl+a a` would attach to are one fact — and the diff pane, which is not a leaf of the tab's tree, leaves
 *  it naming nothing rather than naming a worker it is not showing. */
const stripWith = (f: FrameInput, width: number, composer: Composer): Strip => ({ composer, bar: barOf(f, width) });
export const barOf = (f: FrameInput, width: number): ActionBar => actionBar({ ...f.status, crew: crewOf(f) }, width);

/** The crew's counts the bar says (the design, 2026-10-22): the sidebar header's own, off the same rows (R7). */
const crewOf = (f: FrameInput): NonNullable<FrameInput['status']['crew']> => {
  const counts = countsOf(workersOf(f));
  return { working: counts.working, asking: counts.asking };
};

/** The rows from `top` on, a picture that starts above it placed by the rows of it left. */
export const cutTop = (rows: readonly Row[], top: number): readonly Row[] => {
  const kept = rows.slice(top);
  const at = rows.slice(0, top).findLastIndex((r) => r.picture !== undefined);
  const picture = rows[at]?.picture;
  const [first, ...rest] = kept;
  const part = picture === undefined ? null : partOf(picture, top - at, picture.rows - (top - at));
  return first === undefined || part === null ? kept : [{ ...first, picture: part }, ...rest];
};

/** The conversation as the dock draws it: the wrapped rows and, under them, **the tail that moves** — every
 *  running task's last calls and living row, the turn's own working row, the queue (`conversation.ts`) — ending
 *  on the last row that says something. A transcript keeps a blank row after a turn, and the dock sits its last
 *  words on the line you type on — so a trailing blank is a row of the conversation you cannot see spent saying
 *  nothing at all. The tail is not memoised with the transcript: it is the part that changes every frame.
 *  `width`: the dock's own, which the transcript is wrapped to — the tail was laid out to the whole screen's and
 *  cut by the dock, so a row that sets its end against the width lost it (the retry line's count, 2026-09-25). */
const wholeTalk = (f: FrameInput, width: number): readonly Row[] => {
  // A picture's rows are blank cells under it, and say something.
  const end = f.talk.findLastIndex((r) => r.hit?.kind === 'picture' || r.cells.some((cell) => cell.text.trim() !== '')) + 1;
  // The live edge keeps its rows whether or not anything is on them (A5): they are the dock's, not the transcript's —
  // save under a statement at the end that needs them, whose own rows give way only after that air (`statement-fit.ts`).
  const tail = tailRows({ ...f.conversation, width });
  const stated = end - (f.talk.slice(0, end).findLastIndex((r) => r.role === undefined) + 1);
  const room = f.conversation.room;
  const spent = room !== undefined && stated > 0 && stated + tail.length > room && tail.every((r) => r.cells.length === 0);
  return [...(end > 0 ? f.talk.slice(0, end) : [row('base', [c('t4', 'nothing yet')])]), ...(spent ? [] : tail)];
};

const talkRowsOf = (f: FrameInput, width = f.conversation.width): readonly Row[] => {
  const rows = wholeTalk(f, width);
  return cutTop(rows, Math.max(0, rows.length - UI.streamLines));
};

/** The rows the conversation has **ever** had: those it holds, the ones the dock cuts off its top among them, and those
 *  that left with lines the room no longer keeps. At either cap the rows held stop counting what arrives. */
export const talkEver = (f: FrameInput): number => wholeTalk(f, f.conversation.width).length + f.talkRetired;

/** How many rows left the top of the conversation between two wraps of it: how far up its first line that both hold has
 *  moved. Rows put in above that line count against it; a conversation that shares none was replaced, and lost none. */
const rowsRetired = (was: readonly Row[], now: readonly Row[]): number => {
  const stood = new Map(was.flatMap((r, i) => (r.line === undefined ? [] : [[r.line, i] as const])));
  for (const [i, r] of now.entries()) {
    const at = r.line === undefined ? undefined : stood.get(r.line);
    if (at !== undefined) return at - i;
  }
  return 0;
};

/** The conversation as last wrapped, and how many rows had left its top by then. */
export type Talk = { readonly value: readonly Row[]; readonly retired: number };
/** A new wrap of it in place of `was`, the rows that left with the change counted. */
export const rewrapped = <T extends Pick<Talk, 'value'>>(was: Talk, now: T): T & Talk => ({ ...now, retired: was.retired + rowsRetired(was.value, now.value) });

/** What each row of the conversation stands for, where it stands for something (T19 rows 6–7): the `why` fold,
 *  a code block's caption, a task id — read by the pointer where the dock drew them, as a pane's rows are. */
const hitsOf = (rows: readonly Row[]): readonly (RowHit | null)[] => rows.map((r) => r.hit ?? null);

/** The dock: this repo's supervisor conversation, the composer, and the status line under it. Its rows are
 *  `f.talk` — the same wrapped conversation the transcript pane used to draw — and its width is the dock's own,
 *  which `engine/session.ts` wraps them to. */
export const dockOf = (f: FrameInput, tab: CockpitTab, rect: Rect): Dock => {
  const rows = talkRowsOf(f, talkCols(dockField(rect)));
  const h = f.ui.hover;
  return {
    title: f.live.repo,
    ...selectionIn(f, DOCK_ID),
    lines: rows.map((r) => r.cells),
    hits: hitsOf(rows),
    pictures: rows.map((r) => r.picture ?? null),
    choices: rows.flatMap((r, i) => (r.choice === true ? [i] : [])),
    keys: rows.flatMap((r, i) => (r.choice === true && r.role === 'keys' ? [i] : [])),
    strip: stripWith(f, dockField(rect), composerOf(f)),
    back: tab.panes[DOCK_ID]?.back ?? 0,
    ...(tab.panes[DOCK_ID]?.unseen === undefined ? {} : { unseen: tab.panes[DOCK_ID].unseen }),
    ...(keysAt(f.ui) === DOCK_ID ? { focused: true } : {}),
    ...(folded(f) ? { collapsed: true } : {}),
    // A dock that fills the work area anyway (the Briefy tab, a zoomed dock) is not taller for your turn and goes back to
    // nothing: its edge promised "back to your size in 20s" for a change that never came (the first-time walk, 2026-11-28).
    aside: dockFills(f.ui.cockpit, f.ui.cockpitAt.dock) ? [] : talkAside(f, rect.h),
    ...heldOf(f),
    ...underCard(f, rect),
    // The row under the pointer lifts here as in a pane (T18 row 4): the hover names the dock, and the pane
    // shape the dock draws through reads the row off its own window.
    ...(h?.pane === DOCK_ID ? { hover: { row: h.row, column: h.column } } : {}),
  };
};
