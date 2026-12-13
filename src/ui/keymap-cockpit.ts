// The cockpit's keys (the herdr brief, step "input"): a tmux-style prefix, then one letter.
//
// **`^A` is the prefix, everywhere, and it is the only one.** herdr's own default is `^B`, which is already the
// board here. `^A` is screen's convention, and the composer yields it for the same reason tmux's prefix beats a
// shell's: `globalKey` runs before `inputKey` in `keymap.ts`'s `routed()`, so the chord is taken before the
// editor is ever asked. What the editor loses — `^A` for start-of-line — comes back the way screen gives it
// back: **`^A a` sends the literal `^A` on**, and every other suffix is the cockpit's.
//
// Every suffix is herdr's own, read from `config/model.rs:1026-1085` rather than from the brief's prose, which
// had `H J K L` resizing when herdr swaps panes with them and puts resizing behind `r`.
//
// Pure: a key and the state in, an intent out. The floor's own keys — `a`, `d`, `[ ]`, `{ }`, `^N`/`^W`/`^T` —
// are untouched, because a suffix is only read after the prefix has been pressed.
import { shut } from './capsule.js';
import { inDirection } from './screens/cockpit-panes.js';
import { layout, type Rect, type Rects } from './screens/layout.js';
import { boardFits, boardTabOf, closePane, DIFF_PANE, DOCK_PANE, drawnTree, focusPane, foldDock, gotoTab, newTab, nextRegion, pinnedNext, resize, scrolled, selectTab, sizedOf, split, stepTab, swapDir, tabOf, workerInFront, workerOfTab, zoom, zoomDock, type Cockpit, type DiffPin, type PaneRoom } from './cockpit-tree.js';
import { paneRects } from './screens/cockpit-panes.js';
import { keyBytes } from './key-bytes.js';
import { LEAVE } from './keymap-config.js';
import { edgeBy, edgesReset, nearestEdge, type Arrow } from './edges.js';
import { browseCommands } from './keymap-dialogs.js';
import { boardHasKeys, leaveBoard } from './keymap-board.js';
import { patch } from './keymap-cmd.js';
import { turnLines } from './screens/overlay.js';
import type { Watched } from './screens/live-worker.js';
import type { Command, Focus, KeyContext, Ui } from './keymap.js';
import type { KeysOf } from './screens/keys.js';
import { changesSaid, settingsBack, SETTINGS_OPEN } from './settings-keys.js';
import { nextPlace, typingRule } from './rule-draft.js';
import { DEFAULT_FRESH } from '../core/prefer.js';
import { headerRowsAt } from './screens/cockpit-sidebar.js';
import { filterCommands } from './screens/sidebar-crew.js';
import { chipKey, decisionEnter, decisionKey, offerKeys } from './keymap-offer.js';

/** What a key asked for. The caller turns it into a command; nothing here changes anything. */
export type Intent =
  | { readonly kind: 'sidebar' }
  | { readonly kind: 'diff' }
  | { readonly kind: 'zoom' }
  | { readonly kind: 'focus'; readonly pane: string }
  | { readonly kind: 'swap'; readonly dir: Dir }
  | { readonly kind: 'split'; readonly how: 'beside' | 'under' }
  | { readonly kind: 'close' }
  | { readonly kind: 'tab'; readonly how: 'new' | 'next' | 'previous' }
  | { readonly kind: 'goto'; readonly tab: number }
  | { readonly kind: 'mode'; readonly mode: 'copy' | 'resize' }
  | { readonly kind: 'open'; readonly what: 'help' | 'settings' | 'timeline' }
  | { readonly kind: 'dismiss' }
  | { readonly kind: 'checkout' }
  | { readonly kind: 'rename' }
  | { readonly kind: 'back' }
  | { readonly kind: 'filter' };

export type Dir = 'h' | 'j' | 'k' | 'l';

/** Where the panes are and which one has the keys — everything the table needs to answer a direction. */
export type Where = {
  readonly rects: readonly { readonly id: string; readonly rect: Rect }[];
  readonly focused: string;
  readonly collapsed?: boolean;
  readonly diff?: boolean;
};

/** What a suffix is answered against: the cockpit's own state, and the rectangle its panes are laid into. The
 *  rectangle comes from `layout()` — the same function that drew the frame — so `h j k l` move between the
 *  panes that are on screen and not between the ones an arithmetic copy thinks are. */
export type Surface = { readonly ui: Pick<Ui, 'cockpit' | 'diffPin' | 'cockpitAt' | 'selected' | 'tabBefore'> & Partial<Pick<Ui, 'focus' | 'crewFilter'>>; readonly columns: number; readonly screenRows: number; /** How many rows the dock has taken off the work area this frame — `cockpit-live.ts`'s own number, never a second reading of it (R7, P6). */ readonly dock: number; /** Every worker's timeline (T18 row 6): what `^A t` opens on its last turn. Absent where a caller has none to hand. */ readonly watched?: Watched; /** The rows and the CLIs with a terminal: a chord that brings a room's tab to the front goes into it. Absent, it only shows it. */ readonly rows?: KeyContext['rows']; readonly terminals?: KeyContext['terminals'] };

