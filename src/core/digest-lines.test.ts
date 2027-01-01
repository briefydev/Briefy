import { describe, expect, it } from 'vitest';
import type { Stamped } from './events.js';
import { decisionsAsked, digestSummary, type Tally } from './digest-lines.js';

const USAGE = 'usage: /decisions [n] — n is how many of the newest lines to show, a whole number from 1 to 200';
const merged = (seq: number): Stamped => ({ type: 'task.merged', taskId: String(seq), branch: `briefy/${String(seq)}`, files: [], auto: true, seq, at: seq, repo: '' });
const step = (seq: number): Stamped => ({ type: 'task.alert', taskId: String(seq), kind: 'pr', detail: 'opened PR #3', seq, at: seq, repo: '' });
const none: Tally = { decided: 0, parked: 0, earlier: 0, withdrawn: 0, older: 0, cut: [], shown: 40 };

describe('how many lines /decisions is asked for', () => {
  it('takes a whole number from 1, holds one past the most to the most, and says anything else', () => {
    expect([[], ['80'], ['200'], ['500']].map(decisionsAsked)).toEqual([40, 80, 200, 200]);
    expect([['0'], ['2.5'], ['#5'], ['$5'], ['07'], ['5', '6']].map(decisionsAsked)).toEqual([USAGE, USAGE, USAGE, USAGE, USAGE, USAGE]);
  });
});

describe('the digest’s count', () => {
  it('says what was asked for, then what else is listed, then what was left out and the step that shows it', () => {
    expect(digestSummary({ ...none, decided: 3 }, [merged(1)])).toBe('3 decided · also listed: 1 merge');
    expect(digestSummary({ ...none, decided: 1210, parked: 2, withdrawn: 3, older: 1176, cut: ['merges', 'lessons'] }, []))
      .toBe('1210 decided · 2 parked, each with what lets it through beside it · 3 withdrawn · 1176 older decisions and older merges and lessons not listed — /decisions 80 shows twice as many');
    // Nothing decided, only other lines: they are listed, not "also".
    expect(digestSummary(none, [step(1), step(2)])).toBe('listed: 2 PR steps');
    // Parks shown that no longer wait are counted apart from those that do.
    expect(digestSummary({ ...none, parked: 1, earlier: 3 }, [])).toBe('1 parked, each with what lets it through beside it · 3 earlier parks, no longer waiting');
    // Never nothing under lines: a line of no kind counted here is still counted.
    expect(digestSummary(none, [{ type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false, seq: 1, at: 1, repo: '' }])).toBe('1 line listed');
  });

  it('names only the kinds that were cut, and the step that is true at the number asked', () => {
    expect(digestSummary({ ...none, cut: ['PR steps'] }, [])).toBe('older PR steps not listed — /decisions 80 shows twice as many');
    expect(digestSummary({ ...none, older: 5, shown: 150 }, [])).toBe('5 older decisions not listed — /decisions 200 shows the most one answer holds');
    expect(digestSummary({ ...none, older: 1, shown: 200 }, [])).toBe('1 older decision not listed — 200 is the most one answer shows');
  });
});
