// A park inside the checkpoint the runner asks for (R20 pass 8, B5). A `/tell` interrupts a leg and asks for a
// checkpoint; that leg waits on a permission card long enough to park, which ends it in an error. The task used to
// fall through to the verifier on that error and fail before the card was answered, and the answer went nowhere.
// The vendor here is strict the way `parking.test.ts`'s is: a session it never parked cannot be resumed.
//
// And the roads a parked task's end took that its answer never did (R20 pass 8, filed): a kill that landed before the
// park — in the checkpoint ask — which had no wait to wake yet; a kill on a parked task, which
// interrupted a worker that was already gone; a pool that closed under the park; and an answer the resumed leg never
// used, which outlived it. Since a kill takes its task's cards down (`ask.ts withdraw`), a kill on the card ends the
// wait before any park, and the kill read before the wait is reached only by one that lands while a park is under way.
import { describe, expect, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { PROGRESS } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import type { Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import type { Caused } from '../core/fault.js';
import { capabilityNamed, mustBoot, NO_AUTH, reportWith } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { ADAPTER_IDS, denialOf, PARKED_CALL, type Capability, type PermissionRequest, type SpawnOptions, type Worker, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, tempRepo, until } from '../workers/fixture.js';
import { CHECKPOINT_PROMPT, emptyCheckpoint, type Checkpoint } from '../workers/report.js';
import { cuttable } from '../workers/parking.js';
import { runOutside } from '../workers/outside.js';
import { BROWSER_TOOL_WIRE } from '../workers/browser-tool.js';
import type { Booted } from './boot.js';
import { board, FIRST_JUDGED_MS, JUDGED_MS, OWN_ERRORS } from './task-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { parseCheckpoint, pausedOutcome } from './legs.js';
import { BY_YOU } from '../tools/types.js';
import { NO_CLIENT } from './ask.js';
import { BY_A_RESTART } from '../core/words.js';

// Every case boots a real daemon/pool, including worker scratch and nested check jails. Inside the worker jail,
// scratch's socket-path preflight fails before a worker starts (S242: 116 bytes, limit 100); these need the host.
const PARK_AFTER_MS = 150;
/** One step of the runner's own, with no watch in it: a daemon booted or stopped, a worker's call, a card, a park. */
const STEP_MS = 10_000;
/** How long `ended` gives a task to end once it was stopped. */
const ENDED_MS = STEP_MS / 2;
const SETTLE_MS = 300;
/** A case's timeout: its boot and its stop, each of the `steps` it waits on, its end — and `watched`, what it waits on
 *  a progress watch for. Past every wait it can make, so a wait that runs out fails on its own line, never the case's. */
const caseMs = (steps: number, watched = 0): number => (steps + 2) * STEP_MS + ENDED_MS + SETTLE_MS + watched;
const CALL: PermissionRequest = { tool: 'Bash', input: { command: 'touch proof.txt', description: 'make the proof' }, what: 'run: touch proof.txt', blastRadius: 'shell in the worktree', reversible: true };

const scriptedWorker = (id: string, send: Worker['send'], controls: Pick<Worker, 'interrupt' | 'close'> & Partial<Pick<Worker, 'park'>>): Worker => ({ id, capability: SCRIPTED, send, ...controls });
const shutdownParked = async (b: Booted, seen: readonly Stamped[], card: string, answer: string): Promise<void> => {
  await parkedIn(seen);
  const stopped = b.stop();
  expect(b.asker.waitedOn('1')).toEqual([]);
  expect(b.asker.answer(card, answer, 'owner')).toBe(false);
  await stopped;
};
const expectNoResume = (seen: readonly Stamped[]): void => { expect(seen.filter((event) => event.type === 'worker.resuming')).toEqual([]); };

/** `closed`: the pool let this life's worker go — at the task's end, or only when the daemon stopped. */
type Life = { readonly workerId: string; readonly session: string; readonly resume: string | null; readonly inputs: string[]; closed: boolean };

/** proof.txt written and committed, with any `also` already written beside it, and the report naming them all. */
const committed = (cwd: string, also: readonly string[] = []): WorkerEvent => {
  writeFileSync(join(cwd, 'proof.txt'), 'written\n');
  execFileSync('git', ['-C', cwd, 'add', 'proof.txt', ...also]);
  const committed = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'proof'], { encoding: 'utf8' });
  if (committed.status !== 0) throw new Error(`proof commit failed (${String(committed.status)}): ${committed.stdout}${committed.stderr}${committed.error?.message ?? ''}`);
  return reportWith('wrote proof.txt', ['proof.txt', ...also], 'added');
};

type Card = (req?: PermissionRequest) => Promise<boolean>;

/** A worker that parks by cutting its channels, on `session`. `send` is handed `card`: the one call asked of the
 *  person, true once it is answered and false when a park cut it. */
const parkable = (s: SpawnOptions, o: { readonly session: string; readonly capability: Capability; readonly interrupt?: () => void; readonly exits?: Promise<void>; readonly closed?: () => void }, send: (input: string, card: Card) => AsyncGenerator<WorkerEvent>): Worker => {
  const channels = cuttable(s);
  const card: Card = async (req = CALL) => denialOf(await channels.onPermission(req)) !== PARKED_CALL;
  return {
    id: s.workerId,
    capability: o.capability,
    send: (input) => send(input, card),
    interrupt: () => {
      o.interrupt?.();
      return Promise.resolve();
    },
    close: () => {
      o.closed?.();
      return Promise.resolve();
    },
    park: async () => {
      channels.cut();
      await o.exits;
      return ok(o.session);
    },
  };
};

const TOOL: WorkerEvent = { type: 'tool', id: 't1', name: 'Bash', input: CALL.input, parent: null };
const PARKED_LEG: WorkerEvent = { type: 'error', message: 'interrupted: parked' };

/** A leg that works until the runner interrupts it, and ends the way a vendor ends an interrupted turn. The interrupt
 *  is **kept until a wait takes it**: one that lands while the leg is still writing ends the leg when it gets there,
 *  as it ends a vendor's turn, where a wait that only listened from then on never heard it. It is kept for **that
 *  send** only — `sent` clears it, as a vendor's interrupt with no turn running does nothing (R20 review). */
