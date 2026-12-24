// What came from the terminal, handed to whatever it is for. **A letter that is one of a card's keys only moves the bar to
// its answer** (`card-keys.ts`), and Enter takes it. More of a word after it says it was typing: the bar goes back, and the
// letter is the first of your line.
import { cardIdOf } from '../ui/card-model.js';
import { routeKey, type Command, type Ui } from '../ui/keymap.js';
import { OPTION_DIGITS } from '../ui/keys.js';
import type { CardReady } from './card-ready.js';
import type { Input } from './input.js';
import { paste } from './pty-input.js';
import type { Session } from './session.js';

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

const plain = ({ input, key }: Key): boolean => input !== '' && ![key.ctrl, key.meta, key.super, key.return, key.tab, key.escape, key.backspace, key.delete].some(Boolean);
const word = (i: Key): boolean => plain(i) && !OPTION_DIGITS.includes(i.input);
/** A key that takes the letter back. */
const takesBack = ({ key }: Key): boolean => key.escape || key.backspace || key.delete;

/** All the key does is move the bar to an answer. */
const movesBar = (commands: readonly Command[]): boolean =>
  commands.length > 0 && commands.every((c) => c.type === 'patch' && (c.patch.choice !== undefined || c.patch.loginPick !== undefined) && c.patch.answering === undefined);

export const createInputs = (s: Session, d: Deps): Inputs => {
  let picked: Picked | null = null;
  const card = (): string => cardIdOf({ question: s.derived().question, login: s.state().screen.login });
  const at = (i: Key): ReturnType<Session['keyContext']> => s.keyContext(i.input, i.key, i.named);
  const run = (i: Key): void => {
    if (i.input.length > 1) {
      d.ready.burst(i.input);
      if (d.insertDrop(i.input)) return;
    }
    d.ready.key(i);
    d.apply(i.input, i);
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
  return {
    key: (i) => {
      if (repeats(i)) return;
      const p = last();
      if (p !== null && word(i)) run({ ...i, input: takeBack(p) + i.input, named: '' });
      else if (p !== null && takesBack(i)) { takeBack(p); if (i.key.escape) run(i); }
      else if (picks(i)) pick(i);
      else run(i);
    },
    pasted: (text) => {
      const p = last();
      const whole = (p === null ? '' : takeBack(p)) + text;
      d.ready.pasted(whole);
      paste(s, whole, d);
    },
  };
};
