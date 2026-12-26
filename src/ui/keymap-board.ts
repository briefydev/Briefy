// The board's keys (the Briefy tab, 2026-09-24). The board has them only once Tab or a click gave them to it — its
// border turns the accent and its hints say so — and never while a dialog or a card is on top, which answer first.
//
// Every act is a line the composer could have taken: the lit row's chips are the reply's own (`offer.ts`), and a
// chip's letter runs the chip's line through the router like anything typed (R7). So the board adds no door —
// in particular no key here reaches a worker (the owner, 2026-09-20: a worker is interfered with through its
// row's menu and nowhere else); `/pause 84` is a line you could type, and the judge answers it like one.
import { BOARD_PANE, DIFF_PANE, boardTabOf, selectBoardTab, selectTab, focusPane, tabOf, withTab, type Cockpit } from './cockpit-tree.js';
import { wayBackOf } from './board-tab-state.js';
import { boardTabKey } from './keymap-board-tabs.js';
import { keysOpened } from './keymap-cockpit.js';
import { addressCard, answerFor, answerWith, tick } from './card-keys.js';
import { tickedOn } from './card-model.js';
import { summon } from './card-home.js';
import { OPTION_DIGITS } from './keys.js';
import { DOCK_ID } from './screens/cockpit-dock.js';
import type { Chip } from './offer.js';
import type { Command, KeyContext, Ui } from './keymap.js';
import type { Patch } from './keymap-cmd.js';
import type { Question } from './state.js';
import { topModal } from './modal-stack.js';
import type { BoardSection } from './screens/board-types.js';

/** What the keys need of a board row: what it is remembered by, what it offers, the task ⏎ opens, and whether it waits
 *  on you. */
export type BoardKey = { readonly key: string; readonly chips: readonly Chip[]; readonly opens: string; readonly loud: boolean; readonly kind?: string; readonly section?: BoardSection; readonly answers?: readonly string[]; readonly repo?: string };

/** **A row that waits on you, opened, is in your hands** (task row 80): the board lets go of its light, so the way back —
 *  `ctrl+q`, `‹ board`, the Briefy tab's chip — finds the first row, what needs you next. One opened to watch stays lit. */
export const openedFrom = (row: { readonly loud: boolean }): Partial<Pick<Ui, 'boardAt'>> => (row.loud ? { boardAt: null } : {});

/** The key is the composer's after all: the board gives the keys back and the letter is typed there. */
export const TYPED = 'typed';

/** Whether the board has the keys: on the Briefy tab, with its region focused. */
export const boardHasKeys = (c: { readonly ui: Pick<Ui, 'cockpit'> }): boolean => tabOf(c.ui.cockpit).focused === (c.ui.cockpit.front ? BOARD_PANE : DIFF_PANE);

/** The keys back in the chat: Esc from the board, a letter the board has no use for, and a paste (`pty-input.ts`). */
export const toChat = (c: Pick<KeyContext, 'ui'>): Extract<Command, { type: 'patch' }> => ({ type: 'patch', patch: { cockpit: focusPane(c.ui.cockpit, DOCK_ID) } });

const cardsOf = (c: KeyContext): readonly Question[] => c.questions ?? (c.question === null ? [] : [c.question]);
/** A row that is no task's, opened: the chat, with the row's card brought up where it is of one, put away or behind another. */
export const openedInChat = (ui: Ui, questions: readonly Question[], key: string): readonly Patch[] => {
  const card = questions.find((q) => q.questionId === key);
  return [toChat({ ui }), ...(card === undefined ? [] : summon(ui, card))];
};

/** ⏎ on a row: its task opens as a click on it in the crew opens it (`room-open.ts openTask`) — one of your own agents
 *  on its own tab with your keys (task row 65), a task of Briefy's own on the worker tab you were last on: the
 *  selection moves, and the Briefy tab gives the screen to that tab (`showIn`). */