const interruptible = (): { readonly interrupt: () => void; readonly sent: () => void; readonly until: () => Promise<WorkerEvent> } => {
  let pending = false;
  let wake = (): void => undefined;
  return {
    sent: () => {
      pending = false;
    },
    interrupt: () => {
      pending = true;
      wake();
    },
    until: async () => {
      if (!pending)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      pending = false;
      return { type: 'error', message: 'error_during_execution: interrupted' };
    },
  };
};

/** An adapter whose every spawn is a life kept in `lives`: a resume keeps its session, a fresh one is numbered. */
const living = (lives: Life[], worker: (s: SpawnOptions, life: Life) => Worker): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (s) => {
    const session = s.resume ?? `session-${String(lives.length + 1)}`;
    const life: Life = { workerId: s.workerId, session, resume: s.resume ?? null, inputs: [], closed: false };
    lives.push(life);
    return worker(s, life);
  },
});

/** The fresh life the task started on — the pool's warm spare is a life of its own. */
const taskLife = (seen: readonly Stamped[], lives: readonly Life[]): Life | undefined => {
  const started = seen.find((e) => e.type === 'task.started');
  return lives.find((l) => l.workerId === (started?.type === 'task.started' ? started.workerId : '') && l.resume === null);
};

/** The first leg works until it is interrupted; the checkpoint ask waits on a card; a resumed session commits. */
const vendor = (lives: Life[]): WorkerAdapter =>
  living(lives, (s, life) => {
    const leg = interruptible();
    const closed = (): void => {
      life.closed = true;
    };
    return parkable(s, { session: life.session, capability: SCRIPTED, interrupt: leg.interrupt, closed }, async function* (input, card) {
      leg.sent();
      life.inputs.push(input);
      yield TOOL;
      // The resumed checkpoint continuation makes the approved artifact once; later report requests
      // describe that same committed artifact rather than attempting the identical commit again.
      if (life.resume !== null) yield life.inputs.length === 1 ? committed(s.cwd) : reportWith('wrote proof.txt', ['proof.txt'], 'added');
      else if (input === CHECKPOINT_PROMPT) yield (await card()) ? { type: 'output', output: emptyCheckpoint({ goal: 'g', remaining: ['r'] }) } : PARKED_LEG;
      else yield await leg.until();
    });
  });

type Running = { readonly b: Booted; readonly seen: Stamped[]; readonly running: Promise<Result<unknown, string>> };

const PROOF = 'make the proof';

