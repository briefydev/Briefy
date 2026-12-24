// What came from the terminal, handed to whatever it is for. **A letter a card reads is held until the next key could have
// arrived**: alone it is the card's; with more of a word after it, it was typing, and the whole word is your line's. The
// bar goes to the answer at once, so the press is seen; Enter sends it without the wait.
import { letterHeld, rowOfAnswer } from '../ui/card-keys.js';
import { cardIdOf } from '../ui/card-model.js';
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

type Held = { readonly i: Key; readonly text: string; readonly at: number; readonly card: string; readonly choice: number; readonly timer: ReturnType<typeof setTimeout> };

const plain = ({ input, key }: Key): boolean => input !== '' && ![key.ctrl, key.meta, key.super, key.return, key.tab, key.escape, key.backspace, key.delete].some(Boolean);
/** A key that takes the letter back: it answers nothing. */
const takesBack = ({ key }: Key): boolean => key.escape || key.backspace || key.delete;

export const createInputs = (s: Session, d: Deps): Inputs => {
  let held: Held | null = null;
  const card = (): string => cardIdOf({ question: s.derived().question, login: s.state().screen.login });
  const reads = (i: Key): boolean => letterHeld(s.keyContext(i.input, i.key, i.named));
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
    if (card() === was.card) s.patch({ choice: was.choice });
    return was.text;
  };
  /** Nothing followed it, so it is the card's, if that card still reads it. */
  const release = (): boolean => {
    const was = letGo();
    if (was?.card !== card() || !reads(was.i)) return false;
    run(was.i, was.at);
    return true;
  };
  const hold = (i: Key, more: Pick<Held, 'text' | 'choice'>): void => {
    held = { i, ...more, at: performance.now(), card: card(), timer: setTimeout(() => { if (release()) d.settle(); }, PAUSE_MS) };
  };
  const first = (i: Key): void => {
    const { choice } = s.state().ui;
    const row = rowOfAnswer(s.derived().question, i.input);
    if (row >= 0) s.patch({ choice: row });
    hold(i, { text: i.input, choice });
  };
  const next = (i: Key, was: Held): void => {
    // The same key again is a key held down, or pressed twice: one answer, unless a word comes of it.
    if (plain(i) && i.input === was.i.input) { letGo(); hold(i, { text: was.text + i.input, choice: was.choice }); return; }
    if (plain(i)) { run({ ...i, input: taken() + i.input, named: '' }); return; }
    if (takesBack(i)) { taken(); if (i.key.escape) run(i); return; }
    release();
    run(i);
  };
  return {
    key: (i) => {
      if (held !== null) next(i, held);
      else if (plain(i) && reads(i)) first(i);
      else run(i);
    },
    pasted: (text) => {
      const whole = taken() + text;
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