const opened = (c: KeyContext, row: BoardKey): Command[] => {
  if (row.repo !== undefined) return [{ type: 'line', text: `/repo ${row.repo}` }];
  // What is no task yet — a card no row carries, a goal being planned (`board-goals.ts`) — is in the chat.
  if (row.opens === '') return [...openedInChat(c.ui, cardsOf(c), row.key)];
  return c.rows.some((r) => r.taskId === row.opens && r.room === true) ? [...(row.loud ? [{ type: 'patch' as const, patch: openedFrom(row) }] : []), { type: 'go-room', taskId: row.opens }] : [{ type: 'patch', patch: { selected: row.opens, ...openedFrom(row) } }];
};

/** The list wheeled away from the light comes back to following it: the place the wheel gave it is dropped. A list
 *  the wheel never moved patches nothing. */
const boardFollows = (c: Cockpit): { readonly cockpit?: Cockpit } => {
  const owner = c.front ? BOARD_PANE : DIFF_PANE;
  return tabOf(c).panes[owner] === undefined ? {} : { cockpit: withTab(c, (t) => ({ ...t, panes: Object.fromEntries(Object.entries(t.panes).filter(([id]) => id !== owner)) })) };
};

type BoardView = NonNullable<Cockpit['boardView']>;
const viewed = (c: Pick<KeyContext, 'ui'>, change: Partial<BoardView>, follow = false): Command =>
  ({ type: 'patch', patch: { cockpit: { ...(follow ? boardFollows(c.ui.cockpit).cockpit ?? c.ui.cockpit : c.ui.cockpit), boardView: { ...c.ui.cockpit.boardView, ...change } } } });

/** Esc leaves one board layer after overlays have had their turn. */
const boardBack = (c: Pick<KeyContext, 'ui'>): readonly Command[] | null => {
  const view = c.ui.cockpit.boardView;
  for (const layer of ['peek', 'details'] as const) if (view?.[layer] !== undefined) return [viewed(c, { [layer]: undefined })];
  if (view?.query !== undefined) return [viewed(c, { query: undefined }, true)];
  return (view?.marked?.length ?? 0) > 0 ? [viewed(c, { marked: [] })] : null;
};
/** **A change a command opened goes back where it was asked** (walk 6): `/diff g1` typed in the chat opens the goal's tab on
 *  its whole change (`derive.ts openDiff`), and Esc there went Changes → Board, then into the folded chat box on that tab,
 *  and only the third press home — the next line went from the wrong tab. One Esc is the way back, to the tab it was asked
 *  from — the Briefy tab where it took over the tab it was typed on (`board-tab-state.ts withWayBack`) — as the dry run's Esc
 *  and `/report`'s go home in one (`keymap-escape.ts`). The mark holds while you walk the list and is let go once you leave
 *  (`ui-patch.ts`); a change the file list's ⏎ opened has none, and a tab whose subject moved on since has a stale one:
 *  both step back as they always did. The board's own layers — a peek, its details, a filter, marked rows — close first:
 *  they are the Briefy tab's board's too (`boardView`), and left set they would open it filtered. */
const askedBack = (c: Pick<KeyContext, 'ui'>): Cockpit | null => {
  const { cockpit } = c.ui;
  const to = wayBackOf(cockpit);
  if (to === null) return null;
  const there = selectTab(cockpit, to);
  return there.front || there.at !== cockpit.at ? there : null;
};
export const leaveBoard = (c: Pick<KeyContext, 'ui'>): readonly Command[] => {
  const onBoard = boardTabOf(c.ui.cockpit) === 'board';
  const layer = onBoard ? boardBack(c) : null;
  if (layer !== null) return layer;
  const asked = askedBack(c);
  if (asked !== null) return [{ type: 'patch', patch: { cockpit: asked } }];
  return onBoard ? [toChat(c)] : [{ type: 'patch', patch: { cockpit: selectBoardTab(c.ui.cockpit, 'board') } }];
};