/** Task 1 running on `adapter` in `cwd`, asked `line`, every event it emits kept. */
const runOn = async (adapter: WorkerAdapter, cwd: string, { parkAfterMs = PARK_AFTER_MS, line = PROOF }: { readonly parkAfterMs?: number; readonly line?: string } = {}): Promise<Running> => {
  const b = await mustBoot({ adapters: [adapter], parkAfterMs, cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  const seen: Stamped[] = [];
  b.bus.subscribe((e) => seen.push(e));
  // Manual, so the call is a card and not a grant; no review, so the task ends at its own verdict.
  b.tasks.setProfile('manual');
  await b.tasks.setReviewMode('off');
  if (!b.runner) throw new Error('no runner');
  const running = b.runner.run('1', line, 'implement');
  const started = await until(() => seen.some((e) => e.type === 'worker.tool'), STEP_MS);
  expect(started, JSON.stringify(seen.filter((e) => e.type === 'task.failed' || e.type === 'task.alert'))).toBe(true);
  return { b, seen, running };
};

const cardUp = async (seen: readonly Stamped[]): Promise<string> => {
  expect(await until(() => seen.some((e) => e.type === 'question.asked'), STEP_MS)).toBe(true);
  const asked = seen.find((e) => e.type === 'question.asked');
  return asked?.type === 'question.asked' ? asked.questionId : '';
};

const parkedIn = async (seen: readonly Stamped[]): Promise<void> => {
  expect(await until(() => seen.some((e) => e.type === 'worker.parked'), STEP_MS)).toBe(true);
};

/** What the task ended as, or `still waiting` if it had not within ENDED_MS. */
const ended = async (running: Running['running']): Promise<string> => {
  const outcome = await Promise.race([running, new Promise<'still waiting'>((resolve) => setTimeout(resolve, ENDED_MS, 'still waiting'))]);
  return outcome === 'still waiting' ? outcome : outcome.ok ? 'done' : outcome.error;
};

/** Killed from the board with its card up and its worker not yet parked, and what the task ended as: the kill takes
 *  the card down, so the worker is told the call was not run and nothing parks at all. */
const killedOnItsCard = async ({ b, seen, running }: Running): Promise<string> => {
  expect(b.tasks.kill('1').ok).toBe(true);
  const outcome = await ended(running);
  // The lesson a `/tell` may offer is a card about the task, not one its run waits on, and may stay.
  expect(b.asker.pending().filter((q) => q.kind === 'permission')).toEqual([]);
  expect(seen.some((e) => e.type === 'worker.parked')).toBe(false);
  await b.stop();
  return outcome;
};

/** A task told something mid-leg, so the runner asks for a checkpoint, and that ask waiting on its card. */
const toldAndAsked = async (): Promise<Running & { readonly lives: Life[]; readonly card: string }> => {
  const lives: Life[] = [];
  const { b, seen, running } = await runOn(vendor(lives), await tempRepo());
  expect(b.runner?.tell('1', 'what are you doing?').ok).toBe(true);
  return { b, seen, lives, running, card: await cardUp(seen) };
};

describe('a park inside the checkpoint the runner asked for', () => {
  onHost('waits for the answer with no process, resumes that session once, and the task goes on', async () => {
    const { b, seen, lives, running, card } = await toldAndAsked();
    await parkedIn(seen);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    // Parked, and still waiting: nothing ended the task on the parked leg's error.
    expect(seen.some((e) => e.type === 'task.failed' || e.type === 'task.done')).toBe(false);
    b.asker.answer(card, 'allow');
    const outcome = await running;
    expect(readFileSync(join(board(b.store, '1')?.worktree ?? '', 'proof.txt'), 'utf8')).toBe('written\n');
    // The session the answer reopened is the task's worker now, and the task's end lets it go — not the daemon's stop.
    expect(lives.filter((l) => l.resume !== null).map((l) => l.closed)).toEqual([true]);
    await b.stop();
    // Once, on the session that parked — the pool's warm spare is a life of its own and resumes nothing.
    const task = taskLife(seen, lives);
    expect(lives.flatMap((l) => (l.resume === null ? [] : [`${l.workerId} ${l.resume}`]))).toEqual([`${task?.workerId ?? ''} ${task?.session ?? ''}`]);
    const resumedInput = lives.find((l) => l.resume !== null)?.inputs[0];
    expect(resumedInput?.startsWith(CHECKPOINT_PROMPT)).toBe(false);
    expect(resumedInput).toContain('make the proof');
    expect(resumedInput).toContain('what are you doing?');
    expect(outcome.ok, outcome.ok ? '' : outcome.error).toBe(true);
    expect(seen.some((e) => e.type === 'task.done')).toBe(true);
  }, caseMs(4));

  onHost('withdraws a parked permission before shutdown drains, without resuming the session', async () => {
    const { b, seen, lives, running, card } = await toldAndAsked();
    await shutdownParked(b, seen, card, 'allow');
    expect(await ended(running)).toContain(BY_A_RESTART);
    expect(lives.filter((life) => life.resume !== null)).toEqual([]);
    expectNoResume(seen);
  }, caseMs(3));

  onHost('stops when it was killed on its card before any park, rather than waiting on a card nobody will answer (R20 pass 8)', async () => {
    const told = await toldAndAsked();
    expect(await killedOnItsCard(told)).toContain('killed by you');
    expect(told.lives.filter((l) => l.resume !== null)).toEqual([]);
  }, caseMs(2));
});

/** One adapter id from the live list, never written out (R18). */
const [ONE = 'codex'] = ADAPTER_IDS;

/** Task 1 on a worker that waits on a card long enough to park. */
const onACard = async (adapter: WorkerAdapter): Promise<Running> => runOn(adapter, await tempRepo());

describe('a worker killed as its card parks', () => {
  onHost('stops without waiting out the park when the kill landed while that park was under way (R20 pass 8)', async () => {
    const turnEnds = Promise.withResolvers<undefined>();
    const exits = Promise.withResolvers<undefined>();
    const cut = { at: false };
    const capability = capabilityNamed(ONE, 'plan', ['m-build', 'm-test']);
    // A worker whose turn ends a moment after its call was cut, and whose process takes its time to go.
    const slow: WorkerAdapter = {
      capability,
      spawn: (s) =>
        parkable(s, { session: `session-${s.workerId}`, capability, exits: exits.promise }, async function* (_input, card) {
          yield TOOL;
          if (await card()) {
            yield committed(s.cwd);
            return;
          }
          cut.at = true;
          await turnEnds.promise;
          yield PARKED_LEG;
        }),
    };
    const { b, running } = await onACard(slow);
    expect(await until(() => cut.at, STEP_MS)).toBe(true);
    expect(b.tasks.kill('1').ok).toBe(true);
    turnEnds.resolve(undefined);
    const outcome = await ended(running);
    exits.resolve(undefined);
    await b.stop();
    expect(outcome).toContain('killed by you');
  }, caseMs(2));
});

/** A first leg that works until the runner cuts it to ask for a checkpoint. That ask waits on its card long enough to
 *  park. Every input it is sent is kept in `sent`. These cases were driven by the watch's stop on a
 *  check going backwards until 2026-11-16, when that streak became a note on the row: your stop is the kill that
 *  still lands on a worker with no process to interrupt. */
type Asking = { readonly sent: string[] };
const asksOnACut = (o: Asking): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (s) => {
    const leg = interruptible();
    return parkable(s, { session: 'session-cut', capability: SCRIPTED, interrupt: leg.interrupt }, async function* (input, card) {
      leg.sent();
      o.sent.push(input);
      yield TOOL;
      yield { type: 'result', id: 't1', tail: '', ok: true, lines: [] };
      if (input !== CHECKPOINT_PROMPT) yield await leg.until();
      else if (!(await card())) yield PARKED_LEG;
    });
  },
});

/** Task 1 on `asksOnACut(o)`, told something so the runner asks for a checkpoint, and stopped by you once `meanwhile`
 *  is done; `stoppedAt` is how many events had been seen when the stop was asked. */
const toldThenStopped = async (o: Asking, meanwhile: (r: Running) => Promise<void>): Promise<Running & { readonly stoppedAt: number }> => {
  const running = await runOn(asksOnACut(o), await tempRepo());
  expect(running.b.runner?.tell('1', 'where are you?').ok).toBe(true);
  await meanwhile(running);
  const stoppedAt = running.seen.length;
  expect(running.b.tasks.kill('1').ok).toBe(true);
  return { ...running, stoppedAt };
};

/** The task ended on your stop, and no leg ran on the answers its checkpoint waited on. */
const endedOnTheStop = async ({ b, running }: Running, sent: readonly string[]): Promise<void> => {
  const outcome = await ended(running);
  await b.stop();
  expect(outcome).toContain('killed by you');
  expect(sent.filter((input) => input.startsWith('Continue.'))).toEqual([]);
};

describe('a stop that lands on a parked task', () => {
  onHost('wakes the wait for its answer, and the task ends stopped (R20 pass 8)', async () => {
    const sent: string[] = [];
    const stopped = await toldThenStopped({ sent }, ({ seen }) => parkedIn(seen));
    await endedOnTheStop(stopped, sent);
    const parkedAt = stopped.seen.findIndex((e) => e.type === 'worker.parked');
    expect(parkedAt).toBeGreaterThan(-1);
    expect(parkedAt).toBeLessThan(stopped.stoppedAt);
  }, caseMs(3));

});

