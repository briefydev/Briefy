// Whose pause holds work, kept on the row: written where the pause is asked, lifted only by the user's own resume, and
// read by every road that would put the work back to work.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { openedAt as opened, rewind } from './fixture.js';
import { heldByUser, heldSaid, pausedByUser, refusedResume } from './held.js';
import { STOPPED_BY_BRIEFY } from '../core/words.js';
import type { Store } from './store.js';

const task = (store: Store, id: string, patch: Parameters<Store['updateTask']>[1]): void => {
  store.ensureTask(id, 'b', '');
  const saved = store.updateTask(id, patch);
  if (!saved.ok) throw saved.error;
};
const goal = (store: Store, patch: Parameters<Store['updateGoal']>[1]): string => {
  const id = store.addGoal('ship it');
  if (!id.ok) throw id.error;
  const saved = store.updateGoal(id.value, patch);
  if (!saved.ok) throw saved.error;
  return id.value;
};
const heldOf = (store: Store, id: string): string | undefined => {
  const row = id.startsWith('g') ? store.goal(id) : store.task(id);
  return row.ok ? row.value?.heldBy : 'unread';
};
/** A running task's pause: the worker takes it at its next checkpoint, so no row is written yet. */
const running = (store: Store, id: string): Parameters<typeof pausedByUser>[2] => ({ pause: () => ok(`task #${id} pauses at next checkpoint`), onRow: () => store.updateTask(id, { heldBy: 'user' }) });

describe('whose pause holds work', () => {
  it('marks the rows an older store left paused by the user, and no pause Briefy made', async () => {
    const path = join(await tempDir(), 'held.sqlite');
    const made = opened(path);
    task(made, '1', { state: 'paused', summary: 'paused by you; /resume to continue' });
    task(made, '2', { state: 'paused', summary: 'paused by you; only your own new request continues it' });
    task(made, '3', { state: 'paused', summary: 'paused — the selected route refused more usage; /resume to continue' });
    task(made, '4', { state: 'paused', summary: 'paused with goal g1; /resume to continue' });
    task(made, '12', { state: 'paused', summary: 'paused by you; /resume to continue', room: 'session-1' });
    const yours = goal(made, { state: 'awaiting', summary: 'paused by you — /resume g1 to carry on' });
    const tokens = goal(made, { state: 'awaiting', summary: 'paused at its token pause: 351.0M tokens of its 350.0M pause — /resume g2 to carry on' });
    const parks = goal(made, { state: 'awaiting', summary: 'paused this goal: the day’s ceiling' });
    made.close();
    const old = openDb(path);
    rewind(old, 76);
    old.close();
    const upgraded = opened(path);
    try {
      expect(['1', '2', '3', '4', '12', yours, tokens, parks].map((id) => heldOf(upgraded, id))).toEqual(['user', 'user', undefined, undefined, undefined, 'user', 'user', undefined]);
    } finally { upgraded.close(); }
  });

  it('puts a task the user paused back to work only in the write that lifts the hold', () => {
    const store = opened();
    task(store, '5', { state: 'paused', summary: 'paused by you; /resume to continue', heldBy: 'user' });
    // Quota's end, sign-in, a restart, a relaunch, a goal's advance: each requeues without lifting it.
    expect(store.updateTask('5', { state: 'queued', fromStates: ['paused'] })).toMatchObject({ ok: false, error: { message: 'task #5 is paused by you; only your /resume 5 carries it on' } });
    expect([store.task('5'), heldOf(store, '5')]).toMatchObject([{ value: { state: 'paused' } }, 'user']);
    expect(store.updateTask('5', { state: 'queued', fromStates: ['paused'], heldBy: '' }).ok).toBe(true);
    expect([heldOf(store, '5'), heldByUser(store, '5')]).toEqual([undefined, null]);
  });

  it('keeps a pause asked of a running task through its run and a restart, and lets its end take it away', () => {
    const store = opened();
    task(store, '6', { state: 'running' });
    const asked = pausedByUser(store, '6', running(store, '6'));
    expect([asked, heldOf(store, '6')]).toEqual([ok('task #6 pauses at next checkpoint'), 'user']);
    // The run goes on writing its state; the daemon restarts before the pause lands, and the restart leaves it paused.
    expect(store.updateTask('6', { state: 'verifying', fromStates: ['running'] }).ok).toBe(true);
    expect(store.updateTask('6', { state: 'paused', fromStates: ['verifying'], summary: 'paused by a restart; /resume to continue' }).ok).toBe(true);
    expect([store.updateTask('6', { state: 'queued', fromStates: ['paused'] }).ok, heldByUser(store, '6')]).toEqual([false, { what: 'paused' }]);
    task(store, '7', { state: 'running' });
    pausedByUser(store, '7', running(store, '7'));
    expect(store.updateTask('7', { state: 'failed', fromStates: ['running'] }).ok).toBe(true);
    expect(heldOf(store, '7')).toBeUndefined();
  });

  it('makes a pause Briefy took the user’s when the user pauses it, and keeps no pause that was refused', () => {
    const store = opened();
    task(store, '8', { state: 'paused', summary: 'paused — the vendor refused its login; /resume to continue' });
    let asked = false;
    expect(pausedByUser(store, '8', { pause: () => { asked = true; return ok(''); }, onRow: () => store.updateTask('8', { summary: 'paused by you', heldBy: 'user' }) })).toEqual(ok('task #8 stays paused until you /resume 8'));
    expect([asked, heldByUser(store, '8'), store.task('8')]).toMatchObject([false, { what: 'paused' }, { value: { summary: 'paused by you' } }]);
    // An agent's terminal: its pause closes the CLI and holds nothing, running or paused for an update.
    for (const [id, state, summary] of [['13', 'running', ''], ['14', 'paused', 'paused for an update; /resume to continue']] as const) {
      task(store, id, { state, summary, room: `session-${id}` });
      const closed: string[] = [];
      expect(pausedByUser(store, id, { pause: () => { closed.push(id); return ok(`#${id}'s CLI is closing`); }, onRow: () => err(new Error('not a row to hold')) })).toEqual(ok(`#${id}'s CLI is closing`));
      expect([closed, heldOf(store, id), heldByUser(store, id)]).toEqual([[id], undefined, null]);
    }
    task(store, '9', { state: 'running' });
    expect(pausedByUser(store, '9', { pause: () => err('task #9 is not running'), onRow: () => ok(undefined) })).toEqual(err('task #9 is not running'));
    expect(heldOf(store, '9')).toBeUndefined();
  });

  it('holds a goal the user paused, and each task of it, until the user resumes the goal; the chat’s own pause is Briefy’s', () => {
    const store = opened();
    const g = goal(store, { state: 'awaiting', summary: 'paused by you — /resume g1 to carry on', heldBy: 'user' });
    task(store, '10', { goalId: g, state: 'paused', summary: `paused with goal ${g}; /resume to continue` });
    task(store, '11', { stopRevision: 1, stopReason: 'stopped from the board' });
    expect([heldByUser(store, g), heldByUser(store, '10'), heldByUser(store, '11')]).toEqual([{ what: 'paused' }, { what: 'goal paused', goalId: g }, { what: 'stopped', revision: 1, reason: 'stopped from the board' }]);
    expect(store.updateGoal(g, { state: 'running', fromStates: ['awaiting'] })).toMatchObject({ ok: false, error: { message: `${g} is paused by you; only your /resume ${g} carries it on` } });
    expect([store.updateGoal(g, { state: 'running', fromStates: ['awaiting'], heldBy: '' }).ok, heldByUser(store, '10')]).toEqual([true, null]);
    const chat = goal(store, { state: 'awaiting', summary: 'paused by the chat — /resume g2 to carry on', heldBy: 'briefy' });
    task(store, '12', { goalId: chat, state: 'paused', summary: `paused with goal ${chat}; /resume to continue` });
    expect([heldByUser(store, chat), heldByUser(store, '12'), store.updateGoal(chat, { state: 'running', fromStates: ['awaiting'] }).ok]).toEqual([null, null, true]);
  });
});