const rectsOf = (c: Surface): Rects => layout(c.columns, c.screenRows, { ...sizedOf(c.ui, c.columns), dock: c.dock });
const workRect = (c: Surface): Rect => rectsOf(c).work;

/** How far a page key moves the focused region: the rows that region actually shows, less one — the line you
 *  were reading stays on screen, which is what every pager does. It was a flat ten (`SCROLL_STEP`), which is a
 *  page on no terminal anybody has (§2). The rectangle is `layout`'s own, so a resize moves the page with it. */
export const pageOf = (c: Surface): number => {
  const r = rectsOf(c);
  const tab = tabOf(c.ui.cockpit);
  const named: Readonly<Record<string, Rect>> = { [DIFF_PANE]: r.diff, [DOCK_PANE]: r.dock };
  const rect = named[tab.focused] ?? paneRects(drawnTree(tab), r.work).find((at) => at.id === tab.focused)?.rect ?? r.work;
  return Math.max(1, rect.h - BORDERS - 1);
};

/** A pane's own two border rows, which are not rows you can read. */
const BORDERS = 2;


/** `^A ^A`: the literal chord, handed on to whatever had it before the prefix took it — the editor's
 *  start-of-line. tmux's own escape hatch — the prefix twice — rather than screen's `^A a`, because the plain
 *  suffix `a` is what attaches you to the selected worker (the design system W3). Pressing the prefix twice is
 *  the more common of the two conventions anyway, and it costs the composer nothing either way. */
export const LITERAL = 'a';

/** The suffixes that need nothing but themselves. */
const SIMPLE: Readonly<Record<string, Intent>> = {
  b: { kind: 'sidebar' },
  d: { kind: 'diff' },
  z: { kind: 'zoom' },
  v: { kind: 'split', how: 'beside' },
  '-': { kind: 'split', how: 'under' },
  x: { kind: 'close' },
  c: { kind: 'tab', how: 'new' },
  n: { kind: 'tab', how: 'next' },
  p: { kind: 'tab', how: 'previous' },
  '[': { kind: 'mode', mode: 'copy' },
  r: { kind: 'mode', mode: 'resize' },
  '?': { kind: 'open', what: 'help' },
  s: { kind: 'open', what: 'settings' },
  // The timeline overlay (T18 row 6): every turn of the worker in front of you.
  t: { kind: 'open', what: 'timeline' },
  // Ours, not herdr's (row 20): the selected row leaves the crew. `x` was spoken for twice over — `^A x` closes
  // the pane, and a bare `x` on a focused crew row kills — so it is herdr's own shifted idiom: its
  // `prefix+shift+x` closes the larger thing, the tab, and the larger thing a finished row can lose is its place.
  X: { kind: 'dismiss' },
  // The IDE handoff (plan step 2b): the worker in front of you, its checkout opened in your editor.
  o: { kind: 'checkout' },
  // Task row 66: tmux's own rename key, on the worker in front of you.
  ',': { kind: 'rename' },
  // Task row 80: tmux's own last-pane key — the tab you were on before this one.
  ';': { kind: 'back' },
  // The crew's counts from the keys (2026-10-16): each in the header's order, then every row again.
  f: { kind: 'filter' },
};

/** **Which surface `?` opens the keys of** (slice 6a): the card that holds the keys, a worker you are in front of — its tab
 *  or its own terminal — the focused board tab, a task row in the crew, and otherwise the chat. A row left
 *  selected by a click does not take the composer's keys, so it is not the surface while the composer has them. */
export const surfaceOf = (ui: Pick<Ui, 'cockpit' | 'selected'> & Partial<Pick<Ui, 'focus'>>, focus: Focus = ui.focus ?? 'input'): KeysOf => {
  if (focus === 'card') return 'card';
  if (focus === 'worker' || focus === 'pty' || !ui.cockpit.front) return 'worker';
  if (focus === 'agents') return 'row';
  return boardHasKeys({ ui }) ? boardTabOf(ui.cockpit) : 'chat';
};

/** `?` and `^A ?`: the one keys overlay, for the surface it was pressed on. */
export const keysOpened = (ui: Pick<Ui, 'cockpit' | 'selected'> & Partial<Pick<Ui, 'focus'>>, focus?: Focus): Command => patch({ focus: 'help', keysOn: surfaceOf(ui, focus), keysAt: { folds: {}, top: 0 } });

