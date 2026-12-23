// The cockpit, built from what the client actually holds (R27): the same `FrameInput` every other screen is
// drawn from, mapped into the cockpit's own view model. `live-floor.ts` does this for the floor and is left
// alone — the floor is not to be touched, and the two surfaces keep their own mappings until one replaces the
// other.
//
// The vocabulary is the brief's: herdr's space is our repo, its agent our worker, its tab our task.
import { fieldCols } from './card-answers.js';
import { UI } from '../../core/budgets.js';
import { commandReadRows } from './command-read.js';
import { clockDue } from '../paint/living.js';
import type { Caret } from '../paint/model.js';
import type { FrameInput } from './frame.js';
import { BOARD_PANE, DIFF_PANE, boardTabOf, dockFills, drawnTree, panesIn, sizedOf, tabOf, type CockpitTab, type PaneRoom, type PaneRows } from '../cockpit-tree.js';
import { boardOf, boardSubject, needsYou, type Board } from './board-model.js';
import { boardRoom } from './cockpit-board.js';
import { dockField, DOCK_ID, dockPane, dockRows, talking, talkingRows } from './cockpit-dock.js';
import { alone, riseOf, talkOf } from './cockpit-talk.js';
import { countsOf, FILTER_OPTIONS } from './sidebar-crew.js';
import { rowMenuFits, rowMenuLabels } from './row-menu.js';
import { aboveOf, counted } from './dock-above.js';
import { paneField, paneInner, paneRects, paneRoom, pictureFit, type Pane } from './cockpit-panes.js';
import { splitOf, type Edge } from '../edges.js';

import { glowsIn, type Room } from './scroll.js';
import { composerCols } from './cockpit-strip.js';
import { hereOf, lifted, placeOf, pulseOf, selectionIn, sourceFields, waitingNote } from './cockpit-own.js';
import { linesOf, screenOf, sourceOf } from './pane-source.js';
import { sidebarOf, workersOf } from './live-sidebar.js';
import { landingAside, paneTitle } from './worker-name.js';
import { gearOf, tabsOf } from './live-tabs.js';
import { footFits } from './sidebar-foot.js';
import { lastWorkerOf, type TaskNode } from '../tree.js';
import { liveWorkers, workingWorkers } from './crew.js';
import { huesOf } from '../hue.js';
import { layout, type Rect } from './layout.js';
import { type Header, type Menu, type View } from './cockpit.js';
import { dockAndModals } from './dock-modals.js';
import { dialogColsOf } from './cockpit-dialog.js';
import type { Toast } from './dialog.js';
import { barRows, keysAt } from '../breakpoint.js';
import { endedOf, plannedOf } from './diff-held.js';
import type { Start } from './start-watch.js';
import { diffReadDue, goalRead } from '../../engine/diff-fetch.js';
import { checksReadDue } from '../../engine/checks-fetch.js';

/** How many rows each pane of the current tab has **ever** retired off its top. What a scrolled-back pane is
 *  anchored against between one frame and the next (§2, §8): the transcript has had that rule since the floor
 *  and the panes had none, so a running worker's pane moved under the pointer on every event — and the row
 *  *count* stops moving at the scrollback cap while the worker keeps printing, so it was never the number to
 *  anchor against. A pane drawing Briefy's own rows counts the same way: the rows its timeline holds plus the
 *  rows `kept()` has dropped off its top (`watched.retired`), so the number keeps moving at its cap too — it
 *  was the bare count, and a headless pane at four hundred rows drifted two rows a call (2026-09-16). */
export const paneRowsOf = (f: FrameInput): PaneRows => {
  const tab = tabOf(f.ui.cockpit);
  const rects = paneRects(drawnTree(tab), rectsOf(f).work);
  const grown = (id: string): number => {
    const reading = f.ui.commandReads?.[id];
    if (reading !== undefined) return commandReadRows(reading.text, paneField(rects.find((r) => r.id === id)?.rect ?? { x: 0, y: 0, w: 0, h: 0 })).length;
    const subject = tab.panes[id]?.subject ?? null;
    const screen = screenOf(f, subject);
    return screen === null ? sourceRows(f, subject, rects.find((r) => r.id === id)?.rect) + retiredOf(f, subject) : screen.retired;
  };
  // The dock grows the same way and needs the same anchor (P6): a conversation you have scrolled back through
  // must stay where it is while Briefy answers below it, which is the rule the transcript has had since the
  // floor and the panes had to be given.
  return Object.fromEntries([...panesIn(drawnTree(tab)).map((id) => [id, grown(id)] as const), [DOCK_ID, talkOf(f).length] as const]);
};