const chorded = (c: KeyContext): boolean => c.key.ctrl || c.key.meta || c.key.super === true;

const filterKey = (c: KeyContext, query: string): Command[] | null => {
  if (chorded(c)) return null;
  if (c.key.backspace) return [viewed(c, { query: Array.from(query).slice(0, -1).join('') }, true)];
  return c.input === '' ? [] : [viewed(c, { query: query + c.input }, true)];
};

/** The keys in the chat, any peek shut. */
const inChat = (c: KeyContext, more: Partial<Ui> = {}): Command => ({ type: 'patch', patch: { cockpit: focusPane({ ...c.ui.cockpit, boardView: { ...c.ui.cockpit.boardView, peek: undefined } }, DOCK_ID), ...more, focus: 'input' } });
const tell = (c: KeyContext, row: BoardKey): Command[] => [inChat(c, { attached: row.opens })];

/** Rows whose worker is gone, and hears your words only through `/resume`; and those with none to hear any. A ready row may
 *  be a room still open: it is addressed, and one that is closed says so (`engine/effects.ts`). */
const RESUMED: ReadonlySet<string> = new Set(['failed', 'resume']);
const DEAF: ReadonlySet<string> = new Set(['landing', 'starting', 'queued']);
/** `/resume N ` in the chat, waiting for the words: never over a draft already there. */
const resumed = (c: KeyContext, row: BoardKey): Command[] => c.editor.text.trim() !== ''
  ? [{ type: 'say', text: `send or clear the line in the chat first — then t starts /resume ${row.opens}` }]
  : [inChat(c), { type: 'edit', action: { type: 'set', text: `/resume ${row.opens} ` } }];
/** **`t` reaches the task the row is, or says why not** (2026-11-24): a failed worker was addressed, the address dropped
 *  unsaid, and the words sent to Briefy as a new line. */
const told = (c: KeyContext, row: BoardKey): Command[] => {
  if (RESUMED.has(row.kind ?? '')) return resumed(c, row);
  return DEAF.has(row.kind ?? '') ? [{ type: 'say', text: `#${row.opens} is not running — nothing to tell it` }] : tell(c, row);
};

const peekKey = (c: KeyContext, key: string): Command[] | null => {
  if (chorded(c) || c.key.tab) return null;
  if (c.input === ' ') return [viewed(c, { peek: undefined })];
  const row = (c.boardAll ?? c.board)?.find((r) => r.key === key);
  if (row === undefined) return [{ type: 'say', text: 'that worker is no longer on the board' }, viewed(c, { peek: undefined })];
  if (c.key.return) return [viewed(c, { peek: undefined }), ...opened(c, row)];
  if (c.input === 't') return told(c, row);
  return [];
};

const mergedMarks = (c: KeyContext, marked: readonly string[]): Command[] => {
  const rows = new Map((c.boardAll ?? c.board ?? []).map((r) => [r.key, r]));
  const lines = marked.flatMap((key) => {
    const row = rows.get(key);
    const chip = row?.kind === undefined || row.kind === 'merge' || row.kind === 'ready' ? row?.chips.find((chip) => chip.key === 'm') : undefined;
    return chip === undefined ? [] : [{ type: 'line' as const, text: chip.line }];
  });
  return lines.length > 0 ? lines : [{ type: 'say', text: 'none of the marked rows is ready to merge' }];
};

const selectedKey = (c: KeyContext, row: BoardKey | undefined, marked: readonly string[]): Command[] | null => {
  if (row === undefined) return null;
  if (c.input === 't' && (row.kind === 'working' || row.kind === 'failed')) return told(c, row);
  if (c.input === 'x') return [viewed(c, { marked: marked.includes(row.key) ? marked.filter((key) => key !== row.key) : [...marked, row.key] })];
  if (c.input !== ' ') return null;
  return row.opens === '' ? [{ type: 'say', text: 'this row has no worker to peek at — Enter opens it in the chat' }] : [viewed(c, { peek: row.key })];
};

