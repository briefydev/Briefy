// What a key's command does (R25): completion, submit, and the table that applies every `Command` the keymap
// emits. The component holds the state; this holds the behaviour, so both stay readable.
import type { KeyFlags } from './key-flags.js';
import type { Role } from '../core/roles.js';
import type { Program } from './handover.js';
import { reduceEditor, submitEditor, submitSecret, type Editor } from './editor.js';
import type { Command, Ui } from './keymap.js';
import type { TranscriptKey } from './transcript.js';
import { applyMention, mentionAt, type Popup } from './menu.js';
import type { BrowseAsk } from './browse.js';
import { emojiAt } from './emoji.js';
import type { RoomPick, SettingsKeep } from '../core/rpc.js';
import type { LineBox, SwitchAsk } from './new-form.js';
import type { ChatsAsk } from './chats-box.js';
import type { RowMenuAct, RowMenuOn } from './screens/row-menu.js';
import type { Tell } from './live.js';
import type { CommandAction } from './command-form.js';

export type SubmitInput = {
  readonly editor: { readonly ref: { current: Editor }; readonly update: (f: (e: Editor) => Editor) => void };
  /** The popup as it is drawn: a menu completes a command, a file list completes a mention. */
  readonly popup: Popup;
  readonly run: (text: string) => void;
  /** Whether the line goes to a secret card (`card-model.ts secretTakes`): sent without a trace in the history. */
  readonly secret?: () => boolean;
};

export type Submit = { readonly submit: () => void; readonly complete: () => void };

/** The list's first row is the line being typed, and the bar is on it. */
const onTyped = (p: Popup): boolean => p?.kind === 'history' && p.typed === true && p.index === 0;

/** Enter and Tab: complete what the popup offers, or send the draft. */
export const createSubmit = (i: SubmitInput): Submit => {
  /** A command that needs arguments is completed, never run: picking `/switch` from the menu used to send it
   *  bare, and the answer came back "no such adapter:" (R27 session). Only a complete command runs. */
  const completeMenu = (insert: string): void => {
    if (insert.endsWith(' ')) {
      i.editor.update((e) => reduceEditor(e, { type: 'set', text: insert }));
      return;
    }
    i.editor.update((e) => submitEditor({ ...e, text: insert }).editor);
    i.run(insert);
  };

  const completeFile = (path: string): void => {
    const current = i.editor.ref.current;
    const m = mentionAt(current.text, current.cursor);
    if (!m) return;
    const done = applyMention(current.text, m.start, current.cursor, path);
    i.editor.update((e) => ({ ...reduceEditor(e, { type: 'set', text: done.text }), cursor: done.cursor }));
  };

  /** `:sm` becomes the emoji, in place; the rest of the line stays. */
  const completeEmoji = (glyph: string): void => {
    const current = i.editor.ref.current;
    const m = emojiAt(current.text, current.cursor);
    if (!m) return;
    const text = `${current.text.slice(0, m.start)}${glyph} ${current.text.slice(current.cursor)}`;
    i.editor.update((e) => ({ ...reduceEditor(e, { type: 'set', text }), cursor: m.start + glyph.length + 1 }));
  };

  const send = (): void => {
    const r = (i.secret?.() === true ? submitSecret : submitEditor)(i.editor.ref.current);
    i.editor.update(() => r.editor);
    if (r.text !== null) i.run(r.text);
  };

  /** What the popup's focused item is, as text for the draft. */
  const chosen = (): string | null => {
    const p = i.popup;
    if (p === null) return null;
    const it = p.items[p.index];
    return it === undefined ? null : typeof it === 'string' ? it : it.insert;
  };

  /** What Tab takes: the focused item, or, with the bar still on the line being typed, the newest older one. */
  const taken = (): string | null => (onTyped(i.popup) && i.popup?.kind === 'history' ? i.popup.items[1] ?? null : chosen());

  const complete = (): void => {
    const p = i.popup;
    const it = taken();
    if (p === null || it === null) return;
    if (p.kind === 'menu' || p.kind === 'deck') completeMenu(it);
    else if (p.kind === 'files') completeFile(it);
    else if (p.kind === 'emoji') completeEmoji(it);
    else i.editor.update((e) => reduceEditor(e, { type: 'set', text: it }));
  };

  /** The popups whose focused row is already a whole line: ⏎ runs it rather than typing it again. A folder row
   *  is `/repo add <path>` in full, and completing it left the popup matching the very text it had just written —
   *  so ⏎ completed forever and `+ add a folder` could never adopt one (found by hand, R27). */
  const RUNS_ON_ENTER: ReadonlySet<string> = new Set(['history', 'folders']);

  /** The draft itself is what Enter sends: a secret being typed, or the list's own row for the line being typed. */
  const asTyped = (): boolean => i.secret?.() === true || onTyped(i.popup);

  const submit = (): void => {
    if (asTyped()) { send(); return; }
    const p = i.popup;
    const it = chosen();
    if (p !== null && RUNS_ON_ENTER.has(p.kind) && it !== null) {
      i.editor.update((e) => submitEditor({ ...e, text: it }).editor);
      i.run(it);
    } else if (p?.kind === 'emoji') complete();
    else if (p === null || it === null) send();
    else complete();
  };

  return { submit, complete };
};