const sourceRows = (f: FrameInput, subject: string | null, rect: Rect | undefined): number => {
  const source = rect === undefined ? sourceOf(f, subject, 0) : sourceIn(f, subject, rect);
  return 'vendor' in source ? Math.min(source.vendor.rows.length, UI.streamLines) : source.own.length;
};

/** A pane's source laid out to the rectangle the frame gives it: its columns, and the rows a grown picture may fill. */
const sourceIn = (f: FrameInput, subject: string | null, rect: Rect, o: Omit<NonNullable<Parameters<typeof sourceOf>[3]>, 'room'> = { focused: false }): ReturnType<typeof sourceOf> =>
  sourceOf(f, subject, paneField(rect), { ...o, room: paneRoom({ id: '', lines: [], living: [], next: [] }, rect) });

/** Where the worker has left its cursor, in the pane's own rows: the wire sends the position in the *screen*,
 *  and the pane shows the scrollback above it, so the row is counted from the end rather than from the top.
 *
 *  Only while you are attached. A terminal's cursor says *where the next key goes*, and with the keys still on
 *  the composer a cursor blinking inside the worker's screen would be saying something untrue. */
const caretOf = (f: FrameInput, subject: string | null): Caret | null => {
  const screen = screenOf(f, subject);
  if (f.ui.focus !== 'pty' || f.ui.attached !== subject || screen?.cursor.visible !== true) return null;
  const shown = Math.min(screen.rows.length, UI.streamLines);
  const row = shown - screen.size.rows + screen.cursor.row;
  return row < 0 ? null : { row, col: screen.cursor.col };
};

/** What just happened, over content in its corner (§0's toast, `dock-above.ts`).
 *  `extra.outcomes` has carried this since the floor — it was the dock's chip — and the cockpit drew nothing at
 *  all for it: every `say` went into the transcript and scrolled away, so an action taken from a dialog or the
 *  pointer had no acknowledgement. It was herdr's card in the corner until row 10 (the owner, 2026-09-16).
 *
 *  The dot's colour is the news, and so is the word in the message: a refusal wears `✕` whatever your
 *  terminal can show (`dialog.ts toastRows`). **Each toast keeps its own clock** (§B7): two things a second apart are two rows, the
 *  first goes when its own `UI.toastMs` is up and the second stays, and the stack never grows past three —
 *  a wall of them is a log, not feedback. */
const TOAST_MAX = 3;

const toastOf = (out: { readonly text: string; readonly undo: string; readonly note?: Toast['note']; readonly fault?: Toast['fault'] }): Toast => {
  const note: Toast['note'] = out.note ?? (out.text.startsWith('rejected:') ? 'fail' : out.undo === '' ? 'info' : 'ok');
  // A failure keeps every line: its card reads why out of all of them (a vendor's reason is on its last, row 117).
  if (note === 'fail') return { text: out.text, note, ...(out.fault === undefined ? {} : { fault: out.fault }) };
  const [head = '', ...rest] = out.text.split('\n');
  const body = out.undo === '' ? rest.join(' ') : `${rest.join(' ')}${rest.length === 0 ? '' : ' · '}^Z undoes ${out.undo}`;
  return { text: head, note, ...(body === '' ? {} : { body }) };
};

// The same words said again while they stand are one toast, counted (`dock-above.ts counted`).
const toastsOf = (f: FrameInput): readonly Toast[] => {
  const standing = f.extra.outcomes.filter((out) => f.live.now - out.at < UI.toastMs);
  // Each one standing says when it goes (`living.ts clockDue`): an idle frame is kept only until then (S167).
  for (const out of standing) clockDue(out.at + UI.toastMs);
  return [...awayOf(f), ...counted(standing).slice(-TOAST_MAX).map((out) => ({ ...toastOf(out), ...(out.times === undefined ? {} : { times: out.times }) }))];
};