const changesKey = (c: KeyContext, row: BoardKey): Command[] | null => {
  if (c.input !== 'd' || !['answer', 'asks', 'card', 'landing'].includes(row.kind ?? '') || row.chips.some((chip) => chip.key === 'd')) return null;
  return [{ type: 'patch', patch: { cockpit: selectBoardTab(c.ui.cockpit, 'changes') } }];
};

const questionFor = (c: KeyContext, row: BoardKey): KeyContext['question'] => {
  return cardsOf(c).find((q) => q.questionId === row.key || q.taskId === row.opens) ?? null;
};
const writtenAnswer = (c: KeyContext, question: NonNullable<KeyContext['question']>): Command[] => {
  const address = addressCard({ ...c, question, input: ' ' });
  return address === null ? [{ type: 'say', text: 'this card does not take a written answer' }] : [toChat(c), ...summon(c.ui, question), ...address];
};
const answerInput = (c: KeyContext): boolean => OPTION_DIGITS.includes(c.input) || c.input === 't';

/** An answer picked beside the row. One of several opens the card with it ticked, where the rest are picked and sent. */
const given = (c: KeyContext, q: Question, answer: string): Command[] =>
  q.several !== true ? answerWith(q, answer) : [toChat(c), ...summon(c.ui, q), ...(tickedOn(c.ui, q).includes(answer) ? [] : [tick(c.ui, q, answer)])];

/** The inspector's numbered answers use the card's own writer and words field. Refuse a stale row. */
const answered = (c: KeyContext, row: BoardKey): Command[] | null => {
  if (row.answers === undefined || row.answers.length === 0 || !answerInput(c)) return null;
  const q = questionFor(c, row);
  if (q === null) return [{ type: 'say', text: 'that question is no longer available' }];
  if (c.input === 't') return writtenAnswer(c, q);
  // The card's own reading of the digit, and only where the row shows that answer beside it.
  const answer = answerFor(q, c.input);
  return answer === null || row.answers[OPTION_DIGITS.indexOf(c.input)] !== answer
    ? [{ type: 'say', text: 'that answer is no longer available' }]
    : given(c, q, answer);
};

const taskShortcut = (c: KeyContext, row: BoardKey | undefined): Command[] | null => {
  if (c.input === 'n') return [{ type: 'open-new-task' }];
  if (c.input === 's') return row?.opens
    ? [{ type: 'open-switch', taskId: row.opens }]
    : [{ type: 'say', text: 'this row has no task to switch' }];
  return null;
};

const modeKey = (c: KeyContext, row: BoardKey | undefined): Command[] | null => {
  if (chorded(c)) return null;
  return taskShortcut(c, row) ?? boardMode(c, row);
};
const boardMode = (c: KeyContext, row: BoardKey | undefined): Command[] | null => {
  const marked = c.ui.cockpit.boardView?.marked ?? [];
  if (c.input === '/') return [viewed(c, { query: '' }, true)];
  if (c.input === 'm' && marked.length > 0) return mergedMarks(c, marked);
  return row === undefined ? null : answered(c, row) ?? changesKey(c, row) ?? selectedKey(c, row, marked);
};

/** ↑ and ↓ walk the rows in the order they are drawn, stopping at either end: a board that wraps from its last
 *  pull request to what needs you is a board that hides where the end was. The list wheeled away from the light
 *  comes back to it (`boardFollows`): the row the arrows move is the row on screen. */
const walked = (c: KeyContext, rows: readonly BoardKey[], at: number, by: number): Command[] => {
  const next = rows[Math.max(0, Math.min(rows.length - 1, at + by))];
  return next === undefined ? [] : [{ type: 'patch', patch: { boardAt: next.key, ...boardFollows(c.ui.cockpit) } }];
};

/** ⇧↑ and ⇧↓ cross a lane in one key, now that a lane is drawn whole and the board scrolls as one list (the owner,
 *  2026-10-28): ⇧↓ goes to the first row of the next lane down; ⇧↑ to the first row of this lane, and from there to
 *  the first row of the lane above. At either end it stays, as the arrows do. */