/** Parks on its card; resumed, it checkpoints without making the call again, and makes it only in the leg after. */
const putsItOff = (): WorkerAdapter => {
  let putOff = false;
  return {
    capability: SCRIPTED,
    spawn: (s) =>
      parkable(s, { session: 'session-later', capability: SCRIPTED }, async function* (_input, card) {
        yield TOOL;
        if (s.resume !== undefined && !putOff) {
          putOff = true;
          yield { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', remaining: ['make the proof'] }) };
        } else yield (await card()) ? committed(s.cwd) : PARKED_LEG;
      }),
  };
};

describe('an answer the resumed leg never used', () => {
  onHost('is gone once that leg has ended: the call made a leg later is asked again (R20 pass 8)', async () => {
    const { b, seen, running } = await runOn(putsItOff(), await tempRepo());
    const cards = (): readonly string[] => seen.flatMap((e) => (e.type === 'question.asked' ? [e.questionId] : []));
    await parkedIn(seen);
    b.asker.answer(cards()[0] ?? '', 'allow');
    // A second card for the call — or the task over without one, which is the answer outliving its leg.
    expect(await until(() => cards().length > 1 || seen.some((e) => e.type === 'task.done'), STEP_MS)).toBe(true);
    const second = cards()[1];
    if (second !== undefined) b.asker.answer(second, 'allow');
    const outcome = await ended(running);
    await b.stop();
    expect(outcome).toBe('done');
    expect(cards()).toHaveLength(2);
  }, caseMs(3));
});

/** A worker that waits on a card for its one call, and whose park goes on until it is interrupted — the kill. */
const parksUntilKilled = (): { readonly adapter: WorkerAdapter; readonly parking: () => boolean } => {
  let parking = false;
  const adapter: WorkerAdapter = {
    capability: SCRIPTED,
    spawn: (s) => {
      const channels = cuttable(s);
      const killed = Promise.withResolvers<undefined>();
      return scriptedWorker(s.workerId, async function* (): AsyncGenerator<WorkerEvent> {
        yield { type: 'tool', id: 't0', name: 'Bash', input: CALL.input, parent: null };
        const refused = denialOf(await channels.onPermission(CALL));
        yield { type: 'error', message: refused === PARKED_CALL ? 'interrupted: parked' : 'not asked to park' };
      }, {
        interrupt: () => {
          killed.resolve(undefined);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
        park: async () => {
          channels.cut();
          parking = true;
          await killed.promise;
          return ok('session-1');
        },
      });
    },
  };
  return { adapter, parking: () => parking };
};

// A kill that lands while its task's worker is parking (P15): the park finishing after the kill must say nothing (R20
// review, M3; R29). `parking.test.ts` pins the same on real processes, on the host only; this pins the order itself,
// with no process, so the jail runs it too — the park ends at the very moment the kill reaches the worker, before the
// runner has written the task's outcome, whatever the machine's timing.
describe('a kill that lands while its worker is parking', () => {
  onHost('says nothing of the park that ends after it, and the task ends killed', async () => {
    const w = parksUntilKilled();
    const { b, seen, running } = await runOn(w.adapter, await tempRepo());
    expect(await until(w.parking, STEP_MS)).toBe(true);
    expect(b.tasks.kill('1').ok).toBe(true);
    const outcome = await running;
    await b.stop();
    expect(outcome.ok ? '' : outcome.error).toContain('killed by you');
    expect(seen.filter((e) => e.type === 'worker.parked')).toEqual([]);
  }, caseMs(3));
});

// S112 (2026-10-15): `/pause 262` was taken — "pauses at its next checkpoint" — and a second later the task ended
// `task.failed` on `error_during_execution`, with no checkpoint kept. An accepted pause lands as a pause, with a
// checkpoint on the row, on every road: a checkpoint ask the vendor ends at once, a second pause while that ask is
// written, a worker parked on its card, one with its card still up, and a wait between legs on its checkpoint's own
// question. A pause answers, skips and takes down no card: on a card it waits for your answer, the call runs, and only
// then does the pause reach the worker. The task's checkout stays where it is.
const EDE = 'error_during_execution [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null';
const PAUSED_BY_YOU = pausedOutcome(BY_YOU);

/** How many times the runner interrupted a worker of this adapter, and what each of its workers was spawned with. */
type Interrupts = { n: number; readonly spawns: SpawnOptions[] };

/** A parkable worker on `session` whose interrupt ends the leg it is in, and counts each time it is called. */
const counted = (interrupts: Interrupts, session: string, send: (s: SpawnOptions, leg: ReturnType<typeof interruptible>) => (input: string, card: Card) => AsyncGenerator<WorkerEvent>): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (s) => {
    interrupts.spawns.push(s);
    const leg = interruptible();
    const interrupt = (): void => {
      interrupts.n += 1;
      leg.interrupt();
    };
    return parkable(s, { session, capability: SCRIPTED, interrupt }, send(s, leg));
  },
});

/** A leg that works until it is interrupted, and a checkpoint ask the vendor ends at once in `ends` — #262's words
 *  unless given others — or, given `release`, one that writes its checkpoint once released, and ends in that error
 *  only if it is interrupted first. */
const endsAtOnce = (interrupts: Interrupts, { release, ends = EDE, known = {} }: { readonly release?: Promise<void>; readonly ends?: string; readonly known?: Caused } = {}): WorkerAdapter =>
  counted(interrupts, 'session-ede', (_s, leg) =>
    async function* (input) {
      leg.sent();
      yield TOOL;
      if (input !== CHECKPOINT_PROMPT) yield await leg.until();
      else if (release === undefined) yield { type: 'error', message: ends, ...known };
      else yield (await Promise.race([release.then(() => null), leg.until().then(() => ({ type: 'error', message: ends, ...known }) satisfies WorkerEvent)])) ?? { type: 'output', output: emptyCheckpoint({ goal: 'g', remaining: ['written'] }) };
    });

/** The call, run once its card was answered: proof.txt committed, and the call's result. */
const ran = (cwd: string, id = 't1'): WorkerEvent => {
  committed(cwd);
  return { type: 'result', id, tail: 'proof', ok: true, lines: [] };
};

/** A call run beside the answered one, whose result comes first. */
const LINT: WorkerEvent = { type: 'tool', id: 'lint', name: 'Bash', input: { command: 'npm run lint' }, parent: null };