/** What the room whose keys you hold did while you were away (rooms task row 6): its three lines, above the composer
 *  and never over its screen, until your first key there. */
const awayOf = (f: FrameInput): readonly Toast[] => {
  const away = f.ui.away ?? null;
  return away === null || f.ui.focus !== 'pty' || away.taskId !== f.ui.attached ? [] : away.lines.map((text) => ({ text, note: 'info' }));
};

/** The two rows the narrow shape shows instead of a sidebar: where you are and its tab, then what the crew is
 *  doing and the one hint that fits beside it. */
const headerOf = (f: FrameInput): readonly Header[] => {
  const working = workingWorkers(f.live.tree).length;
  return [
    { left: f.live.repo, mid: f.ui.selected === null ? 'front' : paneTitle(f.live.tree, f.ui.selected) },
    { left: working === 0 ? 'all idle' : `${String(working)} working`, right: 'switch' },
  ];
};

/** One pane of the current tab. The composer is the **focused** pane's: what you type belongs in the thing you
 *  are typing into, and there is exactly one of it on screen however many panes there are. */
/** One pane of the current tab. **Nothing of Briefy's is drawn inside it** (P6): a worker pane is a picture —
 *  the worker's own terminal, or Briefy's rendering of a headless one — with no input affordance at all, and
 *  the one composer is inside the dock under the whole tree. */
const paneOf = (f: FrameInput, tab: CockpitTab, id: string, o: { readonly rect: Rect; readonly readout: string | null }): Pane => {
  const at = tab.panes[id] ?? { subject: null, back: 0 };
  const reading = f.ui.commandReads?.[id];
  if (reading !== undefined) return { id, title: reading.title, lines: commandReadRows(reading.text, paneField(o.rect)), back: at.back, anchor: 'top', focused: id === keysAt(f.ui), note: 'pgup/pgdn read · esc back', ...selectionIn(f, id) };
  // The accent border is where the keys are (`breakpoint.ts keysAt`): the CLI you hold, not the dock the tab opened on.
  const focused = id === keysAt(f.ui);
  const caret = caretOf(f, at.subject);
  const hue = hueOfTask(f, at.subject);
  const source = sourceIn(f, at.subject, o.rect, { focused, pane: id, ...hue });
  const note = waitingNote(f, at.subject);
  const pane: Pane = {
    id,
    title: at.subject === null ? 'no worker' : paneTitle(f.live.tree, at.subject),
    ...(note === null ? {} : { note }),
    ...landingAside(f.live.tree, at.subject),
    ...(focused ? { focused: true } : {}),
    ...(o.readout === null ? {} : { counter: o.readout }),
    back: at.back,
    ...placeOf(f.ui.cockpit, id),
    lines: linesOf(source),
    ...sourceFields(source),
    ...(caret === null ? {} : { caret }),
    ...pulseOf(f, at.subject),
    ...hue,
    ...selectionIn(f, id),
  };
  const fit = pictureFit(pane, o.rect);
  return lifted(f, { ...fit, ...hereOf(f, fit, o.rect, at.subject) }, o.rect);
};

/** The hue of the task's worker (T18 row 8): the crew's hues in the crew's order, so no two neighbours share
 *  one, and this task's by its current worker. */
const workerHues = new WeakMap<FrameInput['live']['tree']['tasks'], { readonly workers: FrameInput['live']['tree']['workers']; readonly value: ReturnType<typeof huesOf> }>();
const hueOfTask = (f: FrameInput, subject: string | null): Pick<Pane, 'hue'> => {
  const w = subject === null ? null : lastWorkerOf(f.live.tree, subject);
  if (w === null) return {};
  const { tree } = f.live;
  let held = workerHues.get(tree.tasks);
  if (held?.workers !== tree.workers) {
    held = { workers: tree.workers, value: huesOf(liveWorkers(f).map((live) => live.workerId)) };
    workerHues.set(tree.tasks, held);
  }
  const hue = held.value[w.workerId];
  return hue === undefined ? {} : { hue };
};

