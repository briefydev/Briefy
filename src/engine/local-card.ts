// **A card of this window's own** (the update card's way, `reload.ts`): drawn in the one card stack, answered by its
// keys and clicks through the one card path (`reloadCall` hands it here), and settled in this window — never sent to the
// daemon, which never asked it. Briefy was stopped (`stopped.ts`), and a sign-in that would open your browser
// (`room-open.ts`), ask this way.
import { fields } from '../core/json.js';
import { openCards } from '../ui/card-queue.js';
import type { Question } from '../ui/state.js';
import type { Session } from './session.js';

/** Each session's cards of its own up now, by id, and what answers each. */
const held = new WeakMap<Session, Map<string, (answer: string) => void>>();

const without = (s: Session, id: string): readonly Question[] => openCards(s.state().screen).filter((q) => q.questionId !== id);

/** The card up, in place of one of its id already there; `answered` hears the option taken. `first`: in front of every
 *  other card — one that says nothing else here can be answered until it is (Briefy was stopped). */
export const askHere = (s: Session, q: Question, answered: (answer: string) => void, o: { readonly first?: true } = {}): void => {
  const mine = held.get(s) ?? new Map<string, (answer: string) => void>();
  held.set(s, mine);
  mine.set(q.questionId, answered);
  s.dispatch({ type: 'local.restore', questions: o.first === true ? [q, ...without(s, q.questionId)] : [...without(s, q.questionId), q] });
};

/** The card down, unanswered. */
export const dropHere = (s: Session, id: string): void => {
  held.get(s)?.delete(id);
  if (s.state().screen.questions.some((q) => q.questionId === id)) s.dispatch({ type: 'local.restore', questions: without(s, id) });
};

/** Whether a card answer (`question.answer`'s params) was one of this window's own cards: taken down and answered here. */
export const answeredHere = (s: Session, params: unknown): boolean => {
  const said = fields(params);
  const id = said['questionId'];
  const answered = typeof id === 'string' ? held.get(s)?.get(id) : undefined;
  if (typeof id !== 'string' || answered === undefined) return false;
  dropHere(s, id);
  answered(typeof said['answer'] === 'string' ? said['answer'] : '');
  return true;
};