/** A worker whose one call waits on its card, and parks once it has waited long enough. Answered, the call runs and
 *  the worker works on until it is interrupted; asked for a checkpoint, it writes one. Given `reopened`, the session
 *  reopened past its park asks the answered call again under a new id with a lint beside it, the lint's result comes
 *  first, and `reopened.before` is how many interrupts the worker had when the answered call began to run. */
const onItsCard = (interrupts: Interrupts, reopened?: { before: number }): WorkerAdapter =>
  counted(interrupts, 'session-card', (s, leg) =>
    async function* (input, card) {
      leg.sent();
      if (input === CHECKPOINT_PROMPT) {
        yield { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', done: ['proof.txt'], remaining: ['r'] }) };
        return;
      }
      const again = s.resume === undefined ? undefined : reopened;
      yield again === undefined ? TOOL : { ...TOOL, id: 't2' };
      if (again !== undefined) yield LINT;
      if (!(await card())) {
        yield PARKED_LEG;
        return;
      }
      if (again !== undefined) {
        yield { type: 'result', id: 'lint', tail: 'clean', ok: true, lines: [] };
        again.before = interrupts.n;
      }
      yield ran(s.cwd, again === undefined ? 't1' : 't2');
      yield await leg.until();
    });

/** Task 1 ended paused by you: the row says paused and holds a checkpoint, nothing failed, and its checkout is there.
 *  Read before the stop, which removes an ephemeral pool's checkouts — the paused task's own is still there until then. */
const pausedWithACheckpoint = async ({ b, seen, running }: Running): Promise<{ readonly cp: Checkpoint; readonly worktree: string }> => {
  expect(await ended(running)).toBe(PAUSED_BY_YOU);
  const { state, worktree, checkpoint } = board(b.store, '1') ?? { state: 'no row', worktree: '', checkpoint: null };
  expect(existsSync(worktree ?? '')).toBe(true);
  expect(state).toBe('paused');
  expect(seen.filter((e) => e.type === 'task.failed' || e.type === 'task.paused').map((e) => e.type)).toEqual(['task.paused']);
  const cp = parseCheckpoint(checkpoint);
  if (cp === null) throw new Error('the paused row holds no checkpoint');
  return { cp, worktree: worktree ?? '' };
};

/** `/pause 1`, taken. */
const pauseIt = ({ b }: Running): void => {
  expect(b.tasks.pause('1').ok).toBe(true);
};

/** Every worker of task 1 — the ones in its checkout, never the pool's spare — ran in the one jail the first was
 *  spawned in: a pause, a park and its resume changed none. */
const inOneJail = ({ spawns }: Interrupts, worktree: string): void => {
  const its = spawns.filter((s) => s.cwd === worktree);
  expect(its.length).toBeGreaterThan(0);
  // Its boundary — backend, network, bridge, rules — and never its wrappers, which each spawn makes anew.
  const boundaries = its.map((s) => JSON.stringify(s.jail));
  expect(boundaries[0]).toContain('"net"');
  expect(new Set(boundaries).size).toBe(1);
};

/** A moment after the pause the task is still on its card: up, unanswered and still task 1's, its worker never
 *  interrupted under it, and the one worker it was spawned with — the call stays in the jail it was asked in. */
const stillOnItsCard = async ({ b, seen }: Running, card: string, interrupts: Interrupts): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  expect(seen.some((e) => e.type === 'task.paused' || e.type === 'task.failed' || e.type === 'task.done')).toBe(false);
  expect(b.asker.pending().find((q) => q.questionId === card)?.taskId).toBe('1');
  expect(seen.some((e) => e.type === 'question.answered')).toBe(false);
  expect(interrupts.n).toBe(0);
  const worktree = board(b.store, '1')?.worktree ?? '';
  expect(interrupts.spawns.filter((s) => s.cwd === worktree)).toHaveLength(1);
  inOneJail(interrupts, worktree);
};

/** Every answer the card got: yours, and nothing the pause said for you. */
const answersOf = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []));

/** You answer the card, the call runs, and the pause lands after it: paused with the worker's checkpoint, in its jail. */
const answeredThenPaused = async (r: Running, card: string, interrupts: Interrupts): Promise<void> => {
  r.b.asker.answer(card, 'allow');
  const { cp, worktree } = await pausedWithACheckpoint(r);
  const proof = existsSync(join(worktree, 'proof.txt'));
  inOneJail(interrupts, worktree);
  await r.b.stop();
  expect(proof).toBe(true);
  expect(cp.done).toEqual(['proof.txt']);
  expect(answersOf(r.seen)).toEqual(['allow']);
};

/** You pause the task on its card: it stays there, its worker not resumed under it, until you answer — then the call
 *  runs and the task ends paused. */
const pausedThroughItsCard = async (r: Running, card: string, interrupts: Interrupts): Promise<void> => {
  pauseIt(r);
  await stillOnItsCard(r, card, interrupts);
  const resumed = r.seen.some((e) => e.type === 'worker.resuming');
  await answeredThenPaused(r, card, interrupts);
  expect(resumed).toBe(false);
};

/** The same, on a worker that parked on its card first: it is resumed for your answer, and only then. */
const parkedThroughItsCard = async (adapter: WorkerAdapter, interrupts: Interrupts): Promise<void> => {
  const r = await runOn(adapter, await tempRepo());
  const card = await cardUp(r.seen);
  await parkedIn(r.seen);
  await pausedThroughItsCard(r, card, interrupts);
  expect(r.seen.some((e) => e.type === 'worker.resuming')).toBe(true);
};