/** The split the pointer is holding, if it is holding one (T20). */
const heldSplit = (f: FrameInput): Edge | null => {
  const d = f.ui.dragging;
  return d === null || typeof d === 'string' || d.edge.kind !== 'split' ? null : d.edge;
};

/** While a border is being dragged (slice #2, the critic's live readout), the panes it moves say their size in
 *  the counter slot — the diff's own `n/m` channel, no new chrome — and say nothing again once it is let go. */
const readoutOf = (f: FrameInput, rects: readonly { readonly id: string; readonly rect: Rect }[], id: string): string | null => {
  const held = heldSplit(f);
  const rect = rects.find((r) => r.id === id)?.rect;
  if (held === null || rect === undefined) return null;
  const edge = splitOf(held, f.ui.cockpit, rectsOf(f).work);
  if (edge === null) return null;
  const touches = edge.dir === 'beside' ? rect.x === edge.at || rect.x + rect.w === edge.at : rect.y === edge.at || rect.y + rect.h === edge.at;
  return touches ? `${String(rect.w)}x${String(rect.h)}` : null;
};

/** The composer's own field is `dockField`'s: the dock less its border and its column of air each side, which
 *  is what `cockpit-strip.ts` draws the bar into. Asked so what the bar drops on a narrow dock is decided
 *  against the columns it actually has (E35's rule: the hit resolves against what drew it).
 *
 *  The conversation is wrapped off the same reading, one column short of it (`cockpit-dock.ts talkCols`, the
 *  scrollbar's) — what the client wraps with and what E52 compares the client against (R7). */
export const dockFieldOf = (o: DockAsk): number => dockField(layout(o.columns, o.rows, { ...sizedOf(o.ui, o.columns), dock: dockRowsOf(o) }).dock);

/** The cells one row of the **draft** holds, off the same reading: the dock's field less the prompt every row
 *  spends. `↑` and `↓` walk the rows the draft wraps to (1.37), so the reducer has to be told the width the
 *  frame drew at — and be told it from the one place that decides it (R7), never measured a second time. */
export const composerField = (o: DockAsk): number => composerCols(dockFieldOf(o));
/** The same for the words typed in a card's own row. */
export const wordField = (o: DockAsk): number => fieldCols(dockFieldOf(o));

/** How many rows the dock takes off the work area, from the one function that decides it (R7). Asked against
 *  the work area **without** a dock, which is what `layout()` is given before it subtracts one. */
export const dockRowsOf = (o: DockAsk): number => {
  const c = o.ui.cockpit;
  const bare = layout(o.columns, o.rows, sizedOf(o.ui, o.columns));
  return dockRows({ want: o.talking === true ? talkingRows(o.ui.cockpitAt.dock, bare.work.h) : o.ui.cockpitAt.dock, work: bare.work.h, collapsed: c.dockCollapsed, zoomed: dockFills(c, o.ui.cockpitAt.dock), held: o.alone ?? barRows(o.ui) });
};


/** The little of the client's state the dock's height is solved from: the terminal, and the four fields of `ui`
 *  that move a rectangle. Asked as its own shape so the engine can read it without building a frame — the
 *  conversation is wrapped to the dock's width, and a frame that had to exist first would build itself. `alone`: the
 *  frame's own reading of a bar alone (`cockpit-talk.ts alone`); absent, a terminal holding the keys, or one a card was
 *  summoned over (`breakpoint.ts barRows`) — enough for the dock's width, which it never moves, and for the size the
 *  terminal is told, which a card never changes. */
export type DockAsk = { readonly columns: number; readonly rows: number; readonly ui: Pick<FrameInput['ui'], 'cockpit' | 'cockpitAt' | 'diffPin' | 'selected' | 'focus' | 'attached' | 'keysBack'>; readonly alone?: boolean; /** You are talking to Briefy now (`talking`): drawn and hit-tested taller; the panes' terminals are told the resting size (`resize-effect.ts`), so a turn never resizes a vendor CLI in a pane. */ readonly talking?: boolean };

/** The same, off a frame that has already been built — the one the engine reads too, so a bar alone is the same fact
 *  for the keys and the pointer as for the drawing (R7). */
export const dockRowsIn = (f: FrameInput): number => dockRowsOf({ columns: f.size.columns, rows: f.size.rows, ui: f.ui, alone: alone(f), talking: talking(f) });

