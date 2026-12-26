// Where a card says it is answered, at a terminal and where nobody is at one.
import { describe, expect, it } from 'vitest';
import { CARD_HERE } from '../core/card-words.js';
import type { Question } from '../ui/state.js';
import { fakeTermIo } from '../engine/loop-fixture.js';
import { cardElsewhere, cardLines, readCard } from './say-card.js';

describe('where a card says it is answered', () => {
  const card: Question = { questionId: 'q1', text: 'run: ls', options: ['allow', 'deny'], kind: 'permission' };

  it('names the phone, but on one that only this machine’s terminal answers', () => {
    const here: Question = { ...card, here: true };
    expect([cardLines(card), cardElsewhere(card, '/r')].map((text) => text.includes('phone'))).toEqual([true, true]);
    expect([cardLines(here), cardElsewhere(here, '/r')].map((text) => text.includes('phone'))).toEqual([false, false]);
    expect(cardElsewhere(here, '/r')).toContain(CARD_HERE);
  });
});

describe('a card that takes several answers, at a terminal', () => {
  const checks: Question = { questionId: 'c', text: 'which checks?', options: ['lint', 'types', 'unit, fast'], kind: 'question', several: true };
  const typed = async (keys: string): Promise<{ readonly how: unknown; readonly out: string }> => {
    const io = fakeTermIo({ tty: true });
    const how = readCard(io, checks, new Promise(() => undefined));
    for (const key of keys) io.send(key);
    return { how: await how, out: io.written.join('') };
  };

  it('ticks and unticks by number, says what is ticked, and sends it on Enter', async () => {
    expect(cardLines(checks)).toContain('Enter sends the ticked ones');
    const { how, out } = await typed('\r3212\r');
    expect(how).toEqual({ answer: 'lint, unit, fast', picked: ['lint', 'unit, fast'] });
    expect(out).toContain('ticked: lint, types, unit, fast');
  });

  it('sends words of the person’s own with what is ticked', async () => {
    expect((await typed('1 and e2e\r')).how).toEqual({ answer: 'lint, and e2e', picked: ['lint', 'and e2e'] });
  });
});