export type ApplyInput = {
  readonly commandAction?: (action: CommandAction) => void;
  readonly newTask: () => void;
  readonly session: { readonly patch: (p: Partial<Ui>) => void; readonly say: Tell; readonly call: (method: string, params?: unknown, said?: string) => void; readonly quit: () => void; /** `→` on a card: the next waiting card; `back`, `←`, the one before. */ readonly defer: (back: boolean) => void };
  /** `cols` is the cells one row of the draft is drawn in, asked at the moment the key lands rather than held:
   *  a terminal can be resized between two keystrokes, and `↑`/`↓` walk the rows the draft wrapped to (1.37). */
  readonly editor: { readonly update: (f: (e: Editor) => Editor) => void; readonly submit: Submit; readonly cols: () => number };
  /** Screen-reader mode: a kill says what it removed, because the removal itself is silent. */
  readonly announce?: (text: string) => void;
  readonly view: { /** The first run's dry run (task row 54): start it, skip it, or leave it. */ readonly tour: (action: 'start' | 'skip' | 'leave') => void; readonly transcript: (key: TranscriptKey) => void; readonly pick: (index: number, role: Role) => void; readonly unqueue: () => void; /** Every waiting line goes next, once the answer it stops has ended. */ readonly sendNow: () => void; /** Enter on the row the pointer rests on (T18): the press a click there would be. */ readonly pressHovered: () => void; /** `y`: the pane's selection to the clipboard (T18 row 7). */ readonly copySelection: () => void; /** ↵ on the timeline (T18 row 6): the pane on that worker scrolls to the turn and opens it. */ readonly jumpTurn: (taskId: string, turn: number) => void; readonly editPlan: () => void; /** `^E` (T19 row 3): the draft in your editor, back as you saved it. */ readonly editDraft: () => void; readonly pastePicture: () => void; /** `^A o`: a worker's checkout in your editor (plan step 2b). */ readonly openCheckout: (taskId: string) => void; readonly signIn: (candidate: string, program: Program) => void; /** `ctrl+q l` over a room whose CLI shows its login screen: its CLI's login, then the room again on it. */ readonly roomSignIn: (taskId: string) => void; readonly dismissLogin: () => void; readonly attachRepo: (index: number) => void; readonly review: (taskId: string) => void; readonly reviewKey: (input: string, key: KeyFlags) => void; /** An item of a row's menu (§3, task row 74): the command it stands for, with that row filled in — or the box first, for an act that cannot be undone; the board's lit row's menu, from the keys; and the act the box was said yes to. */ readonly rowMenu: (menu: RowMenuOn, item: number) => void; readonly boardMenu: () => void; readonly menuAct: (act: RowMenuAct) => void; /** One key of the in-TUI folder browser: the half of it that has to read a directory (§C11). */ readonly browse: (ask: BrowseAsk) => void; /** `+`'s dialog: file the line as a task and open its tab (§5). */ readonly fileTask: (text: string) => void; /** `+`'s form on a room (2026-10-01): open it on the CLI, starting on the words, at the model and effort chosen. */ readonly openRoom: (pick: RoomPick & { readonly cli: string }) => void; /** The agents form's Enter on an agent open here (2026-10-05): back into it, on its own tab. */ readonly goRoom: (taskId: string) => void; /** `s` on a row (task row 50): the switch form on that task, and its Enter. */ readonly openSwitch: (taskId: string) => void; readonly switchTask: (ask: SwitchAsk) => void; /** `/chats`: older chats read, or another chat gone on with. */ readonly chats: (ask: ChatsAsk) => void; /** The rename box and the tell box (task row 113), and their Enter. */ readonly openLine: (box: LineBox) => void; readonly lineBox: (box: LineBox, text: string) => void; /** ↵ on a settings row being typed (task row 127): its line kept, the answer said on the row. */ readonly settingsKeep: (row: string, keep: SettingsKeep) => void; /** The open dialog's content moves, in rows or in pages (§1). The engine clamps it against the room the box was drawn in. */ readonly scrollModal: (by: number, unit: 'rows' | 'pages') => void; /** A line a key stood for, run as if typed (pass 4 §2). */ readonly runLine: (text: string) => void };
};

const KILLS: ReadonlySet<string> = new Set(['killWordBack', 'killWordForward', 'killToStart', 'killToEnd']);

