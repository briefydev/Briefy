// A key belongs to what was on screen when it was typed. A card that comes up while you type a line leaves your keys to
// the line until you pause; with nobody typing its keys work as soon as it is drawn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asStamped } from '../core/events.js';
import { PAUSE_MS, TYPED_LATELY_MS } from './card-ready.js';
import { askedFor, click, mount, type Mounted } from './drive-fixture.js';
import { ASK_SYNC } from './terminal.js';

const PERMISSION = asStamped({ type: 'permission.request', requestId: 'p1', taskId: '5', workerId: 'w110', tool: 'Bash', what: 'npm install dark-mode', blastRadius: 'this worktree', reversible: true, input: {} }, { seq: 30, at: 30, repo: '/r/triage' });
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
const WAITS = 'takes your keys once you pause typing';

describe('a card and the keys typed as it comes', () => {
  let m: Mounted;
  beforeEach(() => { vi.stubEnv('BRIEFY_REDUCE_MOTION', 'on'); vi.useFakeTimers(); m = mount(); vi.advanceTimersByTime(FRAME); });
  afterEach(() => { m.app.quit(); vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('leaves the next line you type to Briefy, whatever letter it starts with', () => {
    for (const line of ['add a test', 'you there', 'now fix it']) {
      keys(m, `first${ENTER}`);
      comes(m, PERMISSION);
      expect(screen(m)).toContain(WAITS);
      keys(m, line, 80);
      expect(answers(m)).toEqual([]);
      expect(screen(m)).toContain(`❯ ${line}`);
      m.term.feed('\u0015');
      m.fake.emit(asStamped({ type: 'question.answered', questionId: 'p1', answer: 'deny' }, { seq: 31, at: 31, repo: '/r/triage' }));
      vi.advanceTimersByTime(FRAME);
    }
  });

  it('answers nothing on an Enter that was already on its way, and takes the next one after a pause', () => {
    keys(m, `first${ENTER}`);
    comes(m, PERMISSION);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual([]);
    vi.advanceTimersByTime(PAUSE_MS - 1);
    expect(screen(m)).toContain(WAITS);
    vi.advanceTimersByTime(FRAME);
    expect(screen(m)).not.toContain(WAITS);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual(['allow']);
  });

  it('takes a key as soon as it is drawn where nobody was typing', () => {
    keys(m, `first${ENTER}`);
    vi.advanceTimersByTime(TYPED_LATELY_MS);
    comes(m, PERMISSION);
    expect(screen(m)).not.toContain(WAITS);
    alwaysTaken(m);
  });

  it('takes no key before the terminal has drawn it: one read ahead of the terminal’s word is your line’s', () => {
    m.term.feed(SYNC_KNOWN);
    comes(m, PERMISSION);
    expect(m.term.written.join('')).toContain(ASK_SYNC);
    m.term.feed('a');
    expect(answers(m)).toEqual([]);
    expect(screen(m)).not.toContain('always allowed');
    m.term.feed('\u0015');
    m.term.feed(SYNC_KNOWN);
    vi.advanceTimersByTime(FRAME + PAUSE_MS);
    alwaysTaken(m);
  });

  it('sends a draft begun before a card that takes words to Briefy, then lets the card have the next line', () => {
    keys(m, 'fix the login');
    comes(m, WORDS);
    expect(screen(m)).toContain('your line goes to Briefy first');
    vi.advanceTimersByTime(PAUSE_MS * 2);
    m.term.feed(ENTER);
    expect(answers(m)).toEqual([]);
    expect(askedFor(m, 'turn.run')).toMatchObject([{ input: 'fix the login' }]);
    vi.advanceTimersByTime(PAUSE_MS + FRAME);
    keys(m, `sqlite${ENTER}`);
    expect(answers(m)).toEqual(['sqlite']);
  });

  it('has your keys once you press it, and does not move when they come back', () => {
    keys(m, `first${ENTER}`);
    comes(m, PERMISSION);
    const was = rowOf(m, 'Yes, once');
    press(m, WAITS);
    vi.advanceTimersByTime(FRAME);
    expect(answers(m)).toEqual([]);
    expect(rowOf(m, 'Yes, once')).toBe(was);
    alwaysTaken(m);
  });

  it('takes the answer you press while it waits', () => {
    keys(m, `first${ENTER}`);
    comes(m, PERMISSION);
    press(m, 'No, nothing runs');
    expect(answers(m)).toEqual(['deny']);
  });

  it('takes the answer you press over a line still being typed, and leaves the line', () => {
    keys(m, 'and then');
    comes(m, PERMISSION);
    press(m, 'No, nothing runs');
    expect([answers(m), m.app.state().editor.text]).toEqual([['deny'], 'and then']);
  });

  it('says it waits beside its title where a short screen has no room for its keys', () => {
    const short = mount({ size: { cols: 120, rows: 12 } });
    vi.advanceTimersByTime(FRAME);
    keys(short, 'fix');
    comes(short, PERMISSION);
    expect(short.app.frame().find((r) => r.includes('is asking'))).toContain('your line goes to Briefy first');
    expect(screen(short)).toContain('can be undone');
    expect(screen(short)).toContain('Yes, once');
    short.app.quit();
  });

  it('goes away on Esc while it still waits, and answers nothing', () => {
    keys(m, `first${ENTER}`);
    comes(m, PERMISSION);
    m.term.feed('\u001b');
    vi.advanceTimersByTime(FRAME * 2);
    expect(screen(m)).not.toContain('Do you want to proceed?');
    expect(answers(m)).toEqual([]);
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
