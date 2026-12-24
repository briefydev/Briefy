// Your own words are typed in the card's own row: they show, wrap and are sent there, and wait there when you leave it.
// The line you had begun is put aside, and is back when the card goes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asStamped } from '../core/events.js';
import { askedFor, click, mount, type Mounted } from './drive-fixture.js';

const CARDS = {
  'a permission': asStamped({ type: 'permission.request', requestId: 'q1', taskId: '5', workerId: 'w5', tool: 'Bash', what: 'npm install dark-mode', blastRadius: 'this worktree', reversible: true, input: {} }, { seq: 1, at: 1, repo: '/r/triage' }),
  'a plan': { type: 'question.asked' as const, questionId: 'q1', text: 'plan for "dark mode"\n1. a switch', options: ['Yes, and use auto mode', 'Yes, manually approve edits', 'No, drop this plan'], kind: 'plan' as const, seq: 1, at: 1 },
  'a question': { type: 'question.asked' as const, questionId: 'q1', text: 'Which one?', options: ['red', 'blue', 'green'], kind: 'question' as const, seq: 1, at: 1 },
};
const [ENTER, ESC, UP, DOWN, TAB, LEFT] = ['\r', '\u001b[27u', '\u001b[A', '\u001b[B', '\t', '\u001b[D'];
const pasted = (text: string): string => `\u001b[200~${text}\u001b[201~`;