/** One entry per `Command` kind; anything the keymap can emit is applied here and nowhere else. */
export const createApply = (i: ApplyInput): ((c: Command) => void) => {
  const table: Readonly<Record<string, (c: Command) => void>> = {
    'command-ui': (c) => { if (c.type === 'command-ui') i.commandAction?.(c.action); },
    patch: (c) => {
      if (c.type === 'patch') i.session.patch(c.patch);
    },
    edit: (c) => {
      if (c.type !== 'edit') return;
      const { action } = c;
      const cols = i.editor.cols();
      i.editor.update((e) => {
        const next = reduceEditor(e, action, { cols });
        if (i.announce !== undefined && KILLS.has(action.type) && next.killed !== '') i.announce(`removed: ${next.killed}`);
        return next;
      });
    },
    call: (c) => {
      if (c.type === 'call') i.session.call(c.method, c.params, c.said);
    },
    say: (c) => {
      if (c.type === 'say') i.session.say(c.text, '', c.note === undefined ? {} : { note: c.note });
    },
    'defer-card': (c) => {
      if (c.type === 'defer-card') i.session.defer(c.back === true);
    },
    attachRepo: (c) => {
      if (c.type === 'attachRepo') i.view.attachRepo(c.index);
    },
    // The list is another one for the line it leaves: its bar starts at the top, as after any key typed.
    submit: () => {
      i.editor.submit.submit();
      i.session.patch({ menuIndex: 0 });
    },
    tour: (c) => {
      if (c.type === 'tour') i.view.tour(c.action);
    },
    complete: () => {
      i.editor.submit.complete();
      i.session.patch({ menuIndex: 0 });
    },
    'open-new-task': i.newTask,
    quit: () => {
      i.session.quit();
    },
    'press-hovered': () => {
      i.view.pressHovered();
    },
    'copy-selection': () => {
      i.view.copySelection();
    },
    unqueue: () => {
      i.view.unqueue();
    },
    'send-now': () => {
      i.view.sendNow();
    },
    clearDraft: () => {
      i.editor.update((e) => ({ ...submitEditor(e).editor, text: '', cursor: 0 }));
    },
    transcript: (c) => {
      if (c.type === 'transcript') i.view.transcript(c.key);
    },
    pick: (c) => {
      if (c.type === 'pick') i.view.pick(c.index, c.role);
    },
    'edit-plan': () => {
      i.view.editPlan();
    },
    'edit-draft': () => {
      i.view.editDraft();
    },
    'paste-picture': () => { i.view.pastePicture(); },
    'open-checkout': (c) => {
      if (c.type === 'open-checkout') i.view.openCheckout(c.taskId);
    },
    'sign-in': (c) => {
      if (c.type === 'sign-in') i.view.signIn(c.candidate, c.program);
    },
    'dismiss-login': () => {
      i.view.dismissLogin();
    },
    'room-sign-in': (c) => {
      if (c.type === 'room-sign-in') i.view.roomSignIn(c.taskId);
    },
    review: (c) => {
      if (c.type === 'review') i.view.review(c.taskId);
    },
    'review-key': (c) => {
      if (c.type === 'review-key') i.view.reviewKey(c.input, c.key);
    },
    'row-menu': (c) => {
      if (c.type === 'row-menu') i.view.rowMenu(c.menu, c.item);
    },
    'board-menu': () => {
      i.view.boardMenu();
    },
    'menu-act': (c) => {
      if (c.type === 'menu-act') { i.session.patch({ commandForm: null }); i.view.menuAct(c.act); }
    },
    browse: (c) => {
      if (c.type === 'browse') i.view.browse(c.ask);
    },
    'file-task': (c) => {
      if (c.type === 'file-task') i.view.fileTask(c.text);
    },
    'open-room': (c) => {
      if (c.type === 'open-room') i.view.openRoom({ cli: c.cli, prompt: c.prompt, ...(c.model === undefined ? {} : { model: c.model }), ...(c.effort === undefined ? {} : { effort: c.effort }), ...(c.key === undefined ? {} : { key: c.key }) });
    },
    'open-switch': (c) => {
      if (c.type === 'open-switch') i.view.openSwitch(c.taskId);
    },
    'go-room': (c) => {
      if (c.type === 'go-room') i.view.goRoom(c.taskId);
    },
    chats: (c) => {
      if (c.type === 'chats') i.view.chats(c.ask);
    },
    'switch-task': (c) => {
      if (c.type === 'switch-task') i.view.switchTask(c.ask);
    },
    'open-line': (c) => {
      if (c.type === 'open-line') i.view.openLine(c.box);
    },
    'line-box': (c) => {
      if (c.type === 'line-box') i.view.lineBox(c.box, c.text);
    },
    'settings-keep': (c) => {
      if (c.type === 'settings-keep') i.view.settingsKeep(c.row, c.keep);
    },
    'scroll-modal': (c) => {
      if (c.type === 'scroll-modal') i.view.scrollModal(c.by, c.unit);
    },
    line: (c) => {
      if (c.type === 'line') i.view.runLine(c.text);
    },
  };
  return (c) => table[c.type]?.(c);
};
