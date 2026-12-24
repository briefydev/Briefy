// The keys of **the dialog on top** — the one the frame draws (`modal-stack.ts`), and only that one. Split out of
// `keymap.ts`, which is the router and is held to three hundred lines.
//
// The router used to ask every dialog in turn, whether or not it was drawn: the browser, the view, `+`'s box,
// the row menu, the settings, the picker, the dial — and the card, drawn over all of them, last. A picker open
// under a card was invisible and asked first, and `pickerKey` answers a letter with `[]`, which the router reads
// as "taken": the key died. Every letter the owner typed at `#1 is asking … Type your answer` did (the "hanging
// UI", 16Sept_Problems.md row 13, 2026-09-16). Now the stack says what is on top, and that dialog alone is asked;
// what it declines goes to the composer, never to a dialog it is covering. The dialogs underneath wait, and get
// the keys back when it goes.
import { browseCommands, confirmKey, dialKey, modalKeys, newTaskKey, rowMenuKey, timelineKey } from './keymap-dialogs.js';
import { settingsKey } from './settings-keys.js';
import { commandKey } from './command-keys.js';
import type { Command, KeyContext } from './keymap.js';
import { patch } from './keymap-cmd.js';
import { atLiveEnd } from './cockpit-tree.js';
import { leaves, ptyKeys, typed } from './keymap-cockpit.js';
import { asked, leaveToggle, lineKeys } from './leave-toggle.js';
import { typingIn } from './card-home.js';
import { closeGuard } from './room-keys.js';
import { escapeKey } from './keymap-escape.js';
import { openedKeys } from './keymap-opened.js';
import { draftsAtPicker, pickerKey, PICKER_SHUT } from './keymap-screens.js';
import { taskModelPicker } from './task-setup.js';
import { overTerminal, topModal } from './modal-stack.js';
import { keyToAction, rangeOf } from './editor.js';
import { secretKeys } from './secret-keys.js';
import type { ModalId } from './screens/cockpit.js';

type UsageCard = NonNullable<KeyContext['ui']['usage']>;
/** The usage card's pages by their key; the same key again goes back to the card. */
const USAGE_PAGES: ReadonlyMap<string, NonNullable<UsageCard['page']>> = new Map([['d', 'details'], ['w', 'workers'], ['m', 'chat']]);
const usagePage = (usage: UsageCard, input: string): Command[] | null => {
  if (usage.page === 'chat' && input === 'a') return [patch({ usage: { taskId: usage.taskId, page: 'chat', ...(usage.all === true ? {} : { all: true }) }, modalScroll: 0 })];
  const page = USAGE_PAGES.get(input);
  return page === undefined ? null : [patch({ usage: { taskId: usage.taskId, ...(usage.page === page ? {} : { page }) }, modalScroll: 0 })];
};

const plainInput = (c: KeyContext): string => (c.key.ctrl || c.key.meta ? '' : c.input);

const usageScroll = (c: KeyContext): Command[] => {
  if (c.key.upArrow || c.key.downArrow) return [{ type: 'scroll-modal', by: c.key.upArrow ? -1 : 1, unit: 'rows' }];
  if (c.key.pageUp || c.key.pageDown) return [{ type: 'scroll-modal', by: c.key.pageUp ? -1 : 1, unit: 'pages' }];
  return [];
};

