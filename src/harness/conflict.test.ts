// A worker's reported conflict (task row 32, lever 4): never verified as done — settled by the owner in words, or the
// task's ending.
import { describe, expect, it, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import { err } from '../core/result.js';
import { emptyReport } from '../workers/report.js';
import { afterConflict, conflictOf, sidesOf } from './conflict.js';
import { causeOf } from './cause.js';
import { answering, bootHarness, filedTask, keepRule } from './fixture.js';
import { judgeOf } from './judge.js';
import type { Refusals } from './recourse.js';
import { ownersWord } from './answers.js';
import { NO_CLIENT, UNASKED, WITHDRAWN } from './ask.js';

const TASK = { taskId: '1', line: 'make median of an even list the mean of the middle two' };
const SAID = 'the line wants 2.5 for [4,1,3,2]; stats.test.js asserts 2';
const SIDES = ['the line wants 2.5 for [4,1,3,2]', 'stats.test.js asserts 2'] as const;
const NAMED = { conflict: SAID };
const fresh = (): Refusals => ({ retries: 0, refused: '' });
const asked = (h: ReturnType<typeof bootHarness>): unknown[] => h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.options] : []));
const ending = (next: Awaited<ReturnType<typeof afterConflict>>): string => ('outcome' in next && !next.outcome.ok ? next.outcome.error : '');
const OWNER = 'Keep the existing implementation\nPreserve unrelated tests';
const onGoal = (answer: string) => {
  const h = answering(bootHarness(), answer);
  const goal = h.store.addGoal(TASK.line, OWNER);
  const other = h.store.addGoal(TASK.line, 'Another goal with the same line');
  if (!goal.ok) throw goal.error;
  if (!other.ok) throw other.error;
  const taskId = filedTask(h, TASK.line, { goalId: goal.value });
  return { ...h, goalId: goal.value, otherId: other.value, task: { ...TASK, taskId } };
};
const expectUnchanged = (h: ReturnType<typeof onGoal>): void => {
  expect(h.store.goal(h.goalId)).toMatchObject({ ok: true, value: { owner: OWNER } });
  expect(h.seen.filter((e) => e.type === 'goal.owner')).toEqual([]);
};

