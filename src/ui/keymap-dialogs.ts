// The keys a cockpit dialog answers, and the keys a cockpit *mode* takes (§3, §6). Split out of `keymap.ts`
// because that file is the router and this is two tables; both are pure — a key and the state in, commands out.
import { detach, modeKeys, pageOf } from './keymap-cockpit.js';
import { atLiveEnd, scrolled } from './cockpit-tree.js';
import { forkLine, turnLines } from './screens/overlay.js';
import { browseKey, type Browse, type BrowseAsk } from './browse.js';
import type { Command, KeyContext, KeyFlags, Ui } from './keymap.js';
import { call, dialTo, fieldEdit, patch } from './keymap-cmd.js';
import { PROFILES } from '../harness/modes.js';
import { OPTION_DIGITS } from './keys.js';
import { openKeyFlow } from './task-setup.js';
import { barKey, briefyReady, capsuleOn, panelKey } from './capsule.js';
import { topModal } from './modal-stack.js';
import { whyAction } from './memory-action.js';
import { boardMerge, CONFIRM_NO, CONFIRM_OTHER, CONFIRM_YES, rowMenuItemKey, rowMenuItems, rowMenuPicks, type Confirm } from './screens/row-menu.js';
import { askingKey, choicesOf, draftOf, editDraft, goingTo, keysInRows, nameOf, nextWho, pickWho, rowsOf, stepChoice, stepRow, TASK, walkWho, type NewPick } from './new-form.js';
import { expandPastes, type EditorAction } from './editor.js';

/** What a command opens with, wherever the developer types it. */
const SLASH = '/';

/** The mode dial (§4a P4) walks like every list: ↑↓ move through it and apply as you pass each position, so
 *  what the other three do is visible on the way; a digit or Enter takes the one you are on and closes it. Only
 *  ⇧⇥ was ever wired here, which read as "the keyboard is broken" the moment a terminal ate that one chord
 *  (R27, the owner, live). It lives beside the other dialogs' keys: the dial is one. */

export const dialKey = (c: KeyContext): Command[] => {
  const at = PROFILES.indexOf(c.ui.dialPick ?? c.ui.profile);
  if (c.key.upArrow || c.key.downArrow) {
    const profile = PROFILES[(at + (c.key.upArrow ? -1 : 1) + PROFILES.length) % PROFILES.length];
    return profile === undefined ? [] : [patch({ dialPick: profile })];
  }
  return dialTake(c, at);
};
const dialTake = (c: KeyContext, at: number): Command[] => {
  // **↵ on full-auto switches it on, from any position, in one act** (the owner, 2026-11-30: no card): the dial moves,
  // then the switch is taken — the daemon refuses it again on arrival where it may not be (R17). Already on, it stays.
  if (c.key.return && (c.ui.dialPick ?? c.ui.profile) === 'full-auto' && c.ui.shadow.state !== 'live') return [...dialTo('full-auto'), call('profile.confirm', {}), patch({ dial: false, dialPick: null })];
  const profile = PROFILES[c.key.return ? at : OPTION_DIGITS.indexOf(c.input)];
  if (profile === undefined) return [];
  return c.key.return ? [...dialTo(profile), patch({ dial: false, dialPick: null })] : [patch({ dialPick: profile })];
};

type Turns = ReturnType<typeof turnLines>;
/** ↵ on a turn: the pane goes there, or once `f` was pressed a task is forked from it. */
const taken = (at: NonNullable<Ui['timeline']>, turns: Turns, turn: Turns[number]): Command[] =>
  at.fork === true
    ? [patch({ timeline: null }), { type: 'edit', action: { type: 'set', text: forkLine(at.taskId, turn, turns.slice(0, turn.n + 1)) } }, { type: 'submit' }]
    : [{ type: 'jump-turn', taskId: at.taskId, turn: turn.n }, patch({ timeline: null })];

/** The timeline overlay's keys (T18 row 6): ↑↓ walk the turns, ↵ jumps the pane to the one the bar is on and
 *  opens it, `f` then ↵ forks a task from it — through the front, the one channel, as a line the supervisor files —
 *  and Esc closes (`cockpitEscape`'s `CLOSES`). The turns are read off the same timeline the overlay drew. */
