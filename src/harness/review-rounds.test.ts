import { afterEach, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { taskIn } from '../memory/store.js';
import { clip } from './fix-line.js';
import { filedTask, recordedHarness } from './fixture.js';
import { REVIEW_FEEDBACK } from './kept-session.js';
import { createReviewDecision, REVIEW_MOVES } from './review-rounds.js';

afterEach(() => { vi.restoreAllMocks(); });

/** `rounds`: the verdicts a task gets unasked — three, as the dial's full review gives (`effort.ts reviewRounds`), unless a case says. */
const reviewing = (h: ReturnType<typeof recordedHarness>, rounds = 3, unattended = false) => {
  const more = vi.fn<Parameters<typeof createReviewDecision>[0]['more']>(() => Promise.resolve(ok('continued')));
  const decisions = createReviewDecision({ ...h, start: () => undefined, more, rounds: () => rounds, unattended: () => unattended });
  return { more, decisions, tasks: vi.spyOn(h.store, 'tasks'), goals: vi.spyOn(h.store, 'goals'), events: vi.spyOn(h.store, 'events') };
};

const ended = (h: ReturnType<typeof recordedHarness>, decisions: ReturnType<typeof createReviewDecision>): void => { decisions.stop(); h.store.close(); };

it.each(['running', 'done', 'failed'])('does not list the board for an unrelated %s task failure', async (state) => {
  const h = recordedHarness();
  const id = filedTask(h, 'ordinary work', { state });
  filedTask(h, 'unrelated work', { state: 'done' });
  const { more, decisions, tasks, goals, events } = reviewing(h);
  try {
    h.bus.emit({ type: 'task.failed', taskId: id, message: 'ordinary failure' });
    await Promise.resolve();
    expect(events).toHaveBeenCalledExactlyOnceWith(id, 1, ['task.reviewed', 'task.review-decision']);
    expect(tasks).not.toHaveBeenCalled();
    expect(goals).not.toHaveBeenCalled();
    expect(more).not.toHaveBeenCalled();
    expect(h.asker.pending()).toHaveLength(0);
  } finally { ended(h, decisions); }
});

it('retains conservative recovery when the keyed review history cannot be read', async () => {
  const h = recordedHarness();
  const id = filedTask(h, 'possibly reviewed work', { state: 'done' });
  const { more, decisions, tasks, events } = reviewing(h);
  events.mockReturnValue(err(new Error('review history unavailable')));
  try {
    h.bus.emit({ type: 'task.failed', taskId: id, message: 'failed before verdict' });
    await Promise.resolve();
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(more).not.toHaveBeenCalled();
    expect(h.asker.pending()).toHaveLength(0);
    expect(h.seen.filter((event) => event.type === 'task.review-decision')).toHaveLength(0);
  } finally { ended(h, decisions); }
});

it.each(['unused', 'reserved', 'unread'] as const)('does not recover an old %s timeout grant without an owner answer', async (kind) => {
  const h = recordedHarness();
  const finding = { path: 'a.ts', line: 1, severity: 'must-fix' as const, claim: 'loses saved data' };
  const id = filedTask(h, 'save data', { state: 'done', lastAction: 'review feedback pending', reviewFindings: JSON.stringify([finding]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: 1, upTo: 'tip' } });
  for (const round of [1, 2, 3]) h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: `review-${String(round)}`, adapter: 'codex', blockers: 1, blocking: 1, fixTaskId: '', findings: [finding] });
  h.bus.emit({ type: 'task.review-decision', taskId: id, round: 3, tip: 'tip', allow: 4, deadline: 1, timedOut: true, choice: 'waiting', applied: false, result: kind === 'unused' ? '' : id, questionId: 'old-question' });
  const saved = h.store.events.bind(h.store);
  const { more, decisions, events } = reviewing(h);
  if (kind === 'unread') events.mockImplementation((taskId, limit, types) => types?.includes('task.started') === true ? err(new Error('start history unavailable')) : saved(taskId, limit, types));
  try {
    decisions.recover();
    await Promise.resolve();
    expect(more).not.toHaveBeenCalled();
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing task');
    expect(decisions.allowed(row, 4)).toBe(false);
    if (kind === 'unread') {
      expect(h.asker.pending()).toHaveLength(0);
      expect(row.lastAction).toContain('start history unavailable');
    } else {
      expect(h.asker.pending()).toHaveLength(1);
      h.asker.answer('old-question', REVIEW_MOVES[0], 'owner');
      await Promise.resolve();
      expect(more).toHaveBeenCalledTimes(1);
    }
  } finally { ended(h, decisions); }
});

