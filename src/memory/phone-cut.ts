// Work a phone started, once that phone is cut off (`briefy pair --new`): Briefy lands or publishes none of it by itself,
// until it is merged or the user takes it up.
import { everyEvent } from './every-event.js';
import type { Stamped } from '../core/events.js';
import type { Store } from './store.js';

type Kept = Pick<Store, 'events' | 'recent' | 'prOf'>;
export const BY_CUT_PHONE = 'a phone that was cut off started it';
export const OPEN_PR: ReadonlySet<string> = new Set(['open', 'waiting', 'stopped']);
/** What its row and the command's list say. `lands`: the work whose commands land it, a task's goal where it has one. */
export const cutWords = (store: Pick<Store, 'prOf'>, id: string, lands = id): string => {
  const pr = store.prOf(id), open = pr.ok && pr.value !== null && OPEN_PR.has(pr.value.state) ? pr.value.number : null;
  return `${BY_CUT_PHONE}: ${open === null ? `/merge ${lands} lands it, /pr ${lands} opens a pull request` : `merge its pull request #${String(open)} on GitHub`}`;
};

type Answered = Extract<Stamped, { type: 'question.answered' }>;
/** The last answer kept for this card of those `counts` takes; a phone's says so. */
export const lastAnswer = (store: Pick<Store, 'recent'>, card: string, counts: (e: Answered) => boolean): Answered | undefined => {
  const said = store.recent(['question.answered'], Number.MAX_SAFE_INTEGER);
  if (!said.ok) throw said.error;
  return said.value.flatMap((e) => (e.type === 'question.answered' && e.questionId === card && counts(e) ? [e] : [])).at(-1);
};

const TAKES_UP: ReadonlySet<string> = new Set(['/resume', '/tell']);
/** Whether the user named this work in a command since, at a composer of theirs: a line of a phone's or a program's has no `typed`. */
const takenUp = (store: Kept, id: string, seq: number): boolean => {
  let theirs = false;
  const read = everyEvent(store, ['turn.started'], { from: { seq } }, (e) => {
    const [verb = '', of] = e.type === 'turn.started' && e.typed !== undefined ? e.input.trim().split(/\s+/u) : [];
    theirs ||= TAKES_UP.has(verb) && of?.replace(/^#/u, '') === id;
  });
  return read.ok && theirs;
};
/** Why Briefy may not land or publish `id` by itself, for its own mark or that of work it `carries`; null where it may. */
export const cutHeld = (store: Kept, id: string, carries: readonly string[]): string | null => {
  for (const of of [id, ...carries]) {
    const kept = store.events(of, Number.MAX_SAFE_INTEGER, ['task.alert', 'task.merged']);
    if (!kept.ok) return kept.error.message;
    const last = kept.value.findLast((e) => e.type === 'task.merged' || (e.type === 'task.alert' && e.kind === 'cut-off'));
    if (last?.type === 'task.alert' && !takenUp(store, of, last.seq)) return cutWords(store, id);
  }
  return null;
};
