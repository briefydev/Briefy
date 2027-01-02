import { expect, it, onTestFinished, vi } from 'vitest';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { openDb } from '../memory/db.js';
import { forRepo } from '../memory/store-repo.js';
import { rewind } from '../memory/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { stopToClear } from '../memory/held.js';
import { freshStore, recording } from './fixture.js';
import { afterRestart, goOn } from './restart.js';
import { nativeSessionAuthority } from './native-authority.js';
import type { OwnerResume } from '../tools/types.js';
import { clearStoppedTask, finishTaskStop, requestTaskStop, resumeTaskRow, resumeWithWords, taskStopReason } from './task-stop.js';

const setup = (path?: string) => {
  const store = freshStore(path);
  let closed = false;
  const close = (): void => { if (!closed) { closed = true; store.close(); } };
  onTestFinished(close);
  const { bus, seen } = recording();
  const task = store.addTask('keep this work', 'implement');
  if (!task.ok) throw task.error;
  const row = () => { const found = store.task(task.value); if (!found.ok || found.value === null) throw new Error('task missing'); return found.value; };
  return { store, bus, seen, id: task.value, row, close };
};

it('keeps committed stop through reopening and excludes it from automatic restart work', async () => {
  const path = join(await tempDir(), 'stop.sqlite');
  const s = setup(path);
  s.store.updateTask(s.id, { repo: '/r', state: 'running', base: 'base' });
  expect(requestTaskStop(s, s.row(), 'stop from board', 'user').ok).toBe(true);
  expect(s.seen.filter((e) => e.type === 'task.alert' && e.kind === 'kill')).toHaveLength(1);
  s.close();
  const reopened = freshStore(path);
  try {
    expect(reopened.task(s.id)).toMatchObject({ value: { stopReason: 'stop from board', stopBy: 'user', stopRevision: 1 } });
    const found = afterRestart(reopened, s.bus, '/r', {});
    expect([found.cut, found.queued, found.refiled]).toEqual([[], [], []]);
    const resumed = vi.fn(() => Promise.resolve(undefined));
    const recovery = goOn(found, { store: reopened, bus: s.bus, resume: resumed, updated: [] });
    recovery.stop();
    expect(resumed).not.toHaveBeenCalled();
    expect(nativeSessionAuthority(reopened, s.id).ok).toBe(false);
    expect(resumeTaskRow({ store: reopened, bus: s.bus }, s.id).ok).toBe(false);
  } finally { reopened.close(); }
});

it('refuses a stale explicit resume after a newer stop and permits the current generation', () => {
  const s = setup();
  expect(requestTaskStop(s, s.row(), 'first stop', 'user').ok).toBe(true);
  const first = s.row().stopRevision;
  expect(requestTaskStop(s, s.row(), 'newer stop', 'goal').ok).toBe(true);
  expect(resumeTaskRow(s, s.id, first).ok).toBe(false);
  expect(s.row()).toMatchObject({ stopRevision: 2, stopReason: 'newer stop', stopBy: 'goal' });
  expect(resumeTaskRow(s, s.id, 2).ok).toBe(true);
  expect([s.row().stopReason, s.row().stopBy]).toEqual([undefined, undefined]);
  expect(s.row().stopRevision).toBe(3);
  expect(taskStopReason(s.store, s.id)).toBe('');
  expect(s.seen.filter((e) => e.type === 'task.resumed')).toHaveLength(1);
});


// The resume's stop clear queues the row; the runner's requeue after it moves nothing, unless a stop came between.
it('moves a stopped row once at its resume, keeps a stop that comes before the runner requeues it, and queues one a closing run took out', () => {
  const s = setup();
  expect(requestTaskStop(s, s.row(), 'stopped from the board', 'user').ok).toBe(true);
  const cleared = stopToClear(s.row());
  expect(resumeWithWords(s, ok(s.row()), { text: '', ownerResume: true }).ok).toBe(true);
  expect([resumeTaskRow(s, s.id, cleared).ok, s.row().state, s.seen.filter((e) => e.type === 'task.resumed').length]).toEqual([true, 'queued', 1]);
  const next = setup();
  expect(requestTaskStop(next, next.row(), 'stopped from the board', 'user').ok).toBe(true);
  const clearedNext = stopToClear(next.row());
  expect(resumeWithWords(next, ok(next.row()), { text: '', ownerResume: true }).ok).toBe(true);
  expect(requestTaskStop(next, next.row(), 'stopped again', 'user').ok).toBe(true);
  expect([resumeTaskRow(next, next.id, clearedNext).ok, next.row().stopReason, next.seen.filter((e) => e.type === 'task.resumed').length]).toEqual([false, 'stopped again', 1]);
  // A closing run wrote the row out of the queue after the clear: the requeue moves it back, as a resume always did.
  const closed = setup();
  expect(requestTaskStop(closed, closed.row(), 'stopped from the board', 'user').ok).toBe(true);
  const clearedClosed = stopToClear(closed.row());
  expect(resumeWithWords(closed, ok(closed.row()), { text: '', ownerResume: true }).ok).toBe(true);
  expect(closed.store.updateTask(closed.id, { state: 'paused', summary: 'paused at its checkpoint' }).ok).toBe(true);
  expect([resumeTaskRow(closed, closed.id, clearedClosed).ok, closed.row().state]).toEqual([true, 'queued']);
});

