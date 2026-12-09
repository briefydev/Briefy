// A row's items and actions, and its board-pane sheet. The sheet follows the native context-menu grouping and
// inset labels; shared palette grounds supply its depth. Drawing and input share the grouped action indices.
import { FILTER_LABELS, FILTER_OPTIONS, type CrewFilter } from './sidebar-crew.js';
import type { BoardKind } from './board-model.js';
import { c, unbold, widthOf, type Cell, type Ink } from '../paint/model.js';
import { clipWords } from '../paint/lay.js';
import { surfaceBackground } from '../paint/paint.js';
import type { Look } from '../caps.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';
import { graphemes } from '../../engine/grid.js';
import { isControl } from '../../core/width.js';

/** What cannot be undone, so a box asks before it runs (task row 74, the owner: "if the action is not revertable we
 *  double verify it from user through a modal because someone may have clicked it accidentally"). A merge lands on
 *  your branch, a pull request pushes, a stop loses the work since the last checkpoint, a removal does not come back. */
export type AskKind = 'merge' | 'pr' | 'stop' | 'remove';

/** The forms a row opens in the client's own box: the switch picker, your name for the task, words to tell it, and the
 *  branch it lands on (task row 123). */
type RowForm = 'switch' | 'rename' | 'tell' | 'into';

/** The client's own acts a board row offers: its task opened, its card brought up, its checkout in your editor (`^A o`),
 *  its branch or its pull request's link to the clipboard, the pull request in your browser. */
type ClientAct = 'open' | 'changes' | 'answer' | 'editor' | 'branch' | 'link' | 'browser';

/** One item of a row's menu: a line the router answers, a call to the daemon, or an act of the client's own. A call is
 *  its own kind because pausing and stopping are **acts**, and the daemon's own sentence about them belongs in the
 *  corner, not in the middle of a conversation you were not having (§7). */
export type RowMenuItem = {
  readonly label: string;
  /** It needs a worker that runs: an ended row's menu leaves it out, since it could only be refused (row 68). */
  readonly live?: true;
  /** Its words on an ended row, where the label would say something the worker no longer does. */
  readonly over?: string;
  /** Its words in full-auto, where taking it overrules a hold full-auto made on purpose (`disposition.ts disposeOf`). */
  readonly auto?: string;
  /** It cannot be undone: the box asks first. */
  readonly asks?: AskKind;
} & (
  | { readonly run: string; /** It needs a word of yours: the line is left to finish rather than run. */ readonly finish?: true; /** What the room echoes instead of the line, when the line is a path nobody typed. */ readonly said?: (name: string) => string }
  | { readonly call: string }
  /** A form of the client's own about the row: the switch picker (task row 50), and the box asking your name for it or
   *  words to tell it (task row 113) — `^A ,` opens the name's box too — where a half-written line was left before. */
  | { readonly form: RowForm }
  | { readonly act: ClientAct }
);

/** The items both menus share, so a worker's row and its board row say one thing one way. `pause` and `stop`
 *  are the **same calls the keys make** (`AGENT_KEYS`, R7); they used to be `/pause 58` and `/kill 58` typed as lines,
 *  which ran a turn, printed into the transcript and threw you off the very worker the menu was opened on. */
const DIFF: RowMenuItem = { label: 'diff', act: 'changes' };
// An ended agent is let go (`rooms.ts` "not an agent here") and an ended task has no lease ("not running").
const TELL: RowMenuItem = { label: 'tell', live: true, form: 'tell' };
const PAUSE: RowMenuItem = { label: 'pause', live: true, call: 'task.pause' };
const STOP: RowMenuItem = { label: 'stop', live: true, call: 'task.kill', asks: 'stop' };
// Last, as the repo menu's own last item is: the one that changes something. A finished row stays in the crew until
// this (row 20, the owner: "it should be there until a user removes it, that's the whole point, since each worker has
// a diff"); the daemon refuses it for a live row and says why.
const REMOVE: RowMenuItem = { label: 'remove from the crew', call: 'task.remove', asks: 'remove' };
const OPEN: RowMenuItem = { label: 'open it', act: 'open' };
const EDITOR: RowMenuItem = { label: 'open in editor', act: 'editor' };
const BRANCH: RowMenuItem = { label: 'copy branch name', act: 'branch' };
// Where it lands when you merge it (task row 123): your rule's, else the branch your checkout was on, until you say.
const INTO: RowMenuItem = { label: 'land it on another branch', form: 'into' };

