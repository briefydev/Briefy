// Esc (M17 17.3 split from the keymap): it closes whatever is open over the room, steps back one screen, leaves
// the floor for the room, interrupts the turn, declines the card, and last of all clears the draft — in that order,
// so the key always does the nearest thing and never two.
import { addressedCard, cardTakes, cardWaits } from './card-model.js';
import { leaveRow } from './card-keys.js';
import { cockpitEscape } from './keymap-cockpit.js';
import { inSight, offerKeys } from './keymap-offer.js';
import type { Command, Focus, KeyContext, Ui } from './keymap.js';
import { DOUBLE_MS, patch, stopShown } from './keymap-cmd.js';
import { pickerEscape } from './keymap-screens.js';
import { topModal, viewShown } from './modal-stack.js';
import { selectTab, tabOf } from './cockpit-tree.js';


const PANE_FOCUS: ReadonlySet<Focus> = new Set(['help', 'transcript', 'agents', 'files']);
/** Esc steps back one screen: attached → the worker → the tasks → the composer; the graph and the repos → the tasks. */
const BACK: Readonly<Partial<Record<Focus, Focus>>> = { pty: 'worker', worker: 'agents', graph: 'agents', repos: 'agents' };

const escapeDraft = (c: KeyContext): Command[] => {
  if (c.popup !== null) return [{ type: 'edit', action: { type: 'clear' } }];
  // Two presses inside the decoder's escape window reach here as **one** key, `ESC ESC` (escape with meta): that
  // key is the double itself (T66 row 5). Timed as two, a quick double tap cleared nothing, whatever the draft.
  if (c.editor.text !== '' && (c.key.meta || c.now - c.ui.lastEsc < DOUBLE_MS)) return [{ type: 'clearDraft' }];
  return [patch({ lastEsc: c.now })];
};

/** A card outranks every dialog you opened yourself (`modalsOf` draws it last), so Esc reaches it first — and
 *  Esc **hides** it (§6). It stays pending, its row stays `blocked`, its pane's title says how to get it back,
 *  and ⏎ or Space on an empty composer brings it back. `n` is what declines; Esc never decided anything. */
const hideCard = (c: KeyContext): Command[] | null => {
  const q = c.question;
  // One that is up and does not take your keys yet still goes away: hiding it answers nothing.
  const waits = c.focus === 'input' && q !== null && ((!cardWaits(c.ui, q) && !cardTakes(c.ui, c)) || addressedCard(c.ui, q));
  if ((c.focus !== 'card' && !waits) || q === null || c.ui.cardHidden === q.questionId) return null;
  // A secret card's half-typed line goes with it (`card-line.ts`).
  return [patch({ cardHidden: q.questionId, modalScroll: 0 })];
};

/** The dial and the usage card close on Esc and say nothing else; the card's workers and chat pages go back to the card. What
 *  closes the one that is open, or null. */
const shutOf = (ui: KeyContext['ui']): Partial<KeyContext['ui']> | null => {
  const usage = ui.usage ?? null;
  if (ui.dial) return { dial: false, dialPick: null };
  if ((ui.chats ?? null) !== null) return { chats: null };
  if (usage === null) return null;
  return usage.page === 'workers' || usage.page === 'chat' ? { usage: { taskId: usage.taskId }, modalScroll: 0 } : { usage: null };
};

/** Esc closes whatever is open over the room, or steps back one screen; null when nothing is open. */
const closeOpen = (c: KeyContext): Command[] | null => {
  // Out of the own-words row first, with its words kept; the next Esc puts the card away.
  const card = leaveRow(c, 0) ?? hideCard(c);
  if (card !== null) return card;
  if (c.ui.picking) return pickerEscape(c);
  const shut = shutOf(c.ui);
  if (shut !== null) return [patch(shut)];
  if (c.ui.search !== null) return [patch({ search: null })];
  if (c.ui.deck) return [patch({ deck: false, menuIndex: 0 })];
  if (c.ui.files !== null) return [patch({ focus: c.ui.files.from, files: null })];
  if (c.ui.replay !== null) return [patch({ replay: null })];
  return closeView(c);
};
const clearMemorySearch = (surface: NonNullable<Ui['surface']>): Ui['surface'] => surface.searching === true || surface.filter ? { ...surface, searching: false, filter: surface.searching === true ? surface.filter ?? '' : '', at: 0 } : null;
const closeMemory = (c: KeyContext): Command[] | null => {
  const surface = c.ui.surface;
  if (c.ui.screen?.kind === 'memory' && surface !== null) {
    const clear = clearMemorySearch(surface);
    if (clear !== null) return [patch({ surface: clear })];
  }
  if (c.ui.screen?.kind === 'why' && (c.ui.memoryReturn ?? null) !== null) return [patch({ ...c.ui.memoryReturn, memoryReturn: null, modalScroll: 0 })];
  return null;
};
const closeView = (c: KeyContext): Command[] | null => {
  const memory = closeMemory(c);
  if (memory !== null) return memory;
  // The view that is **drawn**: one that arrived while you held a terminal's keys waits behind it unseen, and Esc
  // there is the dialog's you opened over it — never a view you have not read (the box's review, 2026-10-01).
  if (viewShown(c) !== null) return [patch({ screen: null, surface: null })];
  return null;
};

