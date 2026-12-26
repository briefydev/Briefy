// What came from the terminal, handed to whatever it is for. **A letter that is one of a card's keys only moves the bar to
// its answer** (`card-keys.ts`), and Enter takes it. More of a word after it says it was typing: the bar goes back, and the
// letter is the first of your line. A dialog with no box to type in uses its letters at once, and they are put in front of
// the line the same way when more of one follows.
import { cardIdOf } from '../ui/card-model.js';
import { NO_KEYS, routeKey, type Command, type Ui } from '../ui/keymap.js';
import { unboxed } from '../ui/keymap-stack.js';
import { OPTION_DIGITS } from '../ui/keys.js';
import { topModal } from '../ui/modal-stack.js';
import { taskModelPicker } from '../ui/task-setup.js';
import type { CardReady } from './card-ready.js';
import type { Input } from './input.js';
import { paste } from './pty-input.js';
import { nowOf, type Session } from './session.js';

type Key = Extract<Input, { kind: 'key' }>;
type Deps = {
  readonly ready: CardReady;
  readonly apply: (input: string, key: Key) => void;
  readonly insertDrop: (text: string) => boolean;
  readonly call: (method: string, params?: unknown) => void;
};
type Inputs = { readonly key: (i: Key) => void; readonly pasted: (text: string) => void };

/** The letter that moved the bar: the card it was pressed at, the row it went to, and what stood before it. */
type Picked = { readonly text: string; readonly card: string; readonly choice: number; readonly was: Pick<Ui, 'choice' | 'cardHidden' | 'movedTo' | 'loginPick'> };
/** Letters a dialog used, one after the other. */
type Used = { readonly text: string; readonly on: string };

const plain = ({ input, key }: Key): boolean => input !== '' && ![key.ctrl, key.meta, key.super, key.return, key.tab, key.escape, key.backspace, key.delete].some(Boolean);
const word = (i: Key): boolean => plain(i) && !OPTION_DIGITS.includes(i.input);
/** A key that takes the letter back. */
const takesBack = ({ key }: Key): boolean => key.escape || key.backspace || key.delete;

/** All the key does is move the bar to an answer. */
const movesBar = (commands: readonly Command[]): boolean =>
  commands.length > 0 && commands.every((c) => c.type === 'patch' && (c.patch.choice !== undefined || c.patch.loginPick !== undefined) && c.patch.answering === undefined);
const inserts = (c: Command): boolean => c.type === 'edit' && c.action.type === 'insert';
/** Different letters typed as one are a word, even where each is a key: the same one again is a page turned back. */
const isWord = (text: string): boolean => new Set(text).size > 1;

export const createInputs = (s: Session, d: Deps): Inputs => {
  let picked: Picked | null = null;
  let used: Used | null = null;
  const card = (): string => cardIdOf({ question: s.derived().question, login: s.state().screen.login });
  const at = (i: Key): ReturnType<Session['keyContext']> => s.keyContext(i.input, i.key, i.named);
  const entered = (i: Key): void => { if (i.key.return) s.patch({ lastEnter: nowOf(s.props) }); };
  const run = (i: Key): void => {
    if (i.input.length > 1) {
      d.ready.burst(i.input);
      if (d.insertDrop(i.input)) return;
    }
    d.ready.key(i);
    // A key held down is no press of its own, however long the terminal waits before it repeats.
    if (i.repeat === true) entered(i);
    d.apply(i.input, i);
    entered(i);
  };
  /** The letter, where the bar still stands on its answer; whatever comes next, it is asked once. */
  const last = (): Picked | null => {
    const was = picked;
    picked = null;
    return was !== null && was.card === card() && was.choice === s.state().ui.choice ? was : null;
  };
  const takeBack = (p: Picked): string => {
    s.patch(p.was);
    return p.text;
  };
  const pick = (i: Key): void => {
    const { choice, cardHidden, movedTo, loginPick } = s.state().ui;
    const from = card();
    run(i);
    picked = { text: i.input, card: from, choice: s.state().ui.choice, was: { choice, cardHidden, movedTo, loginPick } };
  };
  const picks = (i: Key): boolean => {
    if (!word(i) || i.input.length > 1) return false;
    const c = at(i);
    return c.focus === 'card' && c.ui.draftHeld !== true && movesBar(routeKey(c));
  };
  /** A key held down answers nothing again, where the terminal says it is a repeat. */
  const repeats = (i: Key): boolean => i.repeat === true && (plain(i) || i.key.return) && at(i).focus === 'card';
  /** The dialog on top that a line may be begun at: one with no box, and no search open in it. */
  const dialog = (): string | null => {
    const top = topModal(s.frame());
    const { ui } = s.state();
    return unboxed(top) && !taskModelPicker(ui) && (ui.pickQuery ?? null) === null ? top : null;
  };
  /** A key the dialog has no use for, after letters it had: more of the line they began. Enter after a word made of
   *  nothing but such letters puts the word in your line, unsent. */
  const more = (i: Key, before: string): Key => {
    if (i.key.return && isWord(before)) return { ...i, input: before, key: NO_KEYS, named: '' };
    return before !== '' && plain(i) ? { ...i, input: before + i.input, named: '' } : i;
  };
  const atDialog = (i: Key, on: string): void => {
    const before = used?.on === on ? used.text : '';
    used = null;
    const commands = routeKey(at(i));
    if (commands.length === 0 || commands.some(inserts)) { run(more(i, before)); return; }
    run(i);
    if (word(i) && i.input !== '/') used = { text: before + i.input, on };
  };
  return {
    key: (i) => {
      if (repeats(i)) return;
      const p = last();
      const on = dialog();
      if (on !== null) { atDialog(i, on); return; }
      if (p !== null && word(i)) run({ ...i, input: takeBack(p) + i.input, named: '' });
      else if (p !== null && takesBack(i)) { takeBack(p); if (i.key.escape) run(i); }
      else if (picks(i)) pick(i);
      else run(i);
    },
    pasted: (text) => {
      used = null;
      const p = last();
      const whole = (p === null ? '' : takeBack(p)) + text;
      d.ready.pasted(whole);
      paste(s, whole, d);
    },
  };
};