/** What a right click offers on a sidebar row (§3). herdr's own menu is Rename · Close · New worktree · Open
 *  worktree; ours offers what this cockpit can actually do to that row, and every item is something the client
 *  or the router already has — a menu that offers something nothing answers is a worse menu than a shorter one. */
export const ROW_MENU: Readonly<Record<'repo' | 'worker', readonly RowMenuItem[]>> = {
  repo: [
    { label: 'open this repo here', run: '/repo ' },
    { label: 'what has changed in it', run: '/repo' },
    // `/cost` was cut and folded into `/status` and the right of the action bar (pass 4 §1). A menu item that
    // runs a command the registry no longer has is the dead end this pass exists to remove — and the row menu
    // is the one place a person reaches a command without typing it, so nothing here may name a gone one.
    { label: 'what it has cost', run: '/status' },
    // Last, and the only one on this menu that changes anything: the row leaves briefy and the folder is left
    // exactly where it is (E7). The daemon raises a card before any of it happens, so the menu item is the line
    // and nothing more — this menu never decides, it only asks — and no box of ours asks a second time.
    { label: 'remove from briefy', run: '/repo remove ', said: (name) => `remove ${name} from briefy` },
  ],
  worker: [
    { label: 'what it is doing', over: 'what it did', run: '/trace ' },
    DIFF,
    TELL,
    { label: 'rename it', form: 'rename' },
    // Row 50: another model and effort — the same provider live on its session, another at its checkpoint.
    { label: 'switch model and effort', live: true, form: 'switch' },
    PAUSE,
    STOP,
    REMOVE,
  ],
};

/** What a right click offers on a row of the board (task row 74, the owner: "think from a developer's perspective" →
 *  "we shouldnt give option which wont be used"). The first item is the move the row waits on — the reply's own chip
 *  (`offer.ts forTask`) — then what you look at before you decide, then what steers it, and what changes something
 *  last. A left click already opens the row, so only a running row, where opening is how you watch, offers it again;
 *  rename and the model switch stay on the sidebar's menu, where a worker is managed. */
export const BOARD_MENU: Readonly<Record<BoardKind, readonly RowMenuItem[]>> = {
  // A worker stopped on your card: the card, what it changed so far to answer it by, and the stop.
  answer: [{ label: 'answer it', act: 'answer' }, DIFF, STOP],
  // One of your own agents asking in its own CLI (task row 80): what it asks is on its screen, so opening it is answering.
  asks: [OPEN, DIFF, STOP],
  // Finished and waiting on you: land it, or check it first — read, run by hand in your editor, or check the branch out
  // — or send it for a person's review on GitHub instead.
  merge: [{ label: 'merge it', auto: 'merge anyway', run: '/merge ', asks: 'merge' }, DIFF, INTO, { label: 'open a pull request', run: '/pr ', asks: 'pr' }, EDITOR, BRANCH, REMOVE],
  failed: [{ label: 'try again', run: '/resume ' }, { label: 'why it failed', run: '/report ' }, EDITOR, REMOVE],
  resume: [{ label: 'continue it', run: '/resume ' }, DIFF, STOP],
  working: [OPEN, DIFF, TELL, INTO, PAUSE, STOP],
  // Its merge in the merge queue: what landing it changes, and the branch — the queue lands it or says why not.
  landing: [OPEN, DIFF, BRANCH],
  // …and one at rest on its prompt: yours to write to, as while it works.
  turn: [OPEN, DIFF, TELL, INTO, PAUSE, STOP],
  // A task still waiting for its slot has no worker yet: stopping it takes it out of the queue (`tasks.ts kill`).
  starting: [OPEN, { label: 'cancel it', call: 'task.kill', asks: 'stop' }],
  stopping: [OPEN, DIFF],
  // An agent whose CLI ended (task row 80): opening it opens its CLI again on its own session.
  closed: [OPEN, DIFF, STOP],
  queued: [{ label: 'cancel it', call: 'task.kill', asks: 'stop' }],
  pr: [{ label: 'open in browser', act: 'browser' }, { label: 'copy link', act: 'link' }, BRANCH],
  // A card no task's row carries (`board-goals.ts`): answered in the chat, where it is — the row's ⏎ goes there.
  card: [{ label: 'answer it', act: 'answer' }],
  // A goal its planner is on: nothing of it runs yet, so dropping it is all there is to do.
  planning: [{ label: 'drop the goal', run: '/kill ', asks: 'stop' }],
  // A goal done and waiting on your merge: land it, or read what it changes first.
  ready: [{ label: 'merge it', auto: 'merge anyway', run: '/merge ', asks: 'merge' }, { label: 'diff', run: '/diff ' }],
};

