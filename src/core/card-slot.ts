// Work whose tool call waits on a person's card needs no worker's place meanwhile: the card's own events say when.
import type { EventBus, Stamped } from './events.js';
import type { Semaphore } from './semaphore.js';

type Asked = Extract<Stamped, { type: 'question.asked' }>;

/** Gives the place of the start `id` to the queue while a card that is `its` is open, and takes it again at the answer,
 *  before the work goes on. Returns what stops the watch. */
export const freeWhileAsked = (o: { readonly bus: Pick<EventBus, 'subscribe'>; readonly slots: Pick<Semaphore, 'stepAside' | 'stepBack'> }, id: string, its: (card: Asked) => boolean): (() => void) => {
  const open = new Set<string>();
  // A listener ahead of this one can answer a card while it is still being told, so its answer comes here first.
  const answered = new Set<string>();
  return o.bus.subscribe((e) => {
    if (e.type === 'question.asked' && its(e) && !answered.has(e.questionId)) {
      open.add(e.questionId);
      o.slots.stepAside(id);
    } else if (e.type === 'question.answered') {
      answered.add(e.questionId);
      if (open.delete(e.questionId) && open.size === 0) o.slots.stepBack(id);
    }
  });
};
