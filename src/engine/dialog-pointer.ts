// A press on a dialog, or on the line you type into (M1). Its own module because `engine/pointing.ts` is at the
// 300-line rule and because this is the one place a *pointer* borrows the *keyboard's* router: the click is
// turned into the bar position and the keystroke it stands for, and `routeKey` runs it. Nothing here decides
// what a dialog does — that stays in the keymap, where the key already decided it (R7).
import { DOCK_PANE, focusPane } from '../ui/cockpit-tree.js';
import { NO_KEYS, routeKey, type Command, type KeyContext } from '../ui/keymap.js';
import { composerIndexAt } from '../ui/screens/cockpit-strip.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { popupPress, pressFor, type Press } from '../ui/pointer-dialog.js';
import type { ModalAt } from '../ui/screens/cockpit-dialog.js';
import type { Composer } from '../ui/screens/cockpit-strip.js';
import type { Modal } from '../ui/screens/cockpit.js';
import { emptyEditor, reduceEditor, type SelectHow } from '../ui/editor.js';
import { blankDraft } from '../ui/card-model.js';
import { leaveRow } from '../ui/card-keys.js';
import { indexOfCell, placeOf, topRow, wrapDraft } from '../ui/draft.js';
import { FIELD_ROWS } from '../ui/screens/card-answers.js';
import type { Session } from './session.js';

type Deps = {
  readonly context: (input: string, key: KeyContext['key']) => KeyContext;
  readonly run: (commands: readonly Command[]) => void;
  /** The dialog on top, as drawn: what its rows stand for is its own to say (`Modal.picks`, M1). */
  readonly modal: () => Modal | null;
};

/** One press, run the way the keyboard would run it: the bar moved, then the key it stands for through
 *  `routeKey`. Nothing to press — the click only moved the bar — is a whole act on its own, as `↑↓` is.
 *
 *  **Two acts, not one.** The move and the key are run separately, as two keystrokes are: what ↵ does reads the
 *  popup and the dialog as they stand when it runs, and a bar moved in the same act was not yet where ↵ looked. */
const pressed = (d: Deps, press: Press): void => {
  const set = press.set;
  if (set !== undefined) d.run([{ type: 'patch', patch: set }]);
  if (press.input === undefined && press.key === undefined) return;
  const context = d.context(press.input ?? '', { ...NO_KEYS, ...press.key });
  d.run(routeKey(set === undefined ? context : { ...context, ui: { ...context.ui, ...set } }));
};

/** A press on the dialog on top. **Outside it is Esc**, whatever Esc means for that dialog — which for the
 *  permission card is *hide*, not decline: a card answered by a click landing in the wrong place would be a
 *  worker allowed to do something nobody agreed to, and the card's own rule is that Esc hides it and it stays
 *  pending (`keymap-escape.ts`).
 *
 *  A press on the dialog's chrome — its border, its title, a blank row — does nothing at all, and that is the
 *  point: the dialog swallowed it, so the furniture behind it never sees it. */
const modalPressed = (d: Deps, at: ModalAt): boolean => {
  if (at.hit.kind === 'away') {
    d.run(routeKey(d.context('', { ...NO_KEYS, escape: true })));
    return true;
  }
  const press = pressFor(d.context('', NO_KEYS), at, { modal: d.modal() });
  if (press !== null) pressed(d, press);
  return true;
};

/** A press on the line you type into: the caret goes to that cell (M1 (a)), and since 1.38 a drag from it takes
 *  a range, a second press the word and a third the line. The index is the composer's own reading of its rows
 *  (`composerIndexAt`), so it lands where the character is drawn — on a boundary, never half-way into a two-cell
 *  glyph — and a press past the end of a row is that row's end.
 *
 *  It goes through **`reduceEditor`**, not through a write of its own onto `cursor`: the anchor, the chip snap
 *  and the goal column are all decided in the reducer, and a pointer that set the caret behind its back would be
 *  a second author of the same three rules (R7). */
const composerPressed = (d: { readonly composer: () => Composer | null; readonly rows: number; readonly width: number; readonly select: (at: number, how: SelectHow) => void; /** A press on a row of the popup drawn in the composer's place: that row, taken (M1). */ readonly pick: (index: number) => void }, at: { readonly row: number; readonly column: number; readonly how: SelectHow }): boolean => {
  const v = d.composer();
  const takes = composerTakes(v);
  if (takes === 'pick' && at.how === 'caret') d.pick(at.row);
  if (takes === 'caret' && v !== null) d.select(composerIndexAt(v, { w: d.width, h: d.rows }, at), at.how);
  return true;
};

