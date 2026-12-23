// An update that cuts no agent (task row 128): each task a worker runs is asked once to pause at its checkpoint, and the
// daemon stops only once no task runs, no room is mid-turn and no chat turn is answering.
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import type { Machine } from '../core/limits.js';
import { err, ok } from '../core/result.js';
import { createSemaphore } from '../core/semaphore.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { tempDir, until } from '../workers/fixture.js';
import { taskIn } from '../memory/store.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { createAsker } from './ask.js';
import { filedTask, freshStore, NO_DOORS, NO_QUOTA, recording } from './fixture.js';
import { createGate } from './gate.js';
import { queuedAgain } from './goal-waits.js';
import { pausedOutcome } from './legs.js';
import { createFleet } from './limits.js';
import { createPressure } from './pressure.js';
import { afterRestart, goOn, pausedForUpdate } from './restart.js';
import { exitCodeAtStop, HELD_FOR_CARD, safeUpdate, UPDATE_SAID, waitEnds } from './safe-update.js';
import { keptLines } from './turn-join.js';
import { fakeDone } from './completion-fixture.js';
import { createLeaving } from './update-leave.js';
import { reportSchema } from '../workers/report.js';
import { writeFile } from 'node:fs/promises';

/** Stated, so the machine's own ceiling never decides a number here. */
const ROOMY: Machine = { totalBytes: 2048 * 1_048_576, cores: 32 };
const EVERY_MS = 10;
const QUIET_MS = 100;
const WAIT_MS = 2000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('an update that cuts no agent (task row 128)', () => {
  it('pauses each worker once and stops only once no task runs, no room works and no chat answers', async () => {
    const store = freshStore();
    const running = filedTask({ store }, 'add a README', { state: 'running' });
    filedTask({ store }, 'a room', { state: 'running', room: 'session-1' });
    const paused: string[] = [];
    let roomsWork = true;
    let chatting = false;
    let taken: readonly string[] = [];
    let stopped = 0;
    const tasks = {
      pause: (taskId: string, why?: string) => {
        paused.push(`${taskId} ${why ?? ''}`);
        return ok('pauses at its next checkpoint');
      },
      roomsAtWork: () => roomsWork,
    };
    const bus = createBus();
    const update = safeUpdate({ all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks }], chatting: () => chatting, taken: () => taken, stop: () => (stopped += 1), everyMs: EVERY_MS });
    // It says what it waits on (S143): the task a worker runs and the room mid-turn.
    expect(await update.request()).toBe(`${UPDATE_SAID} — waiting on task #${running}, a room in /repo mid-turn · ${waitEnds({})}`);
    // The room's row is never paused: it comes back on its own session.
    expect(paused).toEqual([`${running} ${FOR_AN_UPDATE}`]);
    store.updateTask(running, { state: 'paused' });
    await sleep(QUIET_MS);
    expect(stopped).toBe(0);
    roomsWork = false;
    chatting = true;
    await sleep(QUIET_MS);
    expect(stopped).toBe(0);
    // A `/merge` answered as taken and still running holds it too, named (2026-10-28: a restart cut one with no word).
    [chatting, taken] = [false, ['/merge g5']];
    await sleep(QUIET_MS);
    expect([stopped, update.survey().named]).toEqual([0, ['/merge g5']]);
    taken = [];
    expect(await until(() => stopped === 1, WAIT_MS)).toBe(true);
    // Asked again, nothing new is asked of anyone.
    await update.request();
    await sleep(QUIET_MS);
    expect([paused.length, stopped]).toEqual([1, 1]);
  });

  it('lets planners, goal judges and short reviews finish before restarting, even past the rolling deadline', async () => {
    vi.useFakeTimers();
    const store = freshStore();
    const { bus, seen } = recording(store);
    const jobs = [
      { brief: 'Read the code and plan goal g1', mode: 'investigate' },
      { brief: 'Review goal g1 against its Done when', mode: 'review' },
      { brief: `Review the change\n\n${SHORT_REVIEW} Return findings.`, mode: 'review' },
    ].map(({ brief, mode }) => filedTask({ store }, brief, { mode, state: 'running', workerId: 'worker-1' }));
    const paused: string[] = [];
    const left: string[] = [];
    let stopped = 0;
    const update = safeUpdate({
      all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks: {
        pause: (id: string) => {
          paused.push(id);
          store.updateTask(id, { state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE) });
          return ok('paused for update');
        },
        leaveForUpdate: (id: string) => {
          left.push(id);
          store.updateTask(id, { state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE) });
          return Promise.resolve();
        },
      } }],
      chatting: () => false, stop: () => { stopped += 1; }, everyMs: EVERY_MS, deadlineMs: QUIET_MS,
    });
    try {
      expect(await update.request()).toContain(`waiting on ${jobs.map((id) => `task #${id}`).join(', ')}`);
      await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
      expect({ paused, left, stopped }).toEqual({ paused: [], left: [], stopped: 0 });
      for (const [index, id] of jobs.entries()) {
        expect(taskIn(store, id)?.state).toBe('running');
        expect(fakeDone(store, id, { summary: 'finished its original request' }, bus).ok).toBe(true);
        await vi.advanceTimersByTimeAsync(EVERY_MS);
        expect(stopped).toBe(index === jobs.length - 1 ? 1 : 0);
      }
      afterRestart(store, bus, '/repo', undefined);
      expect(jobs.map((id) => taskIn(store, id)?.state)).toEqual(['done', 'done', 'done']);
      expect(seen.filter((e) => e.type === 'task.failed')).toEqual([]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      store.close();
    }
  });

  it.each(['chat', 'taken'] as const)('finishes a %s request past the rolling deadline and keeps its one answer across restart', async (kind) => {
    const db = join(await tempDir(), 'request-update.sqlite');
    const store = freshStore(db);
    const { bus } = recording(store);
    const working = filedTask({ store }, 'finish a resumable implementation', { state: 'running' });
    const ref = 'pr-before-restart';
    const input = kind === 'chat' ? '/pr 4119' : '/merge g5';
    const reply = kind === 'chat' ? 'Opened https://example.com/pull/62' : 'Merged g5';
    const film = Promise.withResolvers<undefined>();
    const publish = vi.fn(() => Promise.resolve(ok({ text: reply })));
    const answered = vi.spyOn(store, 'answerRequest');
    let running = true;
    let stopped = 0;
    const lines = keptLines({ store, repo: '/repo' });
    const answer = lines.run({ ref, input }, undefined, async () => {
      try {
        await film.promise;
        return await publish();
      } finally { running = false; }
    });
    const left: string[] = [];
    const update = safeUpdate({
      all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks: {
        pause: () => ok('writing its checkpoint'),
        leaveForUpdate: (id: string) => {
          left.push(id);
          store.updateTask(id, { state: 'paused' });
          return Promise.resolve();
        },
      } }],
      chatting: () => kind === 'chat' && running,
      taken: () => kind === 'taken' && running ? [input] : [],
      stop: () => { stopped += 1; },
      everyMs: EVERY_MS, deadlineMs: QUIET_MS,
    });
    vi.useFakeTimers();
    try {
      await update.request();
      await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
      expect(left).toEqual([working]);
      expect({ stopped, published: publish.mock.calls.length, answers: answered.mock.calls.length })
        .toEqual({ stopped: 0, published: 0, answers: 0 });
      expect(update.survey().named).toEqual([kind === 'chat' ? 'a chat turn' : input]);
      film.resolve(undefined);
      expect(await answer).toEqual(ok({ text: reply }));
      await vi.advanceTimersByTimeAsync(EVERY_MS * 2);
      expect(stopped).toBe(1);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledExactlyOnceWith('/repo', ref, JSON.stringify(ok({ text: reply })));
    } finally {
      film.resolve(undefined);
      await answer;
      vi.clearAllTimers();
      vi.useRealTimers();
      store.close();
    }
    const next = freshStore(db);
    try {
      const retried = keptLines({ store: next, repo: '/repo' });
      expect(await retried.join(ref)).toEqual(ok({ text: reply }));
      expect(await retried.run({ ref, input }, undefined, publish)).toEqual(ok({ text: reply }));
      expect(publish).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledTimes(1);
    } finally { next.close(); }
  });

  it('holds a start asked for while it waits, names the task and card it waits on, and leaves the held one to the next daemon (S107, S143)', async () => {
    const db = join(await tempDir(), 'update.sqlite');
    const store = freshStore(db);
    const bus = createBus();
    const asker = createAsker(bus);
    const working = filedTask({ store }, 'add a README', { state: 'running' });
    void asker.ask('Allow npm install?', ['yes', 'no'], { taskId: working, stopsWithTask: true });
    // The daemon's one queue, wired as `bootShared` wires it: pressure under the fleet's caps.
    const pressure = createPressure({ bus });
    const fleet = createFleet({ global: () => ({ workers: 2 }), machine: ROOMY, pressure: pressure.admission });
    const slots = createSemaphore(fleet.caps);
    const gate = createGate({ store, bus, slots, quota: NO_QUOTA, repo: '/repo', limits: () => fleet.of('/repo'), holds: fleet.holds, assign: { rank: () => [] }, slowed: fleet.slowed, doors: NO_DOORS });
    await slots.take(working, '/repo');
    let stopped = 0;
    const tasks = { pause: () => ok('pauses at its next checkpoint'), roomsAtWork: () => false };
    const update = safeUpdate({ all: () => [{ folder: '/repo', store, bus, asker, tasks }], chatting: () => false, stop: () => {
      // Shutdown frees a worker's slot: the gate restamps its waiters after handOn marked them for the update.
      gate.freeSlot(working);
      stopped += 1;
    }, everyMs: EVERY_MS, starts: { hold: pressure.hold, waiting: (id) => slots.positionOf(id) > 0 } });
    const said = await update.request();
    const asked = filedTask({ store }, 'fix the footer', { state: 'queued' });
    const started: string[] = [];
    void gate.slotFor({ taskId: asked, mode: 'implement' }).then(() => started.push(asked));
    await sleep(QUIET_MS);
    // Held, and its row says what holds it: the task the restart waits on, and that task's card.
    expect([started, stopped]).toEqual([[], 0]);
    expect(said).toContain(`task #${working} on card "Allow npm install?"`);
    expect(fleet.slowed()).toContain(`task #${working} on card "Allow npm install?"`);
    store.updateTask(working, { state: 'paused' });
    expect(await until(() => stopped === 1, WAIT_MS)).toBe(true);
    // Shutdown restamping preserves the update pause; only the next daemon's explicit resume requeues it.
    expect(started).toEqual([]);
    expect(taskIn(store, asked)).toMatchObject({ state: 'paused', workerId: null, summary: pausedOutcome(FOR_AN_UPDATE) });
    expect(pausedForUpdate(store)).toEqual([asked]);
    store.close();

    const next = freshStore(db);
    const news = recording(next);
    const nextFleet = createFleet({ global: () => ({ workers: 1 }), machine: ROOMY });
    const nextSlots = createSemaphore(nextFleet.caps);
    const nextGate = createGate({ store: next, bus: news.bus, slots: nextSlots, quota: NO_QUOTA, repo: '/repo', limits: () => nextFleet.of('/repo'), holds: nextFleet.holds, assign: { rank: () => [] }, doors: NO_DOORS });
    try {
      const cut = afterRestart(next, news.bus, '/repo', undefined);
      const dispatched: Promise<void>[] = [];
      goOn(cut, { store: next, bus: news.bus, updated: pausedForUpdate(next), resume: (id) => {
        queuedAgain({ store: next, bus: news.bus }, id);
        const run = nextGate.slotFor({ taskId: id, mode: 'implement' }).then(() => {
          started.push(id);
          nextGate.freeSlot(id);
        });
        dispatched.push(run);
        return run;
      } });
      await Promise.all(dispatched);
      expect(started).toEqual([asked]);
      expect(taskIn(next, asked)).toMatchObject({ state: 'queued', lastAction: '', summary: '' });
      expect(news.seen.filter((e) => e.type === 'task.alert' && e.taskId === asked)).toEqual([]);
      expect(news.seen.filter((e) => e.type === 'task.resumed').map((e) => e.taskId)).toEqual([asked]);
      expect(pausedForUpdate(next)).toEqual([]);
    } finally { next.close(); }
  });

  // Scale step 4 (the owner, 2026-10-22: "2 minutes"; 2026-10-23: "Checkpoint, then cut"): what still works at the
  // deadline is left for the next daemon, and the daemon goes; a room released at a stop holds nothing.
  it.each(['finished', 'read', 'report', 'checkpoint'] as const)('settles a refused %s leave before continuing the update shutdown', async (failure) => {
    const root = await tempDir(), db = join(root, 'update.sqlite'), home = join(root, 'report-home');
    await writeFile(home, 'reports cannot be written under a file');
    const store = freshStore(db), { bus, seen } = recording(store);
    const failed = filedTask({ store }, 'keep its recorded outcome', { state: 'running' });
    const pending = filedTask({ store }, 'finish its checkpoint', { state: 'running' });
    const held = filedTask({ store }, 'held by the owner', { state: 'paused', summary: 'paused by you; /resume to continue' });
    const before = store.task(failed), ownerPause = store.task(held);
    const checkpoint = Promise.withResolvers<undefined>(), failedLeave = Promise.withResolvers<undefined>();
    const otherCheckpoint = Promise.withResolvers<undefined>(), otherLeave = Promise.withResolvers<undefined>();
    const called: string[] = [];
    let stopped = 0;
    const leaving = createLeaving({ store, bus, home, beforeLeave: async (id) => {
      await (id === failed ? checkpoint.promise : otherCheckpoint.promise);
      if (id === failed && failure === 'checkpoint') throw new Error('checkpoint save refused');
    } });
    if (failure === 'report') leaving.checking(failed, reportSchema.parse({ kind: 'report', summary: 'keep this report' }), 'captured-fixture-request');
    const read = store.task.bind(store);
    const reading = vi.spyOn(store, 'task').mockImplementation((id) => id === failed && failure === 'read' ? err(new Error('row read refused')) : read(id));
    const tasks = {
      pause: () => ok('writing its checkpoint'),
      leaveForUpdate: async (id: string) => {
        called.push(id);
        try { await leaving.leave(id); }
        finally { (id === failed ? failedLeave : otherLeave).resolve(undefined); }
      },
    };
    vi.useFakeTimers();
    try {
      const update = safeUpdate({
        deadlineMs: QUIET_MS, everyMs: EVERY_MS,
        all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks }],
        chatting: () => false,
        stop: () => { stopped += 1; store.close(); },
      });
      await update.request();
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(called).toEqual([failed, pending]);
      if (failure === 'finished') expect(fakeDone(store, failed, { summary: 'finished while saving its checkpoint' }, bus).ok).toBe(true);
      const finished = failure === 'finished' ? store.task(failed) : before;
      checkpoint.resolve(undefined);
      await failedLeave.promise;
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(0);
      otherCheckpoint.resolve(undefined);
      await otherLeave.promise;
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(1);
      reading.mockRestore();
      const next = freshStore(db);
      try {
        expect(next.task(failed)).toEqual(finished);
        expect(next.task(held)).toEqual(ownerPause);
        expect(taskIn(next, pending)?.summary).toBe(pausedOutcome(FOR_AN_UPDATE));
        expect(seen.filter((event) => event.type === 'task.paused').map((event) => event.taskId)).toEqual([pending]);
      } finally { next.close(); }
    } finally {
      checkpoint.resolve(undefined);
      otherCheckpoint.resolve(undefined);
      reading.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
      if (stopped === 0) store.close();
    }
  });

  it.each([
    { rolling: true, roomsHold: true, left: 1, stopped: 1, says: 'holds it for 2 minutes at most' },
    { rolling: false, roomsHold: true, left: 0, stopped: 0, says: 'holds it until you answer' },
    { rolling: true, roomsHold: false, left: 1, stopped: 1, says: 'holds it for 2 minutes at most' },
  ])('at its deadline (rolling $rolling, rooms hold $roomsHold): $left left, $stopped stop', async (c) => {
    const store = freshStore();
    const working = filedTask({ store }, 'add a README', { state: 'running' });
    const left: string[] = [];
    let stopped = 0;
    const tasks = { pause: () => ok('pauses at its next checkpoint'), roomsAtWork: () => !c.roomsHold, leaveForUpdate: (id: string) => { left.push(id); return Promise.resolve(); } };
    const bus = createBus();
    const update = safeUpdate({ all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks }], chatting: () => false, stop: () => (stopped += 1), everyMs: EVERY_MS, deadlineMs: QUIET_MS, rolling: () => c.rolling, roomsHold: () => c.roomsHold });
    expect(await update.request()).toContain(c.says);
    await sleep(QUIET_MS * 3);
    expect([left.length, stopped]).toEqual([c.left, c.stopped]);
    if (c.left > 0) expect(left).toEqual([working]);
  });

  // Speed build 6 (2026-10-27): the merge queue asks for an update after each landing, and a restart closes every card
  // still up. While one waits on you nothing is asked; with none up the update goes as any other. Only a card a restart
  // loses holds it: on 2026-10-28 main was not live from 03:26 to past 10:00 behind cards every boot asks again — the
  // checkouts left with uncommitted files, a working task's permission (the owner: hold only for lost cards).
  it('asks nothing of a script’s update while a card a restart loses waits on you, and goes once none does', async () => {
    const store = freshStore();
    const running = filedTask({ store }, 'fix the merge card', { state: 'running' });
    const paused: string[] = [];
    let stopped = 0;
    const tasks = { pause: (taskId: string) => { paused.push(taskId); return ok('pauses at its next checkpoint'); } };
    const bus = createBus();
    const asker = createAsker(bus);
    void asker.ask('1 checkout from finished work held uncommitted files', ['keep', 'delete'], { kept: true });
    void asker.ask('May it run git push?', ['allow', 'deny'], { taskId: running, kind: 'permission' });
    const card = asker.ask('Merge g176 into main?\nIts checks are green.', ['Merge', 'Not now']);
    const update = safeUpdate({ all: () => [{ folder: '/repo', store, bus, asker, tasks }], chatting: () => false, stop: () => (stopped += 1), everyMs: EVERY_MS });
    expect(await update.request({ ifNoCard: true })).toBe(`${HELD_FOR_CARD}: "Merge g176 into main?"`);
    await sleep(QUIET_MS);
    expect([paused, stopped]).toEqual([[], 0]);
    asker.answer(asker.pending().find((q) => q.text.startsWith('Merge'))?.questionId ?? '', 'Not now');
    await card;
    expect(await update.request({ ifNoCard: true })).toBe(`${UPDATE_SAID} — waiting on task #${running} · ${waitEnds({})}`);
    store.updateTask(running, { state: 'paused' });
    expect([await until(() => stopped === 1, WAIT_MS), paused]).toEqual([true, [running]]);
  });

  it('holds nothing for a room mid-turn where a stop lets rooms run on', async () => {
    const store = freshStore();
    let stopped = 0;
    const tasks = { pause: () => ok('pauses at its next checkpoint'), roomsAtWork: () => true };
    const bus = createBus();
    const update = safeUpdate({ all: () => [{ folder: '/repo', store, bus, asker: createAsker(bus), tasks }], chatting: () => false, stop: () => (stopped += 1), everyMs: EVERY_MS, roomsHold: () => false });
    expect(await update.request()).toBe(UPDATE_SAID);
    expect(stopped).toBe(1);
  });

  // Under our own launchd or systemd unit the supervisor starts the successor: the daemon leaves with a code it restarts on.
  it.each([
    { leaving: true, env: { BRIEFY_SUPERVISOR: 'launchd' }, code: 75 },
    { leaving: true, env: {}, code: 0 },
    { leaving: false, env: { BRIEFY_SUPERVISOR: 'systemd' }, code: 0 },
  ])('exits $code at its stop (leaving for an update: $leaving)', ({ leaving, env, code }) => {
    expect(exitCodeAtStop({ leaving, env })).toBe(code);
  });
});
