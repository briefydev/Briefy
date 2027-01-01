// The review on record, read back rather than bought again (2026-09-22 drive, row 2). On the drive `/review 6`
// filed a second paid review over three `must-fix` already in the store, and pointed at a `/report 6` that drew
// none of them: the count reached the developer, the content never did.
import { describe, expect, it } from 'vitest';
import { bootHarness, filedTask } from './fixture.js';
import { dismissFinding } from './dismiss.js';
import { besideStanding, findingsOf, foundLines, reviewerOf, reviewFinished, reviewOnRecord, reviewStands, supersededKept } from './findings.js';
import { blockingIn } from './severity.js';
import { reviewerHarness } from './review-fixture.js';
import { reviewerAsk } from './review-session.js';
import { taskIn } from '../memory/store.js';

const FOUND = [
  { path: 'src/util.js', line: 12, severity: 'must-fix', claim: 'remove(id) drops the whole store on a missing id' },
  { path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop would read better' },
];

const reviewed = (findings: unknown): { readonly h: ReturnType<typeof bootHarness>; readonly id: string } => {
  const h = bootHarness();
  const id = filedTask(h, 'add remove(id)', { state: 'done', branch: 'briefy/task-1', ...(findings === null ? {} : { reviewFindings: JSON.stringify(findings) }) });
  return { h, id };
};

describe('the review on record', () => {
  it('is the findings, the count and the way to spend on another', () => {
    const { h, id } = reviewed(FOUND);
    const said = reviewOnRecord(h.store, id) ?? '';
    expect(said).toContain('1 must-fix · 1 note');
    expect(said).toContain('must-fix src/util.js:12 — remove(id) drops the whole store on a missing id');
    expect(said).toContain('nit README.md:1');
    expect(said).toContain(`/review ${id} again`);
  });

  it('is a review that found nothing, too — which is why a list’s length cannot answer it', () => {
    const { h, id } = reviewed([]);
    expect(reviewOnRecord(h.store, id)).toContain('was reviewed and nothing was found');
  });

  it('is null where no review has spoken, so the door files one', () => {
    const { h, id } = reviewed(null);
    expect(reviewOnRecord(h.store, id)).toBeNull();
    expect(reviewOnRecord(h.store, '99')).toBeNull();
  });

  it('waits for a short job’s caller to record its verdict, and reads a full fallback past the short report', async () => {
    const r = reviewerHarness({ answer: '{"findings":[]}' });
    const id = filedTask(r.h, 'add remove(id)', { state: 'done', branch: 'writer-branch' });
    const row = taskIn(r.h.store, id);
    if (row === undefined) throw new Error('missing task');
    await reviewerAsk({ ...r.job, of: row }, 'Review the supplied diff', 100);
    expect(reviewOnRecord(r.h.store, id)).toBeNull();
    filedTask(r.h, `review #${id}`, { mode: 'review', state: 'done', reviewOf: id, report: JSON.stringify({ findings: FOUND }) });
    expect(findingsOf(r.h.store, id)).toEqual(FOUND);
    expect(reviewOnRecord(r.h.store, id)).toContain('1 must-fix · 1 note');
  });

  it('names the review in flight rather than letting a second be filed beside it', () => {
    const { h, id } = reviewed(null);
    const running = filedTask(h, `review #${id}`, { mode: 'review', state: 'running', reviewOf: id });
    expect(reviewOnRecord(h.store, id)).toBe(`#${id} is being reviewed now, as task #${running} — its findings land on this row`);
  });

  // The first run, 2026-09-30: a one-call review's fix answers to the task itself, and `/review 1` read that fix as a
  // review in flight — "#1 is being reviewed now, as task #2" — over the one on record.
  it('is the review on record while the fix it filed runs, never the fix read as a review', () => {
    const { h, id } = reviewed(FOUND);
    filedTask(h, `fix #${id}`, { mode: 'implement', state: 'running', reviewOf: id });
    expect(reviewOnRecord(h.store, id)).toContain('1 must-fix · 1 note');
  });

  // A session review before v27 left its list on its own row's report, and that row is still the record.
  it('reads a review that concluded before the column existed', () => {
    const { h, id } = reviewed(null);
    filedTask(h, `review #${id}`, { mode: 'review', state: 'done', reviewOf: id, report: JSON.stringify({ findings: FOUND }) });
    expect(findingsOf(h.store, id)).toHaveLength(FOUND.length);
    expect(reviewOnRecord(h.store, id)).toContain('must-fix src/util.js:12');
  });

  // Row 4: five rows like this one are stored `done` across this machine's homes — a review the sandbox refused
  // every read to. "It has a report" was the question asked, and the answer read `nothing was found`.
  it('is not a review that could not read the change, however its row ended', () => {
    const { h, id } = reviewed(null);
    const blocked = JSON.stringify({ kind: 'report', summary: 'Review could not be completed: the sandbox denied every read.', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 0, done_when: [], findings: [] });
    filedTask(h, `review #${id}`, { mode: 'review', state: 'done', reviewOf: id, report: blocked });
    expect(reviewOnRecord(h.store, id)).toBeNull();
  });

  // T64 row 3: the pane's header named the task's builder when another model reviewed it.
  it('names the reviewer its verdict names, the latest one, and nobody where none has run', () => {
    const { h, id } = reviewed(FOUND);
    expect(reviewerOf(h.store, id)).toBe('');
    h.bus.subscribe((e) => void h.store.appendEvent(e));
    for (const adapter of ['first-reviewer', 'second-reviewer']) h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter, blockers: 1, blocking: 1, fixTaskId: '', findings: [] });
    expect(reviewerOf(h.store, id)).toBe('second-reviewer');
    expect(reviewerOf(h.store, '99')).toBe('');
  });
});