/** The two letters that mean something on an empty draft and nothing else: `?` opens the keys, and `y` copies
 *  the pane's selection (T18 row 7) — vim's own word for it, on a key the composer has no other use for while
 *  it is empty. Null for every other key, which the draft takes. */
export const emptyDraftKey = (c: Pick<KeyContext, 'input' | 'key' | 'editor' | 'ui' | 'focus' | 'busy' | 'popup' | 'chips'>): Command[] | null => {
  if (c.editor.text !== '' || c.key.ctrl || c.key.meta) return null;
  if (c.input === '?') return [keysOpened(c.ui, c.focus)];
  if (c.input === 'y' && c.ui.selection !== null) return [{ type: 'copy-selection' }];
  return chipKey(c) ?? decisionKey(c);
};

/** Whether the keys are in the dock rather than in a pane of the tab's tree. */
const onDock = (c: Cockpit): boolean => tabOf(c).focused === DOCK_PANE;

const DIRS: readonly Dir[] = ['h', 'j', 'k', 'l'];
const isDir = (key: string): key is Dir => DIRS.some((d) => d === key);

/** `^A 0` is the Briefy tab (2026-09-24); `^A 1..9` the worker tabs, as ever. A digit and only a digit: `Number(' ')`
 *  is zero, and a space after the prefix must not jump to the Briefy tab. */
const DIGIT = /^\d$/u;

/** The intent a suffix carries, or null when the prefix was spent on a key that means nothing here — which
 *  swallows the keystroke rather than passing it to the pane, so a mistyped chord never reaches a worker. */
export const suffix = (key: string, where: Where): Intent | null => {
  const simple = SIMPLE[key];
  if (simple !== undefined) return simple;
  if (isDir(key)) {
    const pane = inDirection(where.rects, where.focused, key);
    return pane === null ? null : { kind: 'focus', pane };
  }
  const upper = key.toLowerCase();
  if (key !== upper && isDir(upper)) return { kind: 'swap', dir: upper };
  return DIGIT.test(key) ? { kind: 'goto', tab: Number(key) } : null;
};

/** The patch each suffix makes to the cockpit's own state. A table rather than a ladder: one row per suffix,
 *  and a suffix that changes something else (the diff, a dialog) is not in it. */
const CHANGES: Readonly<Record<Intent['kind'], ((intent: Intent, was: Cockpit, rect: Rect) => Cockpit) | undefined>> = {
  sidebar: (_i, was) => ({ ...was, collapsed: !was.collapsed }),
  // **On the dock, `z` and `-` are the dock's** (P6): it is not a leaf of the tree, so there is nothing there
  // to zoom or to split, and the two chords a docked region actually needs are exactly these — read it whole,
  // or fold it to the line you type on.
  zoom: (_i, was) => (onDock(was) ? zoomDock(was) : zoom(was)),
  // `^A -` on the dock folds it; `^A v` splits the **work area**, whose first pane gives the half (`split`).
  // With the keys opening in the dock (T62 row 1) a `beside` that answered nothing there was `^A v` dead from
  // the frame the client opens on, which is a reach lost rather than a meaning kept.
  split: (i, was) => (i.kind !== 'split' ? was : onDock(was) && i.how === 'under' ? foldDock(was) : split(was, i.how)),
  // The dock is never closed: it is the only line you can type into, and a cockpit you cannot talk to is not a
  // cockpit. `^A -` folds it instead, which is the thing `^A x` on it is reaching for.
  close: (_i, was) => (onDock(was) ? was : closePane(was)),
  focus: (i, was) => (i.kind === 'focus' ? focusPane(was, i.pane) : was),
  swap: (i, was, rect) => (i.kind === 'swap' ? swapDir(was, i.dir, rect) : was),
  tab: (i, was) => (i.kind !== 'tab' ? was : i.how === 'new' ? newTab(was) : stepTab(was, i.how === 'next' ? 1 : -1)),
  goto: (i, was) => (i.kind === 'goto' ? gotoTab(was, i.tab) : was),
  // A mode is entered and left with the same chord, and Esc leaves it too (`cockpitEscape`): a mode you can
  // only get into is a trap. `resize` and `copy` are herdr's own two.
  mode: (i, was) => (i.kind === 'mode' ? { ...was, mode: was.mode === i.mode ? 'keys' : i.mode } : was),
  diff: undefined,
  open: undefined,
  dismiss: undefined,
  checkout: undefined,
  rename: undefined,
  back: undefined,
  filter: undefined,
};

/** The commands a suffix produces once the prefix has been pressed. The prefix is always cleared, so a chord
 *  that means nothing here costs one keystroke and never leaks into the pane beneath. */
/** `^A d` **pins** the diff pane rather than toggling it (§B8): the pane follows the selection on its own, so
 *  the key's job is to disagree with the selection and to hand the decision back. A pinned pane says `pinned` in
 *  its own title, so the state is never invisible — and pinning it open with nothing selected is allowed and
 *  shows the empty pane, which is the honest answer to "watch this space". */
