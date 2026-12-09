// A card's name answers it, so no two cards may ever share one (row 41, 2026-10-01). Each asker, gate and answerer
// counted from 1: a worker parked and resumed under a gate booted again asked `p-<worker>-1` a second time for another
// command, and a daemon started again named its first machine card `q1` once more — a stale card still on a phone
// would answer the new one.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { closedLine, createAsker } from './ask.js';

describe('a card’s name', () => {
  it('is never given twice, by two askers in one daemon or by one asked again', () => {
    const first = createAsker(createBus());
    const second = createAsker(createBus());
    void first.ask('keep it?', ['y', 'n']);
    void second.ask('keep it?', ['y', 'n']);
    const names = [...first.pending(), ...second.pending()].map((q) => q.questionId);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});

// Front-door E2: two doors answering one card at once — the phone and the terminal, a resend after a lost ok. One answer
// applies, once; the same answer again is taken as said; another is refused with the answer that did apply.
describe('answers that race for one card', () => {
  it('apply one answer, take the same one again as said, and tell another which answer applied', async () => {
    const bus = createBus();
    const heard: string[] = [];
    bus.subscribe((e) => { if (e.type === 'question.answered') heard.push(e.answer); });
    const asker = createAsker(bus);
    const card = asker.ask('run rm -rf build?', ['allow', 'deny'], { taskId: '7' });
    const id = asker.pending()[0]?.questionId ?? '';
    expect([asker.answer(id, 'deny'), asker.answer(id, 'deny'), asker.answer(id, 'allow')]).toEqual([true, true, false]);
    expect(await card).toBe('deny');
    expect(heard).toEqual(['deny']);
    expect(closedLine(asker.closed(id))).toBe("#7's card is closed — it was already answered: deny");
  });

  it('never tells the losing answer a secret card\'s words', () => {
    const asker = createAsker(createBus());
    void asker.ask('the password?', [], { secret: true });
    const id = asker.pending()[0]?.questionId ?? '';
    expect(asker.answer(id, 'hunter2')).toBe(true);
    expect(asker.answer(id, 'guess')).toBe(false);
    expect(closedLine(asker.closed(id))).toBe("briefy's card is closed — it was already answered");
  });
});
