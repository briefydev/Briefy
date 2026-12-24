// When a card comes up, and when it may take your keys. It stands in the composer's place, so one that comes while you
// type waits until you pause: the line stays under your hands, and the corner and the bar say the card is there. Once up
// it takes no key before the screen has shown it for as long as an eye needs, and none within a pause of the key before
// it: a second Enter on its way to the last card is no answer to this one, and a held one is none where its repeats begin
// within that pause. A key you type before then is your
// line's, and the card steps back until you pause again. Over a line you had begun that holds for every letter, however
// late: only a digit, an arrow, Esc or a click is the card's. Letters no card reads are your line's too, begun or not.
// Enter over a kept line answers only where you moved the bar.
import { wordsAt } from '../ui/card-keys.js';
import { addressedCard, blankDraft, cardIdOf, cardTakes, cardUp, takesWords, wordsAtCard } from '../ui/card-model.js';
import { holdingKeys } from '../ui/breakpoint.js';
import { boardHasKeys, toChat } from '../ui/keymap-board.js';
import { OPTION_DIGITS } from '../ui/keys.js';
import { trayUp } from '../ui/modal-stack.js';
import { yourDraft } from './card-line.js';
import type { Input } from './input.js';
import { SYNC_REPLY } from './paint.js';
import type { Session } from './session.js';
import { ASK_SYNC } from './terminal.js';

/** A key typed this long before a card came was part of a line you are still on. */
export const TYPED_LATELY_MS = 1000;
/** The pause that says you stopped: longer than the gap between two keys of a word, shorter than reading a card. */
export const PAUSE_MS = 500;
/** A key this soon after a card is drawn was on its way before anyone saw it: an eye and a finger need longer. */
export const SEEN_MS = 250;
/** How long a card that rose over a begun line leaves the keys to it: the next word may come after a thought. */
export const BEGUN_MS = 1000;
/** A terminal that never answers must not leave a card without its keys. */
const ANSWER_WITHIN_MS = 1000;

export type CardReady = {
  /** A key is about to be routed; `at`: when it was pressed, where that was before now. */
  readonly key: (i: Extract<Input, { kind: 'key' }>, at?: number) => void;
  /** An Enter or a digit on its way to the card you just answered, not to the one now up: it answers nothing, and is no
   *  text either. Said once for a card. */
  readonly tooSoon: (i: Extract<Input, { kind: 'key' }>) => boolean;
  /** Text is about to be pasted. */
  readonly pasted: (text: string) => void;
  /** Several characters came as one key, without a paste's marks. */
  readonly burst: (text: string) => void;
  /** The state changed: a card may have come or gone. */
  readonly settle: () => void;
  /** A frame went out. */
  readonly painted: () => void;
  /** The terminal answered a query. */
  readonly reply: (text: string) => void;
  /** Whatever waits on the clock is over: a test's settled frame. */
  readonly rest: () => void;
  readonly stop: () => void;
};

type CardKeys = NonNullable<ReturnType<Session['state']>['ui']['cardKeys']>;

/** A key that writes in the line or sends it; a chord, an arrow or Esc is nobody typing. */
const types = ({ input, key }: Extract<Input, { kind: 'key' }>): boolean => key.return || key.backspace || (input !== '' && !key.ctrl && !key.meta);

/** A key that can only be more of a line: a digit or Enter is also the card's. */
const letter = (i: Extract<Input, { kind: 'key' }>): boolean => types(i) && !i.key.return && !OPTION_DIGITS.includes(i.input);

/** A key of a terminal you hold, the next one of a `^A` chord, an open menu's or an asking box's: no word of yours. */
const spokenFor = (ui: ReturnType<Session['state']>['ui']): boolean => holdingKeys(ui) || ui.prefix || ui.rowMenu !== null || (ui.confirm ?? null) !== null;