const diffCommands = (c: Surface): readonly Command[] => {
  const front = c.ui.cockpit.front;
  const next = pinnedNext(c.ui.diffPin, c.ui.selected, front, front && boardFits(c.ui, c.columns));
  return [{ type: 'patch', patch: { diffPin: next } }, { type: 'say', text: front ? BOARD_SAID[next] : DIFF_SAID[next], note: 'hint' }];
};
const DIFF_SAID: Readonly<Record<DiffPin, string>> = { auto: 'the diff pane follows the selection again', on: 'diff pane pinned open — ^A d follows selection', off: 'diff pane pinned closed — ^A d follows selection' };
/** On the Briefy tab the same pin folds the board: open is where it stands by itself, so there are two words. */
const BOARD_SAID: Readonly<Record<DiffPin, string>> = { auto: 'the board is back beside the chat', on: 'the board is back beside the chat', off: 'board folded to its rail — ^A d brings it back' };

/** `^A X`: the selected row leaves the crew (row 20). The daemon writes it and says it (`task.remove` — a live row
 *  is refused there, with `/kill` named as the stop); the selection goes with the row when `task.dismissed`
 *  arrives (`loop.ts`, as for the row menu), never before it — a refused remove keeps the row, and must keep the
 *  diff pane on it (R29). With nothing selected there is nothing to remove, and the chord says so rather than
 *  doing nothing (§6, R27). */
const dismissCommands = (c: Surface): readonly Command[] =>
  c.ui.selected === null
    ? [{ type: 'say', text: 'no row is selected — click a worker in the crew first' }]
    : [{ type: 'call', method: 'task.remove', params: { taskId: c.ui.selected } }];

/** `^A o` (plan step 2b): the checkout of the worker in front of you — else the selected one — in your editor. With
 *  no worker there it says so rather than opening nothing. */
const checkoutCommands = (c: Surface): readonly Command[] => {
  const taskId = workerInFront(c.ui.cockpit, c.ui.selected);
  return taskId === null ? [{ type: 'say', text: 'no worker in front of you — pick one in the crew, then ^A o' }] : [{ type: 'open-checkout', taskId }];
};

/** `^A ?` and `^A s`: the two things that open over the surface rather than changing it. */
const openCommands = (what: 'help' | 'settings' | 'timeline', c: Surface): readonly Command[] => {
  if (what === 'help') return [keysOpened(c.ui)];
  if (what === 'settings') return [{ type: 'patch', patch: { settings: SETTINGS_OPEN } }];
  return timelineOpened(c);
};

/** `^A ,` (task row 66): the worker in front of you — else the selected one — in the rename box, with its name or one to
 *  take, for you to keep or change (task row 113, as the row menu's `rename it`). With no worker there it says so rather
 *  than opening a box about nothing. */
const renameCommands = (c: Surface): readonly Command[] => {
  const taskId = workerInFront(c.ui.cockpit, c.ui.selected);
  if (taskId === null) return [{ type: 'say', text: 'no worker in front of you — pick one in the crew, then ^A ,' }];
  return [{ type: 'open-line', box: { kind: 'rename', taskId } }];
};

/** `^A ;` (task row 80): the tab you were on before this one, and `^A ;` again is back here — two agents, or an agent and
 *  the board, a chord apart, however many tabs stand between them. Brought to the front as `^A 1..9` brings one: an
 *  agent's CLI takes the keys. A tab closed since says so rather than doing nothing (§6, R27). */
const backCommands = (c: Surface): readonly Command[] => {
  const there = c.ui.tabBefore === null ? c.ui.cockpit : selectTab(c.ui.cockpit, c.ui.tabBefore);
  return there === c.ui.cockpit ? [{ type: 'say', text: 'no tab to go back to — ^A n and ^A p walk the strip' }] : broughtTo(c, there);
};

/** `^A t` (T18 row 6): the timeline of the worker on the pane with the keys — else the selected one — opened
 *  on its last turn. With no worker in front of you it says so rather than opening on nothing. */
const timelineOpened = (c: Surface): readonly Command[] => {
  const taskId = workerInFront(c.ui.cockpit, c.ui.selected);
  if (taskId === null) return [{ type: 'say', text: 'no worker in front of you — pick one in the crew, then ^A t' }];
  const turns = turnLines(c.watched?.calls[taskId] ?? []);
  return [{ type: 'patch', patch: { timeline: { taskId, at: Math.max(0, turns.length - 1) } } }];
};

/** `^A` then an arrow (T20): the edge nearest the pane with the keys, on the arrow's axis, moves one cell the
 *  arrow's way — five with shift — through the same clamp the drag uses (`edges.ts`, R7). An arrow that points
 *  at nothing that moves says so rather than doing nothing (§6, R27). */