describe('afterConflict', () => {
  it('with nobody to ask the worker is sent on once to choose and say so; the conflict again stops it, and /failures reads it as one', async () => {
    // A red check sent it back before: the conflict is still heard once.
    const o = { ...bootHarness(), nobodyAsked: () => true }, l: Refusals = { ...fresh(), retries: 1, sent: 'the test is red' };
    const first = await afterConflict(o, TASK, NAMED, l);
    expect('retry' in first && first.retry).toContain(`You reported a conflict: ${SAID}\nNobody is here to settle it.`);
    const next = await afterConflict(o, TASK, NAMED, l);
    expect(ending(next)).toBe(`conflict: ${SAID}`);
    expect(causeOf(ending(next))).toBe('conflict');
  });
  it.each([
    ['the line holds: fix the test\nKeep the other expectations', 'the line holds: fix the test\nKeep the other expectations'],
    [SIDES[1], `this holds — ${SIDES[1]}`],
  ])('retains an accepted answer for the stored goal and its next tasks: %s', async (answer, settled) => {
    const h = onGoal(answer);
    const l = fresh();
    const next = await afterConflict(h, h.task, { ...NAMED, sides: SIDES }, l);
    const decision = `You reported a conflict: ${SAID}\nThe owner settled it: ${settled}`;
    expect(next).toEqual({ retry: `${decision}\nGo on with that, and report as before.` });
    expect(l).toMatchObject({ retries: 1, sent: `${decision}\nGo on with that, and report as before.` });
    expect(h.store.goal(h.goalId)).toMatchObject({ ok: true, value: { owner: `${OWNER}\n${decision}` } });
    expect(h.store.goal(h.otherId)).toMatchObject({ ok: true, value: { owner: 'Another goal with the same line' } });
    expect(h.seen.filter((e) => e.type === 'goal.owner')).toEqual([
      expect.objectContaining({ goalId: h.goalId, owner: `${OWNER}\n${decision}` }),
    ]);
    const sibling = filedTask(h, 'A later task', { goalId: h.goalId });
    expect(ownersWord(h.store, sibling)).toContain(decision);
    const otherTask = filedTask(h, TASK.line, { goalId: h.otherId });
    expect(ownersWord(h.store, otherTask)).not.toContain(decision);
  });
  it('the card offers each side the worker named and kill, and a side taken settles it as the words would', async () => {
    const h = answering(bootHarness(), 'stats.test.js asserts 2');
    const l = fresh();
    const next = await afterConflict(h, TASK, { conflict: SAID, sides: SIDES }, l);
    expect(asked(h)).toEqual([[...SIDES, 'kill']]);
    expect('retry' in next && next.retry).toContain('The owner settled it: this holds — stats.test.js asserts 2');
    expect(l.retries).toBe(1);
  });
  // Walk 7: the worker named its CLI's inside words as one side, and both sides read "the worker goes on with it".
  it('a conflict that names one of your rules is that rule’s card: let it through for this task, or stop', async () => {
    const h = answering(bootHarness('/r'), 'let it through for this task');
    keepRule(h, 'never touch package.json', '/r');
    const taskId = filedTask(h, 'add an npm script named stats');
    const l = fresh();
    const conflict = 'The task allows the stats line, but an enforced PreToolUse hook rejects it with "forbidden by rule: never touch package.json".';
    const next = await afterConflict(h, { ...TASK, taskId }, { conflict, sides: ['the task holds', 'Enforcement hook: Read of package.json was denied'] }, l);
    const card = h.seen.find((e) => e.type === 'question.asked');
    const text = card?.type === 'question.asked' ? card.text : '';
    expect([text.includes('your rule m'), text.includes('PreToolUse'), asked(h)]).toEqual([true, false, [['let it through for this task', 'kill']]]);
    const does = card?.type === 'question.asked' ? (card.consequences ?? {}) : {};
    expect([does['let it through for this task']?.includes('this task alone may cross it'), does['kill']]).toEqual([true, 'stops it and keeps the branch']);
    expect('retry' in next && next.retry).toContain('The owner let rule m');
    const edit = { tool: 'Edit', input: { file_path: '/r/package.json', old_string: 'a', new_string: 'b' } };
    expect([judgeOf(h.store, undefined, taskId)(edit).kind, judgeOf(h.store, undefined, 'other')(edit).kind]).toEqual(['allow', 'deny']);
  });
  it('the conflict’s prose is never cut into choices: unnamed sides leave kill, and the owner’s words', async () => {
    const h = answering(bootHarness(), 'the spec holds');
    const next = await afterConflict(h, TASK, { conflict: 'the spec says X; the test conflicts with it' }, fresh());
    expect(asked(h)).toEqual([['kill']]);
    expect('retry' in next && next.retry).toContain('The owner settled it: the spec holds');
  });
  it.each(['kill', NO_CLIENT, UNASKED, WITHDRAWN])('an unanswered or stopped card retains nothing: %s', async (answer) => {
    const h = onGoal(answer);
    const l = fresh();
    for (const sides of [[], SIDES]) {
      expect(ending(await afterConflict(h, h.task, { ...NAMED, sides }, l))).toBe(`conflict: ${SAID}`);
    }
    expect(l.retries).toBe(0);
    expectUnchanged(h);
  });
  it('asks nobody and retains nothing when nobody is there, and asks the owner however often it went back before', async () => {
    const h = onGoal('go on'), spent = (): Refusals => ({ retries: KILL.verifyRetries, refused: '' });
    expect(ending(await afterConflict({ ...h, nobodyAsked: () => true }, h.task, NAMED, spent()))).toBe(`conflict: ${SAID}`);
    expect(asked(h)).toEqual([]);
    expectUnchanged(h);
    const l = spent();
    expect('retry' in (await afterConflict(h, h.task, NAMED, l))).toBe(true);
    expect([l.retries, asked(h).length]).toEqual([1, 1]);
  });
  it.each(['standalone', 'missing task', 'missing goal', 'another repo'])('retries without retaining a goal settlement for %s', async (kind) => {
    const h = onGoal('the spec holds');
    let task = h.task;
    if (kind === 'standalone') task = { ...task, taskId: filedTask(h, TASK.line) };
    if (kind === 'missing task') task = { ...task, taskId: '999' };
    if (kind === 'missing goal') h.store.updateTask(h.task.taskId, { goalId: 'g999' });
    if (kind === 'another repo') h.store.updateGoal(h.goalId, { repo: '/other' });
    const l = fresh();
    expect(await afterConflict(h, task, NAMED, l)).toEqual({
      retry: `You reported a conflict: ${SAID}\nThe owner settled it: the spec holds\nGo on with that, and report as before.`,
    });
    expect(l.retries).toBe(1);
    expectUnchanged(h);
  });
  it.each(['task', 'goal', 'latest goal', 'updateGoal'] as const)('reports a failed %s operation instead of silently losing the settlement', async (source) => {
    const h = onGoal('the spec holds');
    const failure = err(new Error(`${source} unavailable`));
    if (source === 'latest goal') {
      vi.spyOn(h.store, 'goal').mockReturnValueOnce(h.store.goal(h.goalId)).mockReturnValueOnce(failure);
    } else {
      vi.spyOn(h.store, source).mockReturnValueOnce(failure);
    }
    const l = fresh();
    expect(ending(await afterConflict(h, h.task, NAMED, l))).toBe(`${source} unavailable`);
    expect(l.retries).toBe(0);
    expectUnchanged(h);
  });
});

describe('conflictOf', () => {
  it('reads the field, blank as none', () => {
    expect(conflictOf(emptyReport({ conflict: `  ${SAID} ` }))).toBe(SAID);
    expect(conflictOf(emptyReport({ conflict: ' ' }))).toBe('');
    expect(conflictOf(emptyReport())).toBe('');
  });
});

describe('sidesOf', () => {
  it('reads the sides the worker named, trimmed and once each, two or more or none', () => {
    expect(sidesOf(emptyReport({ conflict: SAID, conflict_sides: [` ${SIDES[0]} `, SIDES[1], SIDES[1], ' '] }))).toEqual(SIDES);
    expect(sidesOf(emptyReport({ conflict: SAID, conflict_sides: [SIDES[0], 'kill'] }))).toEqual([]);
    expect(sidesOf(emptyReport({ conflict: 'the line contradicts the test' }))).toEqual([]);
  });
});