export const timelineKey = (c: KeyContext, at: NonNullable<Ui['timeline']>): Command[] => {
  const turns = turnLines(c.watched.calls[at.taskId] ?? []);
  if (c.key.upArrow || c.key.downArrow) return [patch({ timeline: { taskId: at.taskId, at: Math.max(0, Math.min(turns.length - 1, at.at + (c.key.upArrow ? -1 : 1))) } })];
  const turn = turns[at.at];
  if (turn === undefined) return [];
  if (c.key.return) return taken(at, turns, turn);
  // It files paid work, and may be the first letter of a line: it only says what ↵ now does.
  if (c.input === 'f' && !c.key.ctrl && !c.key.meta) return [patch({ timeline: { ...at, fork: true } })];
  return [];
};

/** The folder browser's own keys, as it names them (§C11): arrows, ⏎, Esc and the three letters. A chord never
 *  reaches it — `globalKey` has already taken those — so a ctrl or alt key is read as no character at all. */
const FLAGS: readonly (readonly [keyof KeyFlags, 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape' | 'backspace'])[] = [
  ['upArrow', 'up'],
  ['downArrow', 'down'],
  ['leftArrow', 'left'],
  ['rightArrow', 'right'],
  ['return', 'enter'],
  ['escape', 'escape'],
  ['backspace', 'backspace'],
  ['delete', 'backspace'],
];

const browseAsk = (b: Browse, c: KeyContext): BrowseAsk => {
  const flags: Record<string, boolean> = {};
  for (const [flag, name] of FLAGS) if (c.key[flag]) flags[name] = true;
  return browseKey(b, { input: c.key.ctrl || c.key.meta ? '' : c.input, ...flags });
};

/** The browser's keys, or null when it is not open. **Two callers, one line**: `escapeKey` runs before
 *  `dialogKey`, so Esc has to be routed from `cockpitEscape` and every other key from the dialog table — and
 *  those are the same decision said twice unless it lives here. */
export const browseCommands = (c: KeyContext): Command[] | null => (c.ui.browse === null ? null : [{ type: 'browse', ask: browseAsk(c.ui.browse, c) }]);

/** `+`'s own dialog (§5): one line, and the line **is the task**. Enter files it — as a task, whatever the
 *  router would otherwise have guessed the words were — and the tab for it opens at once; `^C` clears the line;
 *  Esc cancels and nothing has happened. Every printable key types into it, so it behaves like the composer and
 *  not like a menu that eats letters. ⇧↵ is a newline, as it is in the composer.
 *
 *  It used to call `newTab(cockpit, named)` and say `tab … opened`: the reference's *name-a-tab* prompt wearing
 *  a task's title, filing nothing. `^A c` is still the way to a plain tab — that is a layout, not a task. */
/** ⏎ on the box: file what is there. ⇧⏎ and ⌥⏎ are a newline, as they are in the composer; nothing typed is
 *  nothing to file, and the box stays open and says what it wants rather than opening a tab for no work.
 *
 *  A line that opens with `/` is refused the same way, **in place**: the box stays up with the line still in it.
 *  `/model` typed here was filed as task #60, and the worker read "/model" as the work — it edited
 *  `.briefy.json` and committed it (R27, the owner, 2026-09-08). The box is for a piece of work; the composer is
 *  where a command goes, and the refusal says so rather than guessing which command was meant. */
const fileIt = (c: KeyContext, text: string): Command[] => {
  const line = text.trim();
  if (line === '') return [{ type: 'say', text: 'type what the task is' }];
  if (line.startsWith(SLASH)) return [{ type: 'say', text: 'that is a command; type it in the composer' }];
  // Filed from over a terminal you held (a room, a worker's own), you leave it the `^Q` way: the new work's tab
  // comes to the front with the keys, and a room still addressed would take your next line as its prompt.
  const left = c.ui.attached === null ? [] : detach(c.ui.attached);
  return [...left, patch({ newTask: null, focus: 'input' }), { type: 'file-task', text: line }];
};

/** What one key types into the box: a newline, a rubbed-out character, a cleared line, or the character itself.
 *  Null when the key means nothing here, which is every chord — the box behaves like the composer, not like a
 *  menu that eats letters. */
const typedInto = (c: KeyContext, text: string): string | null => {
  if (c.key.return) return `${text}\n`;
  if (c.key.ctrl && c.input === 'c') return '';
  if (c.key.backspace || c.key.delete) return text.slice(0, -1);
  return c.key.ctrl || c.key.meta || c.input === '' ? null : `${text}${c.input}`;
};

export const newTaskKey = (c: KeyContext, text: string): Command[] => {
  const pick = c.ui.newPick;
  // Asked for a room and waiting on the daemon: nothing moves under the answer. Esc still closes the form.
  if (pick?.opening === true) return [];
  if (pick !== undefined && capsuleOn(pick)) return capsuleKey(c, pick, text);
  const chosen = pick === undefined ? null : pickKey(c, pick);
  if (chosen !== null) return chosen;
  if (c.key.return && !c.key.shift && !c.key.meta) return enter(c, pick, text);
  return typed(c, pick, text);
};

/** `+`'s capsule (`capsule.ts`): the panel's keys while it is open; else the bar's — ⇥, the status line's arrows — and
 *  then the line's, as the form always took them. Enter on Briefy with no key to run on opens the key flow instead. */
const capsuleKey = (c: KeyContext, pick: NewPick, text: string): Command[] => {
  if (pick.panel !== undefined) return panelKey(c, pick, pick.panel);
  const bar = barKey(c, pick);
  if (bar !== null) return bar;
  if (!c.key.return || c.key.shift || c.key.meta) return typed(c, pick, text);
  return pick.on === TASK && !briefyReady(c.fronts) ? openKeyFlow(c, pick) : enter(c, pick, text);
};

/** A letter typed: into the line — or, on a CLI whose rooms run on a key, into the form's hidden field, one line of
 *  it, so Enter opens. */
const typed = (c: KeyContext, pick: NewPick | undefined, text: string): Command[] => {
  if (pick !== undefined && askingKey(pick)) {
    const key = typedInto(c, pick.key ?? '');
    return key === null ? [] : [patch({ newPick: { ...pick, key: key.replace(/\s/gu, '') } })];
  }
  const action = draftAction(c);
  return action === null ? [] : [patch(editDraft({ ...c.ui, newTask: text }, action))];
};

const draftAction = (c: KeyContext): EditorAction | null => {
  if (c.key.ctrl && c.input === 'c') return { type: 'set', text: '' };
  if (c.key.return) return { type: 'newline' };
  return fieldEdit(c.input, c.key);
};

/** Enter: Briefy's task is filed as the box always filed it; a CLI is opened for you to drive. */
const enter = (c: KeyContext, pick: NewPick | undefined, text: string): Command[] => {
  const full = expandPastes(draftOf({ ...c.ui, newTask: text }));
  const boxed = rowBoxEnter(pick, full);
  if (boxed !== null) return boxed;
  // The agents form (`▸ agents`): an open agent is gone back into; with nothing to pick yet, Enter waits.
  const going = goingTo(pick);
  if (going !== null) return [{ type: 'go-room', taskId: going }];
  if (pick?.agents === true && pick.on === TASK) return [];
  return pick === undefined || pick.on === TASK ? fileIt(c, full) : openIt(pick, full);
};

/** Enter on a box a row opened in `+`'s place: one line about a task (task row 113), or a switch — null on `+`'s own. */
const rowBoxEnter = (pick: NewPick | undefined, text: string): Command[] | null => {
  if (pick?.line !== undefined) return [{ type: 'line-box', box: pick.line, text }];
  return pick?.switching === undefined ? null : switchIt(pick, pick.switching.taskId, text);
};

/** The form's own keys: Tab to the next answer to "who does it?" that can be picked, round (task row 64); ↑↓ down the
 *  list as it is drawn — the answers and, under the one picked, its model and effort (2026-10-05) — and on the switch
 *  form its rows; ←→ the choice on a row the arrows are on. Letters always type the line; null leaves the key to it. */
const pickKey = (c: KeyContext, pick: NewPick): Command[] | null => {
  if (c.key.tab) return tabbed(pick);
  const moved = c.key.upArrow || c.key.downArrow ? upDown(pick, c.key.upArrow ? -1 : 1) : null;
  if (moved !== null) return [patch({ newPick: moved })];
  // ←→ change a row's choice where the arrows are on one; on the answers they move the caret in the line, as anywhere.
  return c.key.leftArrow || c.key.rightArrow ? sideways(pick, c.key.leftArrow ? -1 : 1) : null;
};

/** ←→: the choice on the row the arrows are on; null on the answers, where they are the line's caret. */
const sideways = (pick: NewPick, by: 1 | -1): Command[] | null => (keysInRows(pick) && rowsOf(pick).length > 0 ? [patch({ newPick: stepChoice(pick, by) })] : null);

/** ↑↓: down the answers and the picked one's rows; on the switch form, round its rows; null where there is none. */
const upDown = (pick: NewPick, by: 1 | -1): NewPick | null => {
  if (pick.switching === undefined) return walkWho(pick, by);
  return rowsOf(pick).length === 0 ? null : stepRow(pick, by);
};

/** Tab: the next answer, on its own defaults — none on a switch, which moves the task it was opened on. */
const tabbed = (pick: NewPick): Command[] => {
  const next = pick.switching === undefined ? nextWho(pick) : null;
  return next === null ? [] : [patch({ newPick: pickWho(pick, next.id) })];
};

/** Enter on a room: its CLI, the words it starts on — none opens it idle, and a `/` is the CLI's own command — and the
 *  model and effort chosen, none being the CLI's own default (no flag). The room you are in is left when it opens. */
const openIt = (pick: NewPick, text: string): Command[] => {
  const carried = carriedOf(pick);
  return 'missing' in carried ? carried.missing : [{ type: 'open-room', cli: pick.on, prompt: text.trim(), ...carried.fields }];
};

/** What an Enter on a CLI carries beyond its words — an opening's and a switch's: the model and effort the rows are on,
 *  none for the CLI's own, which passes nothing, and the key typed in the field; or, with a key it runs on not typed
 *  yet, what is said instead of going on. */
const carriedOf = (pick: NewPick): { readonly fields: { readonly model?: string; readonly effort?: string; readonly key?: string } } | { readonly missing: Command[] } => {
  const keyed = keyedOf(pick);
  if ('missing' in keyed) return keyed;
  const { model, effort } = chosenOf(pick);
  return { fields: { ...(model === '' ? {} : { model }), ...(effort === '' ? {} : { effort }), ...keyed.key } };
};

/** The key a CLI whose agents run on one was given in the form's field, as a field to spread — none on a CLI that runs on
 *  none — or, with none typed yet, what is said instead of going on (task row 113). */
const keyedOf = (pick: NewPick): { readonly key: { readonly key?: string } } | { readonly missing: Command[] } => {
  if (!askingKey(pick)) return { key: {} };
  const key = pick.key ?? '';
  return key === '' ? { missing: [{ type: 'say', text: `paste ${nameOf(pick, pick.on)}'s key first — it runs on one here` }] } : { key: { key } };
};

/** The model and effort the form's rows are on — '' for the CLI's own, which passes nothing. */
const chosenOf = (pick: NewPick): { readonly model: string; readonly effort: string } => {
  const { models, efforts } = choicesOf(pick);
  return { model: models[pick.model] ?? '', effort: efforts[pick.effort] ?? '' };
};

/** Enter on a switch (task row 50): where the task goes, the model and effort chosen — none leaves each as it is — and
 *  your line, which it is told with the switch. */
const switchIt = (pick: NewPick, taskId: string, text: string): Command[] => {
  const carried = carriedOf(pick);
  const note = text.trim();
  return 'missing' in carried ? carried.missing : [{ type: 'switch-task', ask: { taskId, adapter: pick.on, ...carried.fields, ...(note === '' ? {} : { note }) } }];
};

/** The menu a right click opened: ↑↓ walk it, Enter runs the row it is on, the board's hinted letters run their
 *  own items, and Esc closes it (`cockpitEscape`).
 *  Every other key falls through, so a mistaken right click costs one keystroke and nothing else. */
export const rowMenuKey = (c: KeyContext, at: NonNullable<Ui['rowMenu']>): Command[] | null => {
  if (at.kind === 'board' && at.confirm !== undefined) return c.key.return ? [patch({ rowMenu: null }), ...confirmedActs(at.confirm, CONFIRM_YES)] : [];
  return menuPickKey(c, at);
};

/** Walk the grouped actions, retaining a Board merge's menu for its question. */
const menuPickKey = (c: KeyContext, at: NonNullable<Ui['rowMenu']>): Command[] | null => {
  const picks = at.kind === 'board' ? rowMenuPicks(at).filter((pick): pick is number => pick !== null) : rowMenuItems(at).map((_, i) => i);
  if (c.key.upArrow || c.key.downArrow) {
    const next = picks[Math.max(0, Math.min(picks.length - 1, picks.indexOf(at.at) + (c.key.upArrow ? -1 : 1)))];
    return next === undefined ? [] : [patch({ rowMenu: { ...at, at: next } })];
  }
  const item = c.key.return ? at.at : hintedItem(c, at);
  return item < 0 ? null : [...(boardMerge(at, item) ? [] : [patch({ rowMenu: null })]), { type: 'row-menu', menu: at, item }];
};

/** Only the board sheet advertises letters; a chord retains its existing meaning. */
const hintedItem = (c: KeyContext, at: NonNullable<Ui['rowMenu']>): number =>
  at.kind === 'board' && c.input !== '' && !c.key.ctrl && !c.key.meta && c.key.super !== true
    ? rowMenuItems(at).findIndex((item) => rowMenuItemKey(item) === c.input.toLowerCase()) : -1;

/** The box's answers by the key each has: its number, and the letter the reference CLI's own y/n questions take. */
const ANSWERS: Readonly<Record<string, number>> = { '1': CONFIRM_NO, n: CONFIRM_NO, '2': CONFIRM_YES, y: CONFIRM_YES, '3': CONFIRM_OTHER };

/** The box an act that cannot be undone asks first (task row 74): ↑↓ walk its answers, `1`/`n` and `2`/`y` take one —
 *  `3` the third where it has one (task row 123) — Enter takes the one the bar is on — `No` until you move it — and Esc
 *  is `No` (`cockpitEscape`). Every other key is held: the box is modal, and a stray letter typed under it would be a
 *  word in a line you never meant. The third answer opens its own box, which asks this one again when it is done. */
export const confirmKey = (c: KeyContext, box: Confirm): Command[] => {
  const last = box.other === undefined ? CONFIRM_YES : CONFIRM_OTHER;
  if (c.key.upArrow || c.key.downArrow) return [patch({ confirm: { ...box, at: Math.max(CONFIRM_NO, Math.min(last, box.at + (c.key.upArrow ? -1 : 1))) } })];
  const said = saidIn(c, box);
  return said === undefined || said > last ? [] : [patch({ confirm: null }), ...confirmedActs(box, said)];
};

/** The answer a key takes: the bar's on Enter, a number's or a letter's own — none for a chord. */
const saidIn = (c: KeyContext, box: Confirm): number | undefined => (c.key.return ? box.at : c.key.ctrl || c.key.meta ? undefined : ANSWERS[c.input.toLowerCase()]);

/** What an answer runs: the act on `yes`, the other answer's own act, nothing on `no`. */
const confirmedActs = (box: Confirm, said: number): Command[] => {
  const act = said === CONFIRM_YES ? box.act : said === CONFIRM_OTHER ? box.other?.act : undefined;
  return act === undefined ? [] : [{ type: 'menu-act', act }];
};

/** `^A [` and `^A r` put the arrows on a mode: `h j k l` and the arrow keys resize the split the focused pane
 *  is in, or walk its scrollback. Every other key falls through, so typing still works and Esc still leaves. */
const MODE_DIR: Readonly<Record<string, 'h' | 'j' | 'k' | 'l'>> = { h: 'h', j: 'j', k: 'k', l: 'l' };
export const modeKey = (c: KeyContext): Command[] | null => {
  if (c.ui.cockpit.mode === 'keys') return null;
  const dir = c.key.leftArrow ? 'h' : c.key.downArrow ? 'j' : c.key.upArrow ? 'k' : c.key.rightArrow ? 'l' : MODE_DIR[c.input];
  if (dir === undefined) return null;
  return [...modeKeys({ ui: c.ui, columns: c.columns, screenRows: c.screenRows, dock: c.dock }, dir, c.panes)];
};


/** A dialog that scrolls takes the page keys and the arrows before any region does (§1, §6): a card longer than
 *  its box is a question you have to be able to read to the end of, and the keys that read it are the ones every
 *  pager has. The **engine** clamps what this asks for, because the clamp is the room the box came out at.
 *
 *  `↑↓` only where nothing else has claimed them: an open card walks its own answers with them (`card-keys.ts`)
 *  and is asked first, so what is left here is the plan — which has no list to walk. */
/** Whether the dialog on top is one that scrolls (§1): a card that has not been put away, or a screen an event
 *  opened — the plan, `/why`, the gate. Those two carry a worker's own words and are as long as what it said.
 *
 *  **A hidden card takes its dialog with it.** A plan card is drawn *by* the plan dialog, so Esc on one leaves
 *  `ui.screen` set with nothing on screen — and four keys were then answered by a dialog nobody could see:
 *  `↑` stopped recalling the queue, PageDown stopped paging the pane, and `routeKey`'s "not bound" line never
 *  fired because commands *were* produced (R20 review). */
const hiddenCard = (c: KeyContext): boolean => c.question !== null && c.ui.cardHidden === c.question.questionId;
const scrollingModal = (c: KeyContext): boolean => topModal(c) === 'picker' || (!hiddenCard(c) && (c.ui.screen !== null || c.question !== null));

/** The page keys, when a dialog that scrolls is what they are pointed at. **Answered before the panes'** — the
 *  region you are looking at is the dialog, and a pane behind one is not (found by driving it, R27: PageDown on
 *  a card whose shell line ran past its box moved the pane underneath and the card not at all). */
const modalPageKey = (c: KeyContext): Command[] | null => {
  if (!scrollingModal(c)) return null;
  if (c.key.pageUp) return [{ type: 'scroll-modal', by: -1, unit: 'pages' }];
  return c.key.pageDown ? [{ type: 'scroll-modal', by: 1, unit: 'pages' }] : null;
};

/** A dialog drawn from an event with no card under it — `/why`, the gate — has no list to walk, so the arrows
 *  read it as well. A card keeps `↑↓` for its own answers, **the plan's included** (D6, 2026-09-16): its answers
 *  are rows under it now, and `card-keys.ts` walks them, so while a card is up only the page keys are taken here. */
export const modalKeys = (c: KeyContext): Command[] | null => {
  if (c.ui.screen === null || !scrollingModal(c)) return null;
  const action = whyAction(c);
  if (action !== null) return action;
  if (c.question !== null) return modalPageKey(c);
  if (c.key.upArrow) return [{ type: 'scroll-modal', by: -1, unit: 'rows' }];
  return c.key.downArrow ? [{ type: 'scroll-modal', by: 1, unit: 'rows' }] : modalPageKey(c);
};

/** PageUp and PageDown move the focused region **a page** — the rows it shows, less one (§2). A flat ten rows
 *  was a page on no terminal anybody has: on a forty-row pane it read as a nudge and on a short one it jumped
 *  past what you were reading. `^End` is still the way back to the live end. */
export const scrollKey = (c: KeyContext): Command[] | null => {
  // The full review owns its page keys; the cockpit is hidden underneath it.
  if (c.focus === 'review') return null;
  // A dialog covers what is under it, so its own content is what the page keys read.
  const modal = modalPageKey(c);
  if (modal !== null) return modal;
  const page = pageOf({ ui: c.ui, columns: c.columns, screenRows: c.screenRows, dock: c.dock });
  const by = c.key.pageUp ? page : c.key.pageDown ? -page : 0;
  if (by !== 0) return [patch({ cockpit: scrolled(c.ui.cockpit, by, c.panes) })];
  // `^End` is back to the live end, whatever the pane holds above it — and nothing is unseen there (T62 row 2).
  return c.key.end && c.key.ctrl ? [patch({ cockpit: atLiveEnd(c.ui.cockpit) })] : null;
};