describe('a pause the runner took (S112)', () => {
  onHost('ends paused with a checkpoint when the checkpoint ask ends at once in error_during_execution, never task.failed', async () => {
    const interrupts = { n: 0, spawns: [] };
    const r = await runOn(endsAtOnce(interrupts), await tempRepo());
    pauseIt(r);
    const { cp } = await pausedWithACheckpoint(r);
    await r.b.stop();
    expect(cp.goal).toBe('make the proof');
  }, caseMs(1));

  // #297's re-check: an error of the checkpoint ask that is not the vendor ending a turn it was interrupted in is the
  // worker's, and the task fails with it said — never a clean pause that hides it.
  onHost.each(OWN_ERRORS)('keeps the checkpoint ask’s own error %s and ends only as %s', async (error, terminal, known) => {
    const interrupts = { n: 0, spawns: [] };
    const r = await runOn(endsAtOnce(interrupts, { ends: error, known }), await tempRepo());
    pauseIt(r);
    const outcome = await ended(r.running);
    await r.b.stop();
    expect(outcome).toContain(error);
    expect(r.seen.filter((e) => e.type === 'task.failed' || e.type === 'task.paused').map((e) => e.type)).toEqual([terminal]);
  }, caseMs(1));

  onHost('keeps the checkpoint the ask writes when a second pause lands while it is written, and does not cut it short', async () => {
    const interrupts = { n: 0, spawns: [] };
    const release = Promise.withResolvers<undefined>();
    const r = await runOn(endsAtOnce(interrupts, { release: release.promise }), await tempRepo());
    // A first pause, as #262's was, then yours while the checkpoint it asked for is being written.
    expect(r.b.tasks.pause('1', 'by the first pause').ok).toBe(true);
    // The checkpoint ask is under way once its own call shows.
    expect(await until(() => r.seen.filter((e) => e.type === 'worker.tool').length > 1, STEP_MS)).toBe(true);
    pauseIt(r);
    expect(interrupts.n).toBe(1);
    release.resolve(undefined);
    const { cp } = await pausedWithACheckpoint(r);
    await r.b.stop();
    expect(cp.remaining).toEqual(['written']);
  }, caseMs(2));

  onHost('waits out a worker parked on its card: the card stays up until you answer it, then the call runs and the task ends paused', async () => {
    const interrupts = { n: 0, spawns: [] };
    await parkedThroughItsCard(onItsCard(interrupts), interrupts);
  }, caseMs(3));

  // #297's re-check: the reopened session asks the answered call again under a new id, with a call beside it whose
  // result comes first. That result is no reason to reach the worker: the answered call has not run yet.
  onHost('waits past a park on the answered call asked again, never on a result run beside it', async () => {
    const interrupts = { n: 0, spawns: [] };
    const reopened = { before: -1 };
    await parkedThroughItsCard(onItsCard(interrupts, reopened), interrupts);
    expect(reopened.before).toBe(0);
    expect(interrupts.n).toBe(1);
  }, caseMs(3));

  onHost('never cuts a call short whose card is up: the pause reaches the worker once you answered and the call ran', async () => {
    const interrupts = { n: 0, spawns: [] };
    const r = await runOn(onItsCard(interrupts), await tempRepo(), { parkAfterMs: 5_000 });
    await pausedThroughItsCard(r, await cardUp(r.seen), interrupts);
    expect(interrupts.n).toBe(1);
    expect(r.seen.some((e) => e.type === 'worker.parked')).toBe(false);
  }, caseMs(2));

});

/** Asks its one call, parked on it. Reopened, it asks that call again (`again`), or `next` instead, or goes on without
 *  either, and commits. */
