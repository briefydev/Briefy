// The keys of the 13.8 screens (§0e): the files screen, the graph, every repo, and a task replayed from the
// store. Pure, like the keymap that routes here: a keypress and the screen in, the commands out.
import type { FrontListResult } from '../core/rpc.js';
import { SHOWN_ROLES } from '../core/roles.js';
import { keyOffers, LOCAL_OFFER, localOffered, pickerBar, pickerRows, pickTarget, type PickerList } from './derive.js';
import { backToTask, taskModelPicker } from './task-setup.js';
import type { Command, Focus, KeyContext, Ui } from './keymap.js';
import { call, patch } from './keymap-cmd.js';
import { BINDINGS, OPTION_DIGITS, type Binding } from './keys.js';
import { placeOpen, placesOf } from './screens/keys.js';
import { searchAfterSlash, searchedPicker } from './picker-search.js';


/** The screens that share the tasks screen's family: `g` the graph, `r` every repo, `f` the files — the non-⌥ way
 *  to each, since `⌥E` is a dead key on macOS and every ⌥ chord owes an alias (§4a parity). Esc goes back. */
const SIBLINGS: Readonly<Record<string, Focus>> = { g: 'graph', r: 'repos', f: 'files' };
export const siblingKey = (c: KeyContext): Command[] | null => {
  const to = SIBLINGS[c.input];
  if (to === undefined || c.key.ctrl || c.key.meta) return null;
  if (to === c.focus) return [patch({ focus: 'agents', files: null })];
  // A screen with state of its own is opened *with* it: `f` used to change the focus and leave `files` null, so
  // the tree drew from nothing and the preview never asked for a file (R27 pass).
  return [patch({ focus: to, ...(to === 'files' ? { files: { query: '', index: 0, top: 0, from: c.focus } } : {}) })];
};

export const reposKey = (c: KeyContext): Command[] => {
  if (c.key.upArrow) return [patch({ repoIndex: Math.max(0, c.ui.repoIndex - 1) })];
  if (c.key.downArrow) return [patch({ repoIndex: c.ui.repoIndex + 1 })];
  // Enter: one session, every repo — this client moves to the row under the bar (17.1).
  if (c.key.return) return [{ type: 'attachRepo', index: c.ui.repoIndex }];
  return siblingKey(c) ?? [];
};

/** F1's cursor and scroll: ↑↓ move over the matches, PgUp/PgDn scroll the preview; null for any other key. */
const filesMove = (c: KeyContext, f: NonNullable<Ui['files']>): Command[] | null => {
  if (c.key.upArrow) return [patch({ files: { ...f, index: Math.max(0, f.index - 1), top: 0 } })];
  if (c.key.downArrow) return [patch({ files: { ...f, index: Math.min(Math.max(0, c.files.length - 1), f.index + 1), top: 0 } })];
  if (c.key.pageUp) return [patch({ files: { ...f, top: Math.max(0, f.top - PAGE) } })];
  return c.key.pageDown ? [patch({ files: { ...f, top: f.top + PAGE } })] : null;
};

/** F1: typing filters, ↑↓ move, PgUp/PgDn scroll the preview, Enter mentions the file under the cursor. */
export const filesKey = (c: KeyContext): Command[] => {
  const f = c.ui.files ?? { query: '', index: 0, top: 0, from: 'input' as const };
  const under = c.files[Math.max(0, Math.min(c.files.length - 1, f.index))];
  if (c.key.return) return under === undefined ? [] : [{ type: 'edit', action: { type: 'insert', text: `@${under} ` } }, patch({ focus: 'input', files: null })];
  const moved = filesMove(c, f);
  if (moved !== null) return moved;
  if (c.key.backspace || c.key.delete) return [patch({ files: { ...f, query: f.query.slice(0, -1), index: 0, top: 0 } })];
  return c.input === '' || c.key.ctrl || c.key.meta ? [] : [patch({ files: { ...f, query: f.query + c.input, index: 0, top: 0 } })];
};
const PAGE = 20;

