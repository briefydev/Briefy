// S22: the words a command's handler never reached, read off the handler as it reads them.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { watched, withUnread } from './unread.js';

const WORDS = ['3', 'and', 'then', 'merge', 'it.'];

describe('the words a handler never read', () => {
  it('is the tail after the last word it reached, however it reached it', () => {
    const one = watched(WORDS, 0);
    expect(one.words[0]).toBe('3');
    expect(one.unread()).toEqual(['and', 'then', 'merge', 'it.']);
    const pair = watched(WORDS, 0);
    const [task, second] = pair.words;
    expect([task, second]).toEqual(['3', 'and']);
    expect(pair.unread()).toEqual(['then', 'merge', 'it.']);
    const all = watched(WORDS, 0);
    expect(all.words.slice(1).join(' ')).toBe('and then merge it.');
    expect(all.unread()).toEqual([]);
    // Its length is no word read: `/mode` asks whether there are any before it reads one.
    const counted = watched(WORDS, 0);
    expect(counted.words.length).toBe(WORDS.length);
    expect(counted.unread()).toEqual(WORDS);
  });

  it('never counts a word the command declares, read or not', () => {
    // `/rename <task> [name]` refusing an unknown task reads only the first: its name is its argument, not a sentence.
    const refused = watched(['timer-fix', 'x'], 2);
    expect(refused.words[0]).toBe('timer-fix');
    expect(refused.unread()).toEqual([]);
    const past = watched(WORDS, 2);
    expect(past.words[0]).toBe('3');
    expect(past.unread()).toEqual(['then', 'merge', 'it.']);
    const further = watched(WORDS, 2);
    expect(further.words[3]).toBe('merge');
    expect(further.unread()).toEqual(['it.']);
  });

  it('is said after the answer, and a refusal stays a refusal', () => {
    const note = 'not read: “then merge it.” — /pause ran without these words; say them on a line of their own';
    expect(withUnread('paused #3', '/pause', ['then', 'merge', 'it.'])).toBe(`paused #3\n${note}`);
    expect(withUnread(ok('paused #3'), '/pause', ['then', 'merge', 'it.'])).toEqual(ok(`paused #3\n${note}`));
    expect(withUnread(err('no task 3'), '/pause', ['then', 'merge', 'it.'])).toEqual(err(`no task 3\n${note}`));
    expect(withUnread(err('no task 3'), '/pause', [])).toEqual(err('no task 3'));
  });
});
