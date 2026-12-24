// A place given to the queue while a call's card is open: only its own cards count, and the last answer takes it again.
import { describe, expect, it } from 'vitest';
import { freeWhileAsked } from './card-slot.js';
import { createBus } from './events.js';

const watched = (before?: (bus: ReturnType<typeof createBus>) => void) => {
  const bus = createBus();
  const did: string[] = [];
  before?.(bus);
  const slots = { stepAside: (id: string) => { did.push(`aside ${id}`); }, stepBack: (id: string) => { did.push(`back ${id}`); } };
  const off = freeWhileAsked({ bus, slots }, 'goal', (card) => card.callId === 'c1');
  const ask = (questionId: string, callId: string): void => { bus.emit({ type: 'question.asked', questionId, text: 'Go on?', options: ['yes'], callId }); };
  const answer = (questionId: string): void => { bus.emit({ type: 'question.answered', questionId, answer: 'yes' }); };
  return { did, off, ask, answer };
};

describe('a place while a card is open', () => {
  it('is given at its own card and taken again at the last answer', () => {
    const w = watched();
    w.ask('other', 'c2');
    w.answer('other');
    expect(w.did).toEqual([]);
    w.ask('q1', 'c1');
    w.ask('q2', 'c1');
    w.answer('q1');
    expect(w.did).not.toContain('back goal');
    w.answer('q2');
    expect(w.did.at(-1)).toBe('back goal');
    const said = w.did.length;
    w.off();
    w.ask('q3', 'c1');
    expect(w.did).toHaveLength(said);
  });

  it('is kept where a card was answered before it was told of here', () => {
    const w = watched((bus) => { bus.subscribe((e) => { if (e.type === 'question.asked') bus.emit({ type: 'question.answered', questionId: e.questionId, answer: 'yes' }); }); });
    w.ask('q1', 'c1');
    expect(w.did).toEqual([]);
  });
});
