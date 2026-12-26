// The mouse, wired (UITodo WP-B5, the cockpit brief §3): every report goes through one pointer built over the
// frame as it is drawn — a click picks a row or a pane, a drag moves a hairline, the wheel scrolls whatever is
// under the pointer.
//
// **Where the columns come from.** `parseMouse` already returns 0-based cells: SGR counts from one and it
// subtracts. This module subtracted one again, so every hit was resolved one column and one row off its target
// — which is why the wheel appeared to scroll the wrong region and `«` answered nothing (§4.12, §4.13). One
// subtraction, in one place, and every hit here is asserted against the rectangle the frame was drawn into.
import { parseMouse, type Mouse } from '../ui/mouse.js';
import type { Rect, Rects } from '../ui/screens/layout.js';
import { paneRectOf, rectsOf } from './rects.js';
import { regionOf, targetAt, type Target } from '../ui/screens/cockpit-hit.js';
import type { Room } from '../ui/screens/scroll.js';
import { edgeUnder } from '../ui/screens/grips.js';
import { sameEdge } from '../ui/edges.js';
import { clickClock } from './clicks.js';
import { createDrags, type ComposerPress } from './drags.js';
import { reduceEditor } from '../ui/editor.js';
import { modalScrolls, type ModalAt } from '../ui/screens/cockpit-dialog.js';
import type { BarItem } from '../ui/screens/cockpit-bar.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { BOARD_PANE, BRIEFY_TAB, DIFF_PANE, DOCK_PANE, boardLocalTo, boardTabOf, closePane, panePlace, selectBoardTab, focusPane, foldDock, tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import type { View } from '../ui/screens/cockpit.js';
import { filesOf, foldKey } from '../ui/screens/diff.js';
import { dockRowPressed, foldCall, pressPicture } from './presses.js';
import { FILTER_OPTIONS } from '../ui/screens/sidebar-crew.js';
import { headerRowsAt } from '../ui/screens/cockpit-sidebar.js';
import type { Painter } from './paint.js';
import { SETTINGS_OPEN } from '../ui/settings-keys.js';
import type { Session } from './session.js';
import { NO_GESTURE, owedBy, owing, paceOf, release } from './wheel.js';
import { createAxes } from './sideways.js';
import { toTerminal, type PressLatch } from './pty-mouse.js';
import { heldClicks } from './held-clicks.js';
import { newTask, openAgents, openTask } from './room-open.js';
import { openRoom } from '../ui/tree.js';
import { createStripWheel } from './strip.js';
import { scrollStrip } from '../ui/tab-strip.js';
import { menuOn } from './menu-open.js';
import { boardMerge } from '../ui/screens/row-menu.js';
import { armSelection, extendSelection, jumpTurn, releaseSelection, selectedText } from './select.js';
import { createHand, rowPress } from './hand.js';
import { screenPointer } from './screen-pointer.js';
import { boardPressed, boardHover, boardRestInput, cancelBoardRest } from './board-pointing.js';
import { screenUp } from '../ui/screens/frame.js';
import type { Ui } from '../ui/keymap.js';
import { barSubject } from '../ui/breakpoint.js';
import type { RowHit } from '../ui/paint/model.js';

/** The menu a right click opened, as the pointer holds it. */
type RowMenu = NonNullable<Ui['rowMenu']>;

/** SGR's own numbering once the button is masked: 0 left, 1 middle, 2 right. */
const RIGHT_BUTTON = 2;
/** What a second and a third press in one cell mean on the draft (1.38). */
const DOUBLE = 2;
const TRIPLE = 3;

/** The two halves of the sidebar and the surface: the three things the wheel can be over. The surface is every
 *  pane by its id — the board beside the Briefy tab among them (`regionOf`, `paneRectOf`). */
type Half = 'repos' | 'workers' | 'pane';

/** Which scrolling region the cursor is over. The sidebar is two lists and not one: its divider is where
 *  `headerRowsAt` puts the second header, so a wheel above it walks the repos and below it the crew. */