const asksOnce = (lives: Life[], { again, next = CALL }: { readonly again: boolean; readonly next?: PermissionRequest }): WorkerAdapter =>
  living(lives, (s, life) =>
    parkable(s, { session: life.session, capability: SCRIPTED }, async function* (input, card) {
      life.inputs.push(input);
      if (input === CHECKPOINT_PROMPT) {
        yield { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', done: ['proof.txt'] }) };
        return;
      }
      if (life.resume !== null && !again) {
        yield committed(s.cwd);
        return;
      }
      yield TOOL;
      if (!(await card(life.resume === null ? CALL : next))) yield PARKED_LEG;
      else yield existsSync(join(s.cwd, 'proof.txt')) ? reportWith('wrote proof.txt', ['proof.txt'], 'added') : committed(s.cwd);
    }),
  );

/** The cards raised so far, oldest first. */
const cardsIn = (seen: readonly Stamped[]): readonly { readonly id: string; readonly text: string }[] => seen.flatMap((e) => (e.type === 'question.asked' ? [{ id: e.questionId, text: e.text }] : []));

/** The lives a parked session was reopened as, on the worker and session that parked. */
const reopenedOf = (seen: readonly Stamped[], lives: readonly Life[]): readonly Life[] => {
  const task = taskLife(seen, lives), back = lives.filter((l) => l.resume !== null);
  expect(back.map((l) => `${l.workerId} ${l.resume ?? ''}`)).toEqual([`${task?.workerId ?? ''} ${task?.session ?? ''}`]);
  return back;
};
const NOT_ANSWERED = 'While this session was parked, nobody answered this. It is not a refusal:\n- `run: touch proof.txt` was not run: nobody answered the card';
/** The task ended done, never paused, on the session that parked, which read first that nobody answered. */
const wentOn = async ({ b, seen, running }: Running, lives: readonly Life[]): Promise<void> => {
  const outcome = await Promise.race([running, new Promise<null>((resolve) => { setTimeout(resolve, STEP_MS, null); })]);
  await b.stop();
  expect(outcome?.ok).toBe(true);
  expect(reopenedOf(seen, lives)[0]?.inputs[0]).toContain(NOT_ANSWERED);
  expect(seen.filter((e) => e.type === 'task.paused')).toEqual([]);
};

describe('a parked task whose card nobody answered', () => {
  // The clock and the last client going close a card with the same word.
  onHost.each([true, false])('goes on on its session, told nobody answered, and may ask again (asks again: %s)', async (again) => {
    const lives: Life[] = [];
    const r = await runOn(asksOnce(lives, { again }), await tempRepo()), { b, seen } = r;
    await parkedIn(seen);
    expect(b.asker.denyAll()).toBe(1);
    if (again) {
      expect(await until(() => cardsIn(seen).length === 2, STEP_MS)).toBe(true);
      b.asker.answer(cardsIn(seen)[1]?.id ?? '', 'allow');
    }
    await wentOn(r, lives);
    expect(cardsIn(seen)).toHaveLength(again ? 2 : 1);
  }, caseMs(4));

  // Told once: a worker left alone all night with a step only a person can allow spends one resume on it, not one a card.
  onHost.each([['the same call', CALL], ['another', { ...CALL, input: { command: 'git push' }, what: 'run: git push' }]] as const)('waits on its next card after that, %s, and goes on from a late yes with no /resume', async (_which, next) => {
    const lives: Life[] = [];
    const { b, seen, running } = await runOn(asksOnce(lives, { again: true, next }), await tempRepo());
    const parks = (): number => seen.filter((e) => e.type === 'worker.parked').length;
    await parkedIn(seen);
    expect(b.asker.denyAll()).toBe(1);
    expect(await until(() => parks() === 2, STEP_MS)).toBe(true);
    const second = cardsIn(seen)[1]?.id ?? '';
    expect([b.asker.denyAll(), b.asker.waitedOn('1').map((q) => q.questionId), reopenedOf(seen, lives).length]).toEqual([0, [second], 1]);
    expect(b.asker.answer(second, 'allow', 'owner')).toBe(true);
    const outcome = await Promise.race([running, new Promise<null>((resolve) => { setTimeout(resolve, STEP_MS, null); })]);
    await b.stop();
    expect([outcome?.ok, cardsIn(seen).length, lives.filter((l) => l.resume !== null).length, seen.filter((e) => e.type === 'task.paused').length]).toEqual([true, 2, 2, 0]);
  }, caseMs(5));

  onHost('goes on the same way when the park was inside the checkpoint the runner asked for', async () => {
    const r = await toldAndAsked();
    await parkedIn(r.seen);
    r.b.asker.answer(r.card, NO_CLIENT);
    await wentOn(r, r.lives);
  }, caseMs(3));

  onHost('stays paused by you when you paused it on that card, even where the worker never makes the call again', async () => {
    const r = await runOn(asksOnce([], { again: false }), await tempRepo());
    await parkedIn(r.seen);
    pauseIt(r);
    r.b.asker.answer(cardsIn(r.seen)[0]?.id ?? '', NO_CLIENT);
    const { cp } = await pausedWithACheckpoint(r);
    await r.b.stop();
    expect(cp.done).toEqual(['proof.txt']);
  }, caseMs(3));

  // Words taken for an opening that a stop then ends must not be dropped: the next start would owe nothing, and
  // Briefy's own are in no history of the user's to read back.
  onHost('hands words told while paused to the start after one stopped before its worker heard them, once', async () => {
    const lives: Life[] = [];
    const r = await runOn(asksOnce(lives, { again: false }), await tempRepo());
    const { b, seen } = r;
    await parkedIn(seen);
    pauseIt(r);
    b.asker.answer(cardsIn(seen)[0]?.id ?? '', NO_CLIENT);
    await pausedWithACheckpoint(r);
    const before = lives.flatMap((l) => l.inputs).length;
    expect([b.tasks.tell('1', 'use pnpm').ok, b.runner?.tell('1', 'the answer is yes', 'briefy').ok]).toEqual([true, true]);
    let stop = true;
    b.bus.subscribe((e) => {
      if (e.type === 'task.started' && stop) {
        stop = false;
        b.tasks.kill('1');
      }
    });
    expect((await b.tasks.resume('1')).ok).toBe(true);
    expect(await until(() => !stop && board(b.store, '1')?.state !== 'running', STEP_MS)).toBe(true);
    expect(lives.flatMap((l) => l.inputs)).toHaveLength(before);
    expect((await b.tasks.resume('1', '', undefined, true)).ok).toBe(true);
    expect(await until(() => cardsIn(seen).length === 2, STEP_MS)).toBe(true);
    b.asker.answer(cardsIn(seen)[1]?.id ?? '', 'allow');
    expect(await until(() => seen.some((e) => e.type === 'task.done'), STEP_MS)).toBe(true);
    await b.stop();
    const inputs = lives.flatMap((l) => l.inputs).join('\n');
    expect(['use pnpm', 'the answer is yes'].map((words) => inputs.split(words).length - 1)).toEqual([1, 1]);
    expect(seen.flatMap((e) => (e.type === 'task.started' ? [e.owed ?? []] : e.type === 'task.heard' ? [['heard', ...e.words]] : []))).toEqual([[], ['use pnpm', 'the answer is yes'], ['use pnpm', 'the answer is yes'], ['heard', 'use pnpm', 'the answer is yes']]);
  }, caseMs(9));
});

const GREEN = 'green';

/** The watch's verdicts on this task so far, green and red, off the bus every spawn is handed. */
const verdictsOn = (s: SpawnOptions): { readonly green: () => number; readonly red: () => number } => {
  const seen = { green: 0, red: 0 };
  s.bus.subscribe((e) => {
    if (e.type === 'task.progress') seen[e.ok ? 'green' : 'red'] += 1;
  });
  return { green: () => seen.green, red: () => seen.red };
};

/** A leg that turns the repo's check green, red for two of the watch's streaks, green again, and reports — as a change
 *  half made across files is red along the way. **Each write waits for the watch's verdict on it** (strays §25.97 row
 *  9: a write that landed before the last was judged restarted the quiet window, and runs went missing); one whose
 *  verdict never came is named in `unjudged`, and the leg writes no more reds. A later input gets the same report. */
const twoStreaksThenGreen = (interrupts: Interrupts, sent: string[], unjudged: string[]): WorkerAdapter =>
  counted(interrupts, 'session-streaks', (s) => {
    const verdicts = verdictsOn(s);
    const judged = async (file: string, verdict: () => boolean, ms: number): Promise<boolean> => {
      writeFileSync(join(s.cwd, file), `${file}\n`);
      if (await until(verdict, ms)) return true;
      unjudged.push(file);
      return false;
    };
    return async function* (input) {
      sent.push(input);
      if (sent.length > 1) {
        yield reportWith('wrote proof.txt', ['proof.txt', GREEN], 'added');
        return;
      }
      yield TOOL;
      // An open call holds the watch (S39): its result comes before the writes the watch must judge.
      yield { type: 'result', id: 't1', tail: '', ok: true, lines: [] };
      const reds: string[] = [];
      if (await judged(GREEN, () => verdicts.green() > 0, FIRST_JUDGED_MS))
        for (let red = 1; red <= 2 * PROGRESS.backwardsRuns; red += 1) {
          // A verdict on this write, not any red so far: a run the watch made before `green` is not this one's.
          const before = verdicts.red();
          rmSync(join(s.cwd, GREEN), { force: true });
          reds.push(`red-${String(red)}`);
          if (!(await judged(reds.at(-1) ?? '', () => verdicts.red() > before, JUDGED_MS))) break;
        }
      for (const file of reds) rmSync(join(s.cwd, file), { force: true });
      writeFileSync(join(s.cwd, GREEN), `${GREEN}\n`);
      yield committed(s.cwd, [GREEN]);
    };
  });

/** Every write of `twoStreaksThenGreen` waited for, and the verifier's run on the report. */
const STREAKS_MS = FIRST_JUDGED_MS + (2 * PROGRESS.backwardsRuns + 1) * JUDGED_MS;

/** Waits on a card inside a call of one of Briefy's own tools, keeps what the call returned, and commits once `goOn` lets
 *  it. A park cancels the call, as a vendor's client does when its turn is cut. */
const asksInside = (told: string[], call: (s: SpawnOptions, signal: AbortSignal) => Promise<string>, goOn: Promise<unknown> = Promise.resolve()): WorkerAdapter =>
  living([], (s, life) => {
    const cancel = new AbortController();
    const worker = parkable(s, { session: life.session, capability: SCRIPTED }, async function* () {
      yield TOOL;
      const said = await call(s, cancel.signal);
      if (cancel.signal.aborted) { yield PARKED_LEG; return; }
      told.push(said);
      await goOn;
      yield committed(s.cwd);
    });
    return { ...worker, park: () => { cancel.abort(); return Promise.resolve(ok(life.session)); } };
  });

const NOT_A_NO = 'nobody answered the card, so this was not run. It is not a refusal: you may make the call again when you need this step';
const PRESS: PermissionRequest = { tool: BROWSER_TOOL_WIRE, input: { action: 'click' }, what: 'click Save', blastRadius: 'changes https://example.com', reversible: false };

/** Its card is still up, its worker unparked and told nothing, once the time a park waits is well past. */
const upPastThePark = async ({ seen }: Running, told: readonly string[]): Promise<void> => {
  expect(await until(() => cardsIn(seen).length === 1, STEP_MS)).toBe(true);
  await new Promise((resolve) => { setTimeout(resolve, PARK_AFTER_MS * 4); });
  expect([answersOf(seen), seen.filter((e) => e.type === 'worker.parked').length, told]).toEqual([[], 0, []]);
};
const decisionsIn = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'permission.decision' ? [e.decision] : []));

