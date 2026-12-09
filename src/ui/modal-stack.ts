// Which dialogs are open over the cockpit, in the order they stack — and so which one is **on top**. One order,
// read twice: the frame draws the top of it (`screens/cockpit-modals.ts modalsOf`) and the keys go to the top of
// it (`keymap-stack.ts`). It used to be two orders. `modalsOf` held the stack and drew its last entry; the router
// asked every dialog in an order of its own, the picker before the card. So the first-run picker, re-opened by a
// re-attach under a card that had just arrived, was drawn nowhere and asked first: every letter and Space the
// owner typed at the card died in `pickerKey`, and Enter chose a model on a dialog nobody could see — the
// "hanging UI" (16Sept_Problems.md row 13, 2026-09-16). What is drawn is what is asked, by construction (R7, R29).
import type { FrontListResult } from '../core/rpc.js';
import type { Command, Ui } from './keymap.js';
import { shownRoles, type Role } from '../core/roles.js';
import type { Popup } from './menu.js';
import type { ModalId } from './screens/cockpit.js';
import { barred, type Viewed } from './screens/opened.js';
import { holdingKeys } from './breakpoint.js';
import { typingIn } from './card-home.js';
import type { Question } from './state.js';

/** The facts that decide what is open. The frame's input and the key router's context both carry them, so
 *  either can ask, and neither needs the other built first. */
export type Facts = {
  readonly ui: Pick<Ui, 'settings' | 'commandForm' | 'dial' | 'picking' | 'newTask' | 'newPick' | 'browse' | 'screen' | 'surface' | 'cardHidden' | 'summoned' | 'timeline' | 'osPicker' | 'focus' | 'attached' | 'rowMenu' | 'confirm' | 'usage'>;
  readonly question: Question | null;
  readonly popup: Popup;
  readonly fronts: FrontListResult | null;
};

/** How many of a popup's items fit where the composer's line was (§1: "a picker of at most 2 items replaces the
 *  composer rows in place"). Anything larger is a dialog.
 *
 *  **The `/` command menu is never one of them.** A single match drawn on the composer's own line reads as a
 *  word appearing where you were typing — `/model  menu` was the owner's report, and it is the same list whether
 *  it has one row or forty, so it is the same dialog: on the stack for the keys, and drawn as the dock's rows
 *  above the composer (`screens/dock-above.ts`, row 10, 2026-09-16 — §4.10's "a modal" was herdr's shape). */
export const INLINE_ITEMS = 2;
const alwaysADialog = (kind: string): boolean => kind === 'menu' || kind === 'deck';

/** The popup drawn as a dialog rather than on the composer's rows, or null. */
export const menuShown = (f: Pick<Facts, 'popup'>): NonNullable<Popup> | null => {
  const popup = f.popup;
  if (popup === null) return null;
  return alwaysADialog(popup.kind) || popup.items.length > INLINE_ITEMS ? popup : null;
};

/** What is said in place of the picker when it has no row to show, or null when it has one. Opened on an empty list
 *  it was drawn nowhere and still held Esc (`closeOpen`): `/model` in the dry run, which runs on no model, seemed to
 *  do nothing, and so did the Esc after it (task row 55). So every opener asks this first, and says it instead. */
export const unpickable = (fronts: FrontListResult | null): string | null => {
  if (fronts === null) return 'the models are still being listed — ask again in a moment';
  return fronts.fronts.length === 0 ? 'no model to pick — none is signed in here; `briefy doctor` says what it can see' : null;
};

/** Settings and the Deck open the same role tab, with the same loading and disabled answers. */
export const rolePicker = (role: Role, fronts: FrontListResult | null, tests?: string): readonly Command[] => {
  const pickFor = shownRoles(tests).indexOf(role);
  const why = pickFor < 0 ? 'no tester runs while tests first is off · /tests auto or /tests on brings it back' : unpickable(fronts);
  return why === null ? [{ type: 'patch', patch: { picking: true, pick: -1, pickFor } }] : [{ type: 'say', text: why }];
};

/** The picker, when it is open and has rows to show: `/model`'s, or the first-run one. */
export const pickerShown = (f: Pick<Facts, 'ui' | 'fronts'>): FrontListResult | null => (f.ui.picking && unpickable(f.fronts) === null ? f.fronts : null);

/** A box being typed in is the one dialog of yours a view that arrives waits under, as a card does (`card-home.ts typingIn`)
 *  — unless it is the plan of the card you summoned over it. */
const waitsUnder = (f: Pick<Facts, 'ui' | 'question'>): boolean =>
  typingIn(f.ui) && !(f.ui.screen?.kind === 'plan' && f.question?.kind === 'plan' && f.ui.summoned === f.question.questionId);