/** What a menu is open on: a sidebar row by its place in the list the sidebar drew, or a board row by its key — a
 *  task's id, `#N` for a pull request — and the kind it had when the menu opened, so the items cannot change under the
 *  pointer when the row moves on. */
export type RowMenuOn = { readonly kind: 'crewFilter'; readonly selected: CrewFilter | null } | { readonly kind: 'repo' | 'worker'; readonly index: number; /** A worker row whose task has ended: the menu offers no pause or stop. */ readonly ended?: true } | { readonly kind: 'board'; readonly key: string; readonly of: BoardKind; /** What its own words say a resume of it needs (`words.ts resumeHold`); absent where a plain one may start. */ readonly hold?: 'word' | 'none' };
/** …where the pointer opened it, and the item the bar is on. */
export type RowMenuAt = RowMenuOn & {
  readonly x: number; readonly y: number; readonly at: number;
  /** Closing a Board merge's menu also discards the action awaiting approval. */
  readonly confirm?: Confirm;
};

/** The states a worker's task is over in: nothing left to pause or stop (`harness/crew.ts OVER`). */
const ENDED: ReadonlySet<string> = new Set(['done', 'merged', 'failed']);

/** What a menu opened on a row in `state` carries: `ended` where its task is over. */
export const endedMenu = (state: string | undefined): { readonly ended?: true } => (state !== undefined && ENDED.has(state) ? { ended: true } : {});

/** The items a row's menu offers: an ended worker's leave out what needs it running, which could only be refused —
 *  `stop` on a stopped row was `rejected: task #N is already failed; nothing to stop` (the owner, 2026-10-05), and
 *  `tell` and `switch model and effort` were the same dead end (row 68). */
export const rowMenuItems = (on: RowMenuOn): readonly RowMenuItem[] => {
  if (on.kind === 'crewFilter') return FILTER_OPTIONS.map((filter) => ({ label: `${filter === on.selected ? '✓' : ' '} ${filter === null ? 'All' : FILTER_LABELS[filter]}`, run: '' }));
  if (on.kind === 'board') return on.hold === undefined ? BOARD_MENU[on.of] : heldItems(BOARD_MENU[on.of], on.hold);
  return on.kind === 'worker' && on.ended === true ? ROW_MENU.worker.filter((item) => item.live !== true) : ROW_MENU[on.kind];
};
/** **No bare resume under a row the door refuses one** (the fourth walk, 2026-11-29: `try again` under a task its checks
 *  ended ran a `/resume` that was refused): one waiting on your word leaves `/resume N ` on the line for it, as the
 *  board's `t` does (`keymap-board.ts resumed`); one nothing carries on offers no resume at all. */
const WITH_WORDS: RowMenuItem = { label: 'resume with your words', run: '/resume ', finish: true };
const heldItems = (items: readonly RowMenuItem[], hold: 'word' | 'none'): readonly RowMenuItem[] =>
  items.flatMap((item) => ('run' in item && item.run === '/resume ' ? (hold === 'word' ? [WITH_WORDS] : []) : [item]));

/** Board merges retain their sheet for inline approval; other risky actions use the existing box. */
export const boardMerge = (menu: RowMenuOn, item: number): boolean => menu.kind === 'board' && rowMenuItems(menu)[item]?.asks === 'merge';

/** The same two calls as a room hears them (2026-10-05): a room has no turn to stop at, so `task.pause` closes its CLI
 *  with its session kept for the next opening, and `task.kill` is the close for good (`room-controls.ts roomsFirst`). */
const ROOM_WORDS: Readonly<Record<string, string>> = { 'task.pause': 'close', 'task.kill': 'stop for good' };

