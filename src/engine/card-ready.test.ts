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
const entered = (m: Mounted): readonly unknown[] => { m.term.feed(ENTER); return answers(m); };
const alwaysTaken = (m: Mounted): void => { m.term.feed('a'); expect(entered(m)).toEqual(['always']); };
/** The card was answered from somewhere else. */
const elsewhere = (m: Mounted, questionId: string): void => { m.fake.emit(asStamped({ type: 'question.answered', questionId, answer: 'deny' }, { seq: 31, at: 31, repo: '/r/triage' })); };
const paused = (): void => { vi.advanceTimersByTime(PAUSE_MS + FRAME); };
const ASKS = 'Do you want to proceed?';
const CLEAR = '\u0015';
const [RIGHT, LEFT] = ['\u001b[C', '\u001b[D'];

describe('a card and the keys typed as it comes', () => {
  let m: Mounted;
  beforeEach(() => { vi.stubEnv('BRIEFY_REDUCE_MOTION', 'on'); vi.useFakeTimers(); m = mount(); vi.advanceTimersByTime(FRAME); });
  afterEach(() => { m.app.quit(); vi.useRealTimers(); vi.unstubAllEnvs(); });

  /** The same client in a window of this width. */
  const sized = (cols: number): void => { m.app.quit(); m = mount({ size: { cols, rows: 30 } }); vi.advanceTimersByTime(FRAME); };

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
      elsewhere(m, 'p1');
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

  it.each(['add a test', 'yes, and lint it', 'now fix it'])('keeps %j whole when its first letter lands as the card is drawn', (line) => {
    comes(m, PERMISSION);
    expect(screen(m)).toContain(ASKS);
    keys(m, line, 80);
    expect(answers(m)).toEqual([]);
    expect(m.app.state().editor.text).toBe(line);
    vi.advanceTimersByTime(PAUSE_MS + BEGUN_MS + FRAME * 2);
    expect(screen(m)).toContain('draft kept');
    expect(entered(m)).toEqual([]);
    m.term.feed('3');
    expect([answers(m), m.app.state().editor.text]).toEqual([['deny'], line]);
  });

  it.each([120, 80, 50])('shows the card, the kept line and why Enter answered nothing at %i columns', (cols) => {
    sized(cols);
    comes(m, PERMISSION);
    keys(m, 'hold on', 80);
    vi.advanceTimersByTime(PAUSE_MS + BEGUN_MS + FRAME * 2);
    expect(entered(m)).toEqual([]);
    vi.advanceTimersByTime(FRAME);
    const shown = screen(m);
    expect(shown).toContain(ASKS);
    expect(shown).toContain('draft kept');
    expect(shown).toContain('Enter answers after');
    expect(m.app.frame().every((r) => r.length <= cols)).toBe(true);
  });

  it.each([['a permission', PERMISSION], ['a question for words', WORDS]])('leaves %s as it was for the letter of a ^A chord', (_name, card) => {
    comes(m, card);
    vi.advanceTimersByTime(TYPED_LATELY_MS);
    m.term.feed('\u0001');
    m.term.feed('d');
    vi.advanceTimersByTime(FRAME);
    expect(m.app.state().ui.wordsOver ?? []).toEqual([]);
    expect(m.app.state().ui.cardKeys).toMatchObject({ drawn: true, held: false });
    expect([m.app.state().editor.text, answers(m)]).toEqual(['', []]);
  });

  describe('a letter that is one of a card’s keys', () => {
    const LONG = 10_000;
    const up = (card: Parameters<Mounted['fake']['emit']>[0] = PERMISSION): void => { comes(m, card); vi.advanceTimersByTime(LONG); };

    it.each(['add a test', 'yes, and lint it', 'now fix it', 'aardvark'])('is text at the start of %j, however long the card has been up', (line) => {
      up();
      keys(m, line, 200);
      vi.advanceTimersByTime(LONG);
      expect(answers(m)).toEqual([]);
      expect(m.app.state().aside?.draft.text).toBe(line);
      expect(m.app.state().ui).toMatchObject({ choice: 0, focus: 'input' });
    });

    /** The bar is on the first answer, and Enter takes that one. */
    const firstTaken = (): void => { expect([m.app.state().ui.choice, entered(m)]).toEqual([0, ['allow']]); };

    it('moves the bar at once, sends nothing however long it stands, and Enter takes it', () => {
      up();
      m.term.feed('n');
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).toMatch(/❯ ?3\. No, nothing runs/u);
      vi.advanceTimersByTime(LONG);
      expect(answers(m)).toEqual([]);
      expect(entered(m)).toEqual(['deny']);
    });

    it('is taken back by Backspace, and Enter is the first answer’s again', () => {
      up();
      m.term.feed('n');
      m.term.feed('\u007f');
      firstTaken();
    });

    it('gives way to a digit, which answers at once', () => {
      up();
      m.term.feed('n');
      m.term.feed('1');
      expect(answers(m)).toEqual(['allow']);
    });

    it('answers nothing on a key the terminal says is held down', () => {
      up();
      m.term.feed('\u001b[13;1:2u');
      m.term.feed('\u001b[49;1:2u');
      expect([answers(m), m.app.state().editor.text]).toEqual([[], '']);
      m.term.feed('\u001b[13;1:1u');
      expect(answers(m)).toEqual(['allow']);
    });

    it('is no pick on the next card, where the first was answered elsewhere', () => {
      up();
      m.term.feed('a');
      elsewhere(m, 'p1');
      comes(m, permission('p2'));
      firstTaken();
    });

    it('brings a hidden card back on its row, and hides it again when a word follows', () => {
      up();
      m.term.feed('\u001b[27u');
      m.term.feed('n');
      expect(m.app.state().ui).toMatchObject({ cardHidden: null, choice: 2 });
      keys(m, 'ow');
      expect([answers(m), m.app.state().editor.text]).toEqual([[], 'now']);
      expect(m.app.state().ui.cardHidden).toBe('p1');
    });

    it('goes to your line with a paste after it', () => {
      up({ type: 'question.asked', questionId: 'q1', text: 'run it?', options: ['y', 'n'], seq: 1, at: 1 });
      m.term.feed('n');
      m.term.feed('\u001b[200~o way\u001b[201~');
      vi.advanceTimersByTime(LONG);
      expect([answers(m), m.app.state().aside?.draft.text]).toEqual([[], 'no way']);
      m.term.feed('2');
      expect(answers(m)).toEqual(['n']);
    });
  });

  it.each([120, 80, 50])('lights the login card’s row a letter names, acts on Enter alone, and reads a word as your line at %i columns', (cols) => {
    sized(cols);
    comes(m, { type: 'login.lapsed', candidate: 'plan-a:model-a', model: 'model-a', signIn: { command: 'vendor', args: ['login'] }, alternative: { id: 'plan-b:model-b', model: 'model-b' }, seq: 1, at: 0, repo: '/r/triage' });
    m.term.feed('u');
    vi.advanceTimersByTime(FRAME);
    expect(askedFor(m, 'front.select')).toEqual([]);
    expect(screen(m)).toContain('❯ u  use model-b instead  ↵ take');
    expect(m.app.frame().every((r) => r.length <= cols)).toBe(true);
    keys(m, 'se it');
    expect([m.app.state().editor.text, askedFor(m, 'front.select')]).toEqual(['use it', []]);
    m.term.feed(CLEAR);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    m.term.feed('u');
    m.term.feed(ENTER);
    expect(askedFor(m, 'front.select')).toEqual([{ id: 'plan-b:model-b', queued: true }]);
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

  describe('with set answers only, and no row for words', () => {
    const YES_NO = { type: 'question.asked' as const, questionId: 'q1', text: 'run rm -rf build?', options: ['y', 'n'], seq: 1, at: 1 };
    const NO = 'no, keep the folder';
    const pasted = (text: string): string => `\u001b[200~${text}\u001b[201~`;
    const LATE = 700;
    const back = (): void => { vi.advanceTimersByTime(PAUSE_MS + BEGUN_MS + FRAME * 2); };
    const up = (): void => { comes(m, YES_NO); vi.advanceTimersByTime(TYPED_LATELY_MS); expect(screen(m)).toContain('run rm -rf build?'); };
    const legend = (): string => m.app.frame().find((r) => r.includes('esc hide')) ?? '';
    const sent = (): readonly unknown[] => askedFor(m, 'turn.run').map((a) => (typeof a === 'object' && a !== null && 'input' in a ? a.input : a));

    it.each([['a paste', pasted(NO)], ['text in one piece', NO], ['one answer’s own word in one piece', 'yes'], ['a word of a line', 'z']])('keeps %s in your line, and no Enter after it is a yes', (_name, words) => {
      up();
      expect(legend()).toContain('↵ take');
      m.term.feed(words);
      back();
      expect(screen(m)).toContain('draft kept');
      expect(legend()).not.toContain('↵');
      expect(legend()).toMatch(/1-2 take.*↑↓ select.*esc hide/u);
      expect(entered(m)).toEqual([]);
      vi.advanceTimersByTime(LATE);
      expect(entered(m)).toEqual([]);
      expect(sent()).toEqual([]);
      m.term.feed('\u001b[27u');
      expect(m.app.state().editor.text).toBe(words === NO || words.startsWith('\u001b') ? NO : words);
    });

    it('sends the words on an Enter while it has stepped back, and comes back unanswered', () => {
      up();
      m.term.feed(pasted(NO));
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).not.toContain('1. Yes');
      expect(entered(m)).toEqual([]);
      expect(sent()).toEqual([NO]);
      back();
      expect(screen(m)).toContain('1. Yes');
      expect(entered(m)).toEqual([]);
    });

    it('joins them to a line begun before it, and Enter is off from then', () => {
      keys(m, 'first ');
      comes(m, YES_NO);
      back();
      m.term.feed(pasted(NO));
      back();
      expect(entered(m)).toEqual([]);
      m.term.feed('2');
      expect(answers(m)).toEqual(['n']);
      expect(m.app.state().editor.text).toBe(`first ${NO}`);
    });

    it('keeps every character of a typed line, a digit and an answer’s letter among them', () => {
      up();
      keys(m, 'v2 yes', 80);
      back();
      expect(entered(m)).toEqual([]);
      m.term.feed('\u001b[27u');
      expect(m.app.state().editor.text).toBe('v2 yes');
    });

    it.each([
      ['an arrow and Enter', () => { m.term.feed('\u001b[B'); vi.advanceTimersByTime(FRAME); expect(legend()).toContain('↵ take'); m.term.feed(ENTER); }, 'n'],
      ['a number', () => { m.term.feed('1'); }, 'y'],
      ['a click', () => { press(m, 'Yes'); }, 'y'],
    ])('answers on %s, your words kept', (_name, pick, answer) => {
      up();
      m.term.feed(pasted(NO));
      back();
      pick();
      expect(answers(m)).toEqual([answer]);
      vi.advanceTimersByTime(FRAME);
      expect(m.app.state().editor.text).toBe(NO);
    });

    it('stays off on each of two cards words came over, sent or not', () => {
      up();
      comes(m, { ...YES_NO, questionId: 'q2', text: 'push it?' });
      const said = (words: string): void => { m.term.feed(pasted(words)); vi.advanceTimersByTime(FRAME); m.term.feed(ENTER); back(); };
      said('first');
      m.term.feed(RIGHT);
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).toContain('push it?');
      said('second');
      m.term.feed(LEFT);
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).toContain('run rm -rf build?');
      expect(sent()).toEqual(['first', 'second']);
      expect(entered(m)).toEqual([]);
    });

    it('takes on Enter the answer whose key brought it back', () => {
      up();
      m.term.feed(pasted(NO));
      vi.advanceTimersByTime(FRAME);
      m.term.feed(ENTER);
      back();
      m.term.feed('\u001b[27u');
      vi.advanceTimersByTime(FRAME);
      m.term.feed('2');
      vi.advanceTimersByTime(FRAME);
      expect(answers(m)).toEqual([]);
      expect(entered(m)).toEqual(['n']);
    });

    it('still answers on its own letter and Enter, and on Enter alone where no words came', () => {
      up();
      m.term.feed('n');
      expect(entered(m)).toEqual(['n']);
      comes(m, { ...YES_NO, questionId: 'q2' });
      vi.advanceTimersByTime(TYPED_LATELY_MS);
      expect(entered(m)).toEqual(['n', 'y']);
    });
  });

  describe('with a row for words, and words typed on another answer', () => {
    const typed = (): void => {
      comes(m, asks('q1', ['red', 'blue']));
      vi.advanceTimersByTime(TYPED_LATELY_MS);
      keys(m, 'hold on', 80);
      vi.advanceTimersByTime(2000);
    };

    it.each([['an arrow and Enter', '\u001b[B', 'blue'], ['a number', '1', 'red']])('takes no answer on Enter however late, and one on %s', (_name, pick, answer) => {
      typed();
      expect(entered(m)).toEqual([]);
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).not.toContain('↵ take');
      expect(screen(m)).toContain('Enter answers after ↑ or ↓ moves to an answer');
      m.term.feed(pick);
      if (pick !== '1') m.term.feed(ENTER);
      expect(answers(m)).toEqual([answer]);
      expect(m.app.state().editor.text).toBe('hold on');
    });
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

    it('still answers with a digit', () => {
      over(PERMISSION);
      m.term.feed('3');
      expect([answers(m), m.app.state().editor.text]).toEqual([['deny'], 'fix the']);
    });

    const YES_NO = { type: 'question.asked' as const, questionId: 'q1', text: 'Which one?', options: ['y', 'n'], seq: 1, at: 1 };
    it.each([['a permission', PERMISSION, 'always'], ['a yes or no', YES_NO, 'n'], ['a question with a row for words', asks('q1', ['red', 'blue']), 'blue']])('takes no answer of %s on Enter until an arrow has moved to one', (_name, card, answer) => {
      over(card);
      m.term.feed(ENTER);
      vi.advanceTimersByTime(FRAME);
      expect(entered(m)).toEqual([]);
      expect(askedFor(m, 'turn.run')).toEqual([]);
      expect(screen(m)).toContain('draft kept');
      expect(screen(m)).not.toContain('↵ take');
      m.term.feed('\u001b[B');
      vi.advanceTimersByTime(FRAME);
      expect(screen(m)).toContain('↵ take');
      expect(entered(m)).toEqual([answer]);
      expect(m.app.state().editor.text).toBe('fix the');
    });

    it('turns Enter off again when more of the line comes after an arrow', () => {
      over(PERMISSION);
      m.term.feed('\u001b[B');
      keys(m, ' yard');
      up();
      vi.advanceTimersByTime(BEGUN_MS + FRAME);
      expect(entered(m)).toEqual([]);
      expect(m.app.state().aside?.draft.text).toBe('fix the yard');
    });

    it.each([['typed', ' yard'], ['pasted', '\u001b[200~ yard\u001b[201~']])('forgets the answer you had moved to when more of the line is %s while the card is hidden', (_name, words) => {
      over(PERMISSION);
      m.term.feed('\u001b[B');
      m.term.feed('\u001b[27u');
      vi.advanceTimersByTime(FRAME);
      expect(m.app.state().ui.movedTo).toEqual({ id: 'p1', choice: 1 });
      if (words === ' yard') keys(m, words);
      else m.term.feed(words);
      expect(m.app.state().editor.text).toBe('fix the yard');
      expect(m.app.state().ui.movedTo).toBeUndefined();
    });

    it('still opens the row for your own words on Enter, and sends what you type there', () => {
      over(asks('q1', ['red']));
      m.term.feed('\u001b[A');
      m.term.feed('\u001b[27u');
      m.term.feed(ENTER);
      keys(m, `teal${ENTER}`);
      expect([answers(m), m.app.state().editor.text]).toEqual([['teal'], 'fix the']);
    });

    it('names no key while they are the line’s, on its rows or under them, and names them with no line begun', () => {
      const first = (): string => m.app.frame()[rowOf(m, '1. Yes, once')] ?? '';
      const own = (): string => m.app.frame()[rowOf(m, 'what to do differently')] ?? '';
      comes(m, PERMISSION);
      // An answer's row names no letter ever; the own-words row names the key that opens it.
      expect([first(), own()]).toEqual([expect.stringMatching(/Yes, once +│/u), expect.stringMatching(/differently +space +│/u)]);
      expect(screen(m)).toContain('esc hide · e edit');
      m.term.feed('\u001b');
      vi.advanceTimersByTime(FRAME);
      keys(m, 'fix the');
      elsewhere(m, 'p1');
      comes(m, permission('p2'));
      // Up, and not yet given the keys: a key is the line's from its first frame.
      vi.advanceTimersByTime(PAUSE_MS + FRAME);
      expect([first(), own()]).toEqual([expect.stringMatching(/Yes, once +│/u), expect.stringMatching(/differently +│/u)]);
      vi.advanceTimersByTime(LONG);
      expect([first(), own()]).toEqual([expect.stringMatching(/Yes, once +│/u), expect.stringMatching(/differently +│/u)]);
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

  const two = (): void => { m.fake.emit(asks('q1', ['red', 'blue'])); comes(m, asks('q2', ['keep', 'delete'])); };

  it('gives the next card in the queue the keys at once: the last key was an answer, not a line', () => {
    two();
    m.term.feed(ENTER);
    vi.advanceTimersByTime(FRAME);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual(['red', 'keep']);
  });

  it('answers three queued cards on a quick 1, 1, 1', () => {
    m.fake.emit(asks('q1', ['red', 'blue']));
    m.fake.emit(asks('q2', ['keep', 'delete']));
    comes(m, asks('q3', ['now', 'later']));
    keys(m, '111', FRAME);
    expect(answers(m)).toEqual(['red', 'keep', 'now']);
  });

  it('leaves the next card down while you type over one that is answered elsewhere', () => {
    two();
    keys(m, 'hold', 80);
    elsewhere(m, 'q1');
    vi.advanceTimersByTime(FRAME);
    keys(m, ' 1 more', 80);
    expect([answers(m), m.app.state().editor.text]).toEqual([[], 'hold 1 more']);
  });
});