/** Replaying a finished task on its own screen: ← → step through what it did, Home and End jump. */
const replayKey = (c: KeyContext, r: NonNullable<Ui['replay']>): Command[] | null => {
  if (c.key.leftArrow) return [patch({ replay: { ...r, at: Math.max(0, (r.at < 0 ? Number.MAX_SAFE_INTEGER : r.at) - 1) } })];
  if (c.key.rightArrow) return [patch({ replay: { ...r, at: r.at < 0 ? -1 : r.at + 1 } })];
  if (c.key.home) return [patch({ replay: { ...r, at: 0 } })];
  return c.key.end ? [patch({ replay: { ...r, at: -1 } })] : null;
};


/** Paging follows the window's height; the end keys name a choice without selecting its model. */
const pickerPage = (c: KeyContext, count: number): Command[] | null => {
  if (c.key.home) return [patch({ pick: 0 })];
  if (c.key.end) return [patch({ pick: count - 1 })];
  return c.key.pageUp || c.key.pageDown ? [{ type: 'scroll-modal', by: c.key.pageUp ? -1 : 1, unit: 'pages' }] : null;
};

/** Tab and ←→ move who the pick is for (16.5) across the `SHOWN_ROLES` tabs — briefy ·
 *  worker · reviewer — and the bar follows to the row that role has now; ↑↓ move the bar. Null for
 *  a key that takes rather than moves. */
const pickerMove = (c: KeyContext, list: FrontListResult, bar: number): Command[] | null => {
  // Until a front is chosen the picker is for you alone: the keys that move the target do nothing.
  if (c.key.tab || c.key.leftArrow || c.key.rightArrow) return list.chosen && !taskModelPicker(c.ui) ? [patch({ pickFor: (c.ui.pickFor + (c.key.leftArrow ? -1 : 1) + SHOWN_ROLES.length) % SHOWN_ROLES.length, pick: -1 })] : [];
  const n = pickerRows(list);
  return c.key.upArrow || c.key.downArrow ? [patch({ pick: (bar + (c.key.upArrow ? -1 : 1) + n) % n })] : null;
};

/** A key that is a letter of the search, not one the picker acts on: Enter comes with a `\r` of its own. */
const typed = ({ input, key }: KeyContext): boolean => input !== '' && !([key.ctrl, key.meta, key.return, key.tab].some(Boolean));
/** The picker walks like every list: ↑↓ move the bar, Enter takes the row it is on, a digit takes one directly. */
const pickerSearch = (c: KeyContext): Command[] | null => {
  const query = c.ui.pickQuery ?? null;
  const search = query === null ? searchAfterSlash(c) : null;
  if (search !== null) return [patch({ pickQuery: search, pick: -1 })];
  if (query !== null) {
    if (c.key.backspace || c.key.delete) return [patch({ pickQuery: query.slice(0, -1), pick: -1 })];
    if (typed(c)) return [patch({ pickQuery: query + c.input, pick: -1 })];
  }
  return null;
};
const remap = (command: Command, indexes: readonly number[]): Command => command.type === 'patch' && command.patch.pick !== undefined && command.patch.pick >= 0 ? patch({ ...command.patch, pick: indexes[command.patch.pick] ?? -1 }) : command;

/** **A line typed at the first-run picker is a line** (walk 7, 2026-11-29: the first ask in a new folder died here, and
 *  Enter chose a model): its letters go to the draft, which the pick sends (`engine/views.ts pick`). A digit or `/` before
 *  any letter still takes a row or searches; Enter, Esc and the arrows stay the picker's. */
