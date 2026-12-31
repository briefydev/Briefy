// A press on a dialog is the key that row answers to. **Not a second implementation of the dialog's
// behaviour** — the hit is turned into the bar position and the keystroke it stands for, and then the ordinary
// key router runs. So a click on an answer and pressing that answer's key are the same code path by
// construction, which is what the accept line asks for, and a dialog that changes what a key does changes what
// a click does in the same edit.
//
// The mouse works everywhere inside Briefy, dialogs included: the permission card's answers, the plan card's three, the
// model and mode pickers, the command menu, and the three surfaces a command opens. Without this they would be
// keyboard-only, because the hit test knows nothing about a dialog.
//
// **Which row is which is the dialog's to say** (`Modal.picks`), never counted off the layout here. The card
// draws a consequence line under the row you are on, the dial draws shadow's two rows under the profiles, and
// the browser draws a path over its folders — counted from the bottom, a press on `keep` would answer `take back`. And
// a row is **taken** on one click wherever the keys take it on ↵: the tenth model of an Ollama list has no digit, and a
// click that only moved the bar there would read as a click that did nothing.
import { barred, walkOf } from './screens/opened.js';
import { ABOUT_INDENT, chipAt } from './screens/dialog.js';
import { OPTION_DIGITS } from './keys.js';
import type { Modal } from './screens/cockpit.js';
import { wideIn, type ModalAt } from './screens/cockpit-dialog.js';
import { TABS } from './settings-rows.js';
import { walkedRows } from './settings-model.js';
import { choiceAt } from './screens/settings-dialog.js';
import { movedOver } from './card-model.js';
import type { KeyContext, Ui } from './keymap.js';
import { pickWho, whoOf, type NewPick, type Who } from './new-form.js';
import { pickAt } from './screens/room-form.js';
import type { Zone } from './screens/capsule-box.js';

/** The columns the dialog's rows were laid out to, as the frame laid them (`cockpit-dialog.ts dialogCols`). */
const dialogWide = (c: KeyContext): number => wideIn(c.dialogCols ?? c.columns);

/** A press, expressed as the keyboard would express it: move the bar there, then press this. Either half may be
 *  missing — a click on the command menu only presses Enter, and a click on a memory row only moves the bar. */
export type Press = { readonly set?: Partial<Ui>; readonly input?: string; readonly key?: Partial<KeyContext['key']> };

/** The bar moved to a row and ↵ pressed on it: what a click on a list's row means everywhere here. */
const taken = (set: Partial<Ui>): Press => ({ set, key: { return: true } });

/** The picker: a row is a candidate, the chips above it are who the choice is for. Both are what `pickerKey`
 *  already answers — ↵ takes the row the bar is on, Tab moves the target. */
const picker = (pick: number | null, at: ModalAt): Press | null => {
  if (at.hit.kind === 'section') return { set: { pickFor: at.hit.index, pick: -1 } };
  return pick === null ? null : taken({ pick });
};

/** The dial: the row is the profile, and taking it is the digit that profile has. */
const dial = (pick: number | null): Press | null => (pick === null ? null : { input: OPTION_DIGITS[pick] ?? '' });

/** The `/` command menu: the row is the item, and Enter runs the one the bar is on. */
const menu = (pick: number | null): Press | null => (pick === null ? null : taken({ menuIndex: pick }));

/** The permission card: the row is the choice — or the consequence line under it, which is that choice's too —
 *  and a press on one walks the bar there and takes it, which is `↑↓` then `↵`. */
const card = (c: KeyContext, pick: number | null): Press | null => (pick === null ? null : taken({ choice: pick, ...(c.question === null ? {} : movedOver(c.ui, c.question.questionId, pick)) }));

/** The settings dialog (2026-10-01): a chip is its tab, and a row walks the bar there. A press on one of a row's
 *  choices is `⌥N`, that choice's own key (`settings-keys.ts`), and a press on a row that opens something — a model,
 *  a door, a ceiling — is ↵, as the key would be: one click takes it, as everywhere here (M1). */
const settingsRow = (c: KeyContext, at: ModalAt, now: NonNullable<Ui['settings']>, pick: number): Press => {
  // What was typed belongs to the row it was typed in: a press on another row lets it go, never keeps it there.
  const set: Partial<Ui> = { settings: { ...now, row: pick, input: pick === now.row ? now.input : null } };
  const row = walkedRows(TABS, now, c.settings)[pick];
  if (row?.kind === 'go' || row?.kind === 'typed') return taken(set);
  if (row?.kind !== 'choice' || at.hit.kind !== 'row') return { set };
  const word = choiceAt(row, at.hit.column, dialogWide(c));
  const n = row.choices.findIndex((x) => x.word === word);
  return n < 0 ? { set } : { set, input: String(n + 1), key: { meta: true } };
};
const settings = (c: KeyContext, at: ModalAt, pick: number | null): Press | null => {
  const now = c.ui.settings;
  if (now === null) return null;
  if (at.hit.kind === 'section') return { set: { settings: { ...now, tab: at.hit.index, row: 0, search: null, input: null } } };
  return pick === null ? null : settingsRow(c, at, now, pick);
};