/** One wait on the clock at a time. */
const createWait = (): { readonly start: (ms: number, then: () => void) => void; readonly stop: () => void } => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return { stop, start: (ms, then) => { stop(); timer = setTimeout(() => { timer = null; then(); }, Math.max(1, Math.ceil(ms))); } };
};

export const createCardReady = (s: Session, o: { readonly write: (bytes: string) => void; readonly changed: () => void; readonly say: (text: string) => void; readonly now?: () => number }): CardReady => {
  const now = o.now ?? ((): number => performance.now());
  let typedAt = -Infinity;
  /** The last key that writes, sends or answers: `typedAt` leaves out an answer and an Enter with no line. */
  let pressedAt = -Infinity;
  const pause = createWait();
  const late = createWait();
  let answers = false;
  let asked: string | null = null;
  /** The card that came while you were typing, and the last one your keys were given to. */
  let interrupts: string | null = null;
  let had: string | null = null;
  /** The card that came up as you answered the one before it, and the one whose early key was explained. */
  let after: string | null = null;
  let told: string | null = null;

  const held = (): CardKeys => s.state().ui.cardKeys ?? { id: '', drawn: false, held: false };
  const put = (next: Partial<CardKeys>): void => { s.patch({ cardKeys: { ...held(), ...next } }); };
  /** The card that is up, or would be if it did not wait for you: none where it is hidden, waits under another dialog or
   *  over a terminal whose keys you hold. */
  const here = (): string => {
    const { question } = s.derived();
    const f = s.frame();
    return question !== null && !trayUp({ ...f, ui: { ...f.ui, cardKeys: undefined } }) ? '' : cardIdOf({ question, login: s.state().screen.login });
  };
  /** A card on its way up shows nothing yet on its first frame. */
  const risen = (): boolean => s.derived().question === null || s.frame().motion.tray.grow > 0;
  const begun = (): boolean => !blankDraft(yourDraft(s.state()).text);
  const forget = (): void => { late.stop(); asked = null; };

  /** Up once you have paused. */
  const wait = (): void => {
    if (!held().held) return;
    const left = typedAt + PAUSE_MS - now();
    if (left <= 0) put({ held: false });
    else pause.start(left, () => { wait(); o.changed(); });
  };
  const give = (id: string): void => {
    if (held().id !== id || held().drawn || held().held) return;
    had = id;
    interrupts = null;
    put({ drawn: true });
    o.changed();
  };
  /** The keys, once the last one is a pause old: keys that keep coming were not pressed for this card. */
  const giveAfter = (id: string, ms: number): void => {
    if (ms <= 0) give(id);
    else pause.start(ms, () => { giveAfter(id, pressedAt + PAUSE_MS - now()); });
  };
  /** A card you opened yourself: you were not in the middle of anything else. */
  const opened = (id: string): boolean => {
    const { ui } = s.state();
    return had === id || ui.summoned === id || ui.answering === id;
  };
  const seen = (id: string): void => {
    if (held().seen === true || held().id !== id) return;
    put({ seen: true });
    if (interrupts !== id) { giveAfter(id, opened(id) ? 0 : Math.max(SEEN_MS, pressedAt + PAUSE_MS - now())); return; }
    pause.start(begun() ? BEGUN_MS : PAUSE_MS, () => { give(id); });
  };

  /** A card you went to yourself, from another or over a terminal, is not one that came up under your hands. */
  const wentTo = (id: string, from: string): boolean => opened(id) || (from !== '' && had === from);
  const comes = (id: string): void => {
    const from = held().id;
    pause.stop();
    forget();
    const typing = id !== '' && !wentTo(id, from) && (now() - typedAt < TYPED_LATELY_MS || begun());
    interrupts = typing ? id : null;
    after = id !== '' && from !== '' && had === from && now() - pressedAt < PAUSE_MS ? id : null;
    s.patch({ cardKeys: { id, drawn: false, held: typing } });
  };

  const onScreen = (): Parameters<typeof cardTakes>[1] => ({ question: s.derived().question, login: s.state().screen.login });
  /** Text for the line you had begun, with the card's keys on: not where you went to the card's own row. */
  const forDraft = (): boolean => {
    const { ui } = s.state();
    return ui.draftHeld === true && ui.focus === 'input' && ui.answering !== held().id;
  };
  /** The line has the keys, and the card waits for the next pause. */
  const stepBack = (): void => {
    typedAt = now();
    if (held().id === '' || held().id !== cardIdOf(onScreen())) return;
    interrupts = held().id;
    // The keys are the line's again, so what is pressed next answers no card.
    had = null;
    forget();
    put({ held: true, seen: false, drawn: false });
    wait();
  };

  /** A key the card does not get: it has none yet, or a line you had begun takes the letters. */
  const forLine = (i: Extract<Input, { kind: 'key' }>): boolean => held().id === '' || !cardTakes(s.state().ui, onScreen()) || (letter(i) && forDraft());
  /** Words over a card's set answers: your line has them, and Enter takes no answer you did not go to, even once they are sent. */
  const over = (text: string): boolean => {
    const { ui } = s.state();
    const { question } = s.derived();
    if (ui.focus !== 'input' || text.trim() === '' || !cardUp(ui, question) || question.secret === true || addressedCard(ui, question) || held().id !== cardIdOf(onScreen())) return false;
    const up = s.state().screen.questions.map((q) => q.questionId);
    s.patch({ ...wordsAtCard({ wordsOver: ui.wordsOver?.filter((id) => up.includes(id)) }, held().id), ...(boardHasKeys({ ui }) ? toChat({ ui }).patch : {}) });
    stepBack();
    return true;
  };

  /** More of a line: the answer you had moved to is not what the next Enter is for, though the card be hidden. */
  const more = (): void => { if (s.state().ui.movedTo !== undefined) s.patch({ movedTo: undefined }); };

  return {
    key: (i, at) => {
      if (!types(i)) return;
      const { ui } = s.state();
      pressedAt = at ?? now();
      if (spokenFor(ui) || (i.key.return && !begun())) return;
      if (!i.key.return) more();
      if (forLine(i)) { if (!over(i.input)) stepBack(); }
      else if (wordsAt(s.derived().question, i.input)) over(i.input);
    },
    tooSoon: (i) => {
      const { id, drawn } = held();
      if (after === null || after !== id || drawn || !types(i) || letter(i)) return false;
      pressedAt = now();
      if (told !== id) o.say('That key came right after your last answer, so it answered nothing. Pause, then press it again.');
      told = id;
      return true;
    },
    // A card with a row for words takes a paste there (`pty-input.ts wordsRow`).
    pasted: (text) => { more(); if ((takesWords(s.derived().question) || !over(text)) && forDraft()) stepBack(); },
    burst: (text) => { more(); over(text); },
    settle: () => {
      const id = here();
      if (held().id !== id) comes(id);
      wait();
    },
    painted: () => {
      const { id, drawn, held: waits } = held();
      if (id === '' || drawn || waits || asked !== null || id !== here() || !risen()) return;
      asked = id;
      // The terminal answers in the order it was written to, so its word comes after every key typed before it drew the
      // card. One that has never answered is given a turn of the loop, which reads the keys already waiting.
      if (answers) o.write(ASK_SYNC);
      else setImmediate(() => { if (asked === id) { late.stop(); seen(id); } });
      late.start(ANSWER_WITHIN_MS, () => { seen(id); });
    },
    reply: (text) => {
      if (!SYNC_REPLY.test(text)) return;
      answers = true;
      if (asked === null) return;
      late.stop();
      seen(asked);
    },
    rest: () => {
      forget();
      pause.stop();
      typedAt = -Infinity;
      pressedAt = -Infinity;
      interrupts = null;
      wait();
      give(held().id);
    },
    stop: () => { pause.stop(); forget(); },
  };
};
