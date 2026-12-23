// A key belongs to what was on screen when it was typed. A card stands in the composer's place, so one that comes while
// you type waits until you pause; with nobody typing it is up at once and its keys work as soon as it is drawn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asStamped } from '../core/events.js';
import { BEGUN_MS, PAUSE_MS, TYPED_LATELY_MS } from './card-ready.js';
import { askedFor, click, mount, type Mounted } from './drive-fixture.js';
import { ASK_SYNC } from './terminal.js';

const permission = (requestId: string) => asStamped({ type: 'permission.request', requestId, taskId: '5', workerId: 'w110', tool: 'Bash', what: 'npm install dark-mode', blastRadius: 'this worktree', reversible: true, input: {} }, { seq: 30, at: 30, repo: '/r/triage' });
const PERMISSION = permission('p1');
const asks = (questionId: string, options: string[]) => ({ type: 'question.asked' as const, questionId, text: 'Which one?', options, kind: 'question' as const, seq: 1, at: 1 });
const WORDS = asks('q1', []);
const ENTER = '\r';
const SYNC_KNOWN = '\u001b[?2026;2$y';
/** Longer than the daemon's events are gathered for, and the paint after them. */
const FRAME = 50;

const answers = (m: Mounted): readonly unknown[] => askedFor(m, 'question.answer').map((a) => (typeof a === 'object' && a !== null && 'answer' in a ? a.answer : a));
const screen = (m: Mounted): string => m.app.frame().join('\n');
const keys = (m: Mounted, line: string, gap = 0): void => { for (const k of line) { m.term.feed(k); vi.advanceTimersByTime(gap); } };
const comes = (m: Mounted, card: Parameters<Mounted['fake']['emit']>[0]): void => { m.fake.emit(card); vi.advanceTimersByTime(FRAME); };
const rowOf = (m: Mounted, words: string): number => m.app.frame().findIndex((r) => r.includes(words));
/** A press on what is drawn now, with nothing brought to rest first. */
const press = (m: Mounted, words: string): void => { const row = rowOf(m, words); click(m, (m.app.frame()[row] ?? '').indexOf(words), row, { unflushed: true }); };
const alwaysTaken = (m: Mounted): void => { m.term.feed('a'); expect(answers(m)).toEqual(['always']); };
const entered = (m: Mounted): readonly unknown[] => { m.term.feed(ENTER); return answers(m); };
const paused = (): void => { vi.advanceTimersByTime(PAUSE_MS + FRAME); };
const ASKS = 'Do you want to proceed?';
const CLEAR = '\u0015';