/** The folder browser: a press walks the bar to that folder, and a press on the folder the bar is already on
 *  opens it — `→`'s own act. Never ↵: that *chooses* the folder, and adding a repo is not a thing one click
 *  on a list should be able to do. */
const browse = (c: KeyContext, pick: number | null): Press | null => {
  const b = c.ui.browse;
  if (pick === null || b === null) return null;
  return b.index === pick ? { key: { rightArrow: true } } : { set: { browse: { ...b, index: pick } } };
};

/** A view — the plan, `/why`, the gate, and the three surfaces pass 4 built. Their chords are drawn on the
 *  footer **inside their own rows**, so a press there is read against the very hints the screen was given
 *  (`keysOf`, `hintSpans`) — the rows sit at the opened dialog's indent (`cockpit-event.ts indented`), so the
 *  column is read from where the screen's own row begins; a press on a memory row walks the bar, as `↑↓` does. */
const view = (c: KeyContext, at: ModalAt): Press | null => {
  const v = c.ui.screen === null ? null : barred(c.ui.screen, c.ui.surface);
  if (v === null || at.hit.kind !== 'row') return null;
  const { index } = at.hit;
  const walk = walkOf(v, dialogWide(c) - ABOUT_INDENT)[index];
  if (walk !== null && walk !== undefined && c.ui.surface !== null) return { set: { surface: { ...c.ui.surface, at: walk } } };
  return null;
};

/** `+`'s form: a press on an answer to "who does it?" picks it, as Tab walking to it would — a greyed one, or the one
 *  already picked, changes nothing (task row 64); on a CLI, a model or an effort is picked where it is drawn (`room-form.ts`), its rows
 *  numbered after the answers (`new-form-modal.ts`). Its line and its legend answer as every dialog's do. Nothing
 *  moves while a CLI is opening. */
const whoTaken = (pick: NewPick, who: Who): Press | null => who.unavailable === '' && who.id !== pick.on ? { set: { newPick: pickWho(pick, who.id) } } : null;
const newTask = (c: KeyContext, at: ModalAt, row: number | null): Press | null => {
  const pick = c.ui.newPick;
  if (pick === undefined || pick.opening === true || at.hit.kind !== 'row' || row === null) return null;
  const answers = pick.switching === undefined ? whoOf(pick) : [];
  const who = answers[row];
  if (who !== undefined) return whoTaken(pick, who);
  const next = pickAt(pick, row - answers.length, at.hit.column, dialogWide(c));
  return next === null ? null : { set: { newPick: next } };
};

/** Every dialog whose rows mean something, by the name the builder gave it. `pick` is what the row stands for
 *  (`Modal.picks`), or the row itself where the dialog's rows are its list. The new-task form's rows are its chips;
 *  its line and legend are reached below by their chords and actions, which every dialog shares. */
const ROWS: Readonly<Record<string, (c: KeyContext, at: ModalAt, pick: number | null) => Press | null>> = {
  command: (c, _at, pick) => {
    const form = c.ui.commandForm ?? null;
    return form === null || pick === null ? null : { set: { commandForm: { ...form, at: pick } }, key: { return: true } };
  },
  picker: (_c, at, pick) => picker(pick, at),
  dial: (_c, _at, pick) => dial(pick),
  menu: (_c, _at, pick) => menu(pick),
  card: (c, at, pick) => {
    if (c.question?.secret !== true) return card(c, pick);
    if (pick === null || at.hit.kind !== 'row') return null;
    const button = chipAt(['Save', 'Back'], at.hit.column);
    return button === null ? null : { key: button === 0 ? { return: true } : { escape: true } };
  },
  settings: (c, at, pick) => settings(c, at, pick),
  browse: (c, _at, pick) => browse(c, pick),
  // `/chats`: as the folder browser, a press walks the bar and a press on the bar's row is its Enter.
  chats: (c, _at, pick) => {
    const box = c.ui.chats ?? null;
    return box === null || pick === null ? null : box.at === pick ? { key: { return: true } } : { set: { chats: { ...box, at: pick } } };
  },
  view: (c, at) => view(c, at),
  newTask: (c, at, pick) => newTask(c, at, pick),
  // The box an act that cannot be undone asks first (task row 74): a press on an answer is that answer, as `card`'s is.
  confirm: (c, _at, pick) => (pick === null || c.ui.confirm === undefined || c.ui.confirm === null ? null : taken({ confirm: { ...c.ui.confirm, at: pick } })),
};