/** The cockpit for this frame. Its id is the one the goldens use, so what you drive by hand and what they gate
 *  are the same screen drawn from different state. */
/** The box a right click opened, where the pointer was (§3): nothing else on screen changes while it is up. Its words
 *  are a room's on a room's row, and a merge's say it overrules a hold on full-auto (task row 74). */
const menuOf = (f: FrameInput): Menu | null => {
  const at = f.ui.rowMenu;
  if (at === null || at.kind === 'board') return null;
  const taskId = at.kind === 'worker' ? workersOf(f).workers[at.index]?.taskId : undefined;
  const labels = rowMenuLabels(at, { room: f.live.tree.tasks[taskId ?? '']?.room === true, auto: f.ui.profile === 'full-auto' });
  if (at.kind === 'crewFilter') return filterMenu(f, at, labels);
  return { at: { x: at.x, y: at.y }, items: labels, highlighted: at.at };
};

const FILTER_LABEL_WIDTH = 15;
const MENU_BORDERS = 2;
const filterMenu = (f: FrameInput, at: { readonly x: number; readonly y: number; readonly at: number }, labels: readonly string[]): Menu => {
  const height = FILTER_OPTIONS.length + MENU_BORDERS;
  const y = at.y + height > f.size.rows ? Math.max(0, at.y - height - 1) : at.y;
  const counts = countsOf(workersOf(f));
  const items = labels.map((label, i) => {
    const filter = FILTER_OPTIONS[i];
    return filter === null || filter === undefined ? label : `${label.padEnd(FILTER_LABEL_WIDTH)} ${String(counts[filter])}`;
  });
  return { at: { x: at.x, y }, items, highlighted: at.at };
};

/** The board's own sheet reads held facts and the pane's existing interior, without resolving offscreen rows. */
const boardMenuOf = (f: FrameInput, rect: Rect): View['boardMenu'] => {
  const at = f.ui.rowMenu;
  const pane = paneInner(rect, { bleed: true });
  if (at?.kind !== 'board' || !boardMenuFits(f, rect)) return undefined;
  const task = f.live.tree.tasks[at.key];
  const into = task?.landsOn ?? '';
  return {
    look: f.look,
    sheet: {
      menu: at, at: at.at, clickedRow: Math.max(0, Math.min(pane.h - 1, at.y - 1 - pane.y)),
      caption: `${at.key.startsWith('#') ? '' : '#'}${at.key} · ${at.of}`,
      into: into === '' ? 'your branch' : into, room: task?.room === true, auto: f.ui.profile === 'full-auto',
      confirming: at.confirm !== undefined,
    },
  };
};

/** Input keeps only a sheet that the real board interior can draw. */
export const boardMenuFits = (f: FrameInput, rect?: Rect): boolean =>
  sizedOf(f.ui, f.size.columns).diff && boardTabOf(f.ui.cockpit) === 'board'
  && rowMenuFits(paneInner(rect ?? rectsOf(f).diff, { bleed: true }));

/** The columns this frame lays a dialog out to (`cockpit-dialog.ts dialogCols`): what the keys read a dialog's rows at. */
export const dialogColsAt = (f: FrameInput): number => dialogColsOf(rectsOf(f), f.size.columns);

/** The rectangles this frame is laid into. One call, read by the panes, by the dialogs' own width and by the
 *  strip — a second `layout()` beside it is a second answer waiting to disagree with the first (R7). */
const rectsOf = (f: FrameInput): ReturnType<typeof layout> => layout(f.size.columns, f.size.rows, geometryOf(f));

/** What every reading of the layout is given: the sidebar, the diff, and the dock's rows. It rides on the view
 *  as `geometry`, so the frame, the hit test and the keys all spread the same object into `layout()` and cannot
 *  come to disagree about where the panes stop (R7). */
const geometryOf = (f: FrameInput): NonNullable<View['geometry']> => ({ ...sizedOf(f.ui, f.size.columns), dock: dockRowsIn(f), rise: riseIn(f) });

/** The rows the folded dock's draft rises over the panes, off the dock's own columns (`riseOf`). Exported for the
 *  pointer's rectangles, which must hold the dock where the frame drew it (R7). */