describe('the row of a card that takes your own words', () => {
  let m: Mounted;
  beforeEach(() => { vi.stubEnv('BRIEFY_REDUCE_MOTION', 'on'); m = mount({ size: { cols: 80, rows: 24 } }); });
  afterEach(() => { m.app.quit(); vi.unstubAllEnvs(); });

  const feed = (...keys: readonly string[]): void => { for (const k of keys) { m.term.feed(k); m.app.flush(); } };
  const comes = (card: Parameters<Mounted['fake']['emit']>[0]): void => { m.fake.emit(card); m.app.flush(); };
  const answers = (): readonly unknown[] => askedFor(m, 'question.answer').map((a) => (typeof a === 'object' && a !== null && 'answer' in a ? a.answer : a));
  /** The card's rows from its last answer down to its foot, sides and air off. */
  const row = (): string => {
    const rows = m.frame();
    const at = rows.findIndex((r) => r.includes(' 4. '));
    const foot = rows.findIndex((r, i) => i > at && r.includes('╰─'));
    return rows.slice(at, foot).map((r) => (r.split('││')[1] ?? r).replace(/[│┃]/gu, '').trim()).join(' ').trim();
  };

  for (const [name, card] of Object.entries(CARDS)) {
    it(`takes them on ${name}: shown and wrapped in the row, sent on Enter`, () => {
      comes(card);
      feed('4');
      const words = 'use the theme we already have and do not add a package for it';
      feed(...Array.from(words));
      expect(row()).toContain(words);
      expect(m.frame().filter((r) => r.includes('❯'))).toHaveLength(1);
      expect(answers()).toEqual([]);
      feed(ENTER);
      expect(answers()).toEqual([words]);
      expect(askedFor(m, 'turn.run')).toEqual([]);
    });
  }

  it.each(['/help me', '!ls', '@you'])('takes %s as the answer, never as a command', (words) => {
    comes(CARDS['a question']);
    feed('4', ...Array.from(words));
    expect(row()).toContain(`4. ${words}`);
    feed(ENTER);
    expect(answers()).toEqual([words]);
  });

  it.each([['Esc', ESC], ['an arrow', UP], ['Tab', TAB]])('keeps them when %s leaves the row, and shows them again on return', (_name, key) => {
    comes(CARDS['a question']);
    feed('4', ...Array.from('keep it small'), key);
    expect(row()).toContain('4. keep it small');
    expect(m.app.state().aside?.row).toBe(false);
    expect(m.app.state().editor.text).toBe('');
    feed('4', '!', ENTER);
    expect(answers()).toEqual(['keep it small!']);
  });

  it.each(Object.entries(CARDS))('stays on the row when Esc leaves it on %s: Enter goes back in, never to another answer', (_name, card) => {
    comes(card);
    for (const words of ['', 'teal']) {
      feed('4', ...Array.from(words), ESC);
      expect(m.app.state().aside?.row).toBe(false);
      expect(row()).toMatch(/^❯ ?4\. /u);
      feed(ENTER);
      expect([answers(), m.app.state().aside?.row]).toEqual([[], true]);
      feed(ESC);
    }
    feed(ESC);
    expect(m.frame().join('\n')).toContain('Enter brings it back');
    feed(ENTER, ENTER, '!', ENTER);
    expect(answers()).toEqual(['teal!']);
  });

  it('starts the next card fresh after an Esc out of this one’s row', () => {
    comes(CARDS['a question']);
    feed('4', 'x', ESC);
    comes({ type: 'question.answered', questionId: 'q1', answer: 'red', by: 'owner', seq: 2, at: 2 });
    // Its only row is the one you type in, so the first letter is its answer's.
    comes({ type: 'question.asked', questionId: 'q2', text: 'Which name?', options: [], kind: 'question', seq: 3, at: 3 });
    feed('t', 'e', 'a', 'l', ENTER);
    expect(answers()).toEqual(['teal']);
    comes({ type: 'question.answered', questionId: 'q2', answer: 'teal', by: 'owner', seq: 4, at: 4 });
    comes({ ...CARDS['a question'], questionId: 'q3', seq: 5, at: 5 });
    expect(m.frame().join('\n')).toMatch(/❯ ?1\. red/u);
    feed('4', 'n', 'o', ENTER);
    expect(answers()).toEqual(['teal', 'no']);
  });

  it('moves the caret between its lines before an arrow leaves it', () => {
    comes(CARDS['a question']);
    feed('4', pasted('one\ntwo'), UP);
    expect(m.app.state().aside?.row).toBe(true);
    feed('x', DOWN, UP, UP);
    expect(m.app.state().aside?.row).toBe(false);
    expect(row()).toContain('onex two');
  });

  it('puts the line you had begun aside, says so, and gives it back with its caret', () => {
    feed(...Array.from('fix the login'), LEFT, LEFT);
    comes(CARDS['a question']);
    expect(m.frame().join('\n')).toContain('draft kept');
    const at = m.frame().findIndex((r) => r.includes('4. Tell it'));
    click(m, (m.frame()[at] ?? '').indexOf('Tell it'), at);
    feed('teal');
    expect(m.frame().some((r) => r.includes('fix the login'))).toBe(false);
    feed(ENTER);
    expect(answers()).toEqual(['teal']);
    expect(m.app.state().editor).toMatchObject({ text: 'fix the login', cursor: 11 });
  });

  it('puts the caret where you press in it', () => {
    comes(CARDS['a question']);
    feed('4', 'teal');
    const at = m.frame().findIndex((r) => r.includes('4. teal'));
    click(m, (m.frame()[at] ?? '').indexOf('al'), at);
    feed('x');
    expect(row()).toContain('4. texal');
  });

  it('keeps words half typed for a card answered elsewhere one ↑ away', () => {
    comes(CARDS['a question']);
    feed('4', 'teal');
    comes(asStamped({ type: 'question.answered', questionId: 'q1', answer: 'red' }, { seq: 9, at: 9, repo: '/r/triage' }));
    expect(m.app.state().editor.text).toBe('');
    feed(UP);
    expect(m.app.state().editor.text).toBe('teal');
  });

  /** The line you are given back when Esc puts the card away. */
  const putAway = (): string => {
    feed(ESC);
    expect(m.frame().join('\n')).not.toContain('Which one?');
    return m.app.state().editor.text;
  };

  it('keeps what is typed on a set answer in your line, never in the row, and gives it back on Esc', () => {
    comes(CARDS['a question']);
    feed('z', 'q', '/', '!');
    expect([m.app.state().editor.text, m.app.state().aside?.draft.text, answers()]).toEqual(['', 'zq/!', []]);
    expect(m.frame().join('\n')).toContain('draft kept');
    expect(putAway()).toBe('zq/!');
  });

  it('begins no line you cannot see with a chord on a set answer, and gives the composer back empty on Esc', () => {
    comes(CARDS['a question']);
    feed('\u0019', '\u0005');
    expect([m.app.state().editor.text, answers()]).toEqual(['', []]);
    expect(putAway()).toBe('');
    feed(ENTER);
    expect(m.frame().join('\n')).toContain('Which one?');
  });

  it('reads a line typed at a set answer as no answer, whatever letters it holds and with its Enter', () => {
    comes(CARDS['a permission']);
    feed(...Array.from('hold on, any'), ENTER);
    expect(answers()).toEqual([]);
    expect(m.app.state().aside?.row).toBe(false);
  });

  it('lands a paste in the row from any answer', () => {
    comes(CARDS['a question']);
    feed(pasted('teal'), ENTER);
    expect(answers()).toEqual(['teal']);
  });

  it('stands where the composer stood, and gives it back', () => {
    const box = (): readonly number[] => {
      const rows = m.frame();
      const foot = rows.findLastIndex((r) => r.includes('╰─'));
      return [foot, rows[foot]?.indexOf('╰') ?? -1, rows[foot]?.indexOf('╯') ?? -1];
    };
    const composer = box();
    comes(CARDS['a permission']);
    expect(box()).toEqual(composer);
    expect(m.frame().join('\n')).not.toContain('asks for permission');
    feed(ESC);
    expect(box()).toEqual(composer);
    expect(m.frame().join('\n')).toContain('asks for permission');
  });

  it('takes the answer you press, not the words you left in the row', () => {
    comes(CARDS['a question']);
    feed('4', 'teal', ESC, '1');
    expect(answers()).toEqual(['red']);
  });
});
