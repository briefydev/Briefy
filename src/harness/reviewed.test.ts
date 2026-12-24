// The shapes below are not invented: they are every review report this machine holds, read out of four homes
// (~/.briefy, ~/.briefy-dev, ~/.briefy-drive, ~/.briefy-drive2) on 2026-09-23 — 22 of them. Five were refused
// every read by the sandbox and stored `done`; seventeen ran. The predicate has to split them exactly there.
import { describe, expect, it } from 'vitest';
import { emptyReport, parseWorkerOutput, type Report } from '../workers/report.js';
import { notRead, reviewMissing, reviewRan } from './reviewed.js';

const finding = { path: 'src/a.ts', line: 3, severity: 'must-fix' as const, claim: 'this drops the store' };
const said = (over: Partial<Report>): Report => emptyReport({ summary: 'a review', ...over });

describe('did this review read the change', () => {
  it('yes, when it has findings — whatever else the report says about itself', () => {
    expect(reviewRan(said({ findings: [finding], confidence: 0.95, done_when: [{ criterion: 'the change is committed', met: false, evidence: 'HEAD == base' }] }))).toBe(true);
  });

  it('no, when it names a part it could not read, whatever it found or how sure it is', () => {
    const blind = said({ findings: [finding], confidence: 0.9, unread: ['book.xlsx, a binary file'] });
    expect(reviewRan(blind)).toBe(false);
    expect(notRead(blind)).toContain('it could not read book.xlsx, a binary file');
    expect(reviewRan(said({ confidence: 0.9, unread: [] }))).toBe(true);
  });

  it('no, when a refused site kept a part from it, one named out of shape too', () => {
    const missed = said({ confidence: 0.9, unreached: [{ what: 'the live feed', site: 'feeds.example' }] });
    expect([reviewRan(missed), notRead(missed)]).toEqual([false, 'it could not read the live feed (feeds.example was refused) · a review']);
    const read = [['the live feed', { site: 7 }], 'the live feed', null].map((unreached) => {
      const loose = parseWorkerOutput({ kind: 'report', summary: 'a review', confidence: 0.9, unreached });
      return loose?.kind === 'report' ? [reviewRan(loose), loose.unreached] : null;
    });
    const live = { what: 'the live feed', site: '' };
    expect(read).toEqual([[false, [live, { what: 'a part it did not name', site: '' }]], [false, [live]], [true, undefined]]);
    expect(reviewRan(said({ confidence: 0.9, unreached: [] }))).toBe(true);
  });

  it('yes, when it honestly found nothing — the three on record read 0.35, 0.7 and 0.95', () => {
    for (const confidence of [0.35, 0.7, 0.95]) expect(reviewRan(said({ confidence, summary: 'No actionable defects found.' }))).toBe(true);
    expect(reviewRan(said({ confidence: 0.95, done_when: [{ criterion: 'findings listed with file and line', met: true, evidence: 'two, below' }] }))).toBe(true);
  });

  it('no, when the reviewer disowns it — the five the sandbox blocked, none of which listed a criterion', () => {
    expect(reviewRan(said({ confidence: 0, summary: 'Unable to review: the sandbox denied all filesystem command execution.' }))).toBe(false);
  });

  it('no, when it crosses off what it set out to do', () => {
    const blocked = said({ confidence: 0, done_when: [{ criterion: 'Read the diff', met: false, evidence: 'sandbox_apply: Operation not permitted' }, { criterion: 'Change nothing', met: true, evidence: 'nothing was written' }] });
    expect(reviewRan(blocked)).toBe(false);
    // Its own words, not briefy's guess at them: the summary, then the crosses with their evidence.
    expect(notRead(blocked)).toContain('sandbox_apply: Operation not permitted');
    expect(notRead(blocked)).not.toContain('Change nothing');
    expect(notRead(blocked)).toContain('the reviewer reported no confidence in it');
  });

  it('reads a line the reviewer says does not apply as neither done nor undone (row 13)', () => {
    const moot = said({ confidence: 0.9, done_when: [{ criterion: 'run the UI', met: false, evidence: 'a library, no UI', applies: false }] });
    expect(reviewRan(moot)).toBe(true);
    expect(notRead({ ...moot, confidence: 0 })).not.toContain('run the UI');
  });

  it('is not answered by a default: a report that says nothing about itself is confidence unknown and no criteria (S80)', () => {
    expect(reviewRan(emptyReport())).toBe(true);
    expect(reviewRan({ ...emptyReport(), confidence: null })).toBe(true);
    expect(notRead({ ...emptyReport(), confidence: null })).not.toContain('no confidence');
  });

  it('says one sentence about it, naming the row, the reason and the door back', () => {
    expect(reviewMissing({ taskId: '7', reviewTaskId: '10', why: 'the sandbox refused' })).toBe('review: task #10 gave no verdict — the sandbox refused · this change is not reviewed · /review 7 again buys another');
  });
});
