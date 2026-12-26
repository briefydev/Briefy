// One vocabulary, one blocking set (T57 row 1). The table below is the whole claim: every reader in the
// product asks these functions, so there is no second opinion about what a reviewer's word meant.
import { describe, expect, it } from 'vitest';
import { REVIEW } from '../core/budgets.js';
import { blockingIn, blockingOf, isBlocking, leftUnfixed, mustFixLine, openSaid, SEVERITIES, shownFixed } from './severity.js';

describe('what a severity means', () => {
  it('is the vocabulary the reviewer is actually asked for, and two of its three words block', () => {
    // `review-call.ts SHAPE` is built from this list, so the words the answer is judged by are the words the
    // model was given. A reader with its own list is how a `must-fix` came back that nothing counted.
    expect([...SEVERITIES]).toEqual(['blocker', 'must-fix', 'nit']);
    expect(SEVERITIES.filter(isBlocking)).toEqual(['blocker', 'must-fix']);
  });

  it('blocks on a must-fix exactly as on a blocker', () => {
    expect(isBlocking('blocker')).toBe(true);
    expect(isBlocking('must-fix')).toBe(true);
    expect(isBlocking('nit')).toBe(false);
  });

  // The defect this module exists to stop is a finding nobody recognised. A reviewer that answers `critical` is
  // heard rather than quietly filed as a note — the ask's own word for "not worth stopping for" is `nit`, and
  // only that one is quiet.
  it('fails closed on a word the vocabulary does not know', () => {
    for (const word of ['critical', 'major', 'high', 'BLOCKER', 'Must-Fix']) expect(isBlocking(word)).toBe(true);
    expect(isBlocking('NIT')).toBe(false);
    expect(isBlocking(' nit ')).toBe(false);
    // A finding with no severity at all is not evidence of nothing being wrong, but it is not a word either:
    // an empty severity is the one case that is read as a note, since that is what a missing field is.
    expect(isBlocking('')).toBe(false);
  });

  it('keeps the blocking findings in the order they were reported', () => {
    const found = [
      { severity: 'nit', at: 1 },
      { severity: 'must-fix', at: 2 },
      { severity: 'blocker', at: 3 },
    ];
    expect(blockingIn(found).map((f) => f.at)).toEqual([2, 3]);
    expect(blockingIn([])).toEqual([]);
  });

  it('reads a verdict by the larger count, so an event stored before T57 still means what it meant', () => {
    expect(blockingOf({ blockers: 0, blocking: 4 })).toBe(4);
    expect(blockingOf({ blockers: 2, blocking: 2 })).toBe(2);
    // Before T57 there was no `blocking`; a replay defaults it to 0 and `blockers` is the whole of what it said.
    expect(blockingOf({ blockers: 3, blocking: 0 })).toBe(3);
  });

  it('names the first must-fix left unfixed by its place and its own words, and counts the rest', () => {
    const at = (line: number, claim: string) => ({ path: 'src/a.ts', line, severity: 'must-fix', claim });
    const [one, two] = [at(3, 'the total is wrong\nand here is why'), at(9, 'the tax is lost')];
    expect(openSaid([one, two])).toBe('2 must-fix stand unfixed: src/a.ts:3 the total is wrong, and 1 more');
    expect(openSaid([leftUnfixed(one, 'its fix round could not start')])).toBe('1 must-fix not shown fixed: src/a.ts:3 the total is wrong');
    expect(openSaid([{ path: '', line: 0, severity: 'must-fix', claim: 'it does not do what was asked' }])).toBe('1 must-fix stand unfixed: the whole change: it does not do what was asked');
    expect(openSaid([at(3, 'x'.repeat(REVIEW.namedChars + 1))])).toBe(`1 must-fix stand unfixed: src/a.ts:3 ${'x'.repeat(REVIEW.namedChars)}…`);
    // One its check showed fixed, one the owner overruled and a nit are not left open.
    expect(openSaid([shownFixed(one, 'its check passes'), { ...leftUnfixed(two, 'spent'), superseded: 'not now' }, { ...one, severity: 'nit' }])).toBe('');
  });

  it('says the count in the word every screen says it in', () => {
    expect(mustFixLine(1)).toBe('1 must-fix');
    expect(mustFixLine(4)).toBe('4 must-fix');
  });
});
