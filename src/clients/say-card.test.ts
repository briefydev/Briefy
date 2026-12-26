// Where a card says it is answered, at a terminal and where nobody is at one.
import { describe, expect, it } from 'vitest';
import { CARD_HERE } from '../core/card-words.js';
import type { Question } from '../ui/state.js';
import { cardElsewhere, cardLines } from './say-card.js';

describe('where a card says it is answered', () => {
  const card: Question = { questionId: 'q1', text: 'run: ls', options: ['allow', 'deny'], kind: 'permission' };

  it('names the phone, but on one that only this machine’s terminal answers', () => {
    const here: Question = { ...card, here: true };
    expect([cardLines(card), cardElsewhere(card, '/r')].map((text) => text.includes('phone'))).toEqual([true, true]);
    expect([cardLines(here), cardElsewhere(here, '/r')].map((text) => text.includes('phone'))).toEqual([false, false]);
    expect(cardElsewhere(here, '/r')).toContain(CARD_HERE);
  });
});