/** One item's words as drawn: an ended row's say what its worker did, a room's what its calls do to a room, and in
 *  full-auto a merge says it overrules the hold. */
const labelOf = (item: RowMenuItem, on: { readonly room: boolean; readonly ended: boolean; readonly auto: boolean }): string => {
  if (on.ended && item.over !== undefined) return item.over;
  if (on.auto && item.auto !== undefined) return item.auto;
  return on.room && 'call' in item ? (ROOM_WORDS[item.call] ?? item.label) : item.label;
};

/** The menu's words as drawn. The items, and what each runs, are one. */
export const rowMenuLabels = (menu: RowMenuOn, on: { readonly room: boolean; /** The dial is on full-auto. */ readonly auto?: boolean }): readonly string[] =>
  rowMenuItems(menu).map((item) => labelOf(item, { room: on.room, ended: menu.kind === 'worker' && menu.ended === true, auto: on.auto === true }));

/** What picking an item actually does: a line, with the row it was opened on filled in — one that still needs a word
 *  of yours is **left on the line to finish** rather than run half-written — a call about that row, or an act of the
 *  client's own. `asks` is the box that comes first, about the task it names. A row that names nothing (a repo the
 *  list has not answered for yet) does nothing at all. */
export type RowMenuAct = (
  | { readonly kind: 'form'; readonly form: RowForm; readonly taskId: string; /** Asked again once the form is taken: the merge box a branch was changed from (task row 123). */ readonly then?: RowMenuAct }
  | { readonly kind: 'line'; readonly text: string; readonly finish: boolean; /** What the room shows for it — the line itself, unless the item says otherwise. */ readonly shown: string }
  | { readonly kind: 'call'; readonly method: string; readonly taskId: string }
  | { readonly kind: 'open'; readonly taskId: string }
  | { readonly kind: 'answer'; readonly taskId: string }
  | { readonly kind: 'editor'; readonly taskId: string }
  | { readonly kind: 'copy'; readonly text: string; /** What was copied, as the corner says it. */ readonly what: string }
  | { readonly kind: 'browser'; readonly url: string }
) & { readonly asks?: { readonly kind: AskKind; readonly taskId: string } };

/** A pull request as the board draws it: what its menu copies and opens. */
type MenuPr = { readonly number: number; readonly url: string; readonly branch: string };

/** The rows a menu can be opened on, as the sidebar and the board drew them. */
type MenuFrom = {
  readonly repos: readonly { readonly repo: string; readonly name: string }[];
  readonly workers: readonly { readonly taskId: string }[];
  /** A task's branch, '' where it has none yet: what `copy branch name` copies. */
  readonly branchOf?: (taskId: string) => string;
  readonly prs?: readonly MenuPr[];
};

export const rowMenuAct = (menu: RowMenuOn, item: number, from: MenuFrom): RowMenuAct | null => {
  if (menu.kind === 'crewFilter') return null;
  const chosen = rowMenuItems(menu)[item];
  if (chosen === undefined) return null;
  return menu.kind === 'board' ? boardAct(chosen, menu, from) : sidebarAct(chosen, menu, from);
};

/** A sidebar row acts by what the list drew at its place. A repo row acts by its **path**: two rows named `f2` under
 *  Documents and Desktop are two repos, and the daemon's `/repo remove f2` could only answer "2 repos are named f2"
 *  for the very row you opened (2026-09-15). */
const sidebarAct = (chosen: RowMenuItem, menu: Exclude<RowMenuOn, { readonly kind: 'board' | 'crewFilter' }>, from: MenuFrom): RowMenuAct | null => {
  const repo = from.repos[menu.index];
  const row = (menu.kind === 'repo' ? repo?.repo : from.workers[menu.index]?.taskId) ?? '';
  if ('act' in chosen) return row === '' ? null : clientAct(chosen.act, row, { pr: undefined, branch: '' });
  return asked(actOf(chosen, row, repo?.name ?? row), chosen, row);
};