it('requires the user-facing resume and refuses its stale task snapshot', () => {
  const s = setup();
  requestTaskStop(s, s.row(), 'first stop', 'user');
  const snapshot = s.row();
  expect(clearStoppedTask(s, snapshot).ok).toBe(false);
  requestTaskStop(s, s.row(), 'newer stop', 'user');
  expect(clearStoppedTask(s, snapshot, true).ok).toBe(false);
  expect(taskStopReason(s.store, s.id)).toContain('newer stop');
  expect(clearStoppedTask(s, s.row(), true).ok).toBe(true);
  expect(taskStopReason(s.store, s.id)).toBe('');
});

/** The admission as a resume with no words meets it. */
const admitted = (s: ReturnType<typeof setup>, words: Omit<Parameters<typeof resumeWithWords>[2], 'text'>): ReturnType<typeof resumeWithWords> => resumeWithWords(s, ok(s.row()), { text: '', ...words });
/** Where the row stands after it: its hold, its stop, its state. */
const standing = (s: ReturnType<typeof setup>): readonly unknown[] => [s.row().heldBy, taskStopReason(s.store, s.id), s.row().state];
/** Whether a resume with this authority went on, and where the row stands after it; `CARRIED_ON`: queued, unheld, unstopped. */
const resumedWith = (s: ReturnType<typeof setup>, ownerResume: OwnerResume): readonly unknown[] => [admitted(s, { ownerResume }).ok, ...standing(s)];
const CARRIED_ON = [true, undefined, '', 'queued'];
/** A task the user paused. */
const pausedByTheUser = (): ReturnType<typeof setup> => {
  const s = setup();
  s.store.updateTask(s.id, { state: 'paused', summary: 'paused by you; /resume to continue', heldBy: 'user' });
  return s;
};

// A resume without the user's authority was answered as if it ran, and a stop beside a hold could never be cleared.
it('refuses a resume without the user’s authority on their pause, and lifts a stop and a hold on one row together', () => {
  const s = pausedByTheUser();
  // Refused in words, for every caller; the value a card asks from is read apart (`held.ts refusedResume`).
  expect(admitted(s, { by: 'briefy' })).toEqual(err(`#${s.id} was paused by the user; /resume ${s.id} carries it on`));
  expect([s.row().heldBy, resumeTaskRow(s, s.id).ok]).toEqual(['user', false]);
  // The daemon ended between the stop's request and its kill: the paused row holds both.
  expect(requestTaskStop(s, s.row(), 'stopped from the board', 'user').ok).toBe(true);
  expect(admitted(s, { ownerResume: 'hold' })).toEqual(err(`#${s.id} was stopped by the user; /resume ${s.id} carries it on`));
  expect(standing(s)).toEqual(['user', 'stopped by you: stopped from the board', 'paused']);
  expect(resumedWith(s, true)).toEqual(CARRIED_ON);
});

// The chat's resume on a turn the user's typed line opened is theirs for a pause, never for a stop.
it('lifts the user’s pause at a resume their typed line asked for', () => {
  const s = pausedByTheUser();
  expect(admitted(s, { ownerResume: 'hold' }).ok).toBe(true);
  expect([s.row().heldBy, resumeTaskRow(s, s.id).ok, s.row().state]).toEqual([undefined, true, 'queued']);
});