const STEP_SHIFTED = 5;
const edgeCommands = (c: Surface, arrow: Arrow, o: { readonly shift: boolean }): readonly Command[] => {
  const rects = rectsOf(c);
  const edge = nearestEdge(c.ui, arrow, rects);
  if (edge === null) return [{ type: 'say', text: `nothing to resize ${arrow}ward from this pane — ^A = puts every edge back` }];
  const by = (o.shift ? STEP_SHIFTED : 1) * (arrow === 'left' || arrow === 'up' ? -1 : 1);
  return [{ type: 'patch', patch: edgeBy(c.ui, edge, by, { rows: c.screenRows, cols: c.columns, rects }) }];
};

/** `^A =`: every edge back where it opens — the rail, the dock, the diff, and each split of the tab. */
const RESET = '=';

/** The two chords that move an edge (T20), or null for any other suffix. */
const sizeCommands = (key: PrefixKey, c: Surface): readonly Command[] | null => {
  if (key.arrow !== undefined && key.arrow !== null) return edgeCommands(c, key.arrow, { shift: key.shift === true });
  if (key.input === RESET) return [{ type: 'patch', patch: edgesReset(c.ui) }, { type: 'say', text: 'every edge is back where it opens' }];
  return null;
};

/** What the prefix is answered with: the key's own text and modifiers, and the arrow it was, if any. */
export type PrefixKey = { readonly input: string; readonly ctrl: boolean; readonly shift?: boolean; readonly arrow?: Arrow | null };

/** The three suffixes that change something other than the cockpit's own state: the diff's pin, a dialog, a
 *  row leaving the crew. Null for the rest, which `CHANGES` answers. */
const otherCommands = (intent: Intent, c: Surface): readonly Command[] | null =>
  intent.kind === 'diff' ? diffCommands(c) : intent.kind === 'open' ? openCommands(intent.what, c) : intent.kind === 'dismiss' ? dismissCommands(c) : intent.kind === 'rename' ? renameCommands(c) : intent.kind === 'checkout' ? checkoutCommands(c) : intent.kind === 'back' ? backCommands(c) : intent.kind === 'filter' ? filterCommands(c.ui, { x: 9, y: (headerRowsAt(c.screenRows)[1] ?? 1) + 1 }) : null;

/** The chords that shape a tab's panes, which the Briefy tab does not have: its work area is the conversation,
 *  whole, and it stays whole. Each says so and names where panes are, rather than doing nothing (§6, R27). */
const SHAPES_PANES: ReadonlySet<Intent['kind']> = new Set(['zoom', 'split', 'close', 'swap']);
const briefyRefusal = (intent: Intent, c: Surface): readonly Command[] | null => {
  const shaping = SHAPES_PANES.has(intent.kind) || (intent.kind === 'mode' && intent.mode === 'resize');
  return c.ui.cockpit.front && shaping ? [{ type: 'say', text: 'the Briefy tab is the conversation, whole — ^A c opens a tab for panes' }] : null;
};

export const prefixCommands = (key: PrefixKey, c: Surface): readonly Command[] => {
  const clear: Command = { type: 'patch', patch: { prefix: false } };
  const sized = sizeCommands(key, c);
  if (sized !== null) return [clear, ...sized];
  const input = key.input;
  // `^A ^A` is the literal: the editor gets its start-of-line back, which is what taking the chord borrowed.
  // The bare `a` never reaches here — `keymap.ts`'s `armed` answers it, because attaching needs the selection.
  if (input === LITERAL && key.ctrl) return [clear, { type: 'edit', action: { type: 'home' } }];
  const intent = suffix(input, whereOf(c));
  // A chord that reaches nothing must say so: a swallowed suffix is indistinguishable from a broken prefix,
  // which is exactly how `^A a` read while it was answering the wrong thing (§6, R27).
  if (intent === null) return [clear, { type: 'say', text: `^A ${input} is not a cockpit chord — ^A ? lists them` }];
  const other = otherCommands(intent, c) ?? briefyRefusal(intent, c);
  if (other !== null) return [clear, ...other];
  const change = CHANGES[intent.kind];
  if (change === undefined) return [clear];
  return [clear, ...changed(intent, c, change(intent, c.ui.cockpit, workRect(c)))];
};

/** The cockpit a chord made, put on screen: a tab brought to the front may be a room to go into, and a mode says
 *  how to leave it. */
const changed = (intent: Intent, c: Surface, cockpit: Cockpit): readonly Command[] => {
  if (intent.kind === 'tab' || intent.kind === 'goto') return broughtTo(c, cockpit);
  const said = intent.kind === 'mode' && cockpit.mode !== 'keys' ? [{ type: 'say' as const, text: `${cockpit.mode} mode — arrows or h j k l, esc leaves` }] : [];
  return [{ type: 'patch', patch: { cockpit } }, ...said];
};