describe('a card nobody answered, raised inside a call of a tool of Briefy’s own', () => {
  onHost('stays up past the park, then tells the worker nobody answered, and its task runs on', async () => {
    const told: string[] = [], goOn = Promise.withResolvers<undefined>();
    const outside = async (s: SpawnOptions, signal: AbortSignal): Promise<string> => (await runOutside(s.browser?.outside, 'echo ran', signal)).content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    // In Briefy's home: a worker can write the shared temp folder, and a run outside the sandbox is refused there.
    const r = await runOn(asksInside(told, outside, goOn.promise), await tempRepo(join(paths.home, `outside-park-${String(process.pid)}`)));
    await upPastThePark(r, told);
    r.b.asker.answer(cardsIn(r.seen)[0]?.id ?? '', NO_CLIENT);
    expect(await until(() => told.length === 1, STEP_MS)).toBe(true);
    await new Promise((resolve) => { setTimeout(resolve, SETTLE_MS); });
    expect([told, decisionsIn(r.seen), board(r.b.store, '1')?.state]).toEqual([[`not run outside the sandbox: ${NOT_A_NO}`], ['unanswered'], 'running']);
    expect(r.seen.some((e) => e.type === 'task.paused' || e.type === 'worker.parked')).toBe(false);
    goOn.resolve(undefined);
    await r.b.stop();
  }, caseMs(4));

  onHost('lets the task end as any other when the last client goes', async () => {
    const told: string[] = [];
    const press = (s: SpawnOptions, signal: AbortSignal): Promise<string> => {
      const ask = async (): Promise<string> => (await s.browser?.gate(signal)?.card(PRESS)) ?? 'allowed';
      return s.browser?.calling?.(ask) ?? ask();
    };
    const r = await runOn(asksInside(told, press), await tempRepo());
    await upPastThePark(r, told);
    expect(r.b.asker.denyAll()).toBe(1);
    expect(await until(() => r.seen.some((e) => e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused'), STEP_MS)).toBe(true);
    await r.b.stop();
    expect([told, decisionsIn(r.seen)]).toEqual([[NOT_A_NO], ['unanswered']]);
    expect(r.seen.filter((e) => e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused').map((e) => e.type)).toEqual(['task.done']);
  }, caseMs(4));
});

// For the whole file, as every mock is; the case below is the one that waits on the watch.
vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).quickWatch(await importOriginal()));

// Bench task h-56675221 (2026-11-16): the check green, then red for six runs while the worker renamed a function across
// files, each run on a tree it had changed. Its turn was cut at the first streak to tell it the step it had just
// announced, and the task stopped at the second, 9 s after it wrote that the tests came next. A streak is a note on
// the row; the worker's turn runs on, and a check still red at its report is the verifier's.
describe('a check going backwards mid-turn', () => {
  onHost('is a note on the row per streak: it interrupts nothing, stops nothing, and the task ends done', async () => {
    const interrupts: Interrupts = { n: 0, spawns: [] };
    const sent: string[] = [];
    const unjudged: string[] = [];
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'proof', run: `test -f ${GREEN}` }] }) }, 'a check to go backwards');
    const { b, seen, running } = await runOn(twoStreaksThenGreen(interrupts, sent, unjudged), cwd);
    const outcome = await running;
    await b.stop();
    const alerts = (kind: string, words = ''): number => seen.filter((e) => e.type === 'task.alert' && e.kind === kind && e.detail.includes(words)).length;
    expect(unjudged).toEqual([]);
    expect(interrupts.n).toBe(0);
    expect(alerts('trajectory')).toBe(0);
    expect(alerts('declared', 'was green and has been red')).toBe(2);
    expect(sent).toHaveLength(1);
    expect(outcome.ok, outcome.ok ? '' : outcome.error).toBe(true);
  }, caseMs(2, STREAKS_MS));
});