const jumped = (c: KeyContext, rows: readonly BoardKey[], at: number, by: number): Command[] => {
  const firstOf = (i: number): number => {
    let first = i;
    while (first > 0 && rows[first - 1]?.section === rows[i]?.section) first -= 1;
    return first;
  };
  const here = rows[at]?.section;
  const next = by > 0 ? rows.findIndex((r, i) => i > at && r.section !== here) : firstOf(at) < at ? firstOf(at) : at > 0 ? firstOf(firstOf(at) - 1) : -1;
  return next < 0 ? [] : walked(c, rows, next, 0);
};

/** `.` opens the lit row's menu (task row 74): what a right click on it opens, for hands that stay on the keys — the
 *  row's menu is the one door to a worker, so this is still no second one. No chip takes it. */
const MENU_KEY = '.';

/** A plain letter: the lit row's menu, the lit row's chip, or — when it is none of them — the composer's. */
const lettered = (c: KeyContext, row: BoardKey | undefined): Command[] | typeof TYPED | null => {
  if (c.key.ctrl || c.key.meta || c.input === '') return null;
  if (c.input === MENU_KEY && row !== undefined) return [{ type: 'board-menu' }];
  const chip = row?.chips.find((x) => x.key === c.input);
  return chip === undefined ? TYPED : [{ type: 'line', text: chip.line }];
};

const takesKeys = (c: KeyContext): boolean => boardHasKeys(c) && c.ui.rowMenu === null && topModal(c) === null;

const helpKey = (c: KeyContext): Command[] | null => {
  if (!c.ui.cockpit.front || chorded(c) || c.input !== '?') return null;
  if (boardTabOf(c.ui.cockpit) === 'board' && c.ui.cockpit.boardView?.query !== undefined) return null;
  return [keysOpened(c.ui, 'input')];
};
const cyclesTab = (c: KeyContext): boolean => !chorded(c) && ['[', ']'].includes(c.input);

/** The commands for a key while the board has the keys, `TYPED` for a letter the composer should have, or null
 *  for a key the board leaves to everything else — Tab, the page keys, the chords. */
export const boardKey = (c: KeyContext): Command[] | typeof TYPED | null => {
  if (!takesKeys(c) || c.board === undefined) return null;
  const help = helpKey(c);
  if (help !== null) return help;
  if (boardTabOf(c.ui.cockpit) !== 'board') return boardTabKey(c);
  return cyclesTab(c) ? boardTabKey(c) : listKey(c, c.board);
};

const listKey = (c: KeyContext, rows: readonly BoardKey[]): Command[] | typeof TYPED | null => {
  const view = c.ui.cockpit.boardView;
  if (view?.peek !== undefined) return peekKey(c, view.peek);
  const at = Math.max(0, rows.findIndex((r) => r.key === c.ui.boardAt));
  const movement = moved(c, rows, at);
  if (movement !== null || passed(c)) return movement;
  if (view?.query !== undefined) return filterKey(c, view.query);
  return modeKey(c, rows[at]) ?? lettered(c, rows[at]);
};

/** The arrows and ⏎: the two things the board does with the row it is on. */
const moved = (c: KeyContext, rows: readonly BoardKey[], at: number): Command[] | null => {
  if ((c.key.upArrow || c.key.downArrow) && c.key.shift) return jumped(c, rows, at, c.key.upArrow ? -1 : 1);
  if (c.key.upArrow || c.key.downArrow) return walked(c, rows, at, c.key.upArrow ? -1 : 1);
  if (!c.key.return) return null;
  const row = rows[at];
  return row === undefined ? [] : opened(c, row);
};

/** The keys the board leaves to everything else: Tab moves the keys on, the page keys scroll. */
const passed = (c: KeyContext): boolean => c.key.tab || c.key.pageUp || c.key.pageDown;
