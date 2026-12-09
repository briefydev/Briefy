import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { awaitingAnswer, countsByKind, experienceOf } from './at-once-observation.js';

const transcript = () => {
  const seen: Stamped[] = [];
  const add = (event: Record<string, unknown>, at = seen.length, repo = '/one') => { seen.push(asStamped(event, { seq: seen.length + 1, at, repo })); };
  const read = () => experienceOf(seen, { filedAt: 0, endedAt: 10_000, state: 'waiting' });
  return { seen, add, read };
};
const question = (questionId: string, taskId: string) => ({ type: 'question.asked', questionId, taskId, text: 'choose', options: [] });
const started = (taskId: string) => ({ type: 'task.started', taskId, workerId: taskId, adapter: 'scripted', cwd: '/fixture', rulesHash: '', cardHash: '' });

describe('at-once observations', () => {
  it('deduplicates every owner-needed kind, including cards paired with permission, review and budget events', () => {
    const t = transcript();
    t.add(question('q', 'one'));
    t.add({ type: 'permission.request', requestId: 'p', taskId: 'two', workerId: 'w', tool: 'write', what: 'write', blastRadius: '', reversible: true, input: {} });
    t.add(question('p', 'two'));
    t.add({ type: 'task.paused', taskId: 'three', why: 'needs /resume', lift: '/resume three' });
    t.add({ type: 'task.review-decision', taskId: 'four', round: 1, tip: '', allow: 1, deadline: 0, timedOut: false, choice: 'waiting', applied: false, result: '', questionId: 'r' });
    t.add(question('r', 'four'));
    t.add({ type: 'supervisor.decided', taskId: 'five', what: 'request allowance used', outcome: 'parked', rule: '' });
    t.add(question('request-five-1', 'five'));
    t.add({ type: 'task.paused', taskId: 'five', why: 'request allowance', lift: '/resume five' });
    t.seen.push(...t.seen);
    expect(countsByKind(t.read().needs)).toEqual({ question: 1, permission: 1, resume: 1, review: 1, budget: 1 });
    expect(awaitingAnswer(t.seen)).toBe(true);
    for (const questionId of ['q', 'p', 'r', 'request-five-1']) t.add({ type: 'question.answered', questionId, answer: 'done' });
    expect(awaitingAnswer(t.seen)).toBe(false);
  });

  it('records overlapping tasks and bounded or still-open limit waits', () => {
    const t = transcript();
    t.add(started('a'), 0, '/a'); t.add(started('b'), 1000, '/b');
    const alert = { type: 'task.alert', taskId: 'c', kind: 'queued', detail: 'day allowance', wait: { kind: 'quota', on: 'day', wake: 'task.resumed' } };
    t.add(alert, 2000); t.add(alert, 3000);
    t.add({ type: 'task.resumed', taskId: 'c' }, 6000);
    t.add({ ...alert, taskId: 'd' }, 7000);
    const e = t.read();
    expect(e.peak).toBe(2);
    expect(e.waits).toEqual([
      { taskId: 'c', kind: 'day', on: 'day', from: 2000, to: 6000, seconds: 4, open: false },
      { taskId: 'd', kind: 'day', on: 'day', from: 7000, to: 10000, seconds: 3, open: true },
    ]);
  });
});
