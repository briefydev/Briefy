// #62 — the card a task raises before it starts, driven the way the owner drove it: the real client loop on a
// real terminal, the keys a hand presses. It offers no choices, only words, and `↵ take it` on its footer did
// nothing at all — no field opened, no answer went, the card stayed, and the task waited behind it with no
// worker in the crew for as long as the card was up.
import { describe, expect, it } from 'vitest';
import { cardOf, EACH } from '../tools/site-cards.js';
import { askedOf } from '../tools/weighed.js';
import { takenSaid } from '../tools/yours.js';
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
    // The row is the field, and its keys say what Enter does in it.
    expect(m.frame().join('\n')).toContain('↵ send');
    typeLine(m, 'sqlite');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q62', answer: 'sqlite' }]);
    // …and never as new work: a line meant for the card that is filed as a task is the same defect turned round.
    expect(m.fake.calls).not.toContain('turn.run');
  });

  it('takes the line typed straight into it: its bar is already on the field (D2, the owner, 2026-09-16)', () => {
    // The owner read "▸ Type your answer" with the bar on it, typed the answer and pressed Enter — and the line
    // was filed as task #2, the card stayed up, and a second worker was spawned for a sentence. The card's only
    // row is the field and the bar stands on it, so typing there can mean nothing but the answer; the card
    // has to say so before the first key, not after a ⏎ nothing on screen asked for.
    const m = raised();
    expect(m.frame().join('\n')).toContain('❯ 1. Type your answer');
    expect(m.frame().join('\n')).toContain('↵ send');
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

describe('a card with the CLI’s own reason over its question', () => {
  const carded = (text: string, size: { readonly cols: number; readonly rows: number }): string => {
    const m = mount({ size });
    m.fake.emit({ type: 'question.asked', questionId: 'q1', text, options: ['y', 'n'], kind: 'permission', seq: 1, at: 1 });
    m.app.flush();
    return m.frame().join('\n');
  };
  const why = `The CLI asks first: ${Array.from({ length: 90 }, (_, i) => `reason${String(i)}`).join(' ')}`;
  it.each([[160, 44, 'Run “git push origin main”?'], [60, 24, '9 more below']])('keeps both answers under a long one at %i columns, and drops nothing unsaid', (cols, rows, end) => {
    const shown = carded(`${why}\nIt publishes. Run “git push origin main”?`, { cols, rows });
    expect(shown).toContain('The CLI asks first: reason0');
    expect(shown).toMatch(/❯ 1\. .*\n.* 2\. /u);
    expect(shown).toContain(end);
  });

  it('shows what a long command would delete, and the site one wants, above the command on a narrow screen', () => {
    const command = Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join('\n');
    const why = takenSaid({ names: ['~/notes/a.txt', '~/notes/b.txt'], unsure: false });
    for (const [text, says] of [[askedOf(command, why), ['~/notes/a.txt', '~/notes/b.txt']], [cardOf(['example.com:443'], [{ id: 'l', command }]), ['example.com:443', 'Allow it?']]] as const) {
      const shown = carded(text, { cols: 60, rows: 30 });
      for (const word of [...says, 'line 0', 'more below']) expect(shown).toContain(word);
      expect(shown).toMatch(/❯ 1\. .*\n.* 2\. /u);
    }
  });

  it.each([[120, 40], [80, 30], [50, 30]])('names every site a chat’s command wants, and the three answers, at %i columns', (cols, rows) => {
    const sites = ['hnrss.org', 'lobste.rs', 'simonwillison.net', 'blog.rust-lang.org', 'jvns.ca', 'xkcd.com', 'lwn.net', 'danluu.com'];
    const m = mount({ size: { cols, rows } });
    m.fake.emit({ type: 'question.asked', questionId: 'q1', text: cardOf(sites.map((s) => `${s}:443`), [{ id: 'l', command: 'node feeds.mjs' }]), options: ['y', 'n', EACH], seq: 1, at: 1 });
    m.app.flush();
    const shown = m.frame().join('\n');
    for (const word of [...sites, 'Allow all 8?', '1. Yes', '2. No', `3. ${EACH}`]) expect(shown).toContain(word);
  });
});

describe('a site’s card for a command the chat runs', () => {
  it.each([160, 120, 80, 50])('says at %i columns that the command waits on you, and counts on the board where it is drawn', (cols) => {
    const m = mount({ size: { cols, rows: 44 } });
    m.fake.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'fetch the feed', seq: 1, at: 1 });
    m.fake.emit({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'shell', input: { command: 'curl example.org' }, seq: 2, at: 1 });
    m.fake.emit({ type: 'question.asked', questionId: 'q1', callId: 'c1', text: cardOf(['example.org:443'], [{ id: 'c1', command: 'curl example.org' }]), options: ['y', 'n'], seq: 3, at: 1 });
    m.app.flush();
    const shown = m.frame().join('\n');
    expect(shown).toMatch(/⎿ .*waiting on you/u);
    if (cols === 160) expect(shown).toMatch(/Needs you +1/u);
    m.fake.emit({ type: 'question.answered', questionId: 'q1', answer: 'y', seq: 4, at: 2 });
    m.app.flush();
    expect(m.frame().join('\n')).not.toMatch(/waiting on you|Needs you +1/u);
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

describe('a card that takes several answers', () => {
  const CHECKS = { type: 'question.asked' as const, questionId: 'q7', text: 'Which checks?', options: ['lint', 'types', 'unit, fast'], several: true as const, taskId: '7', kind: 'question' as const, seq: 1, at: 1 };
  const up = (): Mounted => {
    const m = mount();
    m.fake.emit(CHECKS);
    m.app.flush();
    return m;
  };
  const press = (m: Mounted, ...keys: readonly string[]): string => {
    for (const key of keys) {
      m.term.feed(key);
      m.app.flush();
    }
    return m.frame().join('\n');
  };

  it('ticks and unticks by number, and sends the ticked ones from their own row', () => {
    const m = up();
    expect(m.frame().join('\n')).toMatch(/❯ 1\. \[ \] lint[^]*2\. \[ \] types[^]*3\. \[ \] unit, fast[^]*4\. Send the ticked answers[^]*5\. Add your own words/u);
    expect(m.frame().join('\n')).toContain('↵ tick');
    // Nothing ticked: the send row sends nothing, and the card stays.
    expect(press(m, '4')).toContain('nothing is ticked yet');
    expect(press(m, '3', '2', '1', '2')).toMatch(/\[x\] lint[^]*❯ 2\. \[ \] types[^]*\[x\] unit, fast/u);
    expect(askedFor(m, 'question.answer')).toEqual([]);
    press(m, '4');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q7', answer: 'lint, unit, fast', picked: ['lint', 'unit, fast'] }]);
  });

  it('sends a line of your own with what is ticked', () => {
    const m = up();
    press(m, '2', '5');
    typeLine(m, 'and e2e');
    expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q7', answer: 'types, and e2e', picked: ['types', 'and e2e'] }]);
  });
});
