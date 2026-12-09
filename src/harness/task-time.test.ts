// Where a task's time went (the architecture plan's second review, S7): each fixture is a task's events as the daemon
// writes them, on a clock of whole seconds, and every part is the exact sum its spans make — or null where the log
// lacks what that part is read from.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../core/events.js';
import { BY_A_RESTART, STARTING_ROW } from '../core/words.js';
import { RESTARTED } from './ask.js';
import { timeSplit, type TimeSplit } from './task-time.js';

const T0 = Date.parse('2026-11-10T09:00:00Z');
const SECOND = 1000;
const ID = '7';

/** Events at these seconds after T0, numbered in order. */
const log = (rows: readonly (readonly [number, Record<string, unknown>])[]): readonly Stamped[] => rows.map(([s, e], i) => asStamped(e, { seq: i + 1, at: T0 + s * SECOND }));

const created = { type: 'task.created', taskId: ID, brief: 'add subtract' };
const started = { type: 'task.started', taskId: ID, workerId: 'w1', adapter: 'test', cwd: '/w', rulesHash: '', cardHash: '' };
const tool = { type: 'worker.tool', taskId: ID, workerId: 'w1', name: 'Bash', input: {}, parent: null };
const verifying = { type: 'task.verifying', taskId: ID, checks: ['test'] };
const verified = (o: { readonly passed: boolean }): Record<string, unknown> => ({ type: 'task.verified', taskId: ID, passed: o.passed, checks: [] });
const done = (taskId = ID): Record<string, unknown> => ({ type: 'task.done', taskId, summary: 'done', confidence: 0.9, workerId: 'w1' });
const slotWait = { type: 'task.alert', taskId: ID, kind: 'no-start', detail: 'queued · next for a slot', wait: { kind: 'capacity', on: 'slot', wake: 'wip.changed' } };
const granted = { type: 'task.alert', taskId: ID, kind: 'no-start', detail: STARTING_ROW };
const priced = (reviewTaskId: string): Record<string, unknown> => ({ type: 'review.priced', taskId: ID, reviewTaskId, ms: 0, costUsd: 0, tokens: 0 });
const reviewed = (reviewTaskId: string): Record<string, unknown> => ({ type: 'task.reviewed', taskId: ID, reviewTaskId, adapter: 'test', blockers: 1, findings: [] });
const asked = (questionId: string): Record<string, unknown> => ({ type: 'question.asked', questionId, text: 'which file?', options: [], taskId: ID, kind: 'question' });
const answered = (questionId: string, answer = 'the first'): Record<string, unknown> => ({ type: 'question.answered', questionId, answer });

const ms = (s: number | null): number | null => (s === null ? null : s * SECOND);
/** A split written in seconds, every part given: null where unknown. */
const split = (s: TimeSplit): TimeSplit => ({ queued: ms(s.queued), startup: ms(s.startup), worker: ms(s.worker), review: ms(s.review), checks: ms(s.checks), owner: ms(s.owner), other: ms(s.other), total: ms(s.total) });
const sumOf = (s: TimeSplit): number => [s.queued, s.startup, s.worker, s.review, s.checks, s.owner, s.other].reduce<number>((n, ms) => n + (ms ?? 0), 0);