/** A must-fix as a verdict carries it. */
const at = (path: string, claim = 'shutdown loses an unsaved update') => ({ path, line: 1, severity: 'must-fix' as const, claim });
type At = ReturnType<typeof at>;
/** Reviewed tasks with their verdicts said one by one, and the repairs run between them. */
const rounds = (unasked?: number, unattended = false) => {
  const h = recordedHarness();
  const filed = (findings: readonly At[], room = '') => filedTask(h, 'guard the head', { state: 'done', room, reviewFindings: JSON.stringify(findings), review: { state: 'reviewed', blocking: findings.length, other: 0, confidence: 1, upTo: 'tip' } });
  const said = (id: string, round: number, findings: readonly At[], owed: { readonly decisionRequired?: true; readonly blockers?: number } = {}): void => { h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: `review-${id}-${String(round)}`, adapter: 'reviewer', blockers: findings.length, blocking: findings.length, fixTaskId: '', findings: [...findings], ...owed }); };
  const repaired = (id: string): void => { h.bus.emit({ type: 'task.started', taskId: id, workerId: 'writer', adapter: 'writer-cli', cwd: '/r', rulesHash: '', cardHash: '', reason: '', light: false }); };
  /** One reviewed task, its first verdict said and a repair of it run. */
  const once = (findings: readonly At[], room = ''): string => { const id = filed(findings, room); said(id, 1, findings); repaired(id); return id; };
  const { decisions, more } = reviewing(h, unasked, unattended);
  const row = (id: string) => { const r = taskIn(h.store, id); if (r === undefined) throw new Error('missing task'); return r; };
  return { h, decisions, more, filed, said, repaired, once, row, goesOn: (id: string, found: readonly At[]) => decisions.continues(row(id), found) };
};
/** `body` run where, at the default of two unasked rounds, one task was repaired once and its second verdict has just
 *  left the same must-fix standing, owing no decision. */
const afterSecondVerdict = (body: (r: ReturnType<typeof rounds> & { readonly id: string }) => void): void => {
  const r = rounds(2);
  const id = r.once([at('a.ts')]);
  try {
    r.said(id, 2, [at('a.ts')]);
    body({ ...r, id });
  } finally { ended(r.h, r.decisions); }
};

it('asks after a repair that made no progress, and goes on after one that did', async () => {
  const { h, decisions, filed, said, repaired, row } = rounds();
  const stuck = filed([at('a.ts')]), moving = filed([at('b.ts')]), fewer = filed([at('a.ts')]), small = filed([at('a.ts', 'Off by one')]);
  try {
    said(stuck, 1, [at('a.ts')]);
    repaired(stuck);
    // The second verdict, before it is filed: the same fault still stands, so no second repair is bought.
    expect(decisions.continues(row(stuck), [at('a.ts', 'An unsaved update is still lost on shutdown.')])).toBe(false);
    expect(decisions.continues(row(stuck), [at('b.ts')])).toBe(true);
    expect(decisions.continues(row(stuck), [at('a.ts', 'the retry count is never reset')])).toBe(true);
    // A claim of small words alone is the same fault only said again as it was.
    said(small, 1, [at('a.ts', 'Off by one')]);
    repaired(small);
    expect(decisions.continues(row(small), [at('a.ts', 'the retry count is never reset')])).toBe(true);
    expect(decisions.continues(row(small), [at('a.ts', 'Off by one')])).toBe(false);
    // The verdict that filed no fix says so itself; the limit is read from that, not judged again.
    said(stuck, 2, [at('a.ts')], { decisionRequired: true });
    expect(decisions.allowed(row(stuck), 3)).toBe(false);
    expect(decisions.hold(row(stuck))).toBe(true);
    await Promise.resolve();
    expect(h.asker.pending()).toHaveLength(1);
    expect(h.asker.pending()[0]?.text).toContain('The last repair made no progress');

    // A verdict that owed no decision leaves the round free, however alike its saved findings read.
    said(moving, 1, [at('a.ts')]);
    said(moving, 2, [at('a.ts')]);
    expect(decisions.allowed(row(moving), 3)).toBe(true);
    said(fewer, 1, [at('a.ts'), at('c.ts', 'the retry count is never reset')]);
    expect(decisions.continues(row(fewer), [at('a.ts')])).toBe(true);
  } finally { ended(h, decisions); }
});