/** What a press on the line you type into takes — the one reading the press and the pointer's shape make (task
 *  row 71, R7). A picker has taken the composer's rows (`Composer.rows`): those are a list, not a draft, and the
 *  caret has no business in them — a press on one of its rows takes that row, as ↵ takes the one the bar is on.
 *  A composer with no cursor is one a worker holds the keys to: a press there takes nothing. */
export const composerTakes = (v: Composer | null): 'pick' | 'caret' | null => {
  if (v === null) return null;
  if (v.rows !== undefined) return 'pick';
  return v.cursor === undefined ? null : 'caret';
};


/** A card up over a line you have begun: your draft, or the words in its own row. A key card's own line is what it saves,
 *  so it is never one of these. */
const overDraft = (s: Session): boolean => s.targets().tray && s.derived().question?.secret !== true && !blankDraft(s.state().editor.text);

/** A press in the row you are typing in puts the caret there, as one on the composer does. False: it was not in it. */
const inOwnRow = (s: Session, m: Modal | null, hit: ModalAt['hit']): boolean => {
  const field = m?.field;
  if (field === undefined || hit.kind !== 'row') return false;
  const { text, cursor } = s.state().editor;
  const rows = wrapDraft(text, field.cols);
  const line = hit.index - field.row;
  const drawn = Math.min(FIELD_ROWS, rows.length);
  if (line < 0 || line >= drawn) return false;
  const top = topRow({ total: rows.length, h: drawn, caret: placeOf(rows, cursor).row });
  s.updateEditor((e) => reduceEditor(e, { type: 'select', at: indexOfCell(rows, top + line, Math.max(0, hit.column - field.column)), how: 'caret' }));
  return true;
};

/** A press on such a card is the card's: its keys are read as on an empty line, and the line stays as it is. */
const besideDraft = (d: Deps): Deps => ({
  ...d,
  context: (input, key) => ({ ...d.context(input, key), focus: 'card', editor: emptyEditor(), popup: null }),
  run: (commands) => { d.run(commands.some((c) => c.type === 'edit') ? [{ type: 'say', text: 'send or clear your line first' }] : commands); },
});

/** A press on the dialog on top, with the line you have begun left as it is. In a card's own row it places the caret; a
 *  key of that card is said for the words in it, so `↵ send` sends them. */
const cardPressed = (s: Session, deps: Deps, at: ModalAt): boolean => {
  const typing = s.state().aside?.secret === false;
  if (typing && inOwnRow(s, deps.modal(), at.hit)) return true;
  return modalPressed(overDraft(s) && !(typing && at.hit.kind === 'key') ? besideDraft(deps) : deps, at);
};

/** The two handlers `createPointing` needs, bound to one session. Built here rather than in the loop, which is
 *  at the 300-line rule: a file at its cap is split, not squeezed. */
export const dialogPointer = (s: Session, apply: () => (c: Command) => void): { readonly modal: (at: ModalAt) => boolean; readonly composer: (at: { readonly row: number; readonly column: number; readonly rows: number; readonly width: number; readonly how: SelectHow }) => boolean } => {
  const deps: Deps = {
    context: (input, key) => s.keyContext(input, key),
    modal: () => cockpitFrom(s.frame()).modals?.at(-1) ?? null,
    run: (commands) => {
      const run = apply();
      for (const c of commands) run(c);
    },
  };
  return {
    modal: (at) => {
      // A press on a card is you going to it: it has your keys from here, unless the screen has not shown it yet.
      const card = s.state().ui.cardKeys;
      if (card !== undefined && at.hit.kind !== 'away' && deps.modal()?.id === 'card') {
        if (!card.drawn) return true;
        if (card.held) s.patch({ cardKeys: { ...card, held: false } });
        // What stands where its keys will is a sentence, not a key.
        if (card.held && at.hit.kind === 'key') return true;
      }
      return cardPressed(s, deps, at);
    },
    composer: (at) => {
      // A press on your own line is you going back to it: the card's row lets the keys go, its words kept.
      const left = s.state().aside?.secret === false ? leaveRow(deps.context('', NO_KEYS)) : null;
      if (left !== null) deps.run(left);
      return composerPressed(
        {
          composer: () => cockpitFrom(s.frame()).dock?.strip.composer ?? null,
          rows: at.rows,
          width: at.width,
          select: (index, how) => {
            s.patch({ focus: 'input', selection: null, cockpit: focusPane(s.state().ui.cockpit, DOCK_PANE) });
            s.updateEditor((e) => reduceEditor(e, { type: 'select', at: index, how }));
          },
          pick: (index) => {
            const press = popupPress(deps.context('', NO_KEYS), index);
            if (press !== null) pressed(deps, press);
          },
        },
        at,
      );
    },
  };
};
