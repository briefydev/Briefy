// A task the developer stopped must stay stopped. Stopping a worker leaves the same trace as a worker that
// never produced anything, and the rotation read that as the vendor failing: it announced "produced nothing;
// the other model takes it", started the other model, and put a permission card on the screen for work that had
// just been called off (R27 session).
import { describe, expect, it, vi } from 'vitest';
import { adapterOf, observeMany, untilEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import type { Booted } from './boot.js';
import type { Stamped } from '../core/events.js';
import { KILL } from '../core/budgets.js';
import { err, type Result } from '../core/result.js';
import type { TaskRunner } from './tasks.js';
import { SCRIPTED } from '../evals/scripted.js';
import * as owned from '../workers/owned.js';
import { WARMING } from '../workers/pool.js';
import { isStartingRow } from '../core/words.js';
import type { AdapterId, RouteControls } from '../workers/adapter.js';
import { NO_MID_TURN_STOP } from './pause-hold.js';
import { board } from './task-fixture.js';
import { taskStopReason } from './task-stop.js';

const LEG_MS = 60;

/** A worker that starts, says nothing, and ends — what a stopped worker looks like from the outside. Two of
 *  them, because a rotation with nowhere to rotate to proves nothing: the second is the model the killed task
 *  must never reach. */
const silent = (name: AdapterId, controls: RouteControls = SCRIPTED.controls): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        await new Promise((resolve) => {
          setTimeout(resolve, LEG_MS);
        });
      },
    { ...SCRIPTED, id: name, controls },
  );

/** Two models, both silent: a rotation with nowhere to rotate to would pass without doing anything. */
const twoSilent = async (controls?: RouteControls): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly runner: TaskRunner }> => {
  const { b, seen } = await observeMany([silent('raw-openai', controls), silent('raw-ollama', controls)]);
  if (!b.runner) throw new Error('no runner');
  return { b, seen, runner: b.runner };
};

/** The no-starts that are about a worker producing nothing — never the row saying it is *waiting* for one. The
 *  kind carries both (the gate's queue lines, the spec being written and the pool's boot are `no-start` too), and
 *  what these tests count is the rotation. */
const noStarts = (seen: readonly Stamped[]): readonly Stamped[] => seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-start' && !isStartingRow(e.detail));

/** Every way this task ended, in order: the row's last word is whichever of these landed last. */
const endings = (seen: readonly Stamped[]): readonly string[] => seen.filter((e) => e.type === 'task.failed' && e.taskId === '1').map((e) => (e.type === 'task.failed' ? e.message : ''));

/** Start it, stop it **while its worker boots**, and wait for it to be over. The kill waits for the pool to be
 *  asked: one that lands before that is a kill on a queued task, which is the last block's subject. `door`: the door
 *  the stop came through, where it names one. */
const killedRun = async (b: Booted, runner: TaskRunner, door?: string): Promise<Result<unknown, string>> => {
  const booting = untilEvent(b, (e) => e.type === 'task.alert' && e.detail === WARMING);
  const running = runner.run('1', 'do a thing', 'implement');
  await booting;
  runner.kill('1', 'user', door);
  return running;
};

