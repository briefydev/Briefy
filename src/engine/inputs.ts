// What came from the terminal, handed to whatever it is for. **A letter a card reads is held until the next key could have
// arrived**: alone it is the card's; with more of a word after it, it was typing, and the whole word is your line's. The
// bar goes to the answer at once, so the press is seen; Enter sends it without the wait. A dialog's own letters are read
// the same way (`ui/dialog-letters.ts`).
import { letterHeld, rowOfAnswer } from '../ui/card-keys.js';
import { cardIdOf } from '../ui/card-model.js';
import { isWord, letterAtDialog } from '../ui/dialog-letters.js';
import { NO_KEYS, type KeyContext } from '../ui/keymap.js';
import { unboxed } from '../ui/keymap-stack.js';
import { topModal } from '../ui/modal-stack.js';
import { PAUSE_MS, type CardReady } from './card-ready.js';
import type { Input } from './input.js';
import { paste } from './pty-input.js';
import type { Session } from './session.js';

type Key = Extract<Input, { kind: 'key' }>;
type Deps = {
  readonly ready: CardReady;
  readonly apply: (input: string, key: Key) => void;
  readonly insertDrop: (text: string) => boolean;
  readonly call: (method: string, params?: unknown) => void;
  readonly onMouse: (report: string) => boolean;
  /** Something was done on the clock, with no key to settle after it. */
  readonly settle: () => void;
};
export type Inputs = {
  readonly key: (i: Key) => void;
  readonly pasted: (text: string) => void;
  readonly mouse: (report: string) => void;
  /** Whatever waits on the clock is over: a test's settled frame. */
  readonly rest: () => void;
  readonly stop: () => void;
};

type Held = { readonly i: Key; readonly text: string; readonly at: number; /** The card or dialog it was pressed at. */ readonly on: string; readonly choice: number; /** The dialog acted on it already: it is kept only for the line it may begin. */ readonly acted: boolean; readonly timer: ReturnType<typeof setTimeout> };

const plain = ({ input, key }: Key): boolean => input !== '' && ![key.ctrl, key.meta, key.super, key.return, key.tab, key.escape, key.backspace, key.delete].some(Boolean);
/** A key that takes the letter back: it answers nothing. */
const takesBack = ({ key }: Key): boolean => key.escape || key.backspace || key.delete;

export const createInputs = (s: Session, d: Deps): Inputs => {
  let held: Held | null = null;
  const card = (): string => cardIdOf({ question: s.derived().question, login: s.state().screen.login });
  const on = (): string => {
    const top = topModal(s.frame());
    return top !== null && unboxed(top) ? top : card();
  };
  const context = (i: Key): KeyContext => s.keyContext(i.input, i.key, i.named);
  const reads = (i: Key): boolean => (unboxed(topModal(s.frame())) ? letterAtDialog(context(i))?.waits === true : letterHeld(context(i)));
  const run = (i: Key, at?: number): void => {
    if (d.ready.tooSoon(i)) return;
    if (i.input.length > 1) {
      d.ready.burst(i.input);
      if (d.insertDrop(i.input)) return;
    }
    d.ready.key(i, at);
    d.apply(i.input, i);
  };
  const letGo = (): Held | null => {
    const was = held;
    clearTimeout(was?.timer);
    held = null;
    return was;
  };
  /** The letter was no answer: the bar is back where it stood. */
  const taken = (): string => {
    const was = letGo();
    if (was === null) return '';
    if (card() === was.on) s.patch({ choice: was.choice });
    return was.text;
  };
  /** Nothing followed it, so it is the card's, if that card still reads it. */
  const release = (): boolean => {
    const was = letGo();
    if (was === null || was.acted || was.on !== on() || !reads(was.i)) return false;
    run(was.i, was.at);
    return true;
  };
  const hold = (i: Key, more: Pick<Held, 'text' | 'choice' | 'acted'>): void => {
    held = { i, ...more, at: performance.now(), on: on(), timer: setTimeout(() => { if (release()) d.settle(); }, PAUSE_MS) };
  };
  const asText = (i: Key, text: string): void => { run({ ...i, input: text, key: NO_KEYS, named: '' }); };
  /** A letter, with those the dialog on top used just before it. */
  const first = (i: Key, before = ''): void => {
    const text = before + i.input;
    const { choice } = s.state().ui;
    const use = letterAtDialog(context(i));
    if (use !== null) {
      if (use.waits) s.patch(use.lit);
      else run(i);
      hold(i, { text, choice, acted: !use.waits });
      return;
    }
    if (before !== '') { asText(i, text); return; }
    if (!reads(i)) { run(i); return; }
    const row = rowOfAnswer(s.derived().question, i.input);
    if (row >= 0) s.patch({ choice: row });
    hold(i, { text, choice, acted: false });
  };
  const alone = (i: Key): void => { if (plain(i)) first(i); else run(i); };
  /** After letters a dialog acted on: more of a word, or any other key. */
  const follows = (i: Key, was: Held): void => {
    letGo();
    if (was.on !== on()) alone(i);
    else if (plain(i)) first(i, was.text);
    else run(i);
  };
  const next = (i: Key, was: Held): void => {
    // A word made of nothing but a dialog's keys is a word: it goes to your line, for you to send.
    if (i.key.return && isWord(was.text)) { asText(i, taken()); return; }
    if (was.acted) { follows(i, was); return; }
    // The same key again is a key held down, or pressed twice: one answer, unless a word comes of it.
    if (plain(i) && i.input === was.i.input) { letGo(); hold(i, { text: was.text + i.input, choice: was.choice, acted: false }); return; }
    if (plain(i)) { asText(i, taken() + i.input); return; }
    if (takesBack(i)) { taken(); if (i.key.escape) run(i); return; }
    release();
    run(i);
  };
  return {
    key: (i) => {
      if (held === null) alone(i);
      else next(i, held);
    },
    pasted: (text) => {
      const whole = (held?.acted === true ? '' : taken()) + text;
      letGo();
      d.ready.pasted(whole);
      paste(s, whole, d);
    },
    mouse: (report) => { d.onMouse(report); },
    rest: () => {
      d.ready.rest();
      if (release()) { d.settle(); d.ready.rest(); }
    },
    stop: () => { letGo(); d.ready.stop(); },
  };
};
