import { describe, expect, it } from 'vitest';
import { createBus, MASKED, type Stamped } from '../core/events.js';
import { createAsker } from './ask.js';

describe('a secret card (T43)', () => {
  it('reaches the one who asked in clear, and the bus, the transcript and every replay masked', async () => {
    const bus = createBus();
    const heard: Stamped[] = [];
    bus.subscribe((e) => { heard.push(e); });
    const asker = createAsker(bus);
    const pending = asker.ask('password for https://app.example', [], { kind: 'question', secret: true });
    const asked = heard.find((e) => e.type === 'question.asked');
    expect(asked?.type === 'question.asked' && asked.secret).toBe(true);
    expect(asker.pending()[0]?.secret).toBe(true);
    expect(asker.answer(asked?.type === 'question.asked' ? asked.questionId : '', 'hunter2')).toBe(true);
    expect(await pending).toBe('hunter2');
    const answered = heard.find((e) => e.type === 'question.answered');
    expect(answered?.type === 'question.answered' ? answered.answer : '').toBe(MASKED);
    expect(JSON.stringify(heard)).not.toContain('hunter2');
    // A plain card's words travel as they are.
    const plain = asker.ask('username for https://app.example', [], { kind: 'question' });
    asker.answer(asker.pending()[0]?.questionId ?? '', 'ada');
    expect(await plain).toBe('ada');
    expect(heard.some((e) => e.type === 'question.answered' && e.answer === 'ada')).toBe(true);
  });
});