const PICKER_OWN = ['ctrl', 'meta', 'return', 'escape', 'tab', 'upArrow', 'downArrow', 'leftArrow', 'rightArrow', 'pageUp', 'pageDown', 'home', 'end'] as const;
const firstRunOpen = (c: KeyContext): boolean => c.fronts !== null && !c.fronts.chosen && !taskModelPicker(c.ui) && (c.ui.pickQuery ?? null) === null;
export const draftsAtPicker = (c: KeyContext): boolean => {
  if (!firstRunOpen(c) || PICKER_OWN.some((flag) => c.key[flag])) return false;
  if (c.editor.text !== '') return c.input !== '' || c.key.backspace || c.key.delete;
  return c.input !== '' && c.input !== '/' && !OPTION_DIGITS.includes(c.input);
};

/** The picker closed, its search with it. */
export const PICKER_SHUT = { picking: false, pick: -1, pickFor: 0, pickQuery: null } as const;
/** **Enter on a search that found nothing**: `/role worker` typed at an open picker is a line, not a model's name. It goes
 *  to the composer as typed, for you to send; the first-run picker, which still needs its answer, stays up. */
const lineOfSearch = (c: KeyContext): Command[] => {
  const query = c.ui.pickQuery ?? null;
  if (!c.key.return || query === null || taskModelPicker(c.ui)) return [];
  const line = `/${query}`;
  return [patch(c.fronts?.chosen === true ? PICKER_SHUT : { pickQuery: null, pick: -1 }), { type: 'edit', action: { type: 'insert', text: c.editor.text === '' ? line : `\n${line}` } }];
};

export const pickerKey = (c: KeyContext): Command[] => {
  if (c.fronts === null) return [];
  const search = pickerSearch(c);
  if (search !== null) return search;
  const role = taskModelPicker(c.ui) ? 'worker' : pickTarget(c.fronts, c.ui.pickFor);
  const narrowed = searchedPicker(c.fronts, c.ui.pickQuery, role);
  const list = narrowed.list;
  if (narrowed.indexes.length === 0) return lineOfSearch(c);
  const mapped = { ...c, ui: { ...c.ui, pick: narrowed.indexes.indexOf(c.ui.pick) } };
  const bar = pickerBar(list, mapped.ui.pick, role);
  const moved = pickerPage(mapped, pickerRows(list)) ?? pickerMove(mapped, list, bar);
  if (moved !== null) return moved.map((command) => remap(command, narrowed.indexes));
  return pickerTake(c, list, { bar, indexes: narrowed.indexes, role });
};

const pickerTake = (c: KeyContext, list: PickerList, o: { readonly bar: number; readonly indexes: readonly number[]; readonly role: ReturnType<typeof pickTarget> }): Command[] => {
  const index = c.key.return ? o.bar : OPTION_DIGITS.indexOf(c.input);
  return list.fronts[index] ? [{ type: 'pick', index: o.indexes[index] ?? index, role: o.role }] : keyTaken(list, index);
};

/** A key the picker offers (task row 109), taken: pasted on its card, or switched on — the picker closes for the card. The
 *  model on this machine, taken, says how to get one: it is a download of gigabytes, so it is yours to start. */
const keyTaken = (list: PickerList, index: number): Command[] => {
  const offer = keyOffers(list)[index - list.fronts.length];
  if (offer === undefined) return localOffered(list) && index === pickerRows(list) - 1 ? [{ type: 'say', text: `a model on this machine: ${LOCAL_OFFER.steps}` }] : [];
  return [{ type: 'line', text: `/key ${offer.vendor} ${offer.state === 'off' ? 'on' : 'pick'}` }];
};

/** Esc on the picker. On the **first-run** picker — no front chosen yet — it keeps the default, and keeping it is
 *  a choice: the row already ticked is picked, so `chosen` is written and the question is asked once per install.
 *  Unwritten, it came back at every boot for ever (`harness/front.ts select` says the same of Enter on the ticked
 *  row), and every re-attach re-opened it under whatever card was up (the owner, 2026-09-16). The reference CLI
 *  never asks for a model at first run at all; asking once and taking Esc as "keep it" is the nearest honest
 *  thing. On `/model`'s picker Esc only closes it — that choice was made long ago. */