/** The panes as they are on screen, for the directions. */
const whereOf = (c: Surface): Where => {
  const tab = tabOf(c.ui.cockpit);
  return {
    // The Briefy tab holds no pane of its own to walk to: its conversation is the dock, and Tab reaches the board.
    rects: c.ui.cockpit.front ? [] : paneRects(drawnTree(tab), workRect(c)),
    focused: tab.focused,
    collapsed: c.ui.cockpit.collapsed,
    diff: sizedOf(c.ui, c.columns).diff,
  };
};

/** In `resize` or `copy` mode a direction is not a focus move: it is the mode's own. One place decides, so the
 *  mode cannot mean one thing to the keymap and another to the pointer. */
export const modeKeys = (c: Surface, dir: 'h' | 'j' | 'k' | 'l', panes: PaneRoom): readonly Command[] => {
  const was = c.ui.cockpit;
  if (was.mode === 'resize') return [{ type: 'patch', patch: { cockpit: resize(was, dir) } }];
  if (was.mode === 'copy') return [{ type: 'patch', patch: { cockpit: scrolled(was, dir === 'k' ? 1 : dir === 'j' ? -1 : 0, panes) } }];
  return [];
};

/** `/repo add <path>`: what the folder picker types for you when you choose one. */
export const ADD_FOLDER = '/repo add ';

/** Where the keys go back to when a worker gives them up: the composer, which is the cockpit's own line. */
const keysBack = (): Focus => 'input';

/** Attached to a real terminal: every key is the worker's, as the bytes a terminal would send — the vendor's
 *  own ^C, ^L, ⇧⇥ and the rest reach it, encoded the way its program asked (`key-bytes.ts`). **Esc is the
 *  program's too** (the owner, 2026-09-26: Esc behaves as in the vendor's own CLI, "because people are habituated
 *  with that"): it interrupts there, and Esc Esc is its own. Only ^Q stays ours; it gives the keys back — or the
 *  chord `keys.json` binds to leave, for a program that needs its ^Q (rooms P1b, task row 4). */
export const ptyKeys = (c: KeyContext): readonly Command[] => {
  if (leaves(c)) return detach(c.ui.attached);
  const bytes = keyBytes(c.input, c.key, c.named ?? '', c.attachedKeys ?? 0);
  return c.ui.attached === null || bytes === '' ? [] : [{ type: 'call', method: 'task.keys', params: { taskId: c.ui.attached, bytes } }, ...typed(c)];
};

/** `^Q` — or the chord `keys.json` binds to leave: the one key a terminal whose keys you hold never gets. */
export const leaves = (c: KeyContext): boolean => c.key.ctrl && c.input === (c.ui.leave ?? LEAVE);

/** How often the time you typed is kept: the breakpoint reads it in seconds, and a patch is a change of state. */
const TYPED_EVERY_MS = 1000;

/** A key you typed into the terminal you hold: the lines a room said you missed go at the first, and the time is kept
 *  — once a second at most — for the breakpoint inbox (`breakpoint.ts`). */
export const typed = (c: KeyContext): readonly Command[] => {
  const away = (c.ui.away ?? null) !== null;
  const late = c.now - (c.ui.typedAt ?? 0) >= TYPED_EVERY_MS;
  return away || late ? [patch({ ...(late ? { typedAt: c.now } : {}), ...(away ? { away: null } : {}) })] : [];
};

/** The dialogs Esc closes, innermost first: one field each, and closing one is setting it back to null — the box an
 *  act that cannot be undone asks first (task row 74) is closed as its `No`. The browser is not among them — it answers Esc itself, because Esc there gives its *filter* up first (§C11). */
const CLOSES: readonly (keyof Pick<Ui, 'confirm' | 'newTask' | 'rowMenu' | 'settings' | 'timeline' | 'selection'>)[] = ['confirm', 'newTask', 'rowMenu', 'settings', 'timeline', 'selection'];

/** What closing one patches: null — except the settings dialog, which gives up what is typed into it before it
 *  gives itself up, a ceiling half typed and then a search (`settings-keys.ts settingsBack`). */
const closing = (ui: Ui, open: (typeof CLOSES)[number]): Partial<Ui> => {
  if (open === 'settings' && ui.settings !== null) return { settings: settingsBack(ui.settings) };
  // `+`'s worker panel gives itself up before the box does, the typed line kept (`capsule.ts`).
  return open === 'newTask' && ui.newPick?.panel !== undefined ? { newPick: shut(ui.newPick) } : { [open]: null };
};