// The card's yes is the user's for the stop and the pause it named, and for nothing they did after it was raised.
it('lifts on the card’s yes only the stop and the pause the card asked about', () => {
  const s = pausedByTheUser();
  expect(requestTaskStop(s, s.row(), 'stopped from the board', 'user').ok).toBe(true);
  const asked = { stop: 1, hold: 1 };
  // Resumed and paused again while the card was up: the card's counts no longer name the hold that stands.
  expect(s.store.updateTask(s.id, { heldBy: '' }).ok && s.store.updateTask(s.id, { heldBy: 'user' }).ok).toBe(true);
  expect(admitted(s, { ownerResume: asked })).toEqual(err(`#${s.id} was paused or stopped again since that card; /resume ${s.id} carries it on`));
  expect([...standing(s), s.row().heldRevision]).toEqual(['user', 'stopped by you: stopped from the board', 'paused', 3]);
  // The counts of the hold that stands: the yes the user gave on a card raised for it.
  expect(resumedWith(s, { stop: 1, hold: 3 })).toEqual(CARRIED_ON);
});

it('rolls a failed stop event back with its row and denies starts through another repo view', async () => {
  const path = join(await tempDir(), 'stop-failure.sqlite');
  const s = setup(path);
  s.store.updateTask(s.id, { repo: '/r' });
  const raw = openDb(path);
  raw.exec("CREATE TRIGGER reject_stop BEFORE INSERT ON events WHEN NEW.type = 'task.alert' BEGIN SELECT RAISE(ABORT, 'disk unavailable'); END");
  const view = forRepo(s.store, '/r');
  expect(requestTaskStop({ store: view, bus: s.bus }, s.row(), 'stop now', 'user').ok).toBe(false);
  expect(s.row().stopReason).toBeUndefined();
  expect(s.seen).toHaveLength(0);
  expect(taskStopReason(s.store, s.id)).toContain('stop could not be saved');
  expect(nativeSessionAuthority(view, s.id).ok).toBe(false);
  expect(resumeTaskRow(s, s.id).ok).toBe(false);
  raw.exec('DROP TRIGGER reject_stop');
  raw.close();
  const refused = resumeTaskRow(s, s.id, 0);
  expect(refused.ok).toBe(false);
  expect(refused.ok ? '' : refused.error.message).toContain('retry stop');
  expect(taskStopReason(view, s.id)).toContain('stop could not be saved');
  expect(requestTaskStop(s, s.row(), 'saved after recovery', 'user').ok).toBe(true);
  expect(resumeTaskRow(s, s.id, 1).ok).toBe(true);
  expect(taskStopReason(view, s.id)).toBe('');
});

it('preserves a stop when its explicit resume commit fails', () => {
  const s = setup();
  requestTaskStop(s, s.row(), 'stop now', 'user');
  const write = vi.spyOn(s.store, 'writeRowEvent').mockReturnValue(err(new Error('resume commit failed')));
  expect(resumeTaskRow(s, s.id, 1).ok).toBe(false);
  expect(s.row()).toMatchObject({ stopRevision: 1, stopReason: 'stop now' });
  write.mockRestore();
});

it('migrates an old task without inventing historical stop authority', async () => {
  const path = join(await tempDir(), 'old-stop.sqlite');
  const s = setup(path);
  s.close();
  const raw = openDb(path);
  rewind(raw, 56);
  raw.close();
  const migrated = freshStore(path);
  try {
    expect(taskStopReason(migrated, s.id)).toBe('');
    expect(migrated.task(s.id)).toMatchObject({ value: { id: s.id } });
  } finally { migrated.close(); }
});


it('still contains every immediate path when durable stop and first cleanup fail', () => {
  const cancel = vi.fn(), withdraw = vi.fn(), interrupt = vi.fn();
  const stop = vi.fn(() => { throw new Error('first cleanup failed'); });
  const result = finishTaskStop(err(new Error('stop commit failed')), stop, [cancel, withdraw, interrupt]);
  expect(result).toEqual(err('stop commit failed'));
  expect([stop.mock.calls.length, cancel.mock.calls.length, withdraw.mock.calls.length, interrupt.mock.calls.length]).toEqual([1, 1, 1, 1]);
});

it('rejects automatic recovery captured before a stop followed by explicit resume', () => {
  const s = setup();
  requestTaskStop(s, s.row(), 'stop now', 'user');
  expect(resumeTaskRow(s, s.id, 1).ok).toBe(true);
  expect(resumeTaskRow(s, s.id, undefined, 0).ok).toBe(false);
  expect(taskStopReason(s.store, s.id, 0)).toContain('stop authority changed');
  expect(s.row()).toMatchObject({ stopRevision: 2 });
});