/** The chords a legend spells as words rather than as the character they send (`dialog.ts`): a press on
 *  `↵ take it` is Enter, on `esc hide` is Esc, on `space answer in words` is the space, on `→ open` the arrow.
 *  `^c clear` is the chord itself: typed as written it put the two characters `^c` into the `+` box. Any other key
 *  is typed as it is written — `y`, `e`, `1`. Before the legend, Enter and Esc were the two action
 *  blocks under the key row and had a path of their own; a legend has one path for all of them. */
const CHORDS: Readonly<Record<string, Press>> = { '↵': { key: { return: true } }, esc: { key: { escape: true } }, tab: { key: { tab: true } }, space: { input: ' ' }, '→': { key: { rightArrow: true } }, '←': { key: { leftArrow: true } }, '↑↓': { key: { downArrow: true } }, '←→': { key: { rightArrow: true } }, '↑↓←→': { key: { downArrow: true } }, 'pgup/pgdn': { key: { pageDown: true } }, '^c': { input: 'c', key: { ctrl: true } } };

/** What a content row stands for, as the dialog said — or the row itself where it said nothing. */
const pickOf = (m: Modal | null, at: ModalAt): number | null => {
  if (at.hit.kind !== 'row') return null;
  return m?.picks === undefined ? at.hit.index : (m.picks[at.hit.index] ?? null);
};

/** `+`'s capsule (`capsule-modal.ts`): the part of a row pressed is the key it stands for — the chip is ⇥, ↵ is Enter, a
 *  `‹ ›` choice is its arrow with the status line's arrows put on it, a panel row is the bar moved there and ↵, a pin its
 *  number. Never a second way of doing what the keys do (M1). */
const CAPSULE_KEYS: Readonly<Record<string, Press>> = { chip: { key: { tab: true } }, enter: { key: { return: true } }, esc: { key: { escape: true } } };

/** A `‹ ›` choice pressed: the status line's arrows put on its row, then its arrow — `‹` back, the rest on. */
const stepped = (pick: NewPick, row: string, by: string): Press | null =>
  row === 'model' || row === 'effort' ? { set: { newPick: { ...pick, inRows: true, row } }, key: by === '-1' ? { leftArrow: true } : { rightArrow: true } } : null;

/** The act of the part under a column, in its three words — `step:model:-1` — '' where none is. */
const actAt = (zones: readonly Zone[], column: number): readonly [string, string, string] => {
  const [verb = '', what = '', by = ''] = (zones.find((z) => column >= z.from && column < z.to)?.act ?? '').split(':');
  return [verb, what, by];
};

const capsulePress = (c: KeyContext, zones: readonly Zone[], column: number): Press | null => {
  const [verb, what, by] = actAt(zones, column);
  const pick = c.ui.newPick;
  if (verb === 'pin') return { input: String(Number(what) + 1) };
  if (verb === 'step' && pick !== undefined) return stepped(pick, what, by);
  if (verb === 'entry' && pick?.panel !== undefined) return taken({ newPick: { ...pick, panel: { ...pick.panel, at: Number(what) } } });
  return CAPSULE_KEYS[verb] ?? null;
};

/** A key that waits for ↵ (`keymap-dialogs.ts timelineKey`): pressing its words is both. */
const legendPress = (c: KeyContext, key: string): Press => {
  const { timeline, usage } = c.ui;
  if (key === 'f' && timeline !== null) return { set: { timeline: { ...timeline, fork: true } }, key: { return: true } };
  if (key === 's' && usage !== undefined && usage !== null) return { set: { usage: { ...usage, status: true } }, key: { return: true } };
  return CHORDS[key] ?? { input: key };
};

/** What a press means, before the key router runs it. `null` is a press on the dialog's own chrome — its border,
 *  its title, a blank row — which is the dialog's to swallow and nobody else's to act on. */
export const pressFor = (c: KeyContext, at: ModalAt, o: { readonly modal: Modal | null }): Press | null => {
  if (o.modal?.capsule !== undefined) return at.hit.kind === 'row' ? capsulePress(c, o.modal.capsule.zones[at.hit.index] ?? [], at.hit.column) : null;
  if (at.hit.kind === 'key') return legendPress(c, at.hit.key);
  return ROWS[at.id ?? '']?.(c, at, pickOf(o.modal, at)) ?? null;
};

/** A press on a popup drawn **on the composer's own rows** — one or two items in place of the line you type on
 *  (`cockpit-live.ts`, §1). The row is the item, and taking it is what ↵ does with the bar on it: a folder row
 *  runs, a file completes, a command inserts (`commands.ts`). `^R`'s history keeps its own bar. */
export const popupPress = (c: KeyContext, index: number): Press | null => {
  if (c.popup === null || index < 0 || index >= c.popup.items.length) return null;
  return taken(c.ui.search === null ? { menuIndex: index } : { search: { ...c.ui.search, index } });
};
