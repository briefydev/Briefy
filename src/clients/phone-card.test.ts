import { describe, expect, it } from 'vitest';
import { CLI_OWN_ASKS } from '../core/words.js';
import { wholeCard, type Card } from './phone-card.js';

const PHONE = { keyId: 'k', key: 'K', name: 'phone', at: 1 };
const LEAVE: Card = { questionId: 'q1', at: 2, text: 'rm notes.txt?', options: ['allow', 'deny', 'always'], here: true, kind: 'permission', detail: { who: 'chat', run: 'rm notes.txt', reach: 'the project', reversible: false } };

describe('a card as a phone reads it', () => {
  it('says who asks where a command of the chat’s own raised it, and on no other card', () => {
    const lines = (c: Card): readonly string[] => { const whole = wholeCard(PHONE, c); return whole.ok ? whole.value.text.split('\n') : []; };
    expect(lines({ ...LEAVE, cliOwn: true }).slice(0, 2)).toEqual(['Runs as you, with no sandbox', CLI_OWN_ASKS]);
    expect(lines(LEAVE)).not.toContain(CLI_OWN_ASKS);
    expect(lines(LEAVE).length).toBeGreaterThan(1);
  });
});
