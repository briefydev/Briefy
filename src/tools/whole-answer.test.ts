import { describe, expect, it } from 'vitest';
import { goalClock } from '../drive/clock.js';
import { outcomeOf } from '../drive/drive.js';
import type { Took } from '../drive/took.js';
import { filesSaid } from '../drive/unfinished.js';
import { passedOn, passOn, replyOf } from './whole-answer.js';

const NOTE = 'It is saved.';
const saved = { ...outcomeOf({ done: true, line: 'done: save it', findings: [], turns: 1, usd: 0, ms: 1, why: '', clock: goalClock().read() }), note: NOTE };
const did = (...seen: readonly Took['seen'][]): readonly Took[] => seen.map((s) => ({ what: 'click "Save"', seen: s }));

describe('a goal’s answer as the reply', () => {
  it('is given for a reached goal that changed something, with the file it saved', () => {
    expect(replyOf(saved, did('expected'))).toBe(NOTE);
    expect(replyOf({ ...saved, pictures: ['/p/1.png'] }, did('expected'))).toBe(NOTE);
    expect(replyOf({ ...saved, files: 'the browser reported no saved file' }, did('changed'))).toBe(NOTE);
    expect(replyOf({ ...saved, files: 'saved: /d/a.svg' }, did('changed'))).toBe(`${NOTE}\n\nsaved: /d/a.svg`);
  });

  it('names the page an answer was read off, once', () => {
    const at = 'https://shop.example/desks';
    expect(replyOf({ ...saved, note: 'It costs £19.', at }, did())).toBe(`It costs £19.\n\n${at}`);
    expect(replyOf({ ...saved, note: `It costs £19 (${at}).`, at }, did())).toBe(`It costs £19 (${at}).`);
    expect(replyOf({ ...saved, at }, did('expected'))).toBe(NOTE);
  });

  it.each([
    ['an act may not have happened', saved, did('expected', 'unknown')],
    ['a file came that its answer does not know of', { ...saved, ...filesSaid({ downloaded: () => ['/d/a.svg'], untold: true }) }, did('expected')],
    ['the goal was not reached', { ...saved, done: false }, did('expected')],
    ['it has no words of its own', { ...saved, note: ' ' }, did('expected')],
  ])('is left to the chat’s model where %s', (_why, outcome, took) => {
    expect(replyOf(outcome, took)).toBeNull();
  });

  it('is taken once, by its own turn alone, and not after a later call took it back', () => {
    const turn = { run: 'whole-answer', turnId: 't1' };
    passOn(turn, NOTE);
    expect([passedOn(turn), passedOn(turn)]).toEqual([NOTE, null]);
    passOn(turn, NOTE);
    expect(passedOn({ ...turn, turnId: 't2' })).toBeNull();
    passOn(turn, NOTE);
    passOn(turn, null);
    expect(passedOn(turn)).toBeNull();
  });
});
