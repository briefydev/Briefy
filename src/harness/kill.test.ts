// A task the developer stopped must stay stopped. Stopping a worker leaves the same trace as a worker that
// never produced anything, and the rotation read that as the vendor failing: it announced "produced nothing;
// the other model takes it", started the other model, and put a permission card on the screen for work that had
// just been called off (R27 session).
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { adapterOf, observeMany, untilEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import type { Booted } from './boot.js';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { TaskRunner } from './tasks.js';
import { SCRIPTED } from '../evals/scripted.js';
import { WARMING } from '../workers/pool.js';
import { isStartingRow } from '../core/words.js';
import type { AdapterId, RouteControls } from '../workers/adapter.js';
import { NO_MID_TURN_STOP } from './pause-hold.js';
import type { Rung } from './ladder.js';
import { bootWithoutOwnCalls } from './own-calls-fixture.js';
import { board } from './task-fixture.js';
import { taskStopReason } from './task-stop.js';

const LEG_MS = 60;
/** Long enough for a lease to be taken and `task.started` to be on the bus, short enough to stay a unit test. */
const TICK_MS = 5;
const WAIT_TICKS = 200;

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
  runner.kill('1', door);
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
    // The owner's screenshot (2026-09-02): a killed row still read "not started — this repo has no…" and drew two
    // more kills, each refused as "already failed".
    b.store.updateTask(id.value, { state, lastAction: 'not started — this repo has no checks contract yet' });
    const killed = runner.kill(id.value);
    expect(killed.ok && killed.value).toContain('it is stopped');
    const rows = b.store.tasks();
    expect(rows.ok && rows.value.find((r) => r.id === id.value)).toMatchObject({ state: 'failed', summary: `killed by you while ${state}`, lastAction: '' });
    expect(endings(seen)).toEqual([`killed by you while ${state}`]);
    expect(seen.filter((e) => e.type === 'task.started')).toHaveLength(0);
    const again = runner.kill(id.value);
    // A stop you made is not a failure (step 4): it is said as one you made.
    expect(!again.ok && again.error).toContain('is already stopped — nothing to stop');
    await b.stop();
  });

  it('can persist a failed stop after its workerless containment already ended the row', async () => {
    const { b, runner } = await twoSilent();
    b.store.ensureTask('1', 'paused work', 'implement');
    b.store.updateTask('1', { state: 'paused' });
    const original = b.store.writeRowEvent.bind(b.store);
    const writes = vi.spyOn(b.store, 'writeRowEvent').mockImplementation((write, event, publish) => event.type === 'task.alert' && event.kind === 'kill' ? err(new Error('stop event failed')) : original(write, event, publish));
    try {
      expect(runner.kill('1')).toEqual(err('stop event failed'));
      expect(board(b.store, '1')?.state).toBe('failed');
      expect(taskStopReason(b.store, '1')).toContain('stop could not be saved');
      writes.mockRestore();
      expect(runner.kill('1').ok).toBe(true);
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
      expect(runner.kill(filed.value)).toEqual(err('disk full'));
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
    const asked = runner.kill('1');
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
      const asked = runner.kill('1');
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
      runner.kill('1', door);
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

/** The supervisor's expansion when one thing is left open — the pre-start card's own source (`spec-expand.ts oneCard`). */
const ASKING = JSON.stringify({ accept: [], questions: [{ ask: 'which store does the list live in?', assume: 'the default one' }] });

/** A one-rung ladder: the expansion asks one question, the coverage pass adds nothing. `before` runs ahead of the
 *  expansion's answer — where a kill that lands mid-call, with no card up yet to take down, lands. */
const askingRung = (before: () => void = () => undefined): Rung => {
  let calls = 0;
  return {
    name: 'cheapest',
    ask: () => {
      calls += 1;
      if (calls === 1) before();
      return Promise.resolve(ok(calls === 1 ? ASKING : '{}'));
    },
  };
};

type Asking = { readonly b: Booted; readonly seen: readonly Stamped[]; readonly runner: TaskRunner };

/** The two silent models under a supervisor that asks before the task starts — what the owner's task #2 had. Below
 *  full-auto, where a new folder starts (the owner, 2026-12-04) and nobody is asked before a start (`never.ts nobodyAskedFor`). */
const twoSilentAsking = async (rung: Rung, adapters: readonly WorkerAdapter[] = [silent('raw-openai'), silent('raw-ollama')]): Promise<Asking> => {
  const b = await bootWithoutOwnCalls({ adapters, supervisor: [rung], dial: 'auto-edits' });
  if (!b.runner) throw new Error('no runner');
  const seen: Stamped[] = [];
  b.bus.subscribe((e) => {
    seen.push(e);
  });
  return { b, seen, runner: b.runner };
};

/** Task 1 run until its spec's card is up; its run, still going. In a box, so awaiting this does not await the run. */
const onCard = async (a: Asking): Promise<{ readonly run: ReturnType<TaskRunner['run']> }> => {
  const asked = untilEvent(a.b, (e) => e.type === 'question.asked' && e.taskId === '1');
  const run = a.runner.run('1', 'do a thing', 'implement');
  await asked;
  return { run };
};

/** A task on its pre-start card with its worker warming: a kill now stops a worker that is starting. */
const warmingOnCard = async (): Promise<{ readonly a: Asking; readonly running: ReturnType<TaskRunner['run']> }> => {
  const a = await twoSilentAsking(askingRung());
  const { run: running } = await onCard(a);
  if (!a.seen.some((e) => e.type === 'pool.state' && e.state === 'warming')) await untilEvent(a.b, (e) => e.type === 'pool.state' && e.state === 'warming');
  return { a, running };
};

/** A kill that landed before the line was sized: no worker was asked for, so the row ends as a queued one. */
const QUEUED = { end: 'killed by you while queued', warmed: 0 } as const;

/** What a task stopped before it ran a leg must leave: one end, the kill's, and no spec written after it. `warmed` is
 *  how many workers it was allowed to warm — none before the line is sized, one after (S205). */
const endedOnce = async (a: Asking, running: Promise<unknown>, { end, warmed }: { readonly end: string; readonly warmed: number } = QUEUED): Promise<void> => {
  await running;
  // The row's last word is the kill, not the spec the compile would have written over it.
  expect(board(a.b.store, '1')).toMatchObject({ state: 'failed', summary: end, lastAction: '' });
  await a.b.stop();
  expect(endings(a.seen)).toEqual([end]);
  expect(a.seen.filter((e) => e.type === 'task.compiled')).toHaveLength(0);
  expect(a.seen.filter((e) => e.type === 'task.started')).toHaveLength(0);
  expect(a.seen.filter((e) => e.type === 'pool.state' && e.state === 'warming')).toHaveLength(warmed);
  expect(a.seen.filter((e) => e.type === 'task.alert' && e.detail === WARMING)).toHaveLength(warmed);
};

// The owner's run (2026-09-16, task #2): the task was queued with its pre-start card up; `/kill 2` took the card
// down and failed the row "killed by you while queued" — and then the compile the card was holding went on.
// `task.compiled`, the pool asked to warm a worker, and a second `task.failed`: "stopped while its worker was
// starting". Two ends for one task, a worker booted for a dead one, and the row's last word decided by whichever
// landed last. Since S205 the worker starts once the line is sized, while the spec (and its card) is still being
// written, so a kill under the card stops a worker that is starting — the same end as `a task you killed` above.
describe('a task killed while it compiled', () => {
  it('with its pre-start card up: ends once, as a worker stopped while starting — no spec written after it, the card taken down', async () => {
    const { a, running } = await warmingOnCard();
    const question = a.b.asker.pending()[0]?.questionId ?? '';
    const killed = a.runner.kill('1');
    expect(killed.ok && killed.value).toContain('its worker was still starting');
    expect(board(a.b.store, '1')).toMatchObject({ stopRevision: 1, stopReason: 'stopped from the board' });
    expect(a.b.asker.answer(question, 'use the default store')).toBe(false);
    expect(a.b.asker.pending()).toEqual([]);
    await endedOnce(a, running, { end: 'killed by you: stopped while its worker was starting', warmed: 1 });
  });

  it('keeps the checkout and branch its worker was given on its row, so the sweep can give them back', async () => {
    const { a, running } = await warmingOnCard();
    a.runner.kill('1');
    await running;
    // Developer drive, 2026-12-10: a review stopped 0.3 s into its start was parked in a checkout and on a branch its
    // row never named, and both stayed in the developer's repo after everything else was swept.
    const row = board(a.b.store, '1'), kept = existsSync(row?.worktree ?? '');
    await a.b.stop();
    expect(row?.state).toBe('failed');
    expect(row?.branch ?? '').not.toBe('');
    expect(kept).toBe(true);
  });

  it('while the supervisor was still expanding the line: no card goes up for it, and it ends the same once', async () => {
    let a: Asking | null = null;
    a = await twoSilentAsking(askingRung(() => a?.runner.kill('1')));
    const running = a.runner.run('1', 'do a thing', 'implement');
    await endedOnce(a, running);
    // A card for a row already closed would have stood for the whole of the ask's wait, with nobody waiting on it.
    expect(a.seen.filter((e) => e.type === 'question.asked')).toHaveLength(0);
    expect(a.b.asker.pending()).toEqual([]);
  });
});

// The review of task #695: since S205 the compile outlives the run's first leg, and only a kill stopped it. A run that
// ended any other way — here the watch stops a worker whose first leg spent past the task budget, while the card holds
// the spec — left the compile going, and the card's answer then wrote the spec over the ended row and said
// `task.compiled` after its `task.failed`.
const SPENT: WorkerEvent = { type: 'usage', usage: { input: 50_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 0, costUsd: 0, window: 200_000, model: null };
const spender = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(SPENT);
    },
  { ...SCRIPTED, id: 'raw-openai' },
);

describe('a task whose run ended while its spec was written', () => {
  it('keeps the row as the run left it once the card is answered: no spec written, no `task.compiled`', async () => {
    const a = await twoSilentAsking(askingRung(), [spender]);
    expect((await (await onCard(a)).run).ok).toBe(false);
    const ended = board(a.b.store, '1');
    expect([ended?.state, ended?.summary]).toEqual(['failed', expect.stringContaining('over the task budget')]);
    expect(a.b.asker.answer(a.b.asker.pending()[0]?.questionId ?? '', 'the default one')).toBe(true);
    for (let i = 0; i < WAIT_TICKS && !a.seen.some((e) => e.type === 'task.compiled'); i += 1) await new Promise((r) => setTimeout(r, TICK_MS));
    expect(board(a.b.store, '1')).toMatchObject({ state: 'failed', lastAction: ended?.lastAction, brief: ended?.brief });
    expect(a.seen.filter((e) => e.type === 'task.compiled')).toHaveLength(0);
    await a.b.stop();
  });
});