/** Esc steps back one screen — to the floor's composer when the floor is up — or out of a pane; null otherwise. */
const stepBack = (c: KeyContext): Command[] | null => {
  // The review pane leaves through its own key, which also lets the review go (T64 row 2): Esc used to end here
  // with nothing matched and fall through to the draft, so it did nothing — only `q` left, and nothing said so.
  if (c.focus === 'review') return [{ type: 'review-key', input: c.input, key: c.key }];
  // On the crew, Esc lets its filter go before it leaves: every row back, and the keys stay where they are.
  if (c.focus === 'agents' && (c.ui.crewFilter ?? null) !== null) return [patch({ crewFilter: null })];
  const back = BACK[c.focus];
  // Every step back lands on the composer now: it is the cockpit's own line, and there is nowhere else.
  if (back !== undefined) return [patch({ focus: 'input', attached: null })];
  return PANE_FOCUS.has(c.focus) ? [patch({ focus: 'input' })] : null;
};

/** Esc with nothing open: the turn, the login, the draft — in that order. The card is not here any more: it is
 *  hidden by `closeOpen` before anything else, because Esc on a card is "put this away", never "refuse it" (§6). */
const escapeRest = (c: KeyContext): Command[] => {
  const turn = turnEscape(c);
  if (turn !== null) return turn;
  // Esc on the first run's welcome card is "no thanks" (task row 54): the card goes for good.
  if (c.editor.text === '' && c.ui.welcome !== null) return [{ type: 'tour', action: 'skip' }];
  if (c.focus === 'card' && c.login) return [{ type: 'dismiss-login' }];
  return escapeDraft(c);
};

/** Esc on the turn and what stands around it (the design, 2026-10-22): while it runs Esc stops it, lines waiting or
 *  not, as a plain agent's does. With one waiting it dropped the line and the work ran on (2026-12-15). At rest, `Not now`: the latest reply's offer is put away. */
const turnEscape = (c: KeyContext): Command[] | null => {
  const empty = c.editor.text === '';
  if (c.busy) return [stopShown(c)];
  const offered = offerKeys(c) && empty ? c.chips[0]?.at : undefined;
  return offered === undefined ? null : inSight(c, [patch({ offerShut: offered })]);
};

/** In the dry run Esc is the way home (task row 54): one press from wherever `d` left the keys — the worker's pane,
 *  the diff — and never three steps back through panes the run opened for you. */
const tourHome = (c: KeyContext): Command[] | null => (c.ui.tour !== null && c.editor.text === '' ? [{ type: 'tour', action: 'leave' }] : null);

const readingBack = (c: KeyContext): Command[] | null => {
  const pane = tabOf(c.ui.cockpit).focused;
  const read = c.ui.commandReads?.[pane];
  if (read === undefined || topModal(c) !== null) return null;
  const { backSettings, backForm, backView, backDraft, ...kept } = read;
  const reset = patch({ commandReads: { ...c.ui.commandReads, [pane]: kept }, focus: 'input', cockpit: selectTab(c.ui.cockpit, read.backTab ?? c.ui.cockpit.briefy.id) });
  if (backSettings !== undefined) return [reset, patch({ settings: backSettings })];
  if (backForm !== undefined) return [reset, patch({ commandForm: backForm })];
  if (backView !== undefined) return [reset, patch(backView)];
  return backDraft === undefined ? [reset] : [reset, { type: 'edit', action: { type: 'set', text: backDraft } }];
};

export const escapeKey = (c: KeyContext): Command[] => {
  const reading = readingBack(c);
  if (reading !== null) return reading;
  const closed = closeOpen(c) ?? tourHome(c) ?? stepBack(c);
  if (closed !== null) return closed;
  // On the floor Esc is one step out (rule 8): the address first, then the selection; a card waits where it is —
  // `later` — and the turn keeps running. Off the floor, letting go of the attachment comes first.
  const stepped = cockpitEscape(c);
  if (stepped !== null) return [...stepped];
  if (c.ui.attached !== null) return [patch({ attached: null })];
  return escapeRest(c);
};