// The owner's go, 2026-12-03 (the final race: the one task that went three rounds spent 980k tokens of fixes on a 475k
// build and still failed): at the default one repair runs unasked, and what its verdict leaves standing is the owner's.
it('at the default buys one repair, and asks the owner about whatever its verdict leaves standing', async () => {
  const { h, decisions, filed, said, repaired, row } = rounds(2);
  const id = filed([at('a.ts')]);
  try {
    expect(decisions.continues(row(id), [at('a.ts')])).toBe(true);
    said(id, 1, [at('a.ts')]);
    repaired(id);
    // Another fault, one fewer of two, the same one: none of them buys a second repair unasked.
    expect([[at('b.ts')], [at('a.ts', 'the retry count is never reset')], [at('a.ts')]].map((found) => decisions.continues(row(id), found))).toEqual([false, false, false]);
    said(id, 2, [at('a.ts')], { decisionRequired: true });
    expect([decisions.allowed(row(id), 2), decisions.allowed(row(id), 3), decisions.hold(row(id))]).toEqual([true, false, true]);
    await Promise.resolve();
    // Its card says whether that one repair moved anything: what its reader decides on.
    expect(h.asker.pending().map((c) => c.text.split('\n').filter((l) => l.startsWith('Must-fixes per round') || l.startsWith('The last repair')))).toEqual([['Must-fixes per round: 1: 1 · 2: 1', 'The last repair made no progress: the same must-fixes still stand.']]);
  } finally { ended(h, decisions); }
});

// Owner, 2026-12-05: on full-auto nobody is asked, and only money, publishing, deleting, secrets and the project's own red
// check hold work. The rounds spent, what stands is the take's note (`disposition.ts retryOver`), never a card that waits.
it('on full-auto raises no card when the rounds are spent, and buys no round past them', async () => {
  const { h, decisions, said, repaired, filed, row, more } = rounds(2, true);
  const id = filed([at('a.ts')]);
  try {
    said(id, 1, [at('a.ts')]);
    repaired(id);
    said(id, 2, [at('a.ts')], { decisionRequired: true });
    expect([decisions.allowed(row(id), 3), decisions.hold(row(id))]).toEqual([false, true]);
    await Promise.resolve();
    expect([h.asker.pending(), more.mock.calls]).toEqual([[], []]);
  } finally { ended(h, decisions); }
});

// A re-check that could not be made files the old must-fixes again, word for word, and owes no decision. At the default
// it is the second verdict, where a third round used to be free to read the fix it left.
it('holds no read back for a verdict that owed no decision, once: a read that fails again asks', () => {
  afterSecondVerdict(({ h, decisions, said, row, id }) => {
    expect([decisions.allowed(row(id), 3), decisions.hold(row(id)), h.asker.pending()]).toEqual([false, false, []]);
    // A read that fails the same way again asks, as every verdict past the unasked rounds does.
    said(id, 3, [at('a.ts')]);
    expect([decisions.hold(row(id)), h.asker.pending().length]).toEqual([true, 1]);
  });
});

// The second read, 2026-12-03: a verdict sent for a fix under three rounds, the daemon stopped before its session took
// the findings up, and it came back at two. No round was left to take them in, and nothing said so.
it('after a restart, asks about feedback nobody took up where no round is left to take it in', () => {
  afterSecondVerdict(({ h, decisions, more, id }) => {
    h.store.updateTask(id, { lastAction: `${REVIEW_FEEDBACK} pending` });
    const before = h.asker.pending().length;
    decisions.recover();
    expect([before, more.mock.calls.length, h.asker.pending().length]).toEqual([0, 0, 1]);
  });
});