/** The settings dialog's changes, said once as it closes — not at each step, which stacked a line per press. */
const closedSaid = (ui: Ui, open: (typeof CLOSES)[number]): readonly Command[] => {
  if (open !== 'settings' || ui.settings === null || settingsBack(ui.settings) !== null) return [];
  const said = changesSaid(ui.settings);
  return said === '' ? [] : [{ type: 'say', text: said }];
};

/** `^A a`: the worker you are on takes the keys, and every key after it is the worker's until `^Q` gives them
 *  back (`keymap-cockpit.ts`).
 *
 *  It is behind the prefix because it cannot be in front of it. As a bare letter guarded only by an empty draft
 *  it took **the first `a` of every message** — "add tests", "also…", "a bug in…" could not be typed at all —
 *  and there is no state in the cockpit where the composer does not have the keys, so no guard on a bare letter
 *  could have been right. The design system asks for `a` "with the pane focused"; the prefix is what focusing a
 *  pane means here, and the letter is kept. */
export const attachKey = (c: KeyContext): Command[] | null => {
  if (c.input !== 'a' || c.key.ctrl || c.key.meta) return null;
  // **What the focused pane is showing**, not `ui.selected` (§3: "`a` attach — also bare `a` with a worker pane
  // focused"). The two used to be the same fact; with panes they are not, and a pane can hold a worker the
  // selection has since let go of — which read as `^A a` doing nothing at all on a pane full of that worker.
  const taskId = workerInFront(c.ui.cockpit, c.ui.selected);
  if (taskId === null) return [{ type: 'say', text: 'this pane is not on a worker — click one in the sidebar first' }];
  const row = c.rows.find((r) => r.taskId === taskId);
  if (row === undefined) return [{ type: 'say', text: `#${taskId} is not a task this repo knows any more` }];
  const why = noTerminal(row, c.terminals);
  return why === null ? attachTo(taskId, c.ui.cockpit) : [{ type: 'say', text: why }];
};

/** **The terminal is opened on demand** (P1): a headless worker has none until this asks for one, on the session it
 *  is already having (`--resume`). The patch and the call go together — the pane draws Briefy's rows until the daemon
 *  answers with a screen, and the keys are the worker's from the first byte. Going in folds the chat: the terminal
 *  gets its height back, the one an answer you read after `^Q` opened took. */
export const attachTo = (taskId: string, cockpit: Cockpit): Command[] => [
  patch({ attached: taskId, selected: taskId, focus: 'pty', away: null, cockpit: { ...cockpit, dockCollapsed: true } }),
  { type: 'call', method: 'task.attach', params: { taskId } },
];

/** A tab brought to the front by a chord: a room's tab is the room, as a click on it is (`held-clicks.ts`), so the keys
 *  go into its CLI and not to a composer drawn under it (the owner, 2026-10-01). Any other tab is only shown. */
const broughtTo = (c: Surface, cockpit: Cockpit): readonly Command[] => {
  const room = tabOf(cockpit).id === tabOf(c.ui.cockpit).id && cockpit.front === c.ui.cockpit.front ? null : workerOfTab(cockpit);
  const row = room === null ? undefined : c.rows?.find((r) => r.taskId === room);
  return room !== null && row?.room === true && noTerminal(row, c.terminals ?? []) === null ? attachTo(room, cockpit) : [{ type: 'patch', patch: { cockpit } }];
};

/** Why `^A a` cannot take this row's terminal, or null where it can. A finished worker has no terminal left, and
 *  `effects.ts` detaches you from one the moment it stops: attaching to it "worked" and was undone on the next pass,
 *  silently — the key did nothing and said nothing (R27, the hand drive). **A room's stays open** through its `/done`
 *  (rooms P1b), and a room is its own terminal whatever its CLI's workers are — the other CLI's run headless (task
 *  row 5). */
const noTerminal = (row: KeyContext['rows'][number], terminals: readonly string[]): string | null => {
  const room = row.room === true;
  if (row.state !== 'running' && !(room && row.state === 'done')) return `#${row.taskId} has finished — its terminal is gone; the pane still has what it did`;
  return room || terminals.includes(row.adapter) ? null : `#${row.taskId} has no terminal to attach to`;
};

/** Giving the keys back closes the terminal too (P1): it was opened for you, and a vendor CLI left running on a
 *  worker's session behind a pane nobody is looking at is a second worker in that worktree. */
export const detach = (taskId: string | null): readonly Command[] => [
  { type: 'patch', patch: { focus: keysBack(), attached: null, away: null } },
  ...(taskId === null ? [] : [{ type: 'call' as const, method: 'task.detach', params: { taskId } }]),
];

/** The worker steps aside: the keys come back, the card is put down, and the vendor's terminal — opened only
 *  because you attached (P1) — is closed with it. */