/** What each dialog answers when it is the one on top. Null is "not mine": the key goes on to the composer. */
const DIALOG_KEYS: Readonly<Record<ModalId, (c: KeyContext) => Command[] | null>> = {
  command: commandKey,
  timeline: (c) => (c.ui.timeline === null ? null : timelineKey(c, c.ui.timeline)),
  settings: (c) => (c.ui.settings === null ? null : settingsKey(c, c.ui.settings)),
  dial: dialKey,
  // The card of what an agent has left (task row 115): Enter is its one act, the switch form on its task — the move a used-up
  // window offers — and every other key is held from the CLI beneath; on Briefy's own line a letter begins a line (`lineBegun`).
  usage: (c) => {
    const usage = c.ui.usage ?? null;
    if (usage === null) return null;
    const input = plainInput(c);
    if (input === 's') return [patch({ usage: null }), { type: 'line', text: '/status details' }];
    const page = usagePage(usage, input);
    if (page !== null) return page;
    return c.key.return && usage.taskId !== null && c.usageSwitch === true ? [patch({ usage: null }), { type: 'open-switch', taskId: usage.taskId }] : usageScroll(c);
  },
  // The legend names the picker's keys, and `pickerKey` answers exactly those. Any other letter begins a line: the
  // first-run picker stays up beside it (`draftsAtPicker`), and `/model`'s closes for it (`lineBegun`).
  picker: (c) => (draftsAtPicker(c) ? null : pickerKey(c)),
  // The `/` menu is the composer's own popup: Tab, the arrows and Enter are read by `popupKey` on the way to the
  // draft, and a letter narrows the list by being typed. Nothing to take here.
  menu: () => null,
  newTask: (c) => (c.ui.newTask === null ? null : newTaskKey(c, c.ui.newTask)),
  browse: browseCommands,
  // A dialog drawn from an event — the plan (§1) — reads with the arrows and the page keys: it has no list to
  // walk, so nothing else wants them, and a plan longer than its box is a plan nobody can read to the end of.
  view: (c) => openedKeys(c) ?? modalKeys(c),
  // The card's keys are the focus's own (`focusOf`: the card holds them while the draft is empty) and the router
  // asks them after this table — so the card takes nothing *here*, and being on top is what keeps the dialogs
  // under it from being asked at all. A plan card under its own dialog is answered the same way.
  card: () => null,
  // The machine's folder picker: no key gets past it while it is out (`add-repo.ts holds`), Esc included — Esc
  // takes the picker down there. A key that got this far anyway is held, never typed under it.
  osPicker: () => [],
  // The box an act that cannot be undone asks first (task row 74): its two answers, and every other key held.
  confirm: (c) => (c.ui.confirm === undefined || c.ui.confirm === null ? null : confirmKey(c, c.ui.confirm)),
};

/** What is open over the composer takes the key first. The menu a right click opened is drawn over even the top
 *  dialog (`cockpit.ts drawOverlays`), so it is asked before the stack; then the dialog on top, and no other. */
export const dialogKey = (c: KeyContext): Command[] | null => {
  const menu = c.ui.rowMenu === null ? null : rowMenuKey(c, c.ui.rowMenu);
  if (menu !== null) return menu;
  const top = topModal(c);
  return top === null ? null : DIALOG_KEYS[top](c);
};

/** The dialog on top, asked before anything else: Esc closes it and every other key is its own. It is read with the
 *  composer's focus, because a terminal's would make Esc step out of the terminal first (`keymap-escape.ts BACK`:
 *  pty → worker) and leave the dialog standing. */
const onTop = (c: KeyContext): Command[] => {
  const asked = { ...c, focus: 'input' as const };
  return topModal(c) === 'command' ? commandKey(asked) : c.key.escape ? escapeKey(asked) : (dialogKey(asked) ?? []);
};

/** A terminal whose keys you hold — a CLI you drive, a worker's own — has every key, Esc too (the owner's rule of
 *  2026-09-26, `keymap-cockpit.ts ptyKeys`), **unless a dialog you opened is up over it** (`modal-stack.ts
 *  overTerminal`). Then what is drawn is what is asked, as everywhere else (R7): the dialog has the keys, Esc closes
 *  it, and the next key is the terminal's again. The owner clicked `+` in a room, and Esc and every letter went into
 *  the CLI under a box that stayed up (2026-10-01). The leave chord still leaves, and takes you to Briefy (task row
 *  64, `leave-toggle.ts`). */
const heldKeys = (c: KeyContext): readonly Command[] => {
  if (leaves(c)) return leaveToggle(c) ?? ptyKeys(c);
  return overTerminal(c) ? [...onTop(c), ...typed(c)] : (closeGuard(c) ?? ptyKeys(c));
};

/** The keys read before every other reading of them — null when the router reads the key as ever. Over a terminal you
 *  hold: the terminal's, or the dialog's over it. Anywhere else: the `+` box's, when it is on top, because it is a line
 *  you type into and a chord under it must not take a key from it — ⇧⇥ moved the permission dial unseen, ^C armed a
 *  quit where its own legend says "^c clear", `^A a` attached under it (the box's review, 2026-10-01). The settings
 *  dialog is the same case: it has a search you type into, and ⇧⇥ is its previous tab, not the dial under it. */
const FIRST: ReadonlySet<ModalId> = new Set<ModalId>(['newTask', 'settings', 'usage', 'command', 'picker']);
/** Copy a visible range before Ctrl+C can interrupt an agent or arm quit. */
const copiesRange = (c: KeyContext): boolean => topModal(c) === null && c.ui.rowMenu === null && c.input === 'c'
  && (c.key.ctrl || c.key.meta || c.key.super === true) && (c.ui.selection !== null || (c.focus === 'input' && rangeOf(c.editor) !== null));