export const riseIn = (f: FrameInput): number => riseOf(f, dockFieldOf({ columns: f.size.columns, rows: f.size.rows, ui: f.ui }));

/** What each region on screen holds and how much of it is shown: what **every write** to a pane's `back` is
 *  clamped against (§8). One owner, and it reads the rectangles and the `paneRoom` the frame itself draws with,
 *  so the clamp and the picture can never disagree.
 *
 *  Built from the geometry and the row counts alone — never from a drawn frame — because the wheel asks for it
 *  on every report and a second frame build inside the keystroke budget is what E36 exists to stop. */
export const paneRoomsOf = (f: FrameInput): PaneRoom => {
  const tab = tabOf(f.ui.cockpit);
  const r = rectsOf(f);
  const rects = paneRects(drawnTree(tab), r.work);
  // The room is read off the same pane shape the frame draws — a vendor pane loses its air, a headless one its
  // living row — so what `back` is clamped against is what the box shows (R7).
  const roomFor = (id: string, rect: Rect): Room => {
    const reading = f.ui.commandReads?.[id];
    if (reading !== undefined) return { total: commandReadRows(reading.text, paneField(rect)).length, shown: paneRoom({ id, lines: [] }, rect) };
    const subject = tab.panes[id]?.subject ?? null;
    const source = sourceIn(f, subject, rect);
    const shape = 'vendor' in source ? { vendor: true as const } : { ...(source.living === undefined ? {} : { living: source.living }), ...(source.next === undefined ? {} : { next: source.next }) };
    return { total: 'vendor' in source ? Math.min(source.vendor.rows.length, UI.streamLines) : source.own.length, shown: paneRoom({ id, lines: [], ...shape }, rect) };
  };
  const work = rects.map((at) => [at.id, roomFor(at.id, at.rect)] as const);
  const region = boardRegionOf(f);
  const owner = f.ui.cockpit.front ? BOARD_PANE : DIFF_PANE;
  const board = sizedOf(f.ui, f.size.columns).diff ? [[owner, boardRoom(region, r.diff)] as const] : [];
  return Object.fromEntries([...work, ...board, [DOCK_ID, dockRoom(f, tab, r)]]);
};

/** The board stands open on the Briefy tab until `^A d` or its `»` folds it to the rail. */
const boardOpen = (f: FrameInput): boolean => f.ui.cockpit.front && sizedOf(f.ui, f.size.columns).diff;

/** The same row subjects and local cursors feed the right-region owner and its attachment reader. */
const boardReading = (f: FrameInput, tab: CockpitTab): Board['reading'] =>
  f.extra.boardReads?.[tab.id] ?? (f.ui.cockpit.front ? undefined : f.extra.diff);

type EmptyState = NonNullable<Board['empty']>;
const emptyStates = new WeakMap<TaskNode, { readonly start: Start | undefined; readonly reading: Board['reading']; readonly value: EmptyState }>();

/** Keep a retained pane's frame while its task, plan and git answer are unchanged, including across tab switches. */
const emptyOf = (f: FrameInput, task: string, reading: Board['reading']): EmptyState | undefined => {
  const t = f.live.tree.tasks[task];
  // A goal has no row to keep its state on: read each frame, a filter over the tasks.
  if (t === undefined) return task !== '' && goalRead(f.live.tree, task) ? endedOf({ ...f, extra: { ...f.extra, diff: reading ?? null } }, task) : undefined;
  const start = f.watched.starts?.[task];
  const known = emptyStates.get(t);
  if (known !== undefined && known.start === start && known.reading === reading) return known.value;
  const value: EmptyState = {
    ...plannedOf(f, task),
    ...endedOf({ ...f, extra: { ...f.extra, diff: reading ?? null } }, task),
    merged: t.state === 'merged',
  };
  emptyStates.set(t, { start, reading, value });
  return value;
};

const taskOf = (f: FrameInput, subject: Board['subject']): string =>
  (f.ui.cockpit.front ? undefined : f.ui.selected) ?? subject?.opens ?? '';