// A re-check must not raise again a blocker the user has decided against.
describe('a blocker the user overruled', () => {
  it('is kept on the record as set aside, says so, and blocks nothing', () => {
    const { h, id } = reviewed(FOUND);
    expect(dismissFinding({ store: h.store, curator: h.curator }, id, 1, 'the store is meant to reset')).toContain('dismissed: remove(id)');
    expect(findingsOf(h.store, id)).toEqual([{ ...FOUND[0], superseded: 'the store is meant to reset' }, FOUND[1]]);
    expect(blockingIn(findingsOf(h.store, id))).toEqual([]);
    const said = reviewOnRecord(h.store, id) ?? '';
    expect(said).toContain('0 must-fix · 1 set aside · 1 note');
    expect(said).toContain('\nset aside src/util.js:12 — remove(id) drops the whole store on a missing id (by the user: the store is meant to reset)');
  });

  it('dismissing older findings cannot turn an unread retry into a clean review', () => {
    const { h, id } = reviewed([FOUND[0]]);
    expect(reviewFinished(h.store, id)).toBe(true);
    h.store.updateTask(id, { review: { state: 'failed', blocking: 1, other: 0, confidence: null, upTo: '' } });
    expect(dismissFinding({ store: h.store, curator: h.curator }, id, 1, 'the store is meant to reset')).toContain('dismissed:');
    expect(taskIn(h.store, id)?.review).toEqual({ state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' });
    expect(reviewOnRecord(h.store, id)).toContain('not reviewed');
    expect(reviewFinished(h.store, id)).toBe(false);
  });

  it('stays superseded when a later verdict restates it on another line, and is carried when it does not', () => {
    const had = [{ path: 'src/util.js', line: 12, severity: 'must-fix', claim: 'remove(id) drops the whole store on a missing id', superseded: 'meant' }, { path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop' }];
    const restated = [{ path: 'src/util.js', line: 40, severity: 'blocker', claim: 'remove(id) drops the whole store on a missing id ' }];
    expect(supersededKept(had, restated)).toEqual([{ ...restated[0], superseded: 'meant' }]);
    const fresh = [{ path: 'src/b.js', line: 1, severity: 'must-fix', claim: 'another' }];
    expect(supersededKept(had, fresh)).toEqual([...fresh, had[0]]);
    expect(blockingIn(supersededKept(had, fresh))).toEqual(fresh);
  });
});

// A re-read that could not read everything takes back only what it read: a change nobody asked for stays, as a must-fix does.
describe('a partial re-read', () => {
  it('keeps a standing change of behaviour nobody asked for and a must-fix, and lets a plain note go', () => {
    const money = { path: 'money.py', line: 8, severity: 'nit', claim: 'rounds half up now', unasked: 'changes-behaviour' as const, effect: 'round_money(2.675) was 2.67, is 2.68' };
    const must = { path: 'a.py', line: 1, severity: 'must-fix', claim: 'drops the last row' }, note = { path: 'b.py', line: 2, severity: 'nit', claim: 'a full stop' };
    expect(besideStanding([money, must, note], []).map((f) => f.path)).toEqual(['money.py', 'a.py']);
    expect(besideStanding([money], [{ ...money, line: 9 }])).toHaveLength(1);
    expect(besideStanding([{ ...money, superseded: 'wanted: invoices round half up' }, { ...money, severity: 'nit', fixed: 'rounds half up now' }], [])).toEqual([]);
  });

  it('writes a change’s effect where the user reads it, and never into a pull request', () => {
    const money = { path: 'money.py', line: 8, severity: 'nit', claim: 'rounds half up now', unasked: 'changes-behaviour' as const, effect: 'round_money(2.675) was 2.67, is 2.68' };
    expect(foundLines([money], { effects: true })[0]).toContain('(round_money(2.675) was 2.67, is 2.68)');
    expect(foundLines([money])[0]).not.toContain('2.68');
  });
});

// A verdict that did not come whole is stored (`reviewFailed`): a second finish, or a room's second `/done`, gets a fresh
// review, and no ready card reads it as a review on record with nothing blocking (`room-verdict.ts standing`).
it('never lets a review that did not come whole stand, on a branch or off one', async () => {
  const h = bootHarness();
  const stands = (review: 'reviewed' | 'failed', branch: string): Promise<boolean> => {
    const row = taskIn(h.store, filedTask(h, 'the room request', { state: 'done', branch, reviewFindings: '[]', review: { state: review, blocking: 0, other: 0, confidence: null, upTo: '' } }));
    if (row === undefined) throw new Error('missing row');
    return reviewStands(h.store, h.repo, row);
  };
  expect([await stands('reviewed', ''), await stands('failed', ''), await stands('failed', 'fix/room')]).toEqual([true, false, false]);
  h.store.close();
});