it('a granted round whose re-check could not be made brings the card back with no word of a stuck repair', async () => {
  const { h, decisions, more, said, once, repaired, row } = rounds();
  const id = once([at('a.ts')]);
  more.mockResolvedValue(ok(id));
  try {
    said(id, 2, [at('a.ts')], { decisionRequired: true });
    const early = decisions.hold(row(id)), card = h.asker.pending()[0];
    expect([early, card?.text.includes('The last repair made no progress')]).toEqual([true, true]);
    h.asker.answer(card?.questionId ?? '', REVIEW_MOVES[0], 'owner');
    await vi.waitFor(() => { expect(more).toHaveBeenCalledTimes(1); });
    repaired(id);
    said(id, 3, [at('a.ts')]);
    expect(decisions.hold(row(id))).toBe(true);
    const again = h.asker.pending()[0]?.text ?? '';
    expect(again.split('\n').filter((l) => l.startsWith('Must-fixes per round') || l.startsWith('The last repair'))).toEqual(['Must-fixes per round: 1: 1 · 2: 1 · 3: 1']);
  } finally { ended(h, decisions); }
});

// Two stored verdicts shared half their words and were opposite faults: the repair had settled the first one.
it('goes on when the repair left another fault in the same function', () => {
  const { h, decisions, once, goesOn } = rounds();
  const removes = at('log.ts', 'the filter removes timestamped errors when there is no named test, so the owner never sees the failing line');
  const admits = at('log.ts', 'with no named test the filter admits every timestamped entry matching Error, so a passing run prints hundreds');
  // The review's own check is a new test each time: its fixed words and its imports say nothing of the fault.
  const check = (claim: string) => at('log.ts', `the review's own check of this change failed: check.test.ts, run as \`bun test check.test.ts\`\nimport { expect, it } from 'vitest';\nimport { filter } from './log.js';\n${claim}`);
  const both = [at('a.ts'), at('a.ts', 'the retry count is never reset')];
  try {
    expect(goesOn(once([removes]), [admits])).toBe(true);
    expect(goesOn(once([check('keeps a line')]), [check('drops a blank')])).toBe(true);
    // One earlier fault said twice is not both of them said again.
    expect(goesOn(once(both), [at('a.ts'), at('a.ts', 'An unsaved update is still lost on shutdown.')])).toBe(true);
    expect(goesOn(once(both), both)).toBe(false);
  } finally { ended(h, decisions); }
});

it('calls nothing the last repair’s failure where none ran, nor in a room', () => {
  const { h, decisions, filed, said, once, goesOn } = rounds();
  const undelivered = filed([at('a.ts')]);
  try {
    said(undelivered, 1, [at('a.ts')]);
    expect(goesOn(undelivered, [at('a.ts')])).toBe(true);
    expect(goesOn(once([at('a.ts')], 'a room'), [at('a.ts')])).toBe(true);
    expect(goesOn(once([at('a.ts')]), [at('a.ts')])).toBe(false);
  } finally { ended(h, decisions); }
});

// A re-check is judged before the undone decisions are read: the verdict's own count of what was sent tells them apart.
it('judges a repair by the must-fixes it was sent, and only a decision Briefy recorded as undone is not one', () => {
  const { h, decisions, filed, said, repaired, once, goesOn } = rounds();
  const undone = at('a.ts', 'undoes decision #12 "save before exit" — this was measured: 3 of 9 lost · new numbers?');
  const beside = filed([at('a.ts'), undone]);
  try {
    said(beside, 1, [at('a.ts'), undone], { blockers: 1 });
    repaired(beside);
    expect(goesOn(beside, [at('a.ts')])).toBe(false);
    expect(goesOn(beside, [])).toBe(true);
    // The reviewer's own must-fix, whatever its words, was sent like any other.
    expect(goesOn(once([at('a.ts'), undone]), [at('a.ts')])).toBe(true);
    expect(goesOn(once([at('a.ts'), undone]), [at('a.ts'), undone])).toBe(false);
  } finally { ended(h, decisions); }
});