describe('where a task’s time went', () => {
  it('matches browser handoffs, counts overlapping response items once and leaves unavailable model API time unknown', () => {
    const response = { type: 'worker.modelTime', taskId: ID, workerId: 'w1', source: 'response-item' };
    const events = log([
      [0, created], [1, started],
      [2, { ...tool, name: 'mcp:briefy/browser', id: 'call' }],
      [5, { type: 'browser.actionTime', taskId: ID, startedAt: T0 + 3000, endedAt: T0 + 5000, pageMs: 1500, permissionMs: 400 }],
      [6, { type: 'worker.result', taskId: ID, workerId: 'w1', id: 'call', tail: '', ok: true }],
      [8, { ...response, sampleId: 'a', startedAt: T0 + 6000, ms: 2000 }],
      [9, { ...response, sampleId: 'b', startedAt: T0 + 7000, ms: 2000 }],
      [10, done()],
    ]);
    expect(timeSplit(ID, events).browser).toEqual({ calls: 1, pageMs: 1500, permissionMs: 400, handoffMs: 2000, handoffCalls: 1, reportedApiMs: null, responseItemsMs: 3000 });
  });
  it('splits a simple run: no wait said is no queue, the boot to its first call is startup', () => {
    const s = timeSplit(ID, log([[0, created], [5, started], [12, tool], [100, tool], [200, verifying], [260, verified({ passed: true })], [262, done()]]));
    expect(s).toEqual(split({ queued: 0, startup: 12, worker: 188, review: 0, checks: 60, owner: 0, other: 2, total: 262 }));
    expect(sumOf(s)).toBe(s.total);
  });

  it('counts a slot wait from the filing to the slot granted, and the compile and boot after it as startup', () => {
    const s = timeSplit(ID, log([[0, created], [1, slotWait], [30, slotWait], [60, granted], [80, { type: 'task.compiled', taskId: ID, acceptance: 2, assumed: 0, asked: 0 }], [90, started], [100, tool], [400, verifying], [460, verified({ passed: true })], [461, done()]]));
    expect(s).toEqual(split({ queued: 60, startup: 40, worker: 300, review: 0, checks: 60, owner: 0, other: 1, total: 461 }));
    expect(sumOf(s)).toBe(s.total);
  });

  it('counts a permission asked inside a worker’s turn as your wait, never also the worker’s', () => {
    const request = { type: 'permission.request', requestId: 'p-w1-1', taskId: ID, workerId: 'w1', tool: 'Bash', what: 'git push', blastRadius: 'remote', reversible: false, input: {} };
    const card = { type: 'question.asked', questionId: 'p-w1-1', text: 'w1: git push', options: ['allow', 'deny'], taskId: ID, kind: 'permission' };
    const s = timeSplit(ID, log([[0, created], [5, started], [10, tool], [100, request], [100, card], [160, answered('p-w1-1', 'allow')], [160, { type: 'permission.decision', requestId: 'p-w1-1', decision: 'allow' }], [170, tool], [300, verifying], [330, verified({ passed: true })], [331, done()]]));
    expect(s).toEqual(split({ queued: 0, startup: 10, worker: 230, review: 0, checks: 30, owner: 60, other: 1, total: 331 }));
    expect(sumOf(s)).toBe(s.total);
  });

  it('counts a failed check’s round as the worker’s, each review filing to verdict, and the fix round in its session', () => {
    const s = timeSplit(ID, log([
      [0, created], [5, started], [10, tool], [100, verifying], [130, verified({ passed: false })], [140, tool], [200, verifying], [230, verified({ passed: true })], [231, done()],
      // The review task's own end comes before the verdict it concludes into; the verdict closes the review.
      [240, priced('8')], [400, done('8')], [405, reviewed('8')],
      [406, { type: 'task.alert', taskId: ID, kind: 'declared', detail: 'review feedback pending — continuing in its saved session' }],
      [410, { type: 'task.resumed', taskId: ID }], [420, started], [430, tool], [500, verifying], [520, verified({ passed: true })], [521, done()],
      [530, priced('9')], [600, done('9')], [605, reviewed('9')],
    ]));
    expect(s).toEqual(split({ queued: 0, startup: 30, worker: 230, review: 240, checks: 80, owner: 0, other: 25, total: 605 }));
    expect(sumOf(s)).toBe(s.total);
  });

  it('leaves a restart’s gap unattributed — the card it closed included — and counts its pause to the resume as yours', () => {
    const s = timeSplit(ID, log([
      [0, created], [10, started], [20, tool], [250, asked('a-7-1')], [300, tool],
      [1000, answered('a-7-1', RESTARTED)], [1000, { type: 'task.paused', taskId: ID, why: BY_A_RESTART, lift: '/resume 7' }],
      [1300, { type: 'task.resumed', taskId: ID }], [1310, started], [1330, tool], [1500, verifying], [1530, verified({ passed: true })], [1531, done()],
    ]));
    // The gap is the last event before the pause (300 s) to the pause (1000 s); the card's 50 s before it are yours.
    expect(s).toEqual(split({ queued: 0, startup: 50, worker: 400, review: 0, checks: 30, owner: 350, other: 701, total: 1531 }));
    expect(sumOf(s)).toBe(s.total);
  });

  it('says unknown, never zero, for each part whose events are missing', () => {
    // No filing, no worker call or words, a card nobody answered, a review filed with no end.
    const s = timeSplit(ID, log([[10, started], [50, asked('a-7-1')], [100, verifying], [130, verified({ passed: true })], [131, done()], [140, priced('9')]]));
    expect(s).toEqual(split({ queued: null, startup: null, worker: null, review: null, checks: 30, owner: null, other: null, total: null }));
    // A done with no check started is checks unknown; a task with no events of its own knows nothing.
    expect(timeSplit(ID, log([[0, created], [5, started], [10, tool], [20, done()]])).checks).toBeNull();
    expect(Object.values(timeSplit(ID, log([[0, { ...created, taskId: '9' }]]))).every((ms) => ms === null)).toBe(true);
  });
});