/** A card that waits for the words in a box is opened over it by the leave chord alone, as it is everywhere else. */
const overBox = (c: KeyContext): readonly Command[] | null => (leaves(c) && typingIn(c.ui) ? asked(c) : null);

/** The dialogs with no box to type in, and what closes each. */
const UNBOXED: Readonly<Partial<Record<ModalId, Partial<KeyContext['ui']>>>> = {
  usage: { usage: null }, picker: PICKER_SHUT, dial: { dial: false, dialPick: null }, timeline: { timeline: null },
};
const types = ({ input, key }: KeyContext): boolean => input.trim() !== '' && ![key.ctrl, key.meta, key.super, key.return, key.tab, key.escape, key.backspace, key.delete].some(Boolean);
/** **What is typed at a dialog with no box is a line**, past the keys the dialog names: it closes, and the text goes to
 *  the composer. Held there, a whole line was dropped with nothing said. Null for a key the dialog has a use for. */
const lineBegun = (c: KeyContext, top: ModalId): readonly Command[] | null => {
  const shut = UNBOXED[top];
  if (shut === undefined || !types(c) || taskModelPicker(c.ui) || DIALOG_KEYS[top](c)?.length !== 0) return null;
  const action = keyToAction(c.input, c.key);
  // A worker you speak to keeps the line it is addressed by.
  return action === null ? null : [patch({ ...shut, ...(c.focus === 'pty' ? {} : { focus: 'input' as const }) }), { type: 'edit', action }];
};

/** Whether the dialog on top, one with no box, took this letter as a key of its own. `/` and what follows it are its search. */
export const usedByDialog = (c: KeyContext, commands: readonly Command[]): boolean => {
  const top = topModal(c);
  if (top === null || UNBOXED[top] === undefined || !types(c) || taskModelPicker(c.ui)) return false;
  return commands.length > 0 && c.input !== '/' && (c.ui.pickQuery ?? null) === null && !commands.some((cmd) => cmd.type === 'edit' && cmd.action.type === 'insert');
};

const beforeComposer = (c: KeyContext, top: ModalId | null): readonly Command[] | null => {
  if (top === null) return lineKeys(c);
  if (top === 'card' && c.question?.secret === true) return secretKeys(c);
  if (top === 'picker' && draftsAtPicker(c)) return null;
  return lineBegun(c, top) ?? (FIRST.has(top) ? (overBox(c) ?? onTop(c)) : null);
};

const globalNewTask = (c: KeyContext): boolean => c.named === 'f2' && ![c.key.ctrl, c.key.meta, c.key.shift, c.key.super].some(Boolean);

const confirmationKey = (c: KeyContext): readonly Command[] | null => {
  const menu = c.ui.rowMenu;
  return menu?.kind === 'board' && menu.confirm !== undefined ? (c.key.escape ? [patch({ rowMenu: null })] : rowMenuKey(c, menu)) : null;
};

/** ^L is readline's redraw: the region with the keys home, as `^End` does (`ui.scroll` alone moved nothing on the cockpit,
 *  T62 row 2) — under a dialog too, which takes every key (`keys.ts` lists it for always): the loop drew the screen again
 *  already (`loop.ts apply`), and the new-task form said "^L is not bound" (developer drive, 2026-12-10). */
export const redraw = (c: KeyContext): Command[] => [patch({ scroll: 0, screen: null, cockpit: atLiveEnd(c.ui.cockpit) })];
const orRedraw = (c: KeyContext, keys: readonly Command[] | null): readonly Command[] | null => (keys?.length === 0 && c.key.ctrl && c.input === 'l' ? redraw(c) : keys);

export const firstKeys = (c: KeyContext): readonly Command[] | null => {
  if (globalNewTask(c)) return [{ type: 'open-new-task' }];
  // The sheet covers cards and dialogs, so its advertised answer must reach it first.
  const confirmation = confirmationKey(c);
  if (confirmation !== null) return confirmation;
  if (copiesRange(c)) return [{ type: 'copy-selection' }];
  // Command+C with no selection is still a shortcut, never text for a CLI or draft.
  if (c.key.super === true && c.input.toLowerCase() === 'c') return [];
  if (c.focus === 'pty' && c.attachedScreen) return heldKeys(c);
  // Nothing open over the panes: Esc and Enter on Briefy's own line (`leave-toggle.ts lineKeys`).
  return orRedraw(c, beforeComposer(c, topModal(c)));
};
