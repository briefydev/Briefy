import { describe, expect, it } from 'vitest';
import type { KeptFile } from '../core/events.js';
import { freshStore } from './fixture.js';
import { keptFoldersFor, keptForReview } from './kept-shown.js';
import { ownersWord } from './answers.js';
import { reviewLineOf } from './review-session.js';

const DECK: KeptFile = { path: 'out/deck.pdf', sha256: 'ab'.repeat(32), bytes: 164_953, at: 'ab/abab/deck.pdf', facts: { pages: 7 }, sheet: 'ab/abab/sheet.png' };
const BOOK: KeptFile = { path: 'out/model.xlsx', sha256: 'cd'.repeat(32), bytes: 7558, at: 'cd/cdcd/model.xlsx', facts: { sheets: 2, formulas: 7, errors: 0, unworked: 0 } };

/** A store where task 1 was verified with what its `build` check kept, and task 2 is the review of it. */
const reviewed = (kept: readonly KeptFile[], o: { readonly passed?: boolean } = {}) => {
  const store = freshStore();
  store.ensureTask('1', 'add a risks slide', 'implement');
  store.ensureTask('2', 'review it', 'review');
  store.updateTask('2', { reviewOf: '1' });
  const passed = o.passed ?? true;
  store.appendEvent({ type: 'task.verified', taskId: '1', passed, checks: [{ name: 'build', ok: passed, evidence: 'built', rule: '', ...(passed ? { kept: [...kept] } : {}) }], seq: 1, at: 1 });
  return store;
};

/** What a reviewer is asked of a made file first (the walk of 2026-11-29): hold it against what the owner asked. */
const COMPARE = 'First, before the diff, compare this file — its measures and what it shows — with what the owner asked, in the request and their own words in this brief: each way it is not what they asked is a finding on the file and line that make it.';
const FILM: KeptFile = { path: 'out/final.mp4', sha256: 'ef'.repeat(32), bytes: 2048, facts: { seconds: 3, width: 1920, height: 1080, sound: false }, sheet: 'ef/efef/sheet.png' };

describe('a reviewer is shown what Briefy kept', () => {
  it('is told each kept file, its measures, its fingerprint and where the sheet of it is, to compare it with the ask first, and to judge the picture', () => {
    const said = keptForReview(reviewed([DECK, BOOK]), '1', '/home/artifacts');
    expect(said.startsWith(`Briefy built the result of this change itself, measured it and kept it: out/deck.pdf (161 KB, 7 pages, sha256 ${DECK.sha256}), its pages drawn on one picture at /home/artifacts/ab/abab/sheet.png; out/model.xlsx (7 KB, 2 sheets 7 formulas no errors, sha256 ${BOOK.sha256}). ${COMPARE}`)).toBe(true);
    expect(said).toContain('Read each picture and judge what it shows against the request');
    // Its house rule keeps a session reviewer inside its checkout; the picture is in Briefy's store, which it may read.
    expect(said).toContain('Each picture lies outside your checkout, in a folder your sandbox lets you read: read it there.');
    expect(said).toContain('If you cannot read files, say nothing of how the result looks.');
    // A film's sheet is of its frames; with no sheet at all there is no picture to read, and the file is compared still.
    expect(keptForReview(reviewed([FILM]), '1', '/a')).toContain(`out/final.mp4 (2 KB, 3.0 s 1920×1080 no sound, sha256 ${FILM.sha256}), its frames drawn on one picture at /a/ef/efef/sheet.png`);
    expect(keptForReview(reviewed([BOOK]), '1', '/a')).toBe(`Briefy built the result of this change itself, measured it and kept it: out/model.xlsx (7 KB, 2 sheets 7 formulas no errors, sha256 ${BOOK.sha256}). ${COMPARE}`);
  });

  it('says nothing where the checks kept nothing, did not pass, or never ran', () => {
    expect([keptForReview(reviewed([]), '1'), keptForReview(reviewed([DECK], { passed: false }), '1'), keptForReview(freshStore(), '1')]).toEqual(['', '', '']);
  });

  // The walk of 2026-11-29: the owner's 30 seconds and the 15-second film were both in the brief, far apart, and the
  // review passed it. What the task made now leads the brief, right after the owner's own words.
  it('leads the brief with what the task made, right after the owner’s own words and before the clauses and the diff', () => {
    const store = reviewed([FILM]);
    store.appendEvent({ type: 'task.told', taskId: '1', text: 'make it 30 seconds, not 15', seq: 2, at: 2 });
    const owner = ownersWord(store, '1'), brief = 'make a 30-second Short\nConstraint: keep the music';
    const line = reviewLineOf({ id: '1', brief, base: 'abc' }, 'git', { owner, kept: keptForReview(store, '1', '/a') });
    const order = ['Review the change task #1', 'you said: make it 30 seconds, not 15', 'Briefy built the result', COMPARE, 'It was told: keep the music', 'Its diff is'].map((part) => line.indexOf(part));
    expect([order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1)), line.split('\n').filter((part) => part.startsWith('Briefy built the result'))]).toEqual([true, [expect.any(String)]]);
    // A change that made nothing reads as before.
    expect(reviewLineOf({ id: '1', brief, base: 'abc' }, 'attached', { kept: '' })).not.toContain('Briefy built');
  });

  it('lets a review’s worker read the folders of the sheets its reviewed task kept, and no other task’s', () => {
    const store = reviewed([DECK, BOOK]);
    const folders = keptFoldersFor(store, '/home/artifacts');
    expect(folders('2')).toEqual(['/home/artifacts/ab/abab']);
    // The task that made them, a task that is not there, and no task at all read none of the store.
    expect([folders('1'), folders('9'), folders(null)]).toEqual([[], [], []]);
    // A record that names a sheet outside the store opens nothing.
    const outside = keptFoldersFor(reviewed([{ ...DECK, sheet: '../../etc/sheet.png' }, { ...DECK, sheet: 'sheet.png' }]), '/home/artifacts');
    expect(outside('2')).toEqual([]);
  });
});
