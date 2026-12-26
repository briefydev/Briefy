import { describe, expect, it } from 'vitest';
import { answered, askedNow, keptLine, leftAfter, nextOut, waitingLine, type Waiting } from './waiting.js';

/** Every message the queue goes out as, one a turn. */
const sent = (queue: readonly Waiting[]): readonly string[] => {
  const next = nextOut(queue);
  return next === null ? [] : [next.text, ...sent(next.rest)];
};

describe('what waits on an answer', () => {
  it('goes one line a turn, and as one message once asked for now, with what needs a turn of its own in its place', () => {
    const lines = ['fix the login', 'and the docs', '/status', '!ls', 'delegate: add a health endpoint', 'then the tests', 'and lint'], queue = lines.map(waitingLine);
    expect(sent(queue)).toEqual(lines);
    expect(sent(askedNow(queue))).toEqual(['fix the login\n\nand the docs', '/status', '!ls', 'delegate: add a health endpoint', 'then the tests\n\nand lint']);
    // A line typed after the press waits its own turn.
    expect(sent([...askedNow(queue.slice(0, 2)), waitingLine('one more')])).toEqual(['fix the login\n\nand the docs', 'one more']);
  });

  it('holds every line while one is offered to the answer and not answered for', () => {
    const queue: readonly Waiting[] = [{ ref: 'a', text: 'fix the login' }, { ref: 'b', text: 'and the docs', asked: true }];
    expect(nextOut(queue)).toBeNull();
    expect(answered(queue, 'a')).toEqual(queue);
    expect(sent(answered(queue, 'b'))).toEqual(['fix the login', 'and the docs']);
  });

  it('loses the line an answer took: by its id, or by its words from a daemon that says no id', () => {
    const queue: readonly Waiting[] = [{ ref: 'a', text: 'go on' }, { ref: 'b', text: 'go on' }];
    expect(leftAfter(queue, { input: 'go on', ref: 'b' })).toEqual([queue[0]]);
    expect(leftAfter(queue, { input: 'go on', ref: 'c' })).toEqual(queue);
    expect(leftAfter(queue, { input: 'go on' })).toEqual([queue[1]]);
  });

  it('comes through a reload with its id, unanswered offers forgotten, and from an older client as its words', () => {
    expect(keptLine.parse({ ref: 'a', text: 'go on', now: true, asked: true })).toEqual({ ref: 'a', text: 'go on', now: true });
    expect(keptLine.parse('go on')).toMatchObject({ text: 'go on' });
    expect(keptLine.parse('go on').ref).not.toBe(keptLine.parse('go on').ref);
  });
});