// A card raised on one pause must not lift the next: the row counts each write of its hold.
describe('the count of the hold’s writes', () => {
  it('counts each set and lift of the hold, in the same write, and nothing else', () => {
    const store = opened(), count = (id: string): number | undefined => {
      const row = id.startsWith('g') ? store.goal(id) : store.task(id);
      return row.ok ? row.value?.heldRevision : -1;
    };
    task(store, '20', { state: 'queued' });
    expect(count('20')).toBeUndefined();
    task(store, '20', { state: 'paused', heldBy: 'user' });
    task(store, '20', { summary: 'paused by you; /resume to continue' });
    expect(count('20')).toBe(1);
    task(store, '20', { state: 'queued', heldBy: '' });
    task(store, '20', { state: 'paused', heldBy: 'user' });
    expect(count('20')).toBe(3);
    // An end takes the hold away without being a write of it.
    task(store, '20', { state: 'failed' });
    expect([heldOf(store, '20'), count('20')]).toEqual([undefined, 3]);
    const g = goal(store, { state: 'awaiting', heldBy: 'user' });
    expect(count(g)).toBe(1);
  });
});

// A stop Briefy made is never said as the user's, in the words that say what holds a task, as on its card.
it('says a stop Briefy made as Briefy’s, and a stop the user made as theirs', () => {
  const store = opened(), briefys = `${STOPPED_BY_BRIEFY}: its work landed without it`;
  task(store, '30', { stopRevision: 1, stopReason: 'stopped from the board' });
  task(store, '31', { stopRevision: 1, stopReason: briefys });
  const said = (id: string): string => { const held = heldByUser(store, id); return held === null ? '' : heldSaid(held, id); };
  expect([said('30'), said('31')]).toEqual(['#30 was stopped by the user; /resume 30 carries it on', `#31 was ${briefys}; /resume 31 carries it on`]);
});

// What a card asks from: the stop or pause a resume with this authority meets, counted as the row counts them.
it('gives a card the hold a resume would meet, and words for what no card lifts', () => {
  const store = opened(), row = (id: string) => { const read = store.task(id); if (!read.ok || read.value === null) throw new Error(`no task #${id}`); return read.value; };
  task(store, '40', { state: 'paused', heldBy: 'user' });
  task(store, '41', { stopRevision: 1, stopReason: 'stopped from the board' });
  const g = goal(store, { state: 'awaiting', heldBy: 'user' });
  task(store, '42', { goalId: g, state: 'paused' });
  expect([refusedResume(store, row('40')), refusedResume(store, row('40'), 'hold'), refusedResume(store, row('41'), 'hold'), refusedResume(store, row('42'))]).toEqual([
    { act: 'resume', id: '40', revision: { stop: 0, hold: 1 }, said: '#40 was paused by the user; /resume 40 carries it on' },
    null,
    { act: 'resume', id: '41', revision: { stop: 1, hold: 0 }, said: '#41 was stopped by the user; /resume 41 carries it on' },
    `#42 is a task of ${g}, which the user paused; /resume ${g} carries it on`,
  ]);
});