describe('a task you killed', () => {
  it('is not handed to the next model', async () => {
    const { b, seen, runner } = await twoSilent();
    const outcome = await killedRun(b, runner);
    await b.stop();

    expect(outcome.ok).toBe(false);
    expect(noStarts(seen)).toHaveLength(0);
    // Stopped while its worker was still booting: it never ran a leg, so it never started (R20 review, M4) — and
    // it says so, once, rather than starting, running, and being stopped a second time.
    expect(seen.filter((e) => e.type === 'task.started')).toHaveLength(0);
    expect(endings(seen)).toEqual(['killed by you: stopped while its worker was starting']);
  });

  it('gives up a start that waits for what a session of the task left running, and frees its slot', async () => {
    const table = vi.spyOn(owned, 'sessionTable').mockResolvedValue(err('ps is gone')), { b, seen, runner } = await twoSilent();
    try {
      const filed = b.store.addTaskFrom({ kind: 'typed', ref: 't1' }, 'do a thing', 'implement');
      if (!filed.ok) throw filed.error;
      const id = filed.value, taken = (): number => b.front.settings.fleet().wip.taken;
      expect([b.store.sessionOpens(id).ok, b.store.heardOthers(id).ok]).toEqual([true, true]);
      const held = untilEvent(b, (e) => e.type === 'task.alert' && e.detail.endsWith('Briefy keeps trying')), running = runner.run(id, 'do a thing', 'implement');
      await held;
      expect([taken(), runner.kill(id, 'user').ok, (await running).ok, taken()]).toEqual([1, true, false, 0]);
      const looks = table.mock.calls.length;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await vi.advanceTimersByTimeAsync(2 * KILL.leftoverRetryMs);
      expect([table.mock.calls.length, board(b.store, id)]).toEqual([looks, expect.objectContaining({ state: 'failed' })]);
      expect(seen.flatMap((e) => (e.type === 'task.failed' ? [`${e.message} · by ${e.stop?.by ?? 'no one'}`] : []))).toEqual(['killed by you: stopped while its worker was starting · by user']);
    } finally { vi.useRealTimers(); table.mockRestore(); await b.stop(); }
  });

  it('says why the first model produced nothing, instead of only that it did — in our words on the row, the vendor\'s in the transcript', async () => {
    const { b, seen, runner } = await twoSilent();
    await runner.run('1', 'do a thing', 'implement');
    await b.stop();

    const rotated = noStarts(seen);
    expect(rotated).toHaveLength(1);
    const alert = rotated[0]?.type === 'task.alert' ? rotated[0] : null;
    // `codex → raw-ollama · couldn't start`: the pair the room draws carries no vendor text (UITodo A2)...
    expect(alert?.detail).toMatch(/^\S+ → \S+ · couldn't start$/u);
    expect(alert?.detail).not.toContain('(');
    // ...and the reason is not lost: it rides `why`, for the transcript.
    expect(alert?.why ?? '').not.toBe('');
  });

  it('starts again only after an explicit resume of its saved stop generation', async () => {
    const { b, seen, runner } = await twoSilent();
    await killedRun(b, runner);
    // `^Z` on a killed task offers exactly this as the inverse of the kill (core/undo.ts).
    expect((await runner.resume('1')).ok).toBe(false);
    const revision = board(b.store, '1')?.stopRevision;
    expect(revision).toBe(1);
    const again = await runner.resume('1', undefined, undefined, revision);
    await b.stop();

    expect(again.ok ? '' : again.error).not.toContain('killed by you');
    expect(seen.filter((e) => e.type === 'task.started').length).toBeGreaterThan(1);
  });
});

describe('a task killed while it waited', () => {
  it.each(['queued', 'paused', 'blocked'])('ends workerless %s work with the kill as its reason and one event (R29)', async (state) => {
    const { b, seen, runner } = await twoSilent();
    const id = b.store.addTask('do a thing', 'implement');
    if (!id.ok) throw new Error(id.error.message);
    // A killed row must not still read "not started — this repo has no…", which draws more kills, each refused as
    // "already failed".
    b.store.updateTask(id.value, { state, lastAction: 'not started — this repo has no checks contract yet' });
    const killed = runner.kill(id.value, 'user');
    expect(killed.ok && killed.value).toContain('it is stopped');
    const rows = b.store.tasks();
    expect(rows.ok && rows.value.find((r) => r.id === id.value)).toMatchObject({ state: 'failed', summary: `killed by you while ${state}`, lastAction: '' });
    expect(endings(seen)).toEqual([`killed by you while ${state}`]);
    expect(seen.filter((e) => e.type === 'task.started')).toHaveLength(0);
    const again = runner.kill(id.value, 'user');
    // A stop you made is not a failure (step 4): it is said as one you made.
    expect(!again.ok && again.error).toContain(`is already stopped — nothing to stop; /remove ${id.value} clears its row`);
    b.store.updateTask(id.value, { state: 'dropped' });
    const dropped = runner.kill(id.value, 'user');
    expect(!dropped.ok && dropped.error).toContain('nothing to stop');
    await b.stop();
  });

  it('can persist a failed stop after its workerless containment already ended the row', async () => {
    const { b, runner } = await twoSilent();
    b.store.ensureTask('1', 'paused work', 'implement');
    b.store.updateTask('1', { state: 'paused' });
    const original = b.store.writeRowEvent.bind(b.store);
    const writes = vi.spyOn(b.store, 'writeRowEvent').mockImplementation((write, event, publish) => event.type === 'task.alert' && event.kind === 'kill' ? err(new Error('stop event failed')) : original(write, event, publish));
    try {
      expect(runner.kill('1', 'user')).toEqual(err('stop event failed'));
      expect(board(b.store, '1')?.state).toBe('failed');
      expect(taskStopReason(b.store, '1')).toContain('stop could not be saved');
      writes.mockRestore();
      expect(runner.kill('1', 'user').ok).toBe(true);
      expect(board(b.store, '1')).toMatchObject({ state: 'failed', stopRevision: 1 });
      expect(taskStopReason(b.store, '1')).toContain('stopped by you');
    } finally { writes.mockRestore(); await b.stop(); }
  });

  it('refuses to claim a workerless kill when its row and event cannot be saved', async () => {
    const { b, seen, runner } = await twoSilent();
    const filed = b.store.addTask('isolated paused work', 'implement');
    if (!filed.ok) throw filed.error;
    b.store.updateTask(filed.value, { state: 'paused' });
    const saved = vi.spyOn(b.store, 'writeRowEvent').mockReturnValue(err(new Error('disk full')));
    try {
      expect(runner.kill(filed.value, 'user')).toEqual(err('disk full'));
      expect(b.store.task(filed.value)).toMatchObject({ value: { state: 'paused' } });
      expect(endings(seen)).toEqual([]);
    } finally { saved.mockRestore(); await b.stop(); }
  });
});

// P5 — the ask is a fact about the task, not a reply to whoever typed it. `stopNow` interrupts a live worker and
// answers the caller "is asked to stop — the row says stopped when the worker has", and that sentence went
// nowhere but the toast: every other client, and the relay, and the phone, went on drawing `working` until the
// outcome arrived. `kill` is the kind the supervisor's own kill already uses, so this adds no event and no kind.
/** A task whose worker is genuinely **active** — `begin` sets the lease and emits `task.started` together, and
 *  killing before that is the `starting` branch the first block above already covers. It waits for the event itself:
 *  a one-second wait that then went on let the kill land while the worker still started, on a busy machine
 *  (GitHub's Linux runner, 2026-12-10: "stopped while starting" where the door was expected). */
const active = async (controls?: RouteControls): Promise<Awaited<ReturnType<typeof twoSilent>> & { readonly running: ReturnType<TaskRunner['run']> }> => {
  const { b, seen, runner } = await twoSilent(controls);
  const started = untilEvent(b, (e) => e.type === 'task.started');
  const running = runner.run('1', 'do a thing', 'implement');
  await started;
  return { b, seen, runner, running };
};

describe('a live worker asked to stop', () => {
  it('is said on the bus, so every client knows the row is stopping and not working', async () => {
    const { b, seen, runner, running } = await active();
    expect(seen.some((e) => e.type === 'task.started')).toBe(true);
    const asked = runner.kill('1', 'user');
    expect(asked.ok && asked.value).toContain('asked to stop');
    await running;
    await b.stop();

    const kills = seen.filter((e) => e.type === 'task.alert' && e.kind === 'kill');
    expect(kills).toHaveLength(1);
    expect(kills[0]?.type === 'task.alert' ? kills[0].taskId : '').toBe('1');
    // The alert lands before the outcome does: that interval is the whole reason the word exists.
    const alertAt = seen.findIndex((e) => e.type === 'task.alert' && e.kind === 'kill');
    const endedAt = seen.findIndex((e) => e.type === 'task.failed' || e.type === 'task.done');
    expect(alertAt).toBeGreaterThanOrEqual(0);
    expect(endedAt === -1 || alertAt < endedAt).toBe(true);
  });

  // A stop on a route with no interrupt resolved and did nothing, and the reply read as if the worker had been cut.
  it('says once that a worker with no interrupt stops at its turn’s end, and nothing of one that has an interrupt', async () => {
    const said = async (controls?: RouteControls): Promise<number> => {
      const { b, runner, running } = await active(controls);
      const asked = runner.kill('1', 'user');
      await running;
      await b.stop();
      if (!asked.ok) throw new Error(asked.error);
      expect(asked.value).toContain('is asked to stop');
      return asked.value.split(NO_MID_TURN_STOP).length - 1;
    };
    expect(SCRIPTED.controls.stop).toBe('none');
    expect(await said()).toBe(1);
    expect(await said({ ...SCRIPTED.controls, stop: 'turn' })).toBe(0);
  });

  it('names the door it was stopped through — `/kill`, or the board when none is named (T66 row 2)', async () => {
    const ended = async (door?: string): Promise<string> => {
      const { b, runner, running } = await active();
      runner.kill('1', 'user', door);
      const outcome = await running;
      await b.stop();
      return outcome.ok ? '' : outcome.error;
    };
    expect(await ended('/kill')).toBe('killed by you: stopped with /kill');
    expect(await ended()).toBe('killed by you: stopped from the board');
    // g305 (2026-12-04): a stop Briefy made itself — an early review no longer wanted — read "killed by you".
    expect(await ended('stopped by Briefy: its early review no longer wanted')).toBe('stopped by Briefy: its early review no longer wanted');
  });
  it('says a stop Briefy made while its worker was starting as Briefy’s, never yours (g305)', async () => {
    const { b, seen, runner } = await twoSilent();
    await killedRun(b, runner, 'stopped by Briefy: its early review no longer wanted');
    await b.stop();
    expect(endings(seen)).toEqual(['stopped by Briefy: its early review no longer wanted']);
  });
});