export const pickerEscape = (c: KeyContext): Command[] => {
  if ((c.ui.pickQuery ?? null) !== null) return [patch({ pickQuery: null, pick: -1 })];
  if (taskModelPicker(c.ui)) return [patch(backToTask(c.ui))];
  const list = c.fronts;
  const kept = list === null || list.chosen ? -1 : pickerBar(list, -1, 'front');
  return list?.fronts[kept] !== undefined ? [{ type: 'pick', index: kept, role: 'front' }] : [patch({ picking: false, pick: -1, pickFor: 0 })];
};

/** **A key of a screen's table, and what it does in words** (UI slice 6a, design 286): the `?` overlay lists the table's
 *  own entries (`ROUTED_KEYS`), so it can never promise a key this router does not have, nor miss one
 *  it does — the words stand beside the code that does them, never in a second table (R11). */
type Routed = { readonly does: string; readonly run: (c: KeyContext, id: string, index: number) => Command[] };

/** A table's entries as the overlay's rows, under the place they apply: the space bar is said as its word. */
const listed = (entries: readonly (readonly [string, { readonly does: string }])[], when: string): readonly Binding[] =>
  entries.map(([keys, k]) => ({ keys: keys === ' ' ? 'space' : keys, action: k.does, when }));

// The tasks screen and a worker's own screen (S7): the rows `↑↓` walk and the letters on the one selected. Moved
// from `keymap.ts` at the 300-line cap (R6); the routing there is unchanged.
/** The keys both tables bind, each under its own letter there: the words and the commands once (R7). */
const TELL: Routed = { does: 'tell it — the composer comes back addressed to it', run: (_c, id) => [patch({ attached: id, focus: 'input' })] };
const PAUSE: Routed = { does: 'pause it', run: (_c, id) => [call('task.pause', { taskId: id })] };
const killed = (does: string): Routed => ({ does, run: (_c, id) => [call('task.kill', { taskId: id })] });

const AGENT_KEYS: Readonly<Record<string, Routed>> = {
  // Space is "tell it": the composer comes back with the worker as its address.
  ' ': TELL,
  // The switch form (task row 50): the CLI, model and effort it moves to, chosen — never the next one blind.
  s: { does: 'switch the CLI, model or effort it runs on', run: (_c, id) => [{ type: 'open-switch', taskId: id }] },
  x: killed('stop it'),
  p: PAUSE,
  // The take, from the row it belongs to: a ready row's work is one keypress away, and the daemon's refusal
  // ("is running; only finished work merges") is the honest answer everywhere else.
  m: { does: 'merge its finished work', run: (_c, id) => [call('task.merge', { taskId: id })] },
  d: { does: 'its diff', run: (_c, id) => [call('task.diff', { taskId: id })] },
};

/** The walk before a row's own letters: which key it is, what it does, and the commands — none where it needs a
 *  selected row and there is none. */
type Move = { readonly does: string; readonly hit: (k: KeyContext['key']) => boolean; readonly run: (c: KeyContext, index: number) => Command[] };
const rowAt = (c: KeyContext, i: number): string | null => c.rows[Math.max(0, Math.min(c.rows.length - 1, i))]?.taskId ?? null;
const AGENT_MOVES: readonly (readonly [string, Move])[] = [
  ['↑ ↓', { does: 'walk the rows', hit: (k) => k.upArrow || k.downArrow, run: (c, index) => [patch({ selected: rowAt(c, index + (c.key.upArrow ? -1 : 1)) })] }],
  ['←', { does: 'back to the chat', hit: (k) => k.leftArrow, run: () => [patch({ focus: 'input', attached: null })] }],
  ['enter · →', { does: 'open its worker view', hit: (k) => k.return || k.rightArrow, run: (c) => (c.ui.selected === null ? [] : [patch({ focus: 'worker' })]) }],
];

