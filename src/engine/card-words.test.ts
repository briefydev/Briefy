// Your own words are typed in the card's own row: they show, wrap and are sent there, and wait there when you leave it.
// The composer keeps the line you had begun.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asStamped } from '../core/events.js';
import { askedFor, click, mount, type Mounted } from './drive-fixture.js';

const CARDS = {
  'a permission': asStamped({ type: 'permission.request', requestId: 'q1', taskId: '5', workerId: 'w5', tool: 'Bash', what: 'npm install dark-mode', blastRadius: 'this worktree', reversible: true, input: {} }, { seq: 1, at: 1, repo: '/r/triage' }),
  'a plan': { type: 'question.asked' as const, questionId: 'q1', text: 'plan for "dark mode"\n1. a switch', options: ['Yes, and use auto mode', 'Yes, manually approve edits', 'No, drop this plan'], kind: 'plan' as const, seq: 1, at: 1 },
  'a question': { type: 'question.asked' as const, questionId: 'q1', text: 'Which one?', options: ['red', 'blue', 'green'], kind: 'question' as const, seq: 1, at: 1 },
};
const [ENTER, ESC, UP, DOWN, TAB] = ['\r', '\u001b[27u', '\u001b[A', '\u001b[B', '\t'];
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
    const at = rows.findIndex((r) => / 4\. /u.test(r));
    const foot = rows.findIndex((r, i) => i > at && r.includes('╰─'));
    return rows.slice(at, foot).map((r) => (r.split('││')[1] ?? r).replace(/[│┃]/gu, '').trim()).join(' ').trim();
  };

  for (const [name, card] of Object.entries(CARDS)) {
    it(`takes them on ${name}: shown and wrapped in the row, sent on Enter`, () => {
      comes(card);
      feed('4');
      const words = 'use the theme we already have and do not add a package for it';
      feed(...words);
      expect(row()).toContain(words);
      expect(m.frame().some((r) => r.includes('Type in the card above'))).toBe(true);
      expect(answers()).toEqual([]);
      feed(ENTER);
      expect(answers()).toEqual([words]);
      expect(askedFor(m, 'turn.run')).toEqual([]);
    });
  }

  it.each(['/help me', '!ls', '@you'])('takes %s as the answer, never as a command', (words) => {
    comes(CARDS['a question']);
    feed('4', ...words);
    expect(row()).toContain(`4. ${words}`);
    feed(ENTER);
    expect(answers()).toEqual([words]);
  });

  it.each([['Esc', ESC], ['an arrow', UP], ['Tab', TAB]])('keeps them when %s leaves the row, and shows them again on return', (_name, key) => {
    comes(CARDS['a question']);
    feed('4', ...'keep it small', key);
    expect(row()).toContain('4. keep it small');
    expect(m.app.state().aside).toBeNull();
    expect(m.app.state().editor.text).toBe('');
    feed('4', '!', ENTER);
    expect(answers()).toEqual(['keep it small!']);
  });

  it('moves the caret between its lines before an arrow leaves it', () => {
    comes(CARDS['a question']);
    feed('4', pasted('one\ntwo'), UP);
    expect(m.app.state().aside).not.toBeNull();
    feed('x', DOWN, UP, UP);
    expect(m.app.state().aside).toBeNull();
    expect(row()).toContain('onex two');
  });

  it('leaves the line you had begun in the composer, and gives it back', () => {
    feed(...'fix the login');
    comes(CARDS['a question']);
    const at = m.frame().findIndex((r) => r.includes('4. Tell it'));
    click(m, (m.frame()[at] ?? '').indexOf('Tell it'), at);
    feed('teal');
    expect(m.frame().some((r) => r.includes('❯ fix the login'))).toBe(true);
    feed(ENTER);
    expect(answers()).toEqual(['teal']);
    expect(m.app.state().editor.text).toBe('fix the login');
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

  it('takes the answer you press, not the words you left in the row', () => {
    comes(CARDS['a question']);
    feed('4', 'teal', ESC, '1');
    expect(answers()).toEqual(['red']);
  });
});