const steppedAside = (c: KeyContext): readonly Command[] => [
  { type: 'patch', patch: { attached: null, answering: null, ...(c.focus === 'pty' ? { focus: 'input' } : {}) } },
  ...(c.ui.attached === null ? [] : [{ type: 'call' as const, method: 'task.detach', params: { taskId: c.ui.attached } }]),
];

/** Esc with nothing typed: the worker steps aside, then the selection is let go — one key, one step out. */
export const cockpitEscape = (c: KeyContext): readonly Command[] | null => {
  // Esc always goes back exactly one level and never closes the app (§6). The order is the order things were
  // opened in: a dialog, then a mode, then a draft, then the worker, then the selection.
  // The browser answers Esc itself: there it gives the **filter** up before it gives the dialog up, and a filter
  // you cannot clear is a list you cannot get back (§C11). Without this the key never reached it — `escapeKey`
  // runs before `dialogKey` — and a filtered browser could only be closed (found by driving it, R27).
  const browse = browseCommands(c);
  if (browse !== null) return browse;
  const open = CLOSES.find((field) => (c.ui[field] ?? null) !== null);
  if (open !== undefined) return [{ type: 'patch', patch: closing(c.ui, open) }, ...closedSaid(c.ui, open)];
  if (c.ui.cockpit.mode !== 'keys') return [{ type: 'patch', patch: { cockpit: { ...c.ui.cockpit, mode: 'keys' } } }];
  // The board gave the keys a level of their own (2026-09-24): Esc hands them back to the chat, draft and all.
  if (boardHasKeys(c)) return leaveBoard(c);
  if (c.editor.text !== '') return null;
  if (c.ui.attached !== null || c.ui.answering !== null) return steppedAside(c);
  // **The offer's `Not now  esc` before the selection** (walk 7, 2026-11-29: Esc on "Resume #10?" let a task's tab go and
  // the card stayed): the card drawn under the reply says Esc puts it away, so Esc does that first (`turnEscape`).
  if (offerKeys(c)) return null;
  return selectionEscape(c);
};

/** The last level out: on a worker's tab, the tab itself — Esc goes to the Briefy tab (`?`: "Esc — back one level"),
 *  the task still lit on its board, never the tab emptied of its worker (walk 3: a pane of nothing no key left); on the
 *  Briefy tab, the selection is let go. */
const selectionEscape = (c: KeyContext): readonly Command[] | null => {
  if (!c.ui.cockpit.front && (c.ui.selected !== null || workerOfTab(c.ui.cockpit) !== null)) return [{ type: 'patch', patch: { cockpit: { ...c.ui.cockpit, front: true }, repoAt: null, choice: 0 } }];
  return c.ui.selected !== null || c.ui.repoAt !== null ? [{ type: 'patch', patch: { selected: null, repoAt: null, choice: 0 } }] : null;
};

/** **Enter with nothing typed** sends what the empty composer offers, and is the submit it always was where it offers
 *  nothing (null): the call the pointer rests on opens or shuts — the press a click would be (T18 rows 2–3) — the
 *  welcome card's default is its dry run (task row 54), and the option you walked to on an offer is taken. **A guess at
 *  your next line is never sent by Enter alone** (the owner, 2026-11-12): Tab takes it into the line, and Enter sends
 *  the line. A popup takes Enter for itself. */
export const emptyEnter = (c: Pick<KeyContext, 'editor' | 'popup' | 'ui' | 'focus' | 'busy' | 'chips'>): Command[] | null => {
  if (c.editor.text !== '' || c.popup !== null) return null;
  if (c.ui.hover?.hit?.kind === 'call') return [{ type: 'press-hovered' }];
  if (c.ui.welcome !== null) return [{ type: 'tour', action: 'start' }];
  return decisionEnter(c);
};

/** **Tab with nothing to complete** (§6): the keys move to the next region on screen — each pane of the work area, then
 *  the diff pane where there is one, which could otherwise be reached only with the mouse. On a line that will be kept as
 *  a rule it moves where that rule holds instead — this project, every project, the team — by writing the words at the
 *  line's end (task row 93, `rule-draft.ts`), the words a phone or a script would say. */
export const tabKey = (c: KeyContext): Command[] => {
  // The guess at your next line, drawn in the empty composer, is what Tab takes first (task row 96): into the draft,
  // to send as it is or to change.
  if (c.editor.text === '' && typeof c.guess === 'string') return [{ type: 'edit', action: { type: 'set', text: c.guess } }];
  if (typingRule(c.editor.text)) return [{ type: 'edit', action: { type: 'set', text: nextPlace(c.editor.text, c.ui.rulesFresh ?? DEFAULT_FRESH) } }];
  return [patch({ cockpit: focusPane(c.ui.cockpit, nextRegion(c.ui.cockpit, { diff: sizedOf(c.ui, c.columns).diff, dock: c.ui.cockpitAt.dock })) })];
};
