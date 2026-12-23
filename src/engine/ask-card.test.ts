// #62 — the card a task raises before it starts, driven the way the owner drove it: the real client loop on a
// real terminal, the keys a hand presses. It offers no choices, only words, and `↵ take it` on its footer did
// nothing at all — no field opened, no answer went, the card stayed, and the task waited behind it with no
// worker in the crew for as long as the card was up.
import { describe, expect, it } from 'vitest';
import { askedFor, mount, typeLine, type Mounted } from './drive-fixture.js';

/** The escape byte, for a bracketed paste fed the way a terminal sends one. */
const ESC = String.fromCharCode(27);

const ASK = {
  type: 'question.asked' as const,
  questionId: 'q62',
  text: 'Before task #62 starts, 2 things the repo and memory do not settle:\n1. which store does the list live in?\n2. does it need auth?\nOne line each. Anything you leave blank, Briefy assumes and the report has to say so.',
  options: [],
  taskId: '62',
  kind: 'question' as const,
  seq: 1,
  at: 1,
};

const raised = (): Mounted => {
  const m = mount();
  m.fake.emit(ASK);
  m.app.flush();
  return m;
};

describe('a card that takes only words', () => {
  it('opens its field on ⏎, and the line typed into it is the answer', () => {
    const m = raised();
    typeLine(m, '');
    // The frame has to move on ⏎: a field that opened with nothing on screen changing reads as a dead key.
    expect(m.frame().join('\n')).toContain('Type your answer, then Enter');
    typeLine(m, 'sqlite');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q62', answer: 'sqlite' }]);
    // …and never as new work: a line meant for the card that is filed as a task is the same defect turned round.
    expect(m.fake.calls).not.toContain('turn.run');
  });

  it('takes the line typed straight into it: its bar is already on the field (D2, the owner, 2026-09-16)', () => {
    // The owner read "▸ Type your answer" with the bar on it, typed the answer and pressed Enter — and the line
    // was filed as task #2, the card stayed up, and a second worker was spawned for a sentence. The card's only
    // row is the field and the bar stands on it, so typing there can mean nothing but the answer; the composer
    // has to say so before the first key, not after a ⏎ nothing on screen asked for.
    const m = raised();
    expect(m.frame().join('\n')).toContain('Type your answer, then Enter');
    expect(m.frame().join('\n')).not.toContain('Answer the card, or type');
    typeLine(m, 'vitest, the repo already has it');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q62', answer: 'vitest, the repo already has it' }]);
    expect(m.fake.calls).not.toContain('turn.run');
  });

  it('takes a pasted line the same way: a paste never passes through the key table', () => {
    const m = raised();
    m.term.feed(`${ESC}[200~use vitest${ESC}[201~`);
    m.app.flush();
    typeLine(m, '');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q62', answer: 'use vitest' }]);
    expect(m.fake.calls).not.toContain('turn.run');
  });
});

const asks = (questionId: string, text: string, options: string[]) => ({ type: 'question.asked' as const, questionId, text, options, kind: 'question' as const, seq: 1, at: 1 });
const FIRST = asks('q1', 'Which colour?', ['red', 'blue', 'green']);
const answeredElsewhere = { type: 'question.answered' as const, questionId: FIRST.questionId, answer: 'red', seq: 2, at: 2 };
const DOWN = `${ESC}[B`;

describe('a card opened after one answered in another window', () => {
  const next = [
    { name: 'opens on its first answer', gap: true, card: asks('q2', 'Delete the branch?', ['keep', 'delete', 'ask later']), lit: '❯ 1. keep', answer: 'keep' },
    { name: 'opens on its first answer where the two changed in one frame', gap: false, card: asks('q2', 'Delete the branch?', ['keep', 'delete', 'ask later']), lit: '❯ 1. keep', answer: 'keep' },
    { name: 'opens on its first answer with fewer of them', gap: true, card: asks('q2', 'Delete the branch?', ['keep', 'delete']), lit: '❯ 1. keep', answer: 'keep' },
  ];
  it.each(next)('$name', ({ gap, card, lit, answer }) => {
    const m = mount();
    m.fake.emit(FIRST);
    m.app.flush();
    m.term.feed(DOWN);
    m.app.flush();
    expect(m.frame().join('\n')).toContain('❯ 2. blue');
    m.fake.emit(answeredElsewhere);
    if (gap) m.app.flush();
    m.fake.emit(card);
    m.app.flush();
    expect(m.frame().join('\n')).toContain(lit);
    typeLine(m, '');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q2', answer }]);
  });
});