/** A board row acts by its key: a task's id, or a pull request found by its `#N`. */
const boardAct = (chosen: RowMenuItem, menu: Extract<RowMenuOn, { readonly kind: 'board' }>, from: MenuFrom): RowMenuAct | null => {
  if (!('act' in chosen)) return asked(actOf(chosen, menu.key, menu.key), chosen, menu.key);
  const pr = menu.of === 'pr' ? from.prs?.find((p) => `#${String(p.number)}` === menu.key) : undefined;
  return clientAct(chosen.act, menu.key, { pr, branch: pr?.branch ?? from.branchOf?.(menu.key) ?? '' });
};

const clientAct = (act: ClientAct, key: string, o: { readonly pr: MenuPr | undefined; readonly branch: string }): RowMenuAct | null => {
  if (act === 'changes') return { kind: 'open', taskId: key };
  if (act === 'open' || act === 'answer' || act === 'editor') return { kind: act, taskId: key };
  if (act === 'branch') return o.branch === '' ? null : { kind: 'copy', text: o.branch, what: 'the branch name' };
  if (o.pr === undefined) return null;
  return act === 'link' ? { kind: 'copy', text: o.pr.url, what: `the link to ${key}` } : { kind: 'browser', url: o.pr.url };
};

/** The box an item that cannot be undone asks first, about the task it acts on. */
const asked = (act: RowMenuAct | null, chosen: RowMenuItem, taskId: string): RowMenuAct | null => (act === null || chosen.asks === undefined ? act : { ...act, asks: { kind: chosen.asks, taskId } });

/** A line with its row filled in: one left to finish ends in the space your words start after. */
const filledIn = (chosen: { readonly run: string; readonly finish?: true }, subject: string): string => `${chosen.run}${subject}${chosen.finish === true ? ' ' : ''}`;
const actOf = (chosen: Exclude<RowMenuItem, { readonly act: ClientAct }>, subject: string, name: string): RowMenuAct | null => {
  if ('call' in chosen) return subject === '' ? null : { kind: 'call', method: chosen.call, taskId: subject };
  if ('form' in chosen) return subject === '' ? null : { kind: 'form', form: chosen.form, taskId: subject };
  const needs = chosen.run.endsWith(' ');
  if (needs && subject === '') return null;
  const text = needs ? filledIn(chosen, subject) : chosen.run;
  return { kind: 'line', text, finish: chosen.finish === true, shown: chosen.said === undefined ? text : chosen.said(name) };
};

/** The box an item that cannot be undone opens (task row 74): what it says, and what `yes` runs — the act exactly as it
 *  was resolved when you picked it, so a list that moves while the box is up cannot point it at another row. The bar
 *  starts on `no`: a second stray click or Enter keeps everything as it was, as the reference CLI's own risky question
 *  puts its `No` first. */
export type Confirm = {
  readonly act: RowMenuAct;
  /** `stop #N`: the edge of the box. */
  readonly title: string;
  /** What cannot be undone, in the warn ink under the title. */
  readonly risk: string;
  /** The task's own words: which work this is, so a click on the wrong row is seen for what it was. */
  readonly about: string;
  readonly question: string;
  readonly no: string;
  readonly yes: string;
  /** A third answer, after `yes`: another act in its place — the merge's "land it on another branch", whose box asks this
   *  one again once the branch is changed (task row 123). */
  readonly other?: { readonly label: string; readonly act: RowMenuAct };
  /** The answer the bar is on: 0 `no`, 1 `yes`, 2 the other. */
  readonly at: number;
};
/** The answers, in the order they are drawn and numbered. */
export const CONFIRM_NO = 0;
export const CONFIRM_YES = 1;
export const CONFIRM_OTHER = 2;

/** The commands a menu leaves for the engine: an item taken, the board's lit row's menu opened from the keys, and the
 *  act the box was said yes to. */
export type MenuCommand = { readonly type: 'row-menu'; readonly menu: RowMenuOn; readonly item: number } | { readonly type: 'board-menu' } | { readonly type: 'menu-act'; readonly act: RowMenuAct };

/** Already-held display facts only: drawing never fetches a task, branch or review. `at` is the original item
 *  index, not its grouped position. A null menu is the explicit empty state. `clickedRow` is inside the pane. */
export type RowMenuSheet = {
  readonly menu: RowMenuOn | null;
  readonly caption: string;
  readonly clickedRow: number;
  readonly at: number;
  readonly into: string;
  readonly room?: boolean;
  readonly auto?: boolean;
  /** Blockers or a failed check make the merge an override, just as full-auto does today. */
  readonly blocked?: boolean;
  /** The caller holds the existing merge confirmation; replace its item without adding another question. */
  readonly confirming?: boolean;
};

