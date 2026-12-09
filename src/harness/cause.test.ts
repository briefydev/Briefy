import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { waitFor } from '../core/wait.js';
import { taskRows } from '../memory/store.js';
import { causeOf, daysText, failuresByDay, failuresText, tally, yieldByDay, type Cause } from './cause.js';
import { dependabilityOf } from './dependability.js';
import { filedTask, freshStore } from './fixture.js';
import { fakeDone } from './completion-fixture.js';

it.each(['awaiting', 'failed'] as const)('keeps a historical %s goal interruption visible in dependability', (state) => {
  const store = freshStore();
  try {
    const goal = store.addGoal('isolated resumable work');
    if (!goal.ok) throw goal.error;
    const now = Date.now();
    const later = now + 3_600_000;
    store.updateGoal(goal.value, { state, fromStates: ['planning'], summary: 'can resume' });
    const read = store.goal(goal.value);
    if (!read.ok || read.value === null) throw new Error('goal not filed');
    const event: Stamped = { type: 'goal.dropped', goalId: goal.value, state, reason: 'can resume', seq: 1, at: now, repo: '' };
    // Today's row may have resumed later: reconstruct the earlier day from its persisted outcome.
    const row = { ...read.value, state: 'running', updatedAt: later + 1 };
    expect(dependabilityOf([], [row], [event], { start: now - 1, end: later, now: later })).toMatchObject({ held: state === 'awaiting' ? 1 : 0, stuck: 0 });
  } finally { store.close(); }
});

it('never counts a judged failed goal as stuck on later reporting days', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const store = freshStore();
  try {
    const at = new Date(2026, 10, 1, 12).getTime();
    vi.setSystemTime(at);
    const goal = store.addGoal('isolated work judged failed');
    if (!goal.ok) throw goal.error;
    const saved = store.writeRowEvent(
      { kind: 'goal', id: goal.value, expectedState: 'planning', patch: { state: 'failed', repo: '/r', summary: 'judgment failed' } },
      { type: 'goal.done', goalId: goal.value, state: 'failed', summary: 'judgment failed', done: 0, failed: 1, notes: 0, at, repo: '/r' },
      () => undefined,
    );
    if (!saved.ok) throw saved.error;
    const rows = store.goals();
    const events = store.recent(['goal.done'], 10);
    if (!rows.ok) throw rows.error;
    if (!events.ok) throw events.error;
    const days = yieldByDay([], events.value, { repo: '/r', now: new Date(2026, 10, 6, 12).getTime(), days: 3, goals: rows.value });
    expect(days).toHaveLength(3);
    expect(days.map((day) => day.dependability.stuck)).toEqual([0, 0, 0]);
  } finally { store.close(); vi.useRealTimers(); }
});

/** Every shape of ending the owner's own store held on 2026-10-01 (44 failed or blocked rows, read-only), with the
 *  cause a person reading it would name. */
const MINED: readonly (readonly [string, Cause])[] = [
  ['Codex Exec exited with code 1: Reading prompt from stdin...', 'vendor'],
  ['ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting', 'vendor'],
  ['worker threw: aborted', 'vendor'],
  ["You've hit your usage limit. Upgrade to Plus to continue, or try again at Sep 27th", 'quota'],
  ['failed at boot — its repo folder is gone from this machine (/Users/x/triage)', 'setup'],
  ['/tmp/x/notarepo is not a git repo — `git init`, or start briefy inside one', 'setup'],
  ['this was asked before the folder was a git project — type it again and briefy will set the project up first', 'setup'],
  ['failed at boot — Briefy writes its own site modules now; the sites repo is its notebook, not a repo of yours', 'setup'],
  ['killed by you while paused', 'stopped'],
  ['killed by you: stopped from the board', 'stopped'],
  ['worker returned no report or checkpoint', 'protocol'],
  ['verifier: checks failed', 'checks'],
  ['verifier: accept: WHEN the app is built … failed', 'checks'],
  ['blocked: #58 did not finish', 'blocked'],
  ['killed: 3488179 tokens spent: over the task budget', 'budget'],
  ['handed on near its task cap — its uncommitted work is kept as 12345678 on its branch', 'budget'],
  ['error_max_turns: Reached maximum number of turns (80)', 'budget'],
  ['held: 21113k tokens today, of a 20000k daily ceiling — /resume tomorrow', 'budget'],
  ['killed: test was green and has been red for 3 runs: ✗✓✓✗✗✗', 'flake'],
];