describe('a card and the keys typed as it comes', () => {
  let m: Mounted;
  beforeEach(() => { vi.stubEnv('BRIEFY_REDUCE_MOTION', 'on'); vi.useFakeTimers(); m = mount(); vi.advanceTimersByTime(FRAME); });
  afterEach(() => { m.app.quit(); vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('stays down while you type, whatever letter the line starts with, and is named meanwhile', () => {
    for (const line of ['add a test', 'you there', 'now fix it']) {
      keys(m, `first${ENTER}`);
      comes(m, PERMISSION);
      keys(m, line, 80);
      expect(answers(m)).toEqual([]);
      expect(screen(m)).toContain(`❯ ${line}`);
      expect(screen(m)).not.toContain(ASKS);
      expect(screen(m)).toContain('#5 asks for permission');
      expect(screen(m)).toContain('1 needs you');
      m.term.feed(CLEAR);
      m.fake.emit(asStamped({ type: 'question.answered', questionId: 'p1', answer: 'deny' }, { seq: 31, at: 31, repo: '/r/triage' }));
      vi.advanceTimersByTime(FRAME);
    }
  });

  it('comes up once you pause, and answers nothing on an Enter that was already on its way', () => {
    keys(m, `first${ENTER}`);
    comes(m, PERMISSION);
    expect(entered(m)).toEqual([]);
    paused();
    expect(screen(m)).toContain(ASKS);
    expect(entered(m)).toEqual([]);
    paused();
    expect(entered(m)).toEqual(['allow']);
  });

  it('takes a key as soon as it is drawn where nobody was typing', () => {
    keys(m, `first${ENTER}`);
    vi.advanceTimersByTime(TYPED_LATELY_MS);
    comes(m, PERMISSION);
    expect(screen(m)).toContain(ASKS);
    alwaysTaken(m);
  });

  it('takes no key before the terminal has drawn it: one read ahead of the terminal’s word is your line’s', () => {
    m.term.feed(SYNC_KNOWN);
    comes(m, PERMISSION);
    expect(m.term.written.join('')).toContain(ASK_SYNC);
    m.term.feed('a');
    expect(answers(m)).toEqual([]);
    expect(screen(m)).not.toContain('always allowed');
    m.term.feed(CLEAR);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    m.term.feed(SYNC_KNOWN);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    alwaysTaken(m);
  });

  it('gives the line back to a next word that comes after a thought, and comes up again when you pause', () => {
    keys(m, 'fix the');
    comes(m, PERMISSION);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    expect(screen(m)).toContain('draft kept');
    keys(m, ' yard');
    vi.advanceTimersByTime(FRAME);
    expect(answers(m)).toEqual([]);
    expect(screen(m)).toContain('❯ fix the yard');
    expect(screen(m)).not.toContain(ASKS);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    expect(screen(m)).toContain(ASKS);
    vi.advanceTimersByTime(BEGUN_MS + FRAME);
    m.term.feed('1');
    expect(answers(m)).toEqual(['allow']);
    expect(m.app.state().editor.text).toBe('fix the yard');
  });

  describe('over a line you had begun, however long ago', () => {
    const LONG = 60_000;
    const over = (card: Parameters<Mounted['fake']['emit']>[0], line = 'fix the'): void => {
      keys(m, line);
      comes(m, card);
      vi.advanceTimersByTime(LONG);
      expect(screen(m)).toContain('draft kept');
    };
    const up = (words = ASKS): void => { vi.advanceTimersByTime(PAUSE_MS + BEGUN_MS + FRAME * 2); expect(screen(m)).toContain(words); };

    it.each(['y', 'a', 'n', 's', ' ', 'z'])('gives %j to the line, never to the card, and comes up again at the next pause', (letter) => {
      over(PERMISSION);
      m.term.feed(letter);
      vi.advanceTimersByTime(FRAME);
      expect(answers(m)).toEqual([]);
      expect(m.app.state().editor.text).toBe(`fix the${letter}`);
      expect(screen(m)).not.toContain(ASKS);
      up();
      expect(answers(m)).toEqual([]);
    });

    it('gives a paste to the line', () => {
      over(PERMISSION);
      m.term.feed('\u001b[200~ yard\u001b[201~');
      vi.advanceTimersByTime(FRAME);
      expect([answers(m), m.app.state().editor.text]).toEqual([[], 'fix the yard']);
    });

    it('sends no line you had begun as the answer of a card that only takes words, until you go to its row', () => {
      over(WORDS);
      keys(m, ' login');
      expect(m.app.state().editor.text).toBe('fix the login');
      up('Which one?');
      m.term.feed(ENTER);
      keys(m, `sqlite${ENTER}`);
      expect(answers(m)).toEqual(['sqlite']);
      expect(m.app.state().editor.text).toBe('fix the login');
    });

    it.each([['a digit', '3', 'deny'], ['Enter', ENTER, 'allow']])('still answers with %s', (_name, key, answer) => {
      over(PERMISSION);
      m.term.feed(key);
      expect([answers(m), m.app.state().editor.text]).toEqual([[answer], 'fix the']);
    });

    it('names no letter while they are the line’s, on its rows or under them, and names them with no line begun', () => {
      const first = (): string => m.app.frame()[rowOf(m, '1. Yes, once')] ?? '';
      comes(m, PERMISSION);
      expect(first()).toMatch(/Yes, once +y +│/u);
      expect(screen(m)).toContain('esc hide · e edit');
      m.term.feed('\u001b');
      vi.advanceTimersByTime(FRAME);
      keys(m, 'fix the');
      m.fake.emit(asStamped({ type: 'question.answered', questionId: 'p1', answer: 'deny' }, { seq: 31, at: 31, repo: '/r/triage' }));
      comes(m, permission('p2'));
      // Up, and not yet given the keys: a letter is the line's from its first frame.
      vi.advanceTimersByTime(PAUSE_MS + FRAME);
      expect(first()).toMatch(/Yes, once +│/u);
      vi.advanceTimersByTime(LONG);
      expect(first()).toMatch(/Yes, once +│/u);
      // Its word stays: a click on it still opens the edit.
      expect(screen(m)).toMatch(/esc hide · edit +│/u);
    });
  });

  it('lets you send the line you were on before it takes the next one', () => {
    keys(m, 'fix the login');
    comes(m, WORDS);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual([]);
    expect(askedFor(m, 'turn.run')).toMatchObject([{ input: 'fix the login' }]);
    vi.advanceTimersByTime((PAUSE_MS + FRAME) * 2);
    keys(m, `sqlite${ENTER}`);
    expect(answers(m)).toEqual(['sqlite']);
  });

  it('takes the answer you press over a line you had begun, and gives the line back', () => {
    keys(m, 'and then');
    comes(m, PERMISSION);
    vi.advanceTimersByTime(PAUSE_MS + FRAME * 2);
    press(m, 'No, nothing runs');
    expect([answers(m), m.app.state().editor.text]).toEqual([['deny'], 'and then']);
  });

  it('goes away on Esc before it takes your keys, and answers nothing', () => {
    keys(m, 'first');
    comes(m, PERMISSION);
    vi.advanceTimersByTime(PAUSE_MS + FRAME * 2);
    m.term.feed('\u001b');
    vi.advanceTimersByTime(FRAME * 2);
    expect(screen(m)).not.toContain(ASKS);
    expect([answers(m), m.app.state().editor.text]).toEqual([[], 'first']);
  });

  it('gives the next card in the queue the keys at once: the last key was an answer, not a line', () => {
    m.fake.emit(asks('q1', ['red', 'blue']));
    comes(m, asks('q2', ['keep', 'delete']));
    m.term.feed(ENTER);
    vi.advanceTimersByTime(FRAME);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual(['red', 'keep']);
  });
});