/** The event dialog the cockpit is showing (§1). A **plan card is the plan dialog**: the S6 model carries the
 *  same three answers and the estimate they are about, so the plain card is not drawn over it — the two would be
 *  the same question asked twice. Hidden with its card, and brought back with it. */
export const viewShown = (f: Pick<Facts, 'ui' | 'question'>): Viewed | null => {
  const view = f.ui.screen;
  const q = f.question;
  // Never over a terminal whose keys you hold, as a card is not: a gate, a plan or a why arrives unasked, and drawn
  // over a room it would take the keys mid-word. It waits, and is there after `^Q` (`breakpoint.ts`).
  if (view === null || holdingKeys(f.ui) || waitsUnder(f)) return null;
  return view.kind === 'plan' && q?.kind === 'plan' && f.ui.cardHidden === q.questionId ? null : barred(view, f.ui.surface);
};

/** The card, when it is drawn: pending, not put away with Esc, and not a plan card whose dialog is the plan's. */
export const cardShown = (f: Pick<Facts, 'ui' | 'question'>): Question | null => {
  const q = f.question;
  // Never over a terminal whose keys you hold: the card waits for `^Q`, and the status bar says so (`breakpoint.ts`).
  if (q === null || f.ui.cardHidden === q.questionId || holdingKeys(f.ui)) return null;
  return q.kind === 'plan' && f.ui.screen?.kind === 'plan' ? null : q;
};

/** Every dialog that could be open, innermost last. A card outranks a dialog you opened yourself — it is the one
 *  thing that arrived unasked and is holding a worker up. */
const STACK: readonly (readonly [ModalId, (f: Facts) => boolean])[] = [
  ['timeline', (f) => f.ui.timeline !== null],
  ['settings', (f) => f.ui.settings !== null],
  ['dial', (f) => f.ui.dial],
  ['usage', (f) => (f.ui.usage ?? null) !== null],
  ['picker', (f) => pickerShown(f) !== null],
  ['menu', (f) => menuShown(f) !== null],
  ['command', (f) => (f.ui.commandForm ?? null) !== null && !f.ui.picking],
  ['newTask', (f) => f.ui.newTask !== null && !(f.ui.picking && f.ui.newPick?.choosingWorker === true)],
  ['browse', (f) => f.ui.browse !== null],
  ['view', (f) => viewShown(f) !== null],
  ['card', (f) => cardShown(f) !== null],
  // The box an act that cannot be undone asks first (task row 74): opened by your own click a moment ago, so it stands
  // over a card that arrived meanwhile, which waits under it.
  ['confirm', (f) => (f.ui.confirm ?? null) !== null],
  // The machine's folder picker is out: it is modal, so its dialog sits over everything, a card included — the
  // card is still there when the picker answers.
  ['osPicker', (f) => f.ui.osPicker === true],
];

/** The dialogs open right now, innermost last: the frame draws the last and the keys reach the last. */
export const openModals = (f: Facts): readonly ModalId[] => STACK.filter(([, open]) => open(f)).map(([id]) => id);

/** The dialog on top — the one drawn, the one the keys reach — or null when nothing is open over the panes. */
export const topModal = (f: Facts): ModalId | null => openModals(f).at(-1) ?? null;

/** **A card stands in the tray** (the owner, 2026-10-14): the dialog on top is a card — or the plan's dialog, which carries
 *  its card's answers (`cockpit-modals.ts planAnswered`) — and so it grows up out of the composer (`glass-box.ts`). One
 *  reading for the frame, its motion and the dock that makes room for it (R7). */
export const trayUp = (f: Facts): boolean => {
  // No card pending, no tray: a frame at rest never walks the stack for it.
  if (f.question === null) return false;
  const top = topModal(f);
  return top === 'card' || (top === 'view' && f.question.kind === 'plan' && f.ui.screen?.kind === 'plan');
};

/** **A dialog you opened is up over the terminal whose keys you hold** — a room, or a worker's own terminal: the `+`
 *  box, the row menu, the dial. Then it has the keys, the paste and the pointer until it closes, and the terminal has
 *  them back after; the program under it hears nothing meanwhile. The owner clicked `+` in a room, and Esc and every
 *  letter went into the CLI under a box that stayed up (2026-10-01). Cards and views never count — they wait for `^Q`
 *  (`cardShown`, `viewShown`) — and neither does the `/` menu, which is the composer's own. */
export const overTerminal = (f: Facts): boolean => {
  if (!holdingKeys(f.ui)) return false;
  const top = topModal(f);
  return f.ui.rowMenu !== null || (top !== null && top !== 'menu');
};