const halfAt = (at: { readonly col: number; readonly row: number; readonly sidebar: number; readonly rows: number }): Half => {
  if (at.col >= at.sidebar || at.sidebar <= 0) return 'pane';
  return at.row < (headerRowsAt(at.rows)[1] ?? at.rows) ? 'repos' : 'workers';
};

/** A scrolling region as the wheel reads it: a sidebar half by its name or a pane by its id, the rectangle the
 *  frame drew it in, how far it stands from where it opened, and — for a pane — what it holds. */
export type Region = { readonly rect: Rect; readonly back: number; /** What the wheel still owes it (`wheel.ts`): rows a burst asked for that the clock has not paid yet. */ readonly owed: number } & ({ readonly id: Exclude<Half, 'pane'>; /** A sidebar half counts in entries and has no room to clamp against. */ readonly room: null } | { readonly id: string; readonly room: Room });

/** The region under a cell — the wheel's own reading, and what T21's replay reads back through `Client.regionAt`
 *  (R7: one hit test for the pointer and the eval that judges it). Which region, read off the frame that was
 *  drawn: the wheel is the pointer's, so it moves what is under it rather than what has the keys — and the
 *  *region* under it, whatever row of that region the pointer happens to rest on (`regionOf`). Asking for a
 *  bare pane here is what swallowed the wheel over every call row with a result and every hunk head (row 18).
 *  Null is what has no region: a hairline, the furniture the wheel was never for. */
export const regionUnder = (s: Session, col: number, row: number): Region | null => {
  const st = s.state();
  const r = rectsOf(s);
  const half = halfAt({ col, row, sidebar: r.sidebar.w, rows: st.size.rows });
  const owed = (id: string): number => st.motion.wheel.owed[id] ?? 0;
  if (half !== 'pane') return { id: half, rect: r.sidebar, back: st.ui.cockpitAt[half], owed: owed(half), room: null };
  const v = cockpitFrom(s.frame());
  const target = targetAt(v, col, row, { cols: st.size.cols, rows: st.size.rows });
  const pane = regionOf(target);
  const rect = pane === null ? undefined : paneRectOf(pane, r, v.tree);
  if (pane === null || rect === undefined) return null;
  const room = s.rooms()[pane] ?? { total: 0, shown: 0 };
  return { id: pane, rect, back: panePlace(st.ui.cockpit, pane, room), owed: owed(pane), room };
};

/** The crew **as the sidebar drew it** (E35's rule): an index into the tree's own list of workers is an index
 *  into a different list the moment one has been rotated or told to stop — the sidebar leaves those out, and a
 *  click on the second row selected the worker the tree held second (the owner, 2026-09-14). */
export const crewOf = (s: Session): readonly { readonly taskId: string }[] => cockpitFrom(s.frame()).sidebar.workers.flatMap((w) => (w.taskId === undefined ? [] : [{ taskId: w.taskId }]));

/** What the pointer rests on, for the frame (T18 row 4): a row of a headless pane that stands for something,
 *  with its hit and its pane, or nothing. */
const hoverOf = (t: Target | null, at: Mouse): Ui['hover'] => (t?.kind === 'paneRow' ? { row: at.row, column: at.column, pane: t.pane, hit: t.hit } : null);