export const boardRegionOf = (f: FrameInput): Board => {
  const cockpit = f.ui.cockpit;
  const tab = tabOf(cockpit);
  const active = boardTabOf(cockpit);
  const owner = cockpit.front ? BOARD_PANE : DIFF_PANE;
  const board = boardOf(f, { focused: tab.focused === owner });
  const subject = boardSubject(board, cockpit.front ? undefined : f.ui.selected, f);
  const reading = boardReading(f, tab);
  const task = taskOf(f, subject);
  const empty = emptyOf(f, task, reading);
  const verification = f.watched.verification?.[task];
  const local = tab.boardLocal?.[active];
  const diffDue = diffReadDue(f.live.tree, task);
  const checksDue = checksReadDue(f.live.tree, task) && f.watched.checksPending?.[task] === true;
  return { ...board, tab: active, subject: subject ?? null, task, reading, diffDue, checksDue, empty, verification, local, folds: f.ui.diffFolds, left: tab.panes[owner]?.left ?? 0 };
};

/** The dock's own room: what the conversation holds, and how many rows of it the box shows once the composer
 *  has taken its foot — and the `/` menu above it its rows (`dock-above.ts`). Counted through the
 *  same `dockPane` the frame draws with (R7). */
const dockRoom = (f: FrameInput, tab: CockpitTab, r: ReturnType<typeof layout>): Room => {
  const toasts = toastsOf(f);
  const { dock, modals } = dockAndModals(f, tab, r);
  const above = aboveOf({ modals, toasts });
  return { total: dock.lines.length, shown: paneRoom(dockPane(dock, r.dock, above), r.dock) };
};

/** One view per frame input (task row 71). A frame input is the state's own (`session.ts perState`) and the view is
 *  read off it alone, so the frame, the hit test and the pointer's shape all read one view of a state: the hand that
 *  re-read the cockpit after a key built the view a second time for every key typed into a dialog's field. */
const views = new WeakMap<FrameInput, View>();
export const cockpitFrom = (f: FrameInput): View => {
  const known = views.get(f);
  if (known !== undefined) return known;
  const view = viewOf(f);
  views.set(f, view);
  return view;
};

const viewOf = (f: FrameInput): View => {
  const tab = tabOf(f.ui.cockpit);
  const menu = menuOf(f);
  const tree = drawnTree(tab);
  const ids = panesIn(tree);
  const r = rectsOf(f);
  const boardMenu = boardMenuOf(f, r.diff);
  const rects = paneRects(tree, r.work);
  const panes: readonly Pane[] = ids.map((id) => paneOf(f, tab, id, { rect: rects.find((r) => r.id === id)?.rect ?? r.work, readout: readoutOf(f, rects, id) }));
  const board = boardOf(f, { focused: tab.focused === BOARD_PANE });
  const toasts = toastsOf(f);
  const { dock, modals } = dockAndModals(f, tab, r);
  const foot = footFits(r.sidebar.w);
  // The regions just scrolled (`scroll.ts GLOW`): each one's mark is lit for the frames its flash has left.
  const lit = glowsIn(f.live.flashes);
  return {
    id: 'K1',
    name: 'briefy — the cockpit',
    sidebar: foot ? { ...sidebarOf(f), ...lit, foot: gearOf(f) } : { ...sidebarOf(f), ...lit },
    ...lit,
    tabs: tabsOf(f, board, { foot }),
    panes,
    tree,
    geometry: geometryOf(f),
    cols: f.size.columns,
    rows: f.size.rows,
    ...(sizedOf(f.ui, f.size.columns).diff ? { board: boardRegionOf(f), boardOwner: f.ui.cockpit.front ? BOARD_PANE : DIFF_PANE } : {}),
    ...(f.ui.cockpit.front && !boardOpen(f) ? { boardNeedsYou: needsYou(board) } : {}),
    dock,
    modals,
    toasts,
    ...(menu === null ? {} : { menu }),
    ...(boardMenu === undefined ? {} : { boardMenu }),
    header: headerOf(f),
    handles: { over: f.ui.grip, held: f.ui.dragging === null || typeof f.ui.dragging === 'string' ? null : f.ui.dragging.edge },
  };
};

const retiredOf = (f: FrameInput, subject: string | null): number => subject === null ? 0 : f.watched.pages?.[subject]?.retired ?? f.watched.retired[subject] ?? 0;