/** Absolute sheet bounds and original action indices, one per drawn row; padding and captions have no pick. */
type RowMenuDrawing = { readonly rect: Rect; readonly picks: readonly (number | null)[]; readonly start: number };
type SheetLine = { readonly label: string; readonly ink: Ink; readonly pick: number | null; readonly key: string; readonly confirming?: boolean };
const SHEET_WIDTH = 40;
const SHEET_INSET = 6;
const SHEET_SIDES = 2;
const SHEET_HEAD = 3;
const REMOVE_GROUP = 2;
const WHITE = 255;
const HEX = 16;
const HEX_PAIR = 2;
const SHEEN = 0.03;
const EMPTY_ACTIONS = 'No actions available';
const EMPTY_LINE: SheetLine = { label: '', ink: 't3', pick: null, key: '' };

const sheetGroup = (item: RowMenuItem): number => {
  if ('call' in item && item.call === 'task.remove') return REMOVE_GROUP;
  return item.asks === 'merge' || item.asks === 'pr' || ('form' in item && item.form === 'into') ? 0 : 1;
};
export const rowMenuItemKey = (item: RowMenuItem): string => {
  if ('run' in item) return item.run === '/merge ' ? 'm' : item.run === '/diff ' ? 'd' : '';
  if ('act' in item) return item.act === 'changes' ? 'd' : item.act === 'editor' ? 'o' : item.act === 'branch' ? 'b' : '';
  return '';
};
const mergeQuestion = (v: RowMenuSheet): string => `Merge into ${v.into}${v.blocked === true || v.auto === true ? ' anyway' : ''}?`;
const sheetItem = (item: RowMenuItem, pick: number, v: RowMenuSheet): SheetLine => {
  const merging = item.asks === 'merge';
  const confirming = merging && v.confirming === true;
  const label = labelOf(item, { room: v.room === true, ended: v.menu?.kind === 'worker' && v.menu.ended === true, auto: v.auto === true || v.blocked === true });
  return {
    label: confirming ? mergeQuestion(v) : label === 'diff' ? 'changes' : label,
    ink: 't2',
    pick, key: confirming ? '⏎ yes · esc no' : rowMenuItemKey(item), confirming,
  };
};
/** Original action indices in drawing order, including the caption and gaps that input must skip. */
export const rowMenuPicks = (menu: RowMenuOn | null): readonly (number | null)[] => {
  const items = menu === null ? [] : rowMenuItems(menu);
  const ordered = items.map((item, pick) => ({ item, pick, group: sheetGroup(item) })).sort((a, b) => a.group - b.group);
  const picks: (number | null)[] = [null, null, null];
  for (const [i, entry] of ordered.entries()) {
    if (i > 0 && entry.group !== ordered[i - 1]?.group) picks.push(null);
    picks.push(entry.pick);
  }
  if (items.length === 0) picks.push(null);
  return [...picks, null];
};
const sheetLines = (v: RowMenuSheet): readonly SheetLine[] => {
  const items = v.menu === null ? [] : rowMenuItems(v.menu);
  return rowMenuPicks(v.menu).map((pick, i) => {
    const item = pick === null ? undefined : items[pick];
    if (pick !== null && item !== undefined) return sheetItem(item, pick, v);
    return { ...EMPTY_LINE, label: i === 1 ? v.caption : items.length === 0 && i === SHEET_HEAD ? EMPTY_ACTIONS : '' };
  });
};

