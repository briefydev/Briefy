// A card holds the call that raised it, and nothing else: the turn goes on, and hears what it came to once answered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRONT } from '../core/budgets.js';
import { createBus } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { heldByCards } from './turn-cards.js';

const CALL = { id: 'c1', name: 'publish', input: {} };
const WAITS = /has not answered it yet/u;

/** One call out on a card of `kind`, and the hand that answers it. */
const onCard = (kind?: 'question') => {
  const bus = createBus();
  let answer: (r: Result<unknown, string>) => void = () => undefined;
  const call = vi.fn(() => {
    bus.emit({ type: 'question.asked', questionId: 'q1', text: 'publish?', options: ['y', 'n'], callId: 'c1', ...(kind === undefined ? {} : { kind }) });
    return new Promise<Result<unknown, string>>((done) => { answer = done; });
  });
  const cards = heldByCards({ bus, dispatcher: { call } });
  return { bus, cards, result: cards.call(CALL), answered: (r: Result<unknown, string>) => { bus.emit({ type: 'question.answered', questionId: 'q1', answer: 'y' }); answer(r); } };
};

describe('a call waiting on a card', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is left after the hold, and what it came to is said once', async () => {
    const { cards, result, answered } = onCard();
    await vi.advanceTimersByTimeAsync(FRONT.cardHoldMs);
    const left = await result;
    expect(left.ok ? left.value : left.error).toMatch(WAITS);
    expect(cards.since()).toEqual([]);
    const next = cards.next();
    answered(ok('pushed'));
    await next;
    expect(cards.since()).toEqual(['event: the user answered the card your publish call waited on. It came to: pushed']);
    expect(cards.since()).toEqual([]);
    await cards.next();
  });

  it('answered within the hold, is an ordinary call however long it then runs', async () => {
    const bus = onCard();
    bus.bus.emit({ type: 'question.answered', questionId: 'q1', answer: 'y' });
    await vi.advanceTimersByTimeAsync(FRONT.cardHoldMs * 2);
    bus.answered(ok('pushed'));
    expect(await bus.result).toEqual(ok('pushed'));
    expect(bus.cards.since()).toEqual([]);
  });

  it('is waited for where the card is the chat’s own question', async () => {
    const { result, answered } = onCard('question');
    await vi.advanceTimersByTimeAsync(FRONT.cardHoldMs * 2);
    answered(ok('blue'));
    expect(await result).toEqual(ok('blue'));
  });
});
