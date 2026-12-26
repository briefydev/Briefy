import { describe, expect, it } from 'vitest';
import { askAbout, askingWhy, ASKING_WHY, atHunk, confirmKey, current, findingsHere, reviewKey, settled, startReview, withSaid, type ReviewHunk } from './review.js';
import { REVIEW_KEYS } from './screens/review.js';

const hunks: readonly ReviewHunk[] = [
  { index: 0, file: 'src/auth.ts', added: 2, removed: 1, at: 10, lines: [' const a = 1;', '-const old = true;', '+const next = true;'] },
  { index: 1, file: 'README.md', added: 1, removed: 0, at: 1, lines: [' # briefy', '+a line'] },
];
const findings = [{ path: 'src/auth.ts', line: 11, severity: 'blocker', claim: 'next is never read' }];
const review = startReview('7', { checkout: '/tmp/wt', hunks, findings });

describe('the review pane', () => {

  it('stays inside the change however far you push', () => {
    expect(atHunk(review, -1).at).toBe(0);
    expect(atHunk(review, 5).at).toBe(1);
    expect(current(atHunk(review, 1))?.file).toBe('README.md');
    const scrolled = { ...review, top: 9 };
    expect(atHunk(scrolled, -1).top).toBe(9);
    expect(atHunk(scrolled, 1).top).toBe(0);
  });

  it('says what the last action answered, where the reviewer is looking', () => {
    // The answer used to go to the conversation, which the review pane is covering (R27 session).
    const after = withSaid(review, 'this repo refused the commit — it is uncommitted in the worktree');
    expect(after.said).toContain('refused the commit');
  });

  it('remembers what has been settled, so the pane can say what is left', () => {
    const after = settled(settled(review, 0), 0);
    expect(after.done).toEqual([0]);
  });

  it('ties the finding to the hunk that produced the line', () => {
    expect(findingsHere(review)).toHaveLength(1);
    expect(findingsHere(atHunk(review, 1))).toHaveLength(0);
  });

  it('puts what is still open on a hunk before what the user set aside there', () => {
    const [open] = findings, aside = { path: 'src/auth.ts', line: 11, severity: 'must-fix', claim: 'set aside before', superseded: 'meant' };
    const both = startReview('7', { checkout: '/tmp/wt', hunks, findings: [aside, ...findings] });
    expect(findingsHere(both)).toEqual([open, aside]);
    expect(askAbout(both)).toEqual({ at: 2, claim: 'next is never read' });
  });

  it('reads the keys a reviewer reaches for, and nothing else', () => {
    const none = { upArrow: false, downArrow: false, escape: false };
    expect(reviewKey('j', none)).toEqual({ kind: 'move', delta: 1 });
    expect(reviewKey('', { ...none, upArrow: true })).toEqual({ kind: 'move', delta: -1 });
    expect(reviewKey('y', none)).toEqual({ kind: 'keep' });
    expect(reviewKey('n', none)).toEqual({ kind: 'reject' });
    expect(reviewKey('e', none)).toEqual({ kind: 'edit' });
    expect(reviewKey('d', none)).toEqual({ kind: 'dismiss' });
    expect(reviewKey('q', none)).toEqual({ kind: 'leave' });
    expect(reviewKey('', { ...none, escape: true })).toEqual({ kind: 'leave' });
    expect(reviewKey('z', none)).toBe(null);
  });

  it('answers the two keys the pass names, and the footer names the two it answers', () => {
    const none = { upArrow: false, downArrow: false, escape: false };
    // `r` takes a hunk back, `x` disagrees with the finding: the two keys that let `/hunks`, `/reject` and
    // `/dismiss` be deleted (pass 4 §1). `n` and `d` still answer the same two, so nobody relearns anything.
    expect(reviewKey('r', none)).toEqual({ kind: 'reject' });
    expect(reviewKey('x', none)).toEqual({ kind: 'dismiss' });
    // A key on the footer that does nothing is the dead end §6 forbids, so the footer is checked against the
    // keys rather than written beside them.
    const pressed = (key: string): ReturnType<typeof reviewKey> => (key === 'esc' ? reviewKey('', { ...none, escape: true }) : reviewKey(key, none));
    for (const hint of REVIEW_KEYS.filter((k) => !k.key.startsWith('^'))) expect(pressed(hint.key), hint.key).not.toBe(null);
  });

  it('arms m and r on the first press, acts on the same key again, and any other key disarms', () => {
    // A bare slip must not merge or take a hunk back (NN/g "Modes"; GNOME HIG: destructive acts confirm or undo).
    const first = confirmKey(review, { kind: 'merge' }, 'm');
    expect(first.action).toBeNull();
    expect(first.review.said).toBe('press m again to merge task #7 · any other key cancels');
    expect(confirmKey(first.review, { kind: 'merge' }, 'm')).toMatchObject({ action: { kind: 'merge' }, review: { armed: null } });
    const moved = confirmKey(first.review, { kind: 'move', delta: 1 }, 'j');
    expect(moved).toMatchObject({ action: { kind: 'move', delta: 1 }, review: { armed: null, said: '' } });
    expect(confirmKey(first.review, null, 'z')).toMatchObject({ action: null, review: { armed: null } });
    const taking = confirmKey(review, { kind: 'reject' }, 'r');
    expect(taking.action).toBeNull();
    expect(taking.review.said).toBe('press r again to take this hunk back · any other key cancels');
    expect(confirmKey(taking.review, { kind: 'reject' }, 'r').action).toEqual({ kind: 'reject' });
    // `r` armed and `m` pressed arms the merge instead: each act asks for its own second press.
    expect(confirmKey(taking.review, { kind: 'merge' }, 'm')).toMatchObject({ action: null, review: { armed: 'merge' } });
    // Keys that were safe stay one press.
    expect(confirmKey(review, { kind: 'keep' }, 'y')).toEqual({ review, action: { kind: 'keep' } });
  });

  it('asks about the finding on the hunk you are on, by its place in the list', () => {
    expect(askAbout(review)).toEqual({ at: 1, claim: 'next is never read' });
    // A hunk the reviewer said nothing about has nothing to dismiss.
    expect(askAbout(atHunk(review, 1))).toBeNull();
    // The composer says what it is waiting for only while it is waiting.
    expect(askingWhy(review)).toBe('');
    expect(askingWhy({ ...review, asking: { at: 1, claim: 'next is never read' } })).toBe(ASKING_WHY);
    expect(askingWhy(null)).toBe('');
  });
});
