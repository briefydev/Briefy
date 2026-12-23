// When a card may take your keys. One that comes up while you type would take the next letter as its answer, so it has
// none until it has been on the screen, and, where you were typing, until you have paused. Until then every key is the
// composer's, and the card says it waits (`cockpit-modals.ts`).
import { blankDraft, cardIdOf } from '../ui/card-model.js';
import { holdingKeys } from '../ui/breakpoint.js';
import type { Input } from './input.js';
import { SYNC_REPLY } from './paint.js';
import type { Session } from './session.js';
import { ASK_SYNC } from './terminal.js';

/** A key typed this long before a card came was part of a line you are still on. */
export const TYPED_LATELY_MS = 1000;
/** The pause that says you stopped: longer than the gap between two keys of a word, shorter than reading a card. */
export const PAUSE_MS = 500;
/** A terminal that never answers must not leave a card without its keys. */
const ANSWER_WITHIN_MS = 1000;

export type CardReady = {
  /** A key is about to be routed. */
  readonly key: (i: Extract<Input, { kind: 'key' }>) => void;
  /** The state changed: a card may have come, gone, or lost the draft it waited behind. */
  readonly settle: () => void;
  /** A frame went out. */
  readonly painted: () => void;
  /** The terminal answered a query. */
  readonly reply: (text: string) => void;
  /** Whatever waits on the clock is over: a test's settled frame. */
  readonly rest: () => void;
  readonly stop: () => void;
};

/** A key that writes in the line or sends it; a chord, an arrow or Esc is nobody typing. */
const types = ({ input, key }: Extract<Input, { kind: 'key' }>): boolean => key.return || key.backspace || (input !== '' && !key.ctrl && !key.meta);

export const createCardReady = (s: Session, o: { readonly write: (bytes: string) => void; readonly changed: () => void; readonly now?: () => number }): CardReady => {
  const now = o.now ?? ((): number => performance.now());
  let typedAt = -Infinity;
  /** When you last typed, or the card was drawn: the pause is counted from the later. */
  let quietFrom = 0;
  let pause: ReturnType<typeof setTimeout> | null = null;
  let answers = false;
  let asked: { readonly id: string; readonly late: ReturnType<typeof setTimeout> } | null = null;

  const held = (): NonNullable<ReturnType<Session['state']>['ui']['cardKeys']> => s.state().ui.cardKeys ?? { id: '', drawn: false, held: false };
  /** The card on screen: none where it is hidden, waits under another dialog or over a terminal whose keys you hold. */
  const shown = (): string => {
    const { question } = s.derived();
    return question !== null && !s.targets().tray ? '' : cardIdOf({ question, login: s.state().screen.login });
  };
  /** A card on its way up shows nothing yet on its first frame. */
  const risen = (): boolean => s.derived().question === null || s.frame().motion.tray.grow > 0;
  const drafting = (): boolean => !blankDraft(s.state().editor.text) && s.state().ui.answering !== held().id;
  const unpause = (): void => {
    if (pause !== null) clearTimeout(pause);
    pause = null;
  };
  const forget = (): void => {
    if (asked !== null) clearTimeout(asked.late);
    asked = null;
  };

  const release = (): void => {
    const card = held();
    if (!card.held || !card.drawn || drafting() || now() - quietFrom < PAUSE_MS) return;
    unpause();
    s.patch({ cardKeys: { ...card, held: false } });
  };
  const wait = (): void => {
    const card = held();
    if (pause !== null || !card.held || !card.drawn || drafting()) return;
    pause = setTimeout(() => {
      pause = null;
      release();
      wait();
      o.changed();
    }, Math.max(1, Math.ceil(quietFrom + PAUSE_MS - now())));
  };

  const seen = (id: string): void => {
    const card = held();
    if (card.id !== id || card.drawn) return;
    quietFrom = Math.max(typedAt, now());
    s.patch({ cardKeys: { ...card, drawn: true } });
    wait();
    o.changed();
  };

  /** A card you went to yourself, from another or over a terminal, is not one that came up under your hands. */
  const wentTo = (id: string, from: string): boolean => {
    const st = s.state();
    return st.ui.summoned === id || st.ui.answering === id || st.screen.questions.some((q) => q.questionId === from);
  };

  return {
    key: (i) => {
      release();
      if (!types(i) || s.derived().focus === 'card' || holdingKeys(s.state().ui)) return;
      typedAt = now();
      quietFrom = typedAt;
      unpause();
    },
    settle: () => {
      const id = shown();
      const card = held();
      if (card.id !== id) {
        unpause();
        forget();
        const typing = id !== '' && !wentTo(id, card.id) && (now() - typedAt < TYPED_LATELY_MS || !blankDraft(s.state().editor.text));
        s.patch({ cardKeys: { id, drawn: false, held: typing } });
      }
      wait();
    },
    painted: () => {
      const { id, drawn } = held();
      if (id === '' || drawn || asked !== null || id !== shown() || !risen()) return;
      // The terminal answers in the order it was written to, so its word comes after every key typed before it drew the
      // card. One that has never answered is given a turn of the loop, which reads the keys already waiting.
      if (answers) o.write(ASK_SYNC);
      else setImmediate(() => { forget(); seen(id); });
      asked = { id, late: setTimeout(() => { asked = null; seen(id); }, ANSWER_WITHIN_MS) };
    },
    reply: (text) => {
      if (!SYNC_REPLY.test(text)) return;
      answers = true;
      const id = asked?.id;
      forget();
      if (id !== undefined) seen(id);
    },
    rest: () => {
      forget();
      typedAt = -Infinity;
      seen(held().id);
      quietFrom = -Infinity;
      release();
    },
    stop: () => { unpause(); forget(); },
  };
};