it.each([
  ['the task, in its own session', 'own'],
  ['a fix task', 'fix'],
] as const)('a granted round that changed nothing is spent by the work it was sent to alone, and the card is back (%s)', async (_how, to) => {
  const { h, decisions, more, said, once, row } = rounds();
  const id = once([at('a.ts')]), sent = to === 'own' ? id : 'fix-9', other = to === 'own' ? 'fix-9' : id;
  more.mockResolvedValue(ok(sent));
  try {
    said(id, 2, [at('a.ts')], { decisionRequired: true });
    expect(decisions.hold(row(id))).toBe(true);
    h.asker.answer(h.asker.pending()[0]?.questionId ?? '', REVIEW_MOVES[0], 'owner');
    await vi.waitFor(() => { expect(h.seen.findLast((e) => e.type === 'task.review-decision')).toMatchObject({ choice: 'more', applied: true, result: sent }); });
    expect([decisions.unchanged(row(id), other), h.asker.pending()]).toEqual([false, []]);
    expect([decisions.allowed(row(id), 3), decisions.unchanged(row(id), sent), decisions.allowed(row(id), 3)]).toEqual([true, true, false]);
    const text = h.asker.pending()[0]?.text;
    expect(text).toContain('its repair changed nothing');
    expect(text).toContain('Must-fixes per round: 1: 1 · 2: 1\n');
    expect(text).not.toContain('The last repair');
    expect(decisions.unchanged(row(id), sent)).toBe(false);
    // A second round is the owner's again.
    h.asker.answer(h.asker.pending()[0]?.questionId ?? '', REVIEW_MOVES[0], 'owner');
    await vi.waitFor(() => { expect(more).toHaveBeenCalledTimes(2); });
  } finally { ended(h, decisions); }
});

it.each([
  ['the same words', 'shutdown loses an unsaved update', 'shutdown loses an unsaved update', 'The last repair made no progress: the same must-fixes still stand.'],
  ['other words', 'shutdown loses an unsaved update', 'An unsaved update is still lost on shutdown.', 'The last repair may have made no progress: the must-fixes it left read like the ones before it.'],
  ['the same words as far as its record keeps them', `${'shutdown loses an unsaved update; '.repeat(9)} on quit`, `${'shutdown loses an unsaved update; '.repeat(9)} on crash`, 'The last repair may have made no progress: the must-fixes it left read like the ones before it.'],
])('the card says the same must-fixes stand only where the review used %s', async (_how, first, again, line) => {
  const { h, decisions, said, once, row } = rounds();
  const id = once([at('a.ts', clip(first))]);
  try {
    said(id, 2, [at('a.ts', clip(again))], { decisionRequired: true });
    expect(decisions.hold(row(id))).toBe(true);
    await Promise.resolve();
    expect(h.asker.pending()[0]?.text.split('\n').filter((l) => l.startsWith('The last repair'))).toEqual([line]);
  } finally { ended(h, decisions); }
});

// Bench 2026-12-03: h-375b6056 spent 2.6M tokens of corrections on a 1.4M build before its third verdict, and ended refused.
it.each([[1000, true], [2000, false]] as const)('buys a next round only while the corrections spent at most 1.5x the build: %i tokens after a 1000-token build', (after, more) => {
  const h = recordedHarness();
  const now = vi.spyOn(Date, 'now');
  const spend = (taskId: string, time: number, tokens: number): void => {
    now.mockReturnValue(time);
    const added = h.store.addUsage({ taskId, workerId: 'w', path: 'worker', role: 'builder', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    if (!added.ok) throw added.error;
  };
  const must = (claim: string) => ({ path: 'a.ts', line: 1, severity: 'must-fix' as const, claim });
  const id = filedTask(h, 'guard the head', { state: 'done' });
  spend(id, 1_000, 1000);
  now.mockReturnValue(2_000);
  h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: 'review-1', adapter: 'codex', blockers: 2, blocking: 2, fixTaskId: '', findings: [must('a switch is let through'), must('a detach is let through')] });
  spend(id, 3_000, after);
  const { decisions } = reviewing(h);
  try {
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing task');
    // One must-fix fewer than the round before: progress, so only the spend can stop the round.
    expect(decisions.continues(row, [must('an orphan branch is let through')])).toBe(more);
  } finally { ended(h, decisions); }
});