export const createPointing = (s: Session, painter: Painter, o: { readonly say: (text: string) => void; readonly call: (method: string, params?: unknown) => void; /** A code block's caption was pressed (T19 row 7): its lines to the clipboard, said in the corner. */ readonly copy: (text: string) => void; /** An inline picture was pressed (T18 row 9): its PNG, base64, opened full size in the system's image viewer. */ readonly picture: (png: string) => void; /** A repo's row was clicked: move this session there (17.1). */ readonly attachRepo: (path: string) => void; /** `+ add a folder` was clicked (31.2a). */ readonly addFolder: () => void; /** An item of the row menu was picked: run what it stands for. */ readonly runMenu: (menu: RowMenu, item: number) => void; /** A line run as if typed: a goal's id in the chat opens its report (`presses.ts`). */ readonly runLine: (line: string) => void; /** The action bar's attach word was clicked: what `^A a` does, or the detach ^Q does. It lives in the loop, where the keymap's own commands are applied (R7). */ readonly attach: () => void; /** The bar's leave word was clicked (task row 64): what the leave chord does there. */ readonly leave: () => void; /** The diff's `«` or its rail's `»` was clicked (T15): what `^A d` does. It lives in the loop with `attach`, where the keymap's own commands are applied (R7). */ readonly foldDiff: () => void; /** The wheel over an open dialog moves the dialog, clamped in the loop against the room the box came out at (§1). */ readonly scrollModal: (by: number, unit: 'rows' | 'pages') => void; /** A press on the dialog on top, run through the keymap (M1). */ readonly modal: (at: ModalAt) => boolean; /** A press on the line you type into: the caret goes there (M1), and `how` says whether this press is a caret, the far end of a drag, a word or a line (1.38). */ readonly composer: ComposerPress; /** `✕ exit` was clicked: Briefy stops, every agent with it (`exit.ts`). */ readonly exit?: () => void; /** The clock the wheel's own smoothing reads. Injected so a test can feed a burst two milliseconds apart and a notch two hundred. */ readonly now?: () => number }): ((report: string) => boolean) => {
  const { say, call, copy } = o;
  const now = o.now ?? ((): number => Date.now());
  /** Off the same clock the wheel's smoothing reads, so this client has one answer to what time it is for the
   *  pointer (R7) — and one a test can set. */
  const clicks = clickClock(now);
  /** The handles and the draft the pointer picks up (`drags.ts`), on the same click clock as the composer's
   *  double and triple, so a second press on a grip is counted the way a second press on a word is (R7). */
  const drags = createDrags(s, { composer: o.composer, clicks, copy });
  /** A press a dialog over a held terminal took, whose release is the dialog's too (`pty-mouse.ts`). */
  const latch: PressLatch = { over: false };
  /** What the pointer looks like over what it is on (task row 71): told on every move, read again after a change. */
  const hand = createHand(s, painter);
  /** What is under the pointer in the frame as drawn, and the view it was read off: the one reading the hover, the
   *  press and the menu make (R7). */
  const aimed = (at: Mouse): { readonly view: View; readonly target: Target | null } => {
    const { size } = s.state();
    const view = cockpitFrom(s.frame());
    return { view, target: targetAt(view, at.column, at.row, { cols: size.cols, rows: size.rows }) };
  };

  /** The cockpit's own pointer. Resolved against `layout` and `targetAt` — the same functions that drew the
   *  frame — so a click cannot land somewhere the frame did not put a thing. */
  const cockpitPointer = (report: string): boolean => {
    const at = parseMouse(report);
    if (at === null) return false;
    boardRestInput(s, at.kind);
    // A worker's terminal that asked for the mouse, while its keys are yours: the report is the program's (task
    // row 7, `pty-mouse.ts`); everything below is Briefy's own pointer.
    if (toTerminal(s, at, { rects: rectsOf(s), call, latch })) { cancelBoardRest(s); return hand.away(at); }
    // The wheel first: over the diff, shift and the wheel is the sideways wheel of a mouse that has none.
    if (at.kind === 'wheel') return wheeled(at);
    // Shift is the emulator's own selection (zellij's rule): the report is consumed so no bytes land in the
    // draft, and nothing here moves — the terminal keeps its copy and paste with the mouse on.
    if (at.shift) return true;
    // A named screen over the cockpit answers for itself (task row 71): its own rows take the press and say the
    // pointer's shape (`screen-pointer.ts`), never the cockpit hidden under it.
    if (screenUp(s.frame())) { cancelBoardRest(s); return false; }
    const r = rectsOf(s);
    // A bare move is the hand looking, not holding: only the handle under it can change (T20). A move with a
    // press armed on a pane's content is a drag selecting text (T18 row 7), and goes on to `pressed`.
    const { ui } = s.state();
    if (at.kind === 'move' && ui.dragging === null && ui.selecting === null) return hovered(at);
    const took = pressed(at, r);
    // Let go: the edge moved under the hand, so what is under it is asked again rather than left as it was.
    if (at.kind === 'up') hovered(at);
    return took;
  };

  /** The grip under the pointer, patched **only when it changes** (T20): with any-motion reporting on, every
   *  mouse move is a report, and a patch per report would rebuild the frame for a picture that did not change
   *  — the cost 1002 was chosen to avoid. Entering or leaving a grip is a change; sliding along one is not. */
  const hovered = (at: Mouse): boolean => {
    const st = s.state();
    const { view, target: t } = aimed(at);
    const over = edgeUnder(t);
    const hover = hoverOf(t, at);
    const patch = { ...(sameEdge(over, st.ui.grip) ? {} : { grip: over }), ...boardHover(s, hover, at) };
    if (Object.keys(patch).length > 0) s.patch(patch);
    hand.over(at, t, view);
    return true;
  };

  /** A press, a move or a release once the wheel has been ruled out. */
  const pressed = (at: Mouse, r: Rects): boolean => {
    const st = s.state();
    // A right click on a sidebar row or a board row opens the menu where the pointer is (§3, task row 74). While one is up every press is
    // the menu's — `targetAt` answers it before anything beneath — so nothing else can be reached by mistake.
    if (at.kind === 'down' && at.button === RIGHT_BUTTON && st.ui.rowMenu === null) return opened(at);
    if (st.ui.rowMenu !== null) return at.kind !== 'down' || clicked(at);
    // The two hairlines a drag moves: the sidebar's last column, and the dock's own top border (P6) — and since
    // 1.38 the draft, which is a third thing a press picks up and a move drags.
    if (drags.any(at, r)) return true;
    return selecting(at) || (at.kind === 'down' && clicked(at));
  };

  /** Text in a pane (T18 row 7): a press on a pane's own content is armed rather than acted on, a move with the
   *  button down extends the selection, and the release runs the click the press would have been — a fold, a
   *  file — only if the hand never moved. */
  const selecting = (at: Mouse): boolean => {
    const st = s.state();
    if (st.ui.selecting === null) return at.kind === 'down' && at.button !== RIGHT_BUTTON && armSelection(s, at, aimed(at).target?.kind === 'pane' ? clicks : undefined);
    if (at.kind === 'move') extendSelection(s, at);
    if (at.kind !== 'up') return true;
    const { clicked: press } = releaseSelection(s);
    if (press !== null) clicked({ ...at, kind: 'down', row: press.row, column: press.column });
    else {
      const text = selectedText(s);
      if (text !== '') copy(text);
    }
    return true;
  };

  /** The wheel reads the same scrolling contract as the dialog renderer. */
  const scrolls = (): boolean => modalScrolls(cockpitFrom(s.frame()).modals?.at(-1));

  /** A wheel report, either axis. The sideways axis (66, 67) — and shift with the wheel — slides the diff's code
   *  when it is over the diff and something there is cut (`sideways.ts`), and is consumed and never a reversal
   *  anywhere else; over the diff, a report on the axis the gesture is not on is drift and moves nothing. */
  const axes = createAxes(s, now);
  const wheeled = (at: Mouse): boolean => {
    if (stripWheel(at)) return true;
    const under = regionUnder(s, at.column, at.row);
    const changes = under?.id === DIFF_PANE || under?.id === BOARD_PANE && boardTabOf(s.state().ui.cockpit) === 'changes';
    return axes(at, changes && !scrolls(), under?.id) === 'taken' || wheel(under, { up: at.wheelUp });
  };

  /** The wheel over whatever the cursor is on. It **owes** the region its rows — a notch for an isolated report,
   *  one row inside a stream, one entry on a sidebar half — and pays at once when nothing was owed or the way
   *  reversed, else on the motion clock, a frame at a time (`wheel.ts`; T21, the owner's trace). A sidebar
   *  half counts down from its top in whole entries; a pane counts back from its live end in rows. */
  let gesture = NO_GESTURE;
  const wheel = (under: Region | null, spin: { readonly up: boolean }): boolean => {
    const { up } = spin;
    // A dialog covers what is under it, so the wheel over one is the **dialog's**: scrolling the pane behind a
    // card is scrolling something nobody can see (§1). Only a dialog that says it scrolls takes it.
    const pace = paceOf(s.state().ui);
    if (scrolls()) {
      o.scrollModal(up ? -pace.rows : pace.rows, 'rows');
      return true;
    }
    if (under === null) return true;
    const at = now();
    const debt = owedBy(gesture, under, { up, pace }, at);
    gesture = debt.gesture;
    const st = s.state();
    const { wheel: owed, now: due } = owing(st.motion.wheel, debt, at);
    s.set({ motion: { ...st.motion, wheel: owed } });
    // Reduced motion pays the whole debt at once: the frame is the settled frame, as with every other motion.
    if (due || !s.alive) release(s, at, { whole: !s.alive });
    return true;
  };

  /** A press on the draft: the caret goes there and the anchor with it, the pointer is captured for the drag
   *  that may follow, and a second or third press in the same cell takes the word or the line instead. */
  const grabbed = (t: Extract<Target, { kind: 'composer' }>, at: { readonly row: number; readonly column: number }): boolean => {
    const n = clicks.count(at);
    s.patch({ dragging: 'composer' });
    return o.composer({ ...t, how: n >= TRIPLE ? 'line' : n === DOUBLE ? 'word' : 'caret' });
  };

  /** What one press means, read off the frame's own hit test. Every branch here has a test that feeds an SGR
   *  click at the rectangle and asserts the patch (§4.13). */
  const acted: Readonly<Record<Target['kind'], (t: Target, c: Cockpit, at: { readonly row: number; readonly column: number }) => boolean>> = {
    // `«` in the expanded sidebar and `»` in the folded one: the same patch `^A b` sends.
    collapse: (_t, c) => patchCockpit({ ...c, collapsed: !c.collapsed }),
    // `»` on the diff pane and `«` on the rail it leaves (T15): `^A d`'s own commands, run by the loop.
    diffFold: () => foldDiff(),
    diffUnfold: () => foldDiff(),
    boardTab: (t, c) => t.kind === 'boardTab' && looks.pane(c.front ? BOARD_PANE : DIFF_PANE, selectBoardTab(c, t.tab)),
    pane: (t, c) => t.kind === 'pane' && t.id !== 'diff' && looks.pane(t.id, c),
    // A pane's `✕` (`pane-close.ts`): `^A x`'s own reducer on the pane pressed, on the first press — a view closed
    // by mistake is one press on its crew row away, and its worker runs on.
    paneClose: (t, c) => t.kind === 'paneClose' && patchCockpit(closePane(c, t.pane)),
    // A chip selects its tab; `+` opens the new-task dialog — or the folder picker when there is no repo to open
    // a task in, which is the only sense `+` can make there (§B10, §C11).
    tab: (t, c) => t.kind === 'tab' && looks.tab(t.id, c),
    // The ≡: the settings dialog, and shut again from the same place (2026-10-01). Over a room it opens without
    // leaving it, as `+` does — the dialog takes the keys until it closes (`keymap-stack.ts firstKeys`).
    gear: () => patched({ settings: s.state().ui.settings === null ? SETTINGS_OPEN : null }),
    // `▸ agents` (2026-10-05): `+`'s box on your own agents, shut again from the same place; over a room it opens
    // without leaving it, as `+` does. Standing in no folder, the picker, as `+` offers there.
    agents: () => (s.state().attached.folder === '' ? plus() : openAgents(s, painter.schedule)),
    // `✕ exit` (2026-10-05): the one press that ends Briefy — the daemon and every agent in it, then this screen.
    exit: () => { o.exit?.(); return true; },
    stripScroll: (t, c) => t.kind === 'stripScroll' && patchCockpit(scrollStrip(c, t.to)),
    newRepo: () => { o.addFolder(); return true; },
    repo: (t) => t.kind === 'repo' && repoClicked(t.index),
    worker: (t) => t.kind === 'worker' && workerClicked(t.index),
    // The header opens the same menu as Ctrl+A F without changing the list.
    crewCount: (t) => {
      return t.kind === 'crewCount' && patched({ rowMenu: { kind: 'crewFilter', selected: t.count, at: FILTER_OPTIONS.indexOf(t.count), x: 9, y: (headerRowsAt(s.state().size.rows)[1] ?? 1) + 1 } });
    },
    settledFold: () => patched({ settledOpen: s.state().ui.settledOpen !== true }),
    // The menu a right click opened takes the pointer before anything beneath it: a row of it runs, and the
    // space around it only closes it. A click that means "close this" must not also move the session.
    menuItem: (t) => t.kind === 'menuItem' && took(t.item),
    menuBlank: () => true,
    menuAway: () => closed(),
    // A word of the action bar (§1): the dial word opens the dial, `keys` opens the help, the attach word does
    // what `^A a` does. Each is a thing a key already does, run through the same table, so what the row says
    // and what the key does cannot drift.
    bar: (t) => t.kind === 'bar' && barWord(t.item),
    // An edge answers a *drag*, not a click — and only on its grip (`drags.ts`, T20). A bare press on the rule
    // moves nothing, and saying so is better than moving something.
    sidebarEdge: () => false, divider: () => false, splitBorder: () => false, diffEdge: () => false,
    // A row of a pane's own content (slice #2): a call folds, a file opens the diff pane there, a task is
    // selected — after the pane has the keys, which the first press on an unfocused pane only gives it.
    paneRow: (t, c) => t.kind === 'paneRow' && rowPressed(t, c),
    // The pane's `here` row (`cockpit-panes.ts`): the turn you are reading, its first row put at the top.
    paneHere: (t, c) => t.kind === 'paneHere' && hereJumped(t, c),
    // The dock's top border is a *drag*, like every other hairline; its title is a click, and it folds the dock
    // to its composer line the way `^A -` does — through the same reducer, so the two cannot mean two things.
    dockEdge: () => false,
    dockTitle: (_t, c) => patchCockpit(foldDock(c)),
    // A dialog answers for its own parts (M1): a press on an answer is the key that answer has, and a press
    // outside is Esc. Both go through the keymap, so a click and a key are the same path by construction.
    modal: (t) => t.kind === 'modal' && o.modal(t.at),
    composer: (t, _c, at) => t.kind === 'composer' && grabbed(t, at),
  };

  const hereJumped = (t: Extract<Target, { kind: 'paneHere' }>, c: Cockpit): boolean => {
    const subject = tabOf(c).panes[t.pane]?.subject ?? null;
    if (subject === null) return false;
    jumpTurn(s, subject, t.turn);
    return true;
  };

  /** A row of a pane's own content, through the gate the pointer's shape reads (`hand.ts rowPress`, R7): the first
   *  press on a pane without the keys only gives it them — a fold you did not mean is worse than a second click. */
  const rowPressed = (t: Extract<Target, { kind: 'paneRow' }>, c: Cockpit): boolean => {
    const press = rowPress(t, c);
    if (press === 'focus') return patchCockpit(focusPane(c, t.pane));
    return press === 'act' && rowActed(t, c);
  };

  /** A row whose press acts: what it does, by where it is drawn and what it stands for. */
  const rowActed = (t: Extract<Target, { kind: 'paneRow' }>, c: Cockpit): boolean => {
    if (boardPressed(s, t, o)) return true;
    if (boardFile(t, c)) return true;
    if (wholeDiffRow(t, c)) return diffRowPressed(t.hit);
    if (t.pane === DOCK_PANE) return dockRowPressed(s, t.hit, { copy, attach: o.attach, run: o.runLine, picture: o.picture });
    return t.hit.kind === 'task' ? openTask(s, o.attach, t.hit.id) : workRowActed(t, c);
  };
  /** A row of a worker's pane: a call folds, a file opens Changes at it, a picture grows, shrinks or opens outside. */
  const workRowActed = (t: Extract<Target, { kind: 'paneRow' }>, c: Cockpit): boolean => {
    const subject = tabOf(c).panes[t.pane]?.subject ?? '';
    if (t.hit.kind === 'picture') return pressPicture(s, subject, t.hit, o.picture);
    return t.hit.kind === 'call' ? folded(subject, t.hit) : t.hit.kind === 'file' && fileOpened(subject, t.hit.file);
  };
  const wholeDiffRow = (t: Extract<Target, { kind: 'paneRow' }>, c: Cockpit): boolean =>
    t.pane === DIFF_PANE || t.pane === BOARD_PANE && boardTabOf(c) === 'changes' && tabOf(c).boardLocal?.changes?.whole === true;
  const boardFile = (t: Extract<Target, { kind: 'paneRow' }>, c: Cockpit): boolean => {
    if (t.hit.kind !== 'file' || t.pane !== (c.front ? BOARD_PANE : DIFF_PANE) || boardTabOf(c) !== 'changes' || tabOf(c).boardLocal?.changes?.whole === true) return false;
    return patchCockpit(boardLocalTo(c, { selected: t.hit.file, top: 0 }));
  };

  /** The reverse of `fileOpened` (the critic's two-way link): a hunk's head in the diff pane names a file, and the
   *  selected worker's latest edit of it unfolds — the same map, the same flash — so git's truth and the worker's
   *  claim are one loop in both directions. A file the worker has not edited on record says so. */
  const hunkOpened = (file: string): boolean => {
    const st = s.state();
    const subject = st.ui.selected;
    const call = subject === null ? undefined : st.watched.calls[subject]?.findLast((seen) => seen.edit?.file === file && seen.id !== undefined);
    if (subject === null || call?.id === undefined) {
      say(`no edit of ${file} on the worker's record — the change is git's alone`);
      return true;
    }
    return folded(subject, { id: call.id, open: false });
  };

  /** The fold flipped from what was drawn, keyed by the task and the call — and the row lit for the frames a
   *  state flash lasts, in the same map the sidebar's mark reads (the critic's press acknowledgement). The keys
   *  never meet: a task's flash is its bare id, a row's carries the colon. */
  const folded = (subject: string, hit: { readonly id: string; readonly open: boolean; readonly next?: boolean | null }): boolean => foldCall(s, subject, hit);

  /** A row of the diff pane: a file's row folds its change open or shut, a hunk's head reaches the worker's own
   *  edit of that file, and a line of the change is nothing to press. */
  const diffRowPressed = (hit: RowHit): boolean => (hit.kind === 'fold' ? fileFolded(hit) : hit.kind === 'file' && hunkOpened(hit.file));

  /** A file's row in the diff pane: its change folds open or shut (`diff.ts`), flipped from what was drawn and
   *  keyed by the task the pane is on — the same map shape a worker's call folds keep, so the two cannot drift. */
  const fileFolded = (hit: { readonly file: string; readonly open: boolean }): boolean => {
    const st = s.state();
    const task = cockpitFrom(s.frame()).board?.subject?.opens ?? st.ui.selected;
    return task !== null && patched({ diffFolds: { ...st.ui.diffFolds, [foldKey(task, hit.file)]: !hit.open } });
  };

  /** A worker's edit opens Changes at that file through its existing held reading. */
  const fileOpened = (subject: string, file: string): boolean => {
    s.patch({ selected: subject });
    const reading = cockpitFrom(s.frame()).board?.reading;
    const files = reading?.files ?? filesOf(reading?.hunks ?? []);
    if (!files.some((f) => f.file === file)) {
      say(`no change in ${file} yet — the diff pane shows git's once the worker has written one`);
      return true;
    }
    s.patch({ cockpit: boardLocalTo(selectBoardTab(s.state().ui.cockpit, 'changes'), { selected: file, top: 0 }) });
    return true;
  };

  const foldDiff = (): boolean => { o.foldDiff(); return true; };

  const barWord = (item: BarItem): boolean => {
    if (item === 'dial') return patched({ dial: true });
    // The card is about the task the bar was about when you pressed, and stays on it while it is open.
    if (item === 'usage') return patched({ usage: { taskId: barSubject(s.state().ui).subject } });
    // The daemon names the line for the agents' news; every other pill's `how` is words for the reader.
    const update = s.state().extra.update;
    if (item === 'update') o.runLine(update?.kind === 'agents' ? update.how : '/update');
    else if (item === 'leave') o.leave();
    else o.attach();
    return true;
  };

  const patched = (p: Partial<Ui>): boolean => { s.patch(p); return true; };

  /** An item of the open menu, taken. */
  const took = (item: number): boolean => {
    const menu = s.state().ui.rowMenu;
    if (menu === null) return false;
    if (!boardMerge(menu, item)) s.patch({ rowMenu: null });
    o.runMenu(menu, item);
    return true;
  };

  const closed = (): boolean => {
    if (s.state().ui.rowMenu === null) return false;
    s.patch({ rowMenu: null });
    return true;
  };

  /** `+`: a new task in the folder you are in, or — standing in no folder at all — the picker, because a task
   *  with nowhere to run is not a task. It asks about the **folder**, not the repo (§4b): a folder git has never
   *  seen is somewhere you are standing, and the first task line is what raises the git question. The line opens
   *  **empty**: it used to be prefilled with the ordinal the new tab would wear, which is the reference's
   *  *name-a-tab* prompt, and it is a task box now (§5). */
  const plus = (): boolean => {
    return newTask(s, painter.schedule, o.addFolder);
  };

  const patchCockpit = (c: Cockpit): boolean => { s.patch({ cockpit: c }); return true; };
  // The wheel over the tab strip scrolls it, a tab at a time (`strip.ts`).
  const stripWheel = createStripWheel(s, { now, strip: () => rectsOf(s).tabbar, patch: patchCockpit });
  /** A click while you hold a terminal's keys: one that shows something else leaves it first (`held-clicks.ts`). */
  const looks = heldClicks(s, { leave: o.attach, plus, patch: patchCockpit, enter: (taskId) => { s.patch({ selected: taskId }); o.attach(); } });

  const repoClicked = (index: number): boolean => {
    // The list the *frame* drew, which carries this connection's own folder even when the daemon's answer does
    // not: an index into `extra.repos` is an index into a different list (E35).
    const repo = s.repos()[index];
    if (repo === undefined) return false;
    // The project you stand in is a click away from its board (task row 78), as its tab's chip is: the click used to
    // attach the same folder again and leave you where you were.
    if (repo.repo === s.state().attached.folder) return looks.tab(BRIEFY_TAB, s.state().ui.cockpit);
    looks.lookAway(null);
    o.attachRepo(repo.repo);
    return true;
  };

  /** A worker row: the crew, in the order the sidebar drew them. **One of your own agents opens on its own tab** and
   *  takes your keys (task row 65): shown in the tab in front, a click on the next agent replaced it there. Briefy's
   *  own workers still show in the tab in front — a look, not a place you work in. */
  const workerClicked = (index: number): boolean => {
    const worker = crewOf(s)[index];
    if (worker === undefined) return false;
    if (!openRoom(s.state().tree.tasks[worker.taskId])) looks.lookAway(worker.taskId);
    return openTask(s, o.attach, worker.taskId);
  };

  /** The menu, opened on the row under the pointer — and only on a row: a right click on nothing is nothing. */
  const opened = (at: Mouse): boolean => {
    const st = s.state();
    const menu = menuOn(s, targetAt(cockpitFrom(s.frame()), at.column, at.row, { cols: st.size.cols, rows: st.size.rows }), at, crewOf(s));
    if (menu !== null) s.patch(menu);
    return true;
  };

  const clicked = (at: Mouse): boolean => {
    const st = s.state();
    const { target } = aimed(at);
    // **A press anywhere but the draft drops the selection** (1.38). A highlight left on a box the pointer has
    // gone somewhere else in is a question — is that still live? — and the range would then be what the next
    // keystroke replaced. Collapsed through the reducer at the caret it already has, never by writing the
    // anchor away behind it (R7).
    if (target?.kind !== 'composer') s.updateEditor((e) => (e.anchor === null ? e : reduceEditor(e, { type: 'select', at: e.cursor, how: 'caret' })));
    return target === null ? false : acted[target.kind](target, st.ui.cockpit, { row: at.row, column: at.column });
  };

  /** What the cockpit's own pointer leaves: a named screen's rows (`screen-pointer.ts`). */
  const named = screenPointer(s, painter, { screen: hand.screen, attachRepo: o.attachRepo, addFolder: o.addFolder, say, call });
  return (report) => cockpitPointer(report) || named(report);
};
