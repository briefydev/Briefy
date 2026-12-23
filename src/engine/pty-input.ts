import { inRow } from '../ui/card-keys.js';
import { addressedCard, cardHolds, takesWords } from '../ui/card-model.js';
import type { CommandForm } from '../ui/command-form.js';
// What a worker's own terminal hears besides its keys (rooms P1a, task row 2): a paste, and whether its pane holds
// the keys. Both stopped at Briefy. A paste while the keys were the worker's landed in Briefy's own composer, and
// focus in and out — which both agent CLIs turn on (mode 1004) to know when nobody is looking — was never sent
// (rooms reference, terminal A7, A8). Now a paste goes to the program the way its terminal would send it, and the
// program is told when its pane gains and loses the keys, and when the window does.
import { keysCall } from '../core/rpc.js';
import { PASTE_OFF, PASTE_ON } from '../core/vt-talk.js';
import { reduceEditor } from '../ui/editor.js';
import { boardHasKeys, toChat } from '../ui/keymap-board.js';
import { askingKey, editDraft } from '../ui/new-form.js';
import { overTerminal, topModal } from '../ui/modal-stack.js';
import { pastedInto } from '../ui/settings-keys.js';
import { settingsIn } from '../ui/screens/settings-dialog.js';
import type { Session, State } from './session.js';

const ESC = '\u001b';
const FOCUS_IN = `${ESC}[I`;
const FOCUS_OUT = `${ESC}[O`;

type Keys = { readonly taskId: string; readonly bytes: string };
/** What the pane's input reads of the client: who holds the keys, whether the window does, the screens answered. */
export type Holding = { readonly ui: Pick<State['ui'], 'focus' | 'attached' | 'focused'>; readonly extra: Pick<State['extra'], 'screens'> };

/** The task whose own terminal holds the keys, with the screen the daemon answered for it; null for none. */
const holding = (st: Holding): { readonly taskId: string; readonly keys: NonNullable<Holding['extra']['screens'][string]>['keys'] } | null => {
  const taskId = st.ui.focus === 'pty' ? st.ui.attached : null;
  const screen = taskId === null ? undefined : st.extra.screens[taskId];
  return taskId === null || screen === undefined ? null : { taskId, keys: screen.keys };
};

/** A paste while a worker's terminal holds the keys, as its terminal would send it: inside the bracketed-paste
 *  markers when the program asked for them (2004) — with any end marker in the text taken out, so no paste can end
 *  itself early and type the rest as keys — and otherwise its line breaks as the returns a terminal sends. Null
 *  when the keys are Briefy's: the paste is the composer's, as before. */
export const pasted = (st: Holding, text: string): Keys | null => {
  const at = holding(st);
  if (at === null) return null;
  const bytes = at.keys.paste ? `${PASTE_ON}${text.replaceAll(PASTE_OFF, '')}${PASTE_OFF}` : text.replace(/\r?\n/gu, '\r');
  return { taskId: at.taskId, bytes };
};

/** A paste, where it belongs: the `+` box's line when the box is on top; nowhere when another dialog is up over the
 *  terminal whose keys you hold — the program under it hears nothing (`modal-stack.ts overTerminal`); else the
 *  program whose terminal holds the keys; else a path dropped on the composer; else the draft. A paste into the box
 *  used to land in the composer's draft behind it (the box's review, 2026-10-01). */
