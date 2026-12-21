import { describe, expect, it } from 'vitest';
import { alsoAnswers, createAsker, UNASKED } from './ask.js';
import { dialMovedTo } from './never.js';
import { bootHarness } from './fixture.js';
import type { Profile } from './modes.js';

describe('the dial moving decides what becomes of the cards already up', () => {
  /** Two cards up on the repo's asker — one the dial may take, one on every dial — and one of the machine's the repo's
   *  asker also answers, marked as the dial's by whoever raised it. What each resolved with, once anything closes it. */
  const cardsUp = (h: ReturnType<typeof bootHarness>): { readonly moved: (dial: Profile) => number; readonly closed: () => Promise<readonly string[]> } => {
    const machine = createAsker(h.bus);
    const asker = alsoAnswers(h.asker, machine);
    const taken = asker.ask('#70 before it starts: where are the todos stored?', [], { taskId: '70', kind: 'question', dialTakes: true });
    const kept = asker.ask('w1: Write /etc/hosts', ['allow', 'deny'], { taskId: '70', kind: 'permission' });
    const offered = machine.ask('make ~/scratch a repo?', ['y', 'n'], { dialTakes: true });
    const pending = (): string => (asker.pending().length === 0 ? 'nothing pending' : 'still pending');
    return {
      moved: (dial) => dialMovedTo({ dial, asker }),
      closed: async () => {
        for (const q of asker.pending()) asker.answer(q.questionId, 'by hand');
        return [await taken, await kept, await offered, pending()];
      },
    };
  };

  it('below full-auto nothing moves: every card is still the owner’s', async () => {
    const h = bootHarness();
    const up = cardsUp(h);
    expect([up.moved('manual'), up.moved('auto-edits'), up.moved('plan')]).toEqual([0, 0, 0]);
    expect(await up.closed()).toEqual(['by hand', 'by hand', 'by hand', 'nothing pending']);
  });

  it('at full-auto, the cards marked as the dial’s come down as nobody’s answer; a card on every dial stays, and so does the machine’s', async () => {
    const h = bootHarness();
    const up = cardsUp(h);
    expect(up.moved('full-auto')).toBe(1);
    // The open client hears the card come down (R29): `question.answered`, with the word nobody said.
    expect(h.seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []))).toEqual([UNASKED]);
    expect(await up.closed()).toEqual([UNASKED, 'by hand', 'by hand', 'nothing pending']);
  });
});