describe('causeOf', () => {
  it.each(MINED)('%s → %s', (message, cause) => {
    expect(causeOf(message)).toBe(cause);
  });
  it('a plan’s session limit, in its CLI’s own words, is quota (S128)', () => {
    expect(causeOf("You've hit your session limit · resets 5pm")).toBe('quota');
  });
  it('a message nobody has seen yet is other, never a guess', () => {
    expect(causeOf('the moon is out')).toBe('other');
  });
  it('a blocked row quoting its predecessor’s failure is blocked, not that failure', () => {
    expect(causeOf('blocked: #3 verifier: checks failed')).toBe('blocked');
  });
});

describe('tally', () => {
  it('counts by cause, most first', () => {
    expect(tally(['blocked: #1 did not finish', 'worker threw: aborted', 'blocked: #2 did not finish'])).toEqual([
      ['blocked', 2],
      ['vendor', 1],
    ]);
  });
});

describe('failuresText', () => {
  const filed = (store: ReturnType<typeof freshStore>, state: string, summary: string, repo = '/r'): void => {
    const id = store.addTask(summary, 'implement');
    if (!id.ok) throw id.error;
    const saved = state === 'done' ? fakeDone(store, id.value, { summary, repo }) : store.updateTask(id.value, { state, summary, repo });
    if (!saved.ok) throw saved.error;
  };
  it('counts this repo’s failed and blocked rows by cause, newest first', () => {
    const store = freshStore();
    filed(store, 'failed', 'worker threw: aborted');
    filed(store, 'blocked', 'blocked: #1 did not finish');
    filed(store, 'done', 'ok');
    filed(store, 'failed', 'worker threw: aborted', '/other');
    const [head, ...lines] = failuresText(taskRows(store), '/r').split('\n');
    expect(head).toBe('2 of 3 tasks ended badly — vendor 1 · blocked 1');
    expect(lines.map((l) => l.trim().split(' ')[1])).toEqual(expect.arrayContaining(['vendor', 'blocked']));
  });
  it('a repo with none says so', () => {
    const store = freshStore();
    filed(store, 'done', 'ok');
    expect(failuresText(taskRows(store), '/r')).toBe('no failed task in this repo (1 filed)');
  });
});

