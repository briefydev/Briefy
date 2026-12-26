// **While a card is up your own line is put aside.** The card stands in the composer's place, so nothing typed can go to a
// line you cannot see: your draft waits here, caret and all, and is back when the card goes. The editor is the card's
// alone: its text, its kills, its undo, drawn where you answer, in its own row (`screens/card-answers.ts`) or its own
// field (`screens/secret-card.ts`), and empty while no row of it takes words. Left in the one
// editor, a half-typed key was drawn in the composer, sent as a line, and brought back by `^Y`, `^S` or undo.
//
// Words you leave in a row wait there until the card goes. A secret's never do: they go with the editor, however it goes.
import { addressedCard, blankDraft, cardHolds, cardUp } from '../ui/card-model.js';
import { typedLines } from '../core/turn-started.js';
import type { Stamped } from '../core/events.js';
import { emptyEditor, expandPastes, filled, reduceEditor, remembered, type Editor } from '../ui/editor.js';
import { cardHere } from '../ui/card-home.js';
import type { Question } from '../ui/state.js';
import type { Session, State } from './session.js';

/** The card that has the keys, whether they are in its own row, and your draft until that card goes. */
export type Aside = { readonly id: string; readonly draft: Editor; readonly secret: boolean; readonly row: boolean };

/** The card whose own-words row you are typing in, or null: never a key's field. */
export const rowOf = (aside: Aside | null): string | null => (aside !== null && aside.row && !aside.secret ? aside.id : null);

/** Your own draft, whoever has the line: what a reload and a project you leave keep. */
export const yourDraft = (st: { readonly editor: Editor } & Partial<Pick<State, 'aside'>>): Editor => st.aside?.draft ?? st.editor;

/** What the frame draws beside the line: your draft under a card that has it, and the words left in rows. */
export const besideLine = (st: Pick<State, 'aside' | 'cardWords'>): { readonly draft?: Editor; readonly cardWords?: Words } =>
  ({ ...(st.aside === null ? {} : { draft: st.aside.draft }), ...(st.cardWords === undefined ? {} : { cardWords: st.cardWords }) });

type Words = NonNullable<State['cardWords']>;

/** The words the card that had the line leaves behind: none of a secret's, and none where it was empty. */
const leftIn = (st: State): string | null => (blankDraft(st.editor.text) ? null : rowOf(st.aside));

/** The words kept for the cards still up, with the row just left. */
const wordsLeft = (st: State): Words => {
  const up = new Set(st.screen.questions.map((q) => q.questionId));
  const left = leftIn(st);
  const kept = Object.entries(st.cardWords ?? {}).filter(([id]) => up.has(id) && id !== rowOf(st.aside));
  return Object.fromEntries(left !== null && up.has(left) ? [...kept, [left, st.editor]] : kept);
};

/** Your draft back. Words half typed for a card that has gone are one `↑` away, never lost. */
const draftBack = (st: State): Editor => {
  const left = leftIn(st);
  const gone = left !== null && !st.screen.questions.some((q) => q.questionId === left);
  const draft = yourDraft(st);
  // Blanks alone are no line: back in the composer they would hide its own words.
  const kept = draft.text !== '' && blankDraft(draft.text) ? reduceEditor(draft, { type: 'clear' }) : draft;
  return gone ? remembered(kept, expandPastes(st.editor).trim()) : kept;
};

/** Whether no card could have the keys, or left words behind. */
const plain = (st: State): boolean => st.aside === null && st.cardWords === undefined && st.screen.questions.length === 0;

const same = (was: Aside | null, now: { readonly taken: Question | null; readonly row: boolean }): boolean =>
  (was === null || now.taken === null ? was === now.taken : was.id === now.taken.questionId && was.row === now.row);

/** Whether a line you had begun waits under this card. Never under a key's: what is typed there is the key. */
const holdsDraft = (st: State, up: Question | null): boolean => up !== null && up.secret !== true && !blankDraft(yourDraft(st).text);

/** The state with that said where the keys and the card read it. */
const marked = (st: State, up: Question | null): State => {
  const draftHeld = holdsDraft(st, up);
  return (st.ui.draftHeld ?? false) === draftHeld ? st : { ...st, ui: { ...st.ui, draftHeld } };
};

/** The state with the line where it belongs: every state a session holds is put through this. */
export const lineApart = (given: State): State => {
  if (plain(given)) return marked(given, null);
  const q = cardHere(given.screen.questions, given.ui);
  const taken = cardHolds(given.ui, q) ? q : null;
  // From its first frame: a letter typed before the card has your keys is your line's too.
  const st = marked(given, cardUp(given.ui, q) ? q : null);
  const row = addressedCard(st.ui, taken);
  if (same(st.aside, { taken, row })) return st;
  const cardWords = wordsLeft(st);
  const draft = draftBack(st);
  if (taken === null) return { ...st, editor: draft, aside: null, cardWords };
  return { ...st, editor: (row ? cardWords[taken.questionId] : undefined) ?? emptyEditor(), aside: { id: taken.questionId, draft, secret: taken.secret === true, row }, cardWords };
};

/** Words put back in your draft — from your editor, a declined line — and never in a card's line. */
export const updateDraft = (s: Pick<Session, 'state' | 'set' | 'updateEditor'>, f: (e: Editor) => Editor): void => {
  const { aside } = s.state();
  if (aside === null) s.updateEditor(f);
  else s.set({ aside: { ...aside, draft: f(aside.draft) } });
};

/** The lines typed earlier in this chat, off its transcript, given to your draft's ↑: a window keeps its own in memory. */
export const fillHistory = (s: Pick<Session, 'state' | 'set' | 'updateEditor'>, tail: readonly Stamped[]): void => {
  updateDraft(s, (e) => filled(e, typedLines(tail)));
};

/** Words written elsewhere for the line that had the keys then: a card's row takes them while it still has them, your
 *  draft otherwise. A secret's own line never does. */
export const updateLine = (s: Pick<Session, 'state' | 'set' | 'updateEditor'>, asked: Aside | null, f: (e: Editor) => Editor): void => {
  const { aside } = s.state();
  const row = rowOf(asked);
  if (row !== null) {
    if (rowOf(aside) === row) s.updateEditor(f);
    return;
  }
  updateDraft(s, f);
};