export const rowMenuFits = (pane: Rect): boolean => pane.w > SHEET_SIDES && pane.h > 0;
const validateSheetPane = (canvas: Canvas, pane: Rect): void => {
  if (![pane.x, pane.y, pane.w, pane.h].every(Number.isSafeInteger)) throw new RangeError('Row menu coordinates must be integers');
  if (pane.x < 0 || pane.y < 0 || !rowMenuFits(pane) || pane.x + pane.w > canvas.cols || pane.y + pane.h > canvas.rows) throw new RangeError('Row menu pane is outside the canvas');
};
const validateSheetText = (v: RowMenuSheet): void => {
  if ([v.caption, v.into].some((text) => Array.from(text).some(isControl)) || v.into.trim() === '') throw new TypeError('Row menu text must be single-line and its target nonempty');
  if (v.confirming === true && (v.menu === null || rowMenuItems(v.menu)[v.at]?.asks !== 'merge')) throw new TypeError('Row menu confirmation must select a merge');
};
const validateSheet = (canvas: Canvas, pane: Rect, v: RowMenuSheet): void => {
  validateSheetPane(canvas, pane);
  if (![v.clickedRow, v.at].every(Number.isSafeInteger)) throw new RangeError('Row menu coordinates must be integers');
  if (v.clickedRow < 0 || v.clickedRow >= pane.h) throw new RangeError('Row menu clicked row is outside the pane');
  const count = v.menu === null ? 1 : rowMenuItems(v.menu).length;
  if (v.at < 0 || v.at >= count) throw new RangeError('Row menu selection is outside its items');
  validateSheetText(v);
};

/** A 3% white wash at the left, fading to the unmodified shared ground at the right. Never used below truecolor. */
const sheetSheen = (ground: string, column: number, width: number): string => {
  const alpha = SHEEN * (1 - column / Math.max(1, width - 1));
  return `#${(ground.slice(1).match(/../gu) ?? []).map((pair) => {
    const channel = parseInt(pair, HEX);
    return Math.round(channel + (WHITE - channel) * alpha).toString(HEX).padStart(HEX_PAIR, '0');
  }).join('')}`;
};
const sheetCells = (line: SheetLine, width: number, v: RowMenuSheet, look: Look): readonly Cell[] => {
  const picked = line.pick !== null && line.pick === v.at;
  const room = Math.max(0, width - SHEET_SIDES);
  const key = room > 0 ? clipWords(line.key, room) : '';
  const labelRoom = Math.max(0, room - widthOf(key) - (key === '' ? 0 : 1));
  const label = labelRoom > 0 ? clipWords(line.label, labelRoom) : '';
  const text = { ...c(picked ? 't1' : line.ink, label), paint: { bold: picked } };
  const cells = [c('plain', ' '), text, c('plain', ' '.repeat(Math.max(0, room - widthOf(label) - widthOf(key)))), unbold(c(line.confirming === true ? 't2' : 't3', key)), c('plain', ' ')];
  let column = 0;
  return cells.flatMap((cell) => graphemes(cell.text).map((text): Cell => {
    const bg = picked && look.depth === 'truecolor' ? { bg: sheetSheen(surfaceBackground('menu-pick', look) ?? '', column, width) } : {};
    column += widthOf(text);
    return { ...cell, text, surface: picked ? 'menu-pick' : 'menu', paint: { ...cell.paint, ...bg } };
  }));
};

/** The same viewport for drawing and pointer input; keyboard walking uses the full grouped picks. */
export const rowMenuLayout = (pane: Rect, v: RowMenuSheet): RowMenuDrawing => {
  const picks = rowMenuPicks(v.menu);
  const w = Math.min(SHEET_WIDTH, pane.w);
  const h = Math.min(picks.length, pane.h);
  const rect = { x: pane.x + pane.w - w - Math.min(SHEET_INSET, pane.w - w), y: pane.y + Math.min(v.clickedRow + 1, pane.h - h), w, h };
  const selected = v.menu === null ? SHEET_HEAD : picks.indexOf(v.at);
  const start = Math.max(0, Math.min(selected - h + 1, picks.length - h));
  return { rect, picks: picks.slice(start, start + h), start };
};

/** Draw only inside the supplied pane interior, keeping the walked item visible in short panes. */
export const drawRowMenu = (canvas: Canvas, pane: Rect, v: RowMenuSheet, look: Look): RowMenuDrawing => {
  validateSheet(canvas, pane, v);
  const drawing = rowMenuLayout(pane, v);
  const { rect, start } = drawing;
  const shown = sheetLines(v).slice(start, start + rect.h);
  for (const [i, line] of shown.entries()) {
    let x = rect.x;
    // put walks code points; glyph keeps the cluster measured above intact, including its joiners and marks.
    for (const cell of sheetCells(line, rect.w, v, look)) {
      canvas.glyph(x, rect.y + i, cell);
      x += widthOf(cell.text);
    }
  }
  return drawing;
};