export const agentsKey = (c: KeyContext): Command[] => {
  const index = c.rows.findIndex((r) => r.taskId === c.ui.selected);
  const move = AGENT_MOVES.find(([, m]) => m.hit(c.key))?.[1];
  if (move !== undefined) return move.run(c, index);
  const id = c.ui.selected;
  if (id === null) return [];
  return AGENT_KEYS[c.input]?.run(c, id, index) ?? [];
};

/** What `?` lists on a task row: the walk, then the letters on the row selected. */
const ROW_KEYS: readonly Binding[] = listed([...AGENT_MOVES, ...Object.entries(AGENT_KEYS)], 'task row');

/** The chords a worker's own screen offers (S7): tell, pause, kill, attach, switch, transcript, replay. */
const WORKER_KEYS: Readonly<Record<string, Routed>> = {
  t: TELL,
  p: PAUSE,
  k: killed('kill it'),
  a: { does: 'attach: its terminal takes every key until ^Q gives them back', run: (_c, id) => [patch({ attached: id, focus: 'pty' })] },
  s: { does: 'switch the model it runs on', run: (c, id, index) => AGENT_KEYS['s']?.run(c, id, index) ?? [] },
  o: { does: 'the transcript', run: () => [patch({ focus: 'transcript' })] },
  // `r` replays the task from the store: what it did, in order, with its costs — scrubbed with ← →.
  r: { does: 'replay it from the store — ← → step, Home End jump', run: (c, id) => (c.key.ctrl || c.key.meta ? [] : [patch({ replay: { taskId: id, at: -1 } })]) },
};

/** The keys these screens route, as the `?` overlay lists them (`screens/keys.ts keysFor`): a task row's under `task row`,
 *  a worker view's under `worker view`. */
export const ROUTED_KEYS: readonly Binding[] = [...ROW_KEYS, ...listed(Object.entries(WORKER_KEYS), 'worker view')];
/** The one table `?`'s sheet is drawn from and its keys read (R7): the router's own rows, then the key table. */
export const HELP_TABLE: readonly Binding[] = [...ROUTED_KEYS, ...BINDINGS];

/** **`?`'s sheet** (`screens/keys.ts`): a digit opens or shuts the place it numbers, ↑↓ a row, PgUp/PgDn a page, Home the
 *  top. Every other key does nothing here; Esc goes back, as on every full screen. */
export const keysSheetKey = (c: KeyContext): Command[] => {
  const at = c.ui.keysAt ?? { folds: {}, top: 0 };
  const surface = c.ui.keysOn ?? 'chat';
  const place = /^[1-9]$/u.test(c.input) && !c.key.ctrl && !c.key.meta ? placesOf(HELP_TABLE, surface)[Number(c.input) - 1] : undefined;
  if (place !== undefined) return [patch({ keysAt: { ...at, folds: { ...at.folds, [place]: !placeOpen(at.folds, surface, place) } } })];
  const by = helpStep(c);
  return by === null ? [] : [patch({ keysAt: { ...at, top: by === 'top' ? 0 : Math.max(0, at.top + by) } })];
};
/** How far a key moves `?`'s sheet: a row, a page, or back to its top; null for a key that does not move it. */
const helpStep = (c: KeyContext): number | 'top' | null => {
  if (c.key.home) return 'top';
  if (c.key.downArrow || c.key.upArrow) return c.key.downArrow ? 1 : -1;
  return c.key.pageDown ? PAGE : c.key.pageUp ? -PAGE : null;
};

export const workerKey = (c: KeyContext): Command[] => {
  const id = c.ui.selected;
  if (id === null) return [];
  const stepped = c.ui.replay === null ? null : replayKey(c, c.ui.replay);
  if (stepped !== null) return stepped;
  return WORKER_KEYS[c.input]?.run(c, id, c.rows.findIndex((r) => r.taskId === id)) ?? [];
};