// The root-fix plan's daily number (step 0, 2026-10-22): its baseline, rebuilt from the owner's store read-only, was 154
// of 274 work tasks clean on 10-20..22, 69 stopped by a review, 58 of 82 review fixes merged.
describe('/failures days', () => {
  const DAY = 86_400_000;
  it('measures the owner’s dependability target from stored days, including steering and work cut by restarts', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = freshStore();
    let seq = 0;
    const at = (day: number, hour = 12, minute = 0): number => new Date(2026, 9, day, hour, minute).getTime();
    const keep = (event: Stamped): void => {
      const saved = store.appendEvent(event);
      if (!saved.ok) throw saved.error;
    };
    const stamp = (time: number, repo = '/r'): { readonly seq: number; readonly at: number; readonly repo: string } => ({ seq: (seq += 1), at: time, repo });
    try {
      keep({ type: 'daemon.up', since: at(21), ...stamp(at(21), '') });
      vi.setSystemTime(at(21));
      const predatesWeek = filedTask({ store }, 'already stranded before the displayed week', { repo: '/r', state: 'queued' });
      keep({ type: 'task.created', taskId: predatesWeek, brief: 'already stranded before the displayed week', compiled: null, ...stamp(at(21)) });
      vi.setSystemTime(at(26));
      const old = filedTask({ store }, 'work left without a next step', { repo: '/r', state: 'queued' });
      const finishedLater = filedTask({ store }, 'stranded before it eventually merged', { repo: '/r', state: 'queued' });
      keep({ type: 'task.created', taskId: finishedLater, brief: 'stranded before it eventually merged', compiled: null, ...stamp(at(26)) });
      const paused = filedTask({ store }, 'a pause with its next step', { repo: '/r', state: 'paused' });
      keep({ type: 'task.paused', taskId: paused, why: 'by you', lift: `/resume ${paused}`, ...stamp(at(26)) });
      const lost = filedTask({ store }, 'a review restarted later', { repo: '/r', state: 'merged', mode: 'review' });
      const goal = store.addGoal('a goal held for the owner');
      const stuck = store.addGoal('a goal without a next task');
      if (!goal.ok) throw goal.error;
      if (!stuck.ok) throw stuck.error;
      store.updateGoal(goal.value, { repo: '/r', state: 'awaiting', summary: 'choose a direction — /approve' });
      store.updateGoal(stuck.value, { repo: '/r', state: 'running' });
      keep({ type: 'task.failed', taskId: lost, message: 'ended: the daemon that asked for it is gone — what it was for is asked again', ...stamp(at(26)) });
      keep({ type: 'daemon.up', since: at(26), ...stamp(at(26), '') });
      keep({ type: 'daemon.up', since: at(26), ...stamp(at(27), '') });
      keep({ type: 'turn.started', turnId: 'earlier', kind: 'command', input: '/resume 1', ...stamp(at(26)) });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'main went red at abcdef12 (full) — healing it in #7', ...stamp(at(26)) });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'main went red at abcdef12 (full) — #7 already heals it', ...stamp(at(26, 13)) });

      vi.setSystemTime(at(28, 11, 29));
      filedTask({ store }, 'another stranded task', { repo: '/r', state: 'queued' });
      const waiting = filedTask({ store }, 'a typed capacity wait has a next step', { repo: '/r', state: 'queued' });
      keep({ type: 'task.alert', taskId: waiting, kind: 'no-start', detail: 'waiting for a slot', wait: waitFor.capacity(), ...stamp(at(28, 11, 29)) });
      filedTask({ store }, 'a worker with a next step', { repo: '/r', state: 'running', workerId: 'working' });
      filedTask({ store }, 'another repo stranded', { repo: '/other', state: 'queued' });
      vi.setSystemTime(at(28, 11, 30));
      filedTask({ store }, 'exactly thirty minutes is not over thirty', { repo: '/r', state: 'queued' });
      vi.setSystemTime(at(28));
      store.updateTask(predatesWeek, { state: 'merged' });
      keep({ type: 'task.merged', taskId: predatesWeek, branch: 'kept-before', files: [], auto: true, ...stamp(at(28)) });
      store.updateTask(finishedLater, { state: 'merged' });
      keep({ type: 'task.merged', taskId: finishedLater, branch: 'kept', files: [], auto: true, ...stamp(at(28)) });
      for (const [index, input] of ['/merge 1', '/resume 1 go on', '/switch 1 model', '/tell 1 keep it', '/remove 1'].entries()) {
        keep({ type: 'turn.started', turnId: `step-${String(index)}`, kind: 'command', input, ...(index === 0 ? {} : { from: 'briefy say' }), ...stamp(at(28)) });
      }
      keep({ type: 'turn.steered', turnId: 'steering', input: '/tell 1 use this', ...stamp(at(28)) });
      keep({ type: 'turn.started', turnId: 'event', kind: 'event', input: '/resume 1', ...stamp(at(28)) });
      keep({ type: 'turn.started', turnId: 'read', kind: 'command', input: '/failures days', ...stamp(at(28)) });
      keep({ type: 'turn.started', turnId: 'prefix', kind: 'command', input: '/mergeable 1', ...stamp(at(28)) });
      keep({ type: 'turn.started', turnId: 'elsewhere', kind: 'command', input: '/merge 1', ...stamp(at(28), '/other') });
      keep({ type: 'task.resumed', taskId: lost, ...stamp(at(28)) });
      keep({ type: 'task.failed', taskId: lost, message: 'interrupted', ...stamp(at(28)) });
      keep({ type: 'task.failed', taskId: lost, message: 'checks failed', ...stamp(at(28)) });
      keep({ type: 'task.failed', taskId: old, message: 'interrupted', ...stamp(at(28), '/other') });
      keep({ type: 'daemon.up', since: at(28, 11), ...stamp(at(28, 11), '') });
      keep({ type: 'daemon.up', since: at(28, 11), ...stamp(at(28), '/r') });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'main is red at fedcba98: full failed — /pr of a fix, or full-auto heals it', ...stamp(at(28)) });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'main went red at 12345678 (test) — healing it in #8', ...stamp(at(28)) });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'feat/x went red at 87654321 (full) — healing it in #9', ...stamp(at(28)) });
      keep({ type: 'task.alert', taskId: '', kind: 'declared', detail: 'main went red at 99999999 (full) — healing it in #10', ...stamp(at(28), '/other') });
      keep({ type: 'turn.started', turnId: 'future', kind: 'command', input: '/merge 1', ...stamp(at(32)) });

      const report = failuresByDay(store, '/r', at(28));
      const daily = report.split('\n').filter((line) => /^ {2}\d\d-\d\d {2}/u.test(line));
      expect(daily).toHaveLength(7);
      for (const line of daily.slice(0, 4)) expect(line).toContain('person steps 0 · work lost 0 · stuck >30m 1 · planned work held 0 · restarts 0 · main red full 0 stored');
      expect(daily.slice(4)).toEqual([
        expect.stringContaining('person steps 1 · work lost 1 · stuck >30m 4 · planned work held 1 · restarts 1 · main red full 1 stored'),
        expect.stringContaining('person steps 0 · work lost 0 · stuck >30m 4 · planned work held 1 · restarts 0 · main red full 0 stored'),
        expect.stringContaining('person steps 6 · work lost 1 · stuck >30m 3 · planned work held 1 · restarts 1 · main red full 1 stored'),
      ]);
      expect(report).toContain('target (owner 2026-10-28): 0 person steps and 0 work lost for 3 consecutive days');
      expect(report).toContain('today: 6 person steps, 1 work lost · 0/3 complete days · 3 days left; today is open');
      expect(report).toContain('unrecorded full runs are unknown');
      const empty = freshStore();
      expect(failuresByDay(empty, '/empty', at(28))).toContain('0/3 complete days · 3 days left; today is open');
      empty.close();

      for (const day of [29, 30, 31]) keep({ type: 'daemon.up', since: at(28, 11), ...stamp(at(day), '') });
      expect(failuresByDay(store, '/r', at(31))).toContain('today: 0 person steps, 0 work lost · 2/3 complete days · 1 day left; today is open');
    } finally {
      store.close();
      vi.useRealTimers();
    }
  });
  const STUCK_SETUP_MINUTE = 60_000;
  const STUCK_SETUP_T0 = new Date(2026, 9, 28, 9, 0).getTime();
  /** Fakes the clock at `STUCK_SETUP_T0`, lets `build` file rows and events against a fresh store, then reads
   *  `dependabilityOf`'s stuck count as of `now`. */
  const stuckCountAt = (now: number, build: (store: ReturnType<typeof freshStore>) => readonly Stamped[]): number => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(STUCK_SETUP_T0);
    const store = freshStore();
    try {
      const events = build(store);
      return dependabilityOf(taskRows(store), [], events, { start: STUCK_SETUP_T0, end: now + 1, now }).stuck;
    } finally {
      store.close();
      vi.useRealTimers();
    }
  };
  // Review of #2645, dependability.ts:67: `atEnd`'s fallback used `row.updatedAt` as the stranded interval's
  // start even when the row's state had not changed since the last known transition — so a non-state write
  // (`waiting`'s own `lastAction` patch, legs.ts:212) kept resetting the 30-minute clock.
  it('a queued task’s own lastAction update does not reset its stranded clock (dependability.ts:67)', () => {
    const stuck = stuckCountAt(STUCK_SETUP_T0 + 35 * STUCK_SETUP_MINUTE, (store) => {
      const id = filedTask({ store }, 'stuck behind a wait with no next step', { repo: '/r', state: 'queued' });
      const created: Stamped = { type: 'task.created', taskId: id, brief: 'stuck behind a wait with no next step', compiled: null, seq: 1, at: STUCK_SETUP_T0, repo: '/r' };
      // Mirrors `waiting`'s own side effect (legs.ts:212): only `lastAction` changes, the state stays `queued`.
      vi.setSystemTime(STUCK_SETUP_T0 + 10 * STUCK_SETUP_MINUTE);
      store.updateTask(id, { lastAction: 'waiting for a slot' });
      return [created];
    });
    expect(stuck).toBe(1);
  });
  // Review of #2645, dependability.ts:52: a typed-wait alert sets a row's `next` flag true, but a later alert
  // with no wait (legs.ts:213, `waiting` called with no typed wait) never cleared it back, so a task whose wait
  // had ended stayed excluded from the stuck count.
  it('a later alert with no wait clears the next step a typed wait once set (dependability.ts:52)', () => {
    const stuck = stuckCountAt(STUCK_SETUP_T0 + 40 * STUCK_SETUP_MINUTE, (store) => {
      const id = filedTask({ store }, 'a wait that has since ended', { repo: '/r', state: 'queued' });
      const created: Stamped = { type: 'task.created', taskId: id, brief: 'a wait that has since ended', compiled: null, seq: 1, at: STUCK_SETUP_T0, repo: '/r' };
      const typedWait: Stamped = { type: 'task.alert', taskId: id, kind: 'no-start', detail: 'waiting for a slot', wait: waitFor.capacity(), seq: 2, at: STUCK_SETUP_T0 + STUCK_SETUP_MINUTE, repo: '/r' };
      const endedWait: Stamped = { type: 'task.alert', taskId: id, kind: 'no-start', detail: 'waiting for a slot', seq: 3, at: STUCK_SETUP_T0 + 2 * STUCK_SETUP_MINUTE, repo: '/r' };
      return [created, typedWait, endedWait];
    });
    expect(stuck).toBe(1);
  });
  it('counts work that finished with no stop on the day it was filed, and the stops by cause', () => {
    const store = freshStore();
    const h = { store };
    const work = (state: string, brief = 'build it'): string => filedTask(h, brief, { state, repo: '/r' });
    let seq = 0;
    const on = (): { readonly seq: number; readonly at: number; readonly repo: string } => ({ seq: (seq += 1), at: Date.now(), repo: '/r' });
    const kept = (e: Stamped): void => {
      store.appendEvent(e);
    };
    const clean = work('merged');
    // An update's pause, Briefy's own words and the words a /resume carries stop nothing.
    kept({ type: 'task.paused', taskId: clean, why: 'for an update', lift: `/resume ${clean}`, ...on() });
    kept({ type: 'task.told', taskId: clean, text: 'spec', by: 'briefy', ...on() });
    kept({ type: 'task.told', taskId: clean, text: 'go on', atResume: true, ...on() });
    const reviewed = work('merged');
    kept({ type: 'task.reviewed', taskId: reviewed, reviewTaskId: '', adapter: 'a', blockers: 1, blocking: 1, fixTaskId: '', findings: [], ...on() });
    filedTask(h, 'fix what the review found', { state: 'merged', repo: '/r', reviewOf: reviewed });
    kept({ type: 'task.merged', taskId: reviewed, branch: 'b', files: [], auto: false, ...on() });
    const told = work('done');
    kept({ type: 'task.told', taskId: told, text: 'not that file', ...on() });
    const paused = work('merged');
    kept({ type: 'task.paused', taskId: paused, why: 'by you', lift: `/resume ${paused}`, ...on() });
    const heal = work('failed', 'Fix main: it is red at abcdef12 (after "x"). Make it green again');
    kept({ type: 'task.failed', taskId: heal, message: 'worker threw: aborted', ...on() });
    work('running');
    // Sent back by the merge queue (root-fix step 1): done, never merged — a stop.
    const sent = work('done');
    kept({ type: 'task.alert', taskId: sent, kind: 'queue-out', detail: 'the merge queue sent it back', ...on() });
    filedTask(h, 'another repo', { state: 'merged', repo: '/other' });
    expect(failuresByDay(store, '/r', Date.now()).split('\n').at(-2)).toMatch(
      / {2}\d\d-\d\d {2}14% clean \(1\/7\) · stopped: review 1 · failed 1 · paused 1 · told 1 · queue 1 · 2 not finished · review fixes 1 merged, 0 failed of 1 · fix-main 1 · landed 1 · person steps 0 · work lost 0\b/u,
    );
    // Filed the day before, it is that day's.
    const rows = taskRows(store).map((r) => (r.id === clean ? { ...r, at: r.at - DAY } : r));
    const [before, today] = yieldByDay(rows, [], { repo: '/r', now: Date.now(), days: 2 });
    expect([before?.clean, before?.work, today?.work]).toEqual([1, 1, 6]);
    expect(daysText(yieldByDay([], [], { repo: '/r', now: Date.now(), days: 1 }))).toMatch(/ {2}\d\d-\d\d {2}nothing filed · landed 0 · person steps 0 · work lost 0\b/u);
  });
});