type PasteSession = Pick<Session, 'state' | 'updateEditor' | 'frame' | 'patch'>;
const pasteCommand = (s: PasteSession, text: string): boolean => {
  const f = s.frame();
  const form = f.ui.commandForm;
  if (topModal(f) === 'picker') { s.patch({ pickQuery: `${f.ui.pickQuery ?? ''}${text}`, pick: -1 }); return true; }
  if (pasteMemory(s, text)) return true;
  if (topModal(f) === 'command' && form !== undefined && form !== null) {
    pasteForm(s, form, text);
    return true;
  }
  return false;
};
const pasteMemory = (s: PasteSession, text: string): boolean => {
  const f = s.frame();
  if (topModal(f) !== 'view' || f.ui.screen?.kind !== 'memory' || f.ui.surface === null) return false;
  s.patch({ surface: { ...f.ui.surface, filter: `${f.ui.surface.filter ?? ''}${text}`, searching: true, at: 0 } });
  return true;
};
const pasteExisting = (s: PasteSession, text: string): boolean => {
  const f = s.frame();
  const top = topModal(f);
  if (f.ui.newTask !== null && top === 'newTask') pasteDraft(s, text);
  if (f.ui.settings !== null && top === 'settings') s.patch({ settings: pastedInto(f.ui.settings, text, settingsIn(f)) });
  return top === 'newTask' || top === 'settings';
};
const pasteDraft = (s: PasteSession, text: string): void => {
  const { ui } = s.frame();
  const pick = ui.newPick;
  if (pick?.opening === true) return;
  if (pick?.panel !== undefined) {
    s.patch({ newPick: { ...pick, panel: { ...pick.panel, filter: `${pick.panel.filter}${text}`.replace(/\s+/gu, ' '), at: 0 } } });
  } else if (pick !== undefined && askingKey(pick)) {
    s.patch({ newPick: { ...pick, key: `${pick.key ?? ''}${text}`.replace(/\s/gu, '') } });
  } else s.patch(editDraft(ui, { type: 'insert', text }));
};
export const paste = (s: Pick<Session, 'state' | 'updateEditor' | 'frame' | 'patch'>, text: string, o: { readonly call: (method: string, params?: unknown) => void; readonly insertDrop: (text: string) => boolean }): void => {
  const f = s.frame();
  if (pasteCommand(s, text)) return;
  if (pasteExisting(s, text) || overTerminal(f)) return;
  const to = pasted(s.state(), text);
  if (to !== null) { o.call('task.keys', keysCall(to.taskId, to.bytes)); return; }
  if (!wordsRow(s)) return;
  if (!o.insertDrop(text)) s.updateEditor((e) => reduceEditor(e, { type: 'insert', text }));
  // The text is in the box, so the keys are too, as a letter typed on the board gives them back (`keymap.ts
  // boardOrInput`): left with the board, the next Enter opened its lit row while the paste waited in the box.
  s.patch({ menuIndex: 0, ...(boardHasKeys(f) ? toChat(f).patch : {}) });
};

/** Where words may land now. With a card up that is its own row, which they open; false on a card that takes none. */
const wordsRow = (s: PasteSession): boolean => {
  const { ui, question } = s.frame();
  if (!cardHolds(ui, question)) return true;
  const row = takesWords(question) ? inRow(question) : null;
  if (row !== null && !addressedCard(ui, question)) s.patch(row);
  return row !== null;
};

type Told = { readonly taskId: string; readonly focused: boolean };

/** Who should hear the keys are in its pane, now: the program holding them that asked (1004), with the window's own
 *  focus; null for none. */
const toldNow = (st: Holding): Told | null => {
  const at = holding(st);
  return at?.keys.focus === true ? { taskId: at.taskId, focused: st.ui.focused } : null;
};

/** Out, to the program that had the keys — if it still listens: one that stopped asking is told nothing more. */
const leaving = (st: Pick<Holding, 'extra'>, was: Told | null, now: Told | null): readonly Keys[] =>
  was?.focused === true && was.taskId !== now?.taskId && st.extra.screens[was.taskId]?.keys.focus === true ? [{ taskId: was.taskId, bytes: FOCUS_OUT }] : [];

/** In or out, to the program that has the keys, when that is news to it. */
const arriving = (was: Told | null, now: Told | null): readonly Keys[] =>
  now !== null && (was?.taskId !== now.taskId || was.focused !== now.focused) ? [{ taskId: now.taskId, bytes: now.focused ? FOCUS_IN : FOCUS_OUT }] : [];

/** Focus reports (1004) to the program that asked for them: in when its pane takes the keys with the window in
 *  front, out when either goes — said on a change only, as a terminal says it. A program that stopped asking is
 *  told nothing more. */
export const focusReports = (o: { readonly state: () => Holding; readonly send: (keys: Keys) => void }): (() => void) => {
  let told: Told | null = null;
  return () => {
    const st = o.state();
    const now = toldNow(st);
    for (const keys of [...leaving(st, told, now), ...arriving(told, now)]) o.send(keys);
    told = now;
  };
};

const pasteForm = (s: PasteSession, form: CommandForm, text: string): void => {
  if (form.editing !== null && !form.busy) s.patch({ commandForm: { ...form, editor: reduceEditor(form.editor, { type: 'insert', text }), at: -1 } });
};
