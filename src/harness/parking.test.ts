// P15: a worker waiting on a person gives its process back, and nothing the person answered is lost across the park.
//
// The one way this can do real harm is a resume that runs without the answer, with a stale one, or twice — and the
// way a test of it goes green for the wrong reason is a fake that resumes anything. So the vendor here is strict:
// it refuses a session it never checkpointed, keeps each session's transcript, and runs a real process per worker
// that the test counts off the process table. A resume that "works" by starting fresh fails every case below.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Stamped } from '../core/events.js';
import { PARKED_ROW, RESUMING_ROW } from '../core/words.js';
import { adapterOf, CROWDED, mustBoot, NO_AUTH, ranOne, reportWith } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { denialOf, PARKED_CALL, type PermissionRequest, type Worker, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { rawSpawn, tempRepo, until } from '../workers/fixture.js';
import { emptyCheckpoint } from '../workers/report.js';
import { cuttable, exited } from '../workers/parking.js';
import type { BootOptions, Booted } from './boot.js';
import { board } from './task-fixture.js';
import { insideJail, onHost, signalPid } from '../workers/jail-fixture.js';

const PARK_AFTER_MS = 150;
const WAIT_MS = 10_000;
const PROOF = 'proof.txt';
const CALL: PermissionRequest = { tool: 'Bash', input: { command: `touch ${PROOF}`, description: 'make the proof' }, what: `run: touch ${PROOF}`, blastRadius: 'shell in the worktree', reversible: true };
const QUESTION = 'which file should hold the proof?';
/** What a report after the answers takes when it `works`: far longer than the beat a kill lands a moment after. */
const WORK_MS = 1000;

type Gate = { readonly held: Promise<void>; readonly open: () => void };
const gate = (): Gate => {
  let open = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { held, open };
};

/** One worker process's life: the id it ran under, the session it opened or resumed, and what its own waiting call
 *  was answered with. A resume is a second life of the same worker id on the same session. */
type Life = { readonly workerId: string; readonly resume: string | null; readonly session: string; readonly heard: string[] };

/** The strict vendor. `phase` says where a park is, so a case can answer inside the checkpoint or inside the exit. */
type Vendor = {
  readonly lives: Life[];
  readonly transcripts: Map<string, string[]>;
  readonly checkpointed: Set<string>;
  readonly refused: string[];
  readonly ran: string[];
  /** Terminals asked of this vendor's workers — which a parked worker must never be asked for. */
  attaches: number;
  phase: 'working' | 'checkpointing' | 'exiting' | 'gone';
  /** Processes of this worker id still in the process table — the pool boots a spare too, which is not this. */
  readonly alive: (workerId: string) => number;
};

/** `reopens`: parks on the card's call like `card`, and its session, reopened, checkpoints before any tool — so the
 *  rotation after it finds the row as the resume wrote it. */
type Script = 'card' | 'between' | 'reopens';

/** A worker that refuses to resume: what a vendor does when asked for a session it does not have. */
const refusing = (workerId: string, resume: string): Worker => ({
  id: workerId,
  capability: SCRIPTED,
  async *send(): AsyncGenerator<WorkerEvent> {
    yield await Promise.resolve({ type: 'error', message: `no session ${resume} to resume` });
  },
  interrupt: () => Promise.resolve(),
  close: () => Promise.resolve(),
});

/** A file committed and reported, so the verifier takes the report whatever the call's answer was. */
const committed = (cwd: string, file: string): WorkerEvent => {
  writeFileSync(join(cwd, file), 'written\n');
  execFileSync('git', ['-C', cwd, 'add', file]);
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', file]);
  return reportWith(`wrote ${file}`, [file], 'added');
};

/** `crowded`: the first turn says its context is past the ceiling, so the leg after its answers is a rotation.
 *  `works`: the report after the answers takes a leg's time, and an interrupt ends it with nothing run. */
/** Every stand-in this file spawned, so `afterAll` can end the ones a killed or timed-out test left behind. */
const MARKS: string[] = [];

/** A stand-in worker leaves when the process that spawned it is gone — it captures its parent at start and ends
 *  the moment that parent changes or is pid 1. Forty of these sat on the owner's machine for two days, reparented
 *  to launchd when a vitest worker died before `close` (2026-09-15); pid 1 alone is not portable, since
 *  `systemd --user` reparents an orphan to a subreaper. */
const STAND_IN = 'const p = process.ppid; setInterval(() => { if (process.ppid !== p || process.ppid === 1) process.exit(0); }, 1000);';

afterAll(() => {
  // None spawned, none to end. Inside a jail `ps` is refused (setuid root): the sweep is the backup, and each stand-in
  // still leaves on its own when its parent goes (`STAND_IN`).
  if (MARKS.length === 0 || insideJail()) return;
  const listed = execFileSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  for (const line of listed) {
    if (!MARKS.some((m) => line.includes(m))) continue;
    const pid = Number(line.trim().split(/\s+/u)[0]);
    try {
      signalPid(pid);
    } catch {
      // Already gone, or the table did not name a safe PID.
    }
  }
});

const vendor = (o: { readonly script: Script; readonly checkpoint?: Gate; readonly exit?: Gate; readonly crowded?: true; readonly works?: true }): Vendor & { readonly adapter: WorkerAdapter } => {
  const mark = `parking-vendor-${randomBytes(4).toString('hex')}`;
  MARKS.push(mark);
  const v: Vendor = {
    lives: [],
    transcripts: new Map(),
    checkpointed: new Set(),
    refused: [],
    ran: [],
    attaches: 0,
    phase: 'working',
    alive: (workerId) => execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(`${mark} ${workerId};`)).length,
  };
  let sessions = 0;
  const adapter: WorkerAdapter = {
    capability: SCRIPTED,
    spawn: (s) => {
      if (s.resume !== undefined && !v.checkpointed.has(s.resume)) {
        v.refused.push(s.resume);
        return refusing(s.workerId, s.resume);
      }
      sessions += 1;
      const life: Life = { workerId: s.workerId, resume: s.resume ?? null, session: s.resume ?? `session-${String(sessions)}`, heard: [] };
      v.lives.push(life);
      const transcript = v.transcripts.get(life.session) ?? [];
      v.transcripts.set(life.session, transcript);
      const child: ChildProcess = spawn(process.execPath, ['-e', `${STAND_IN} // ${mark} ${s.workerId};`], { cwd: s.cwd, stdio: 'ignore' });
      const channels = cuttable(s);
      const interrupted = Promise.withResolvers<undefined>();
      /** The call, asked of the person and run only when allowed. A resumed worker makes it again, reworded. */
      const call = async function* (): AsyncGenerator<WorkerEvent> {
        const again = life.resume === null ? CALL : { ...CALL, input: { command: `touch ${PROOF}`, description: 'again, now that it is answered' } };
        const decided = await channels.onPermission(again);
        const refused = denialOf(decided);
        life.heard.push(refused ?? (typeof decided === 'string' ? decided : 'edit'));
        if (refused === PARKED_CALL) yield { type: 'error', message: 'interrupted: parked' };
        else if (refused !== null) yield committed(s.cwd, 'refused.txt');
        else {
          v.ran.push(CALL.what);
          yield committed(s.cwd, PROOF);
        }
      };
      /** A checkpoint with a question until the session is sent that question back — the continuation carries it, and
       *  so does the handoff a rotated brief opens with; then the report. Whether it was sent the answer as well is
       *  each case's to read off `heard`, not a gate: a vendor that waited for it would hang on a brief without it. */
      const between = async function* (input: string): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        if (!input.includes(QUESTION)) {
          if (o.crowded === true) yield CROWDED;
          yield { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', remaining: ['make the proof'], open_questions: [QUESTION] }) };
          return;
        }
        life.heard.push(input);
        if (o.works === true && (await Promise.race([interrupted.promise.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, WORK_MS, false))]))) {
          yield { type: 'error', message: 'error_during_execution: interrupted' };
          return;
        }
        v.ran.push(CALL.what);
        yield committed(s.cwd, PROOF);
      };
      const tool = (): WorkerEvent => ({ type: 'tool', id: `t${String(transcript.length)}`, name: 'Bash', input: CALL.input, parent: null });
      /** `reopens`, once its park has been written: the session reopened checkpoints past its ceiling before any tool, and
       *  the worker the rotation after that spawns — its person already asked — does the work. */
      const afterItsPark = function* (): Generator<WorkerEvent> {
        if (life.resume !== null) {
          yield CROWDED;
          yield { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', remaining: ['make the proof'] }) };
          return;
        }
        yield tool();
        v.ran.push(CALL.what);
        yield committed(s.cwd, PROOF);
      };
      const parkOut = async (): Promise<Result<string, string>> => {
        channels.cut();
        v.phase = 'checkpointing';
        await o.checkpoint?.held;
        v.checkpointed.add(life.session);
        v.phase = 'exiting';
        await o.exit?.held;
        child.kill();
        await exited(child, WAIT_MS);
        v.phase = 'gone';
        return ok(life.session);
      };
      /** A close returns once its process is gone, and while a park is taking that process down, that is when the park
       *  is done: the time a close may take, which is where a rotation can land (loose-ends filing 6). */
      let parking: Promise<unknown> = Promise.resolve();
      return {
        id: s.workerId,
        capability: SCRIPTED,
        async *send(input: string): AsyncGenerator<WorkerEvent> {
          transcript.push(input);
          if (o.script === 'reopens' && v.checkpointed.size > 0) {
            yield* afterItsPark();
            return;
          }
          yield tool();
          yield* o.script === 'between' ? between(input) : call();
        },
        interrupt: () => {
          interrupted.resolve(undefined);
          return Promise.resolve();
        },
        attach: () => {
          v.attaches += 1;
          return err('this vendor opens no terminal');
        },
        close: async () => {
          child.kill();
          await parking;
        },
        park: () => {
          const going = parkOut();
          parking = going;
          return going;
        },
      };
    },
  };
  return Object.assign(v, { adapter });
};

/** `rows`: what the task's row said at each park, resume and rotation, read the moment each was announced. */
type Stand = { readonly b: Booted; readonly seen: Stamped[]; readonly v: Vendor; readonly rows: string[] };

const stand = async (v: Vendor & { readonly adapter: WorkerAdapter }, o: Pick<BootOptions, 'ownCalls'> = {}): Promise<Stand> => {
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [v.adapter], preferred: null, parkAfterMs: PARK_AFTER_MS, ...o });
  await b.tasks.setReviewMode('off');
  b.tasks.setProfile('manual');
  const seen: Stamped[] = [];
  const rows: string[] = [];
  b.bus.subscribe((e) => {
    seen.push(e);
    if (e.type === 'worker.parked' || e.type === 'worker.resuming' || e.type === 'worker.rotated') rows.push(board(b.store, e.taskId)?.lastAction ?? '');
  });
  return { b, seen, v, rows };
};

/** The first event this picks, however long ago it was emitted. */
const seenOf = async (s: Stand, pick: (e: Stamped) => boolean): Promise<Stamped> => {
  expect(await until(() => s.seen.some(pick), WAIT_MS)).toBe(true);
  const found = s.seen.find(pick);
  if (found === undefined) throw new Error('never seen');
  return found;
};

/** The worker id the task started on, and every life that id has had. */
const taskWorker = (s: Stand): { readonly id: string; readonly lives: readonly Life[] } => {
  const started = s.seen.find((e) => e.type === 'task.started');
  const id = started?.type === 'task.started' ? started.workerId : '';
  return { id, lives: s.v.lives.filter((l) => l.workerId === id) };
};

/** A pause long enough for anything that was going to spawn to have spawned. */
const SETTLE_MS = 200;

type Scenario = {
  readonly script: Script;
  /** Where the park is held open when the answer lands: inside the checkpoint, inside the exit, or not at all. */
  readonly answerIn?: 'checkpointing' | 'exiting';
  /** What the person answers — unless the task is killed instead. */
  readonly answer: string;
  readonly kill?: true;
  /** Let the held park go on at the moment the failed row is written rather than a beat later — the one ordering
   *  in which a park finishing could write its row over the outcome, were the hold still there to announce it. */
  readonly goesOnAt?: 'the failed row';
  readonly crowded?: true;
  /** Answered, and then killed a beat later — while the park the answer waited through is still held in its exit. */
  readonly then?: 'killed';
};

/** What one run of a scenario measured, counted and read rather than assumed. */
type Measured = {
  readonly s: Stand;
  readonly outcome: Result<unknown, string>;
  /** Processes of the task's worker: on the card, parked, and once the task was over. */
  readonly alive: readonly [number, number, number];
  /** Lives the task's worker had at the moment the answer landed, with the park still held open. */
  readonly livesAtAnswer: number;
  readonly lives: readonly Life[];
  /** The second message the task's session read — the first after the park. */
  readonly resumedWith: string;
  /** What `^A a` was told while the worker was parked. */
  readonly attach: string;
  /** The task's row once it was over, read before the daemon stopped. */
  readonly row: { readonly state: string; readonly lastAction: string };
  /** The cards still open once the task was over — what `status.pending` would hand a client attaching then. */
  readonly open: number;
};

/** The vendor with its park held open where the scenario answers: in the checkpoint, in the exit, or nowhere. */
const vendorFor = (sc: Scenario, held: Gate): Vendor & { readonly adapter: WorkerAdapter } =>
  vendor({ script: sc.script, ...(sc.answerIn === 'checkpointing' ? { checkpoint: held } : {}), ...(sc.answerIn === 'exiting' ? { exit: held } : {}), ...(sc.crowded === undefined ? {} : { crowded: sc.crowded }), ...(sc.then === undefined ? {} : { works: true }) });

/** Until the park is where the scenario answers: finished, or held open in the phase it names. -1 processes where
 *  it is still held, because a process count mid-park measures the gate, not the park. */
const untilParked = async (s: Stand, sc: Scenario): Promise<number> => {
  if (sc.answerIn !== undefined) {
    expect(await until(() => s.v.phase === sc.answerIn, WAIT_MS)).toBe(true);
    return -1;
  }
  await seenOf(s, (e) => e.type === 'worker.parked');
  return s.v.alive(taskWorker(s).id);
};

/** What the task's session read second — the first thing after its park. */
const secondMessage = (s: Stand, lives: readonly Life[]): string => s.v.transcripts.get(lives[0]?.session ?? '')?.[1] ?? '';

/** How long after the answer `then: 'killed'` kills: a beat, where everything the answer set off without waiting on
 *  the park's exit has long happened, and that exit has not. */
const BEAT_MS = 50;

const killedABeatLater = async (s: Stand): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, BEAT_MS));
  expect(s.v.phase).toBe('exiting');
  s.b.tasks.kill('1');
};

const rowOf = (s: Stand): Measured['row'] => {
  const last = board(s.b.store, '1');
  return { state: last?.state ?? '', lastAction: last?.lastAction ?? '' };
};

/** A checkpoint's question waits on its answer, and so parks, only on the old way, said off at boot: with own calls on,
 *  the default since the owner's decision 1 (2026-11-16), the owner is asked on a card and the next leg goes on at once
 *  with what does not depend on it (`answers.ts askOwner`). A worker's own call waits on its card either way. */
const play = async (sc: Scenario): Promise<Measured> => {
  const held = gate();
  const s = await stand(vendorFor(sc, held), sc.script === 'between' ? { ownCalls: 'off' } : {});
  if (!s.b.runner) throw new Error('no runner');
  const running = s.b.runner.run('1', 'make the proof', 'implement');
  if (sc.goesOnAt !== undefined) {
    s.b.bus.subscribe((e) => {
      if (e.type === 'task.failed') held.open();
    });
  }
  const asked = await seenOf(s, (e) => e.type === 'question.asked');
  const onCard = s.v.alive(taskWorker(s).id);
  // Counted off the process table while the card is still up, not read off the pool's books.
  const parked = await untilParked(s, sc);
  const attached = s.b.runner.attach('1');
  if (sc.kill === true) s.b.tasks.kill('1');
  else if (asked.type === 'question.asked') s.b.asker.answer(asked.questionId, sc.answer);
  if (sc.then === 'killed') await killedABeatLater(s);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const livesAtAnswer = taskWorker(s).lives.length;
  held.open();
  const outcome = await running;
  const after = s.v.alive(taskWorker(s).id);
  const row = rowOf(s);
  const open = s.b.asker.pending().length;
  await s.b.stop();
  const { lives } = taskWorker(s);
  return { s, outcome, alive: [onCard, parked, after], livesAtAnswer, lives, resumedWith: secondMessage(s, lives), attach: attached.ok ? '' : attached.error, row, open };
};

/** Two lives of one worker id on one session — the brief, then the answer, in one transcript — and no refusals. */
const sameSession = (m: Measured): void => {
  expect(m.lives.map((l) => l.resume)).toEqual([null, m.lives[0]?.session]);
  expect(m.s.v.refused).toEqual([]);
  expect(m.s.v.transcripts.get(m.lives[0]?.session ?? '')).toHaveLength(2);
};

/** Finished on the one worker the rotation after its answers spawned, and that worker was sent the answer — not only
 *  the question its handoff carries. */
const onItsNextWorker = (m: Measured): void => {
  expect(m.outcome.ok).toBe(true);
  const rotated = m.s.seen.filter((e) => e.type === 'worker.rotated');
  expect(rotated).toHaveLength(1);
  const next = m.s.v.lives.find((l) => rotated[0]?.type === 'worker.rotated' && l.workerId === rotated[0].to);
  expect(next?.heard.join('\n')).toContain(`A: ${PROOF}`);
};

const cardsRaised = (m: Measured): number => m.s.seen.filter((e) => e.type === 'question.asked').length;

/** Stopped by you, on its one life, with its outcome as the last word on its row — and its card taken down, closed
 *  on every client the way an answered one is, with no answer said for it: nobody is left to read one. */
const killedOnce = (m: Measured): void => {
  expect(m.outcome.ok ? '' : m.outcome.error).toContain('killed by you');
  expect(m.lives).toHaveLength(1);
  expect(m.row).toEqual({ state: 'failed', lastAction: '' });
  expect(m.open).toBe(0);
  const asked = m.s.seen.find((e) => e.type === 'question.asked');
  expect(m.s.seen.some((e) => e.type === 'question.answered' && asked?.type === 'question.asked' && e.questionId === asked.questionId)).toBe(true);
  expect(m.s.seen.some((e) => e.type === 'task.answered')).toBe(false);
};

/** Parked with no process, resumed on its own session, finished — and the row said both on the way. */
const parkedAndResumed = (m: Measured): void => {
  expect(m.outcome.ok).toBe(true);
  expect(m.alive).toEqual([1, 0, 0]);
  expect(m.s.rows).toEqual([PARKED_ROW, RESUMING_ROW]);
  sameSession(m);
};

/** An allow, spent once: the resumed session read it, the live process was told only that it was parked, and the
 *  call ran one time. */
const allowedOnce = (m: Measured): void => {
  expect(m.resumedWith).toContain(`\`${CALL.what}\` is allowed`);
  expect(m.lives.map((l) => l.heard)).toEqual([[PARKED_CALL], ['allow']]);
  expect(m.s.v.ran).toEqual([CALL.what]);
};

describe('a worker waiting on a card', () => {
  onHost('gives its process back while it waits, and resumes the same session with the answer, once', async () => {
    const m = await play({ script: 'card', answer: 'allow' });
    parkedAndResumed(m);
    allowedOnce(m);
    expect(cardsRaised(m)).toBe(1);
    // No terminal on a parked session: it would write the transcript beside the resumed worker (R20 review, B1).
    expect(m.attach).toContain('parked on your answer');
    expect(m.s.v.attaches).toBe(0);
  });

  onHost('carries an answer that lands while the parked process is still exiting — to the resume, not to that process', async () => {
    const m = await play({ script: 'card', answerIn: 'exiting', answer: 'allow' });
    expect(m.outcome.ok).toBe(true);
    // Still exiting, answer in hand: no second life may start on a session a live process is writing.
    expect(m.livesAtAnswer).toBe(1);
    sameSession(m);
    allowedOnce(m);
  });

  onHost('carries an answer that lands before the checkpoint has finished', async () => {
    const m = await play({ script: 'card', answerIn: 'checkpointing', answer: 'deny' });
    expect(m.livesAtAnswer).toBe(1);
    sameSession(m);
    // The answer was a no: the resumed session reads it, and the call it makes again is refused from that answer —
    // not by a second card.
    expect(m.resumedWith).toContain('was not run: denied by the user');
    expect(m.lives.map((l) => l.heard)).toEqual([[PARKED_CALL], ['denied by the user']]);
    expect(m.s.v.ran).toEqual([]);
    expect(cardsRaised(m)).toBe(1);
  });

  onHost('stops when it is killed while parked, without resuming anything', async () => {
    const m = await play({ script: 'card', answer: '', kill: true });
    killedOnce(m);
    expect(m.alive).toEqual([1, 0, 0]);
  });

  // No `worker.parked` for a task that is over, and no parked row written over its outcome (R20 review) — in either
  // half of a park that is still under way when the failed row is written, and when it goes on at that very moment:
  // the row is written and the hold let go in one step, so a park that finishes after can announce nothing.
  onHost('says nothing of a park that ends after the task was killed during its exit, or during its checkpoint', async () => {
    const scenarios: readonly Scenario[] = [{ script: 'card', answerIn: 'exiting', answer: '', kill: true }, { script: 'card', answerIn: 'checkpointing', answer: '', kill: true }, { script: 'card', answerIn: 'exiting', answer: '', kill: true, goesOnAt: 'the failed row' }];
    for (const sc of scenarios) {
      const m = await play(sc);
      killedOnce(m);
      expect(m.s.seen.some((e) => e.type === 'worker.parked')).toBe(false);
    }
  });

  // R20 review of the rotate lane's second round: "resuming" is the other word a park writes on the row, and a session
  // that, reopened, checkpoints before any tool rotates with it still there — a client attaching during the next
  // worker's boot restored that worker as held (R29).
  onHost('says resuming no longer the moment a session reopened past its ceiling rotates onto its next worker', async () => {
    const m = await play({ script: 'reopens', answer: 'allow' });
    expect(m.outcome.ok).toBe(true);
    expect(m.s.seen.filter((e) => e.type === 'worker.rotated')).toHaveLength(1);
    expect(m.s.rows).toEqual([PARKED_ROW, RESUMING_ROW, '']);
    expect(m.s.v.ran).toEqual([CALL.what]);
  });
});

describe('a worker whose checkpoint waits on answers between legs', () => {
  onHost('parks while the question waits and continues on the same session with the answer', async () => {
    const m = await play({ script: 'between', answer: PROOF });
    parkedAndResumed(m);
    expect(m.resumedWith.startsWith('Continue.')).toBe(true);
    expect(m.resumedWith).toContain(`A: ${PROOF}`);
  });

  onHost('takes its question down when it is killed while parked, and says no answer came for it', async () => {
    killedOnce(await play({ script: 'between', answer: '', kill: true }));
  });

  // R20 review of loose-ends, B1: past its ceiling the leg after the answers is a rotation, which read no kill — a
  // task you stopped spawned a new worker and ran a whole leg on it.
  onHost('stops there too when the leg after its answers would have been a rotation, and spawns nothing', async () => {
    const m = await play({ script: 'between', answer: '', kill: true, crowded: true });
    killedOnce(m);
    expect(m.s.seen.filter((e) => e.type === 'worker.rotated')).toEqual([]);
    // One session was ever sent anything: a spare the pool warmed after the park is not a leg.
    expect([...m.s.v.transcripts.values()].filter((t) => t.length > 0)).toHaveLength(1);
  });

  // Loose-ends filing 6 (R20 nit): the answers land while the park they waited through is still exiting, and the leg
  // after them is a rotation. A park that finishes while the rotation closes its worker must say nothing — the task is
  // running on its new worker, and "parked" written then is a row that lags its event (R29).
  onHost('says nothing of a park still exiting when the rotation after its answers lands, and runs on the new worker', async () => {
    const m = await play({ script: 'between', answerIn: 'exiting', answer: PROOF, crowded: true });
    onItsNextWorker(m);
    expect(m.s.seen.some((e) => e.type === 'worker.parked')).toBe(false);
    // No park was said, so the row the rotation finds is the worker's own last words, and it keeps them.
    expect(m.s.rows).toEqual([CALL.tool]);
    expect(m.lives).toHaveLength(1);
  });

  // R20 review of the rotate lane: the road where the park was long over when the answer came. The row went on saying
  // "parked" over the new worker until that worker's first tool, through the whole of its boot (R29).
  onHost('says parked no longer the moment it rotates onto its next worker, which reads the answers', async () => {
    const m = await play({ script: 'between', answer: PROOF, crowded: true });
    onItsNextWorker(m);
    expect(m.s.rows).toEqual([PARKED_ROW, '']);
  });

  // R20 review of the rotate lane: a kill that landed while the rotation was still closing the worker it rotated from
  // interrupted that closing worker, and the next one then ran a whole leg on a task you had stopped.
  onHost('stops on its next worker when it is killed while the worker it rotated from is still exiting, and runs nothing', async () => {
    const m = await play({ script: 'between', answerIn: 'exiting', answer: PROOF, crowded: true, then: 'killed' });
    expect(m.outcome.ok ? '' : m.outcome.error).toContain('killed by you');
    expect(m.s.seen.filter((e) => e.type === 'worker.rotated')).toHaveLength(1);
    expect(m.s.v.ran).toEqual([]);
    expect(m.row).toEqual({ state: 'failed', lastAction: '' });
  });
});

describe('the strict vendor itself', () => {
  onHost('refuses a session it never checkpointed, so a resume that starts fresh cannot pass for one', async () => {
    const v = vendor({ script: 'card' });
    const w = v.adapter.spawn({ ...rawSpawn({ cwd: await tempRepo(), onPermission: () => Promise.resolve('allow') }), resume: 'session-never' });
    const said: WorkerEvent[] = [];
    for await (const e of w.send('hello')) said.push(e);
    expect(v.lives).toHaveLength(0);
    expect(v.refused).toEqual(['session-never']);
    expect(said).toEqual([{ type: 'error', message: 'no session session-never to resume' }]);
  });
});

// Row 41, seen live: a checkpoint whose `open_questions` said "None — …" put a card up, and the leg after it waited on
// that card the whole ask clock, 16:13:23 → 16:23:23. An entry that asks nothing is no card, so the leg goes on at once.
describe('a checkpoint that asks nothing', () => {
  it('raises no card, and its next leg runs at once', async () => {
    const sent: string[] = [];
    const nothingAsked = emptyCheckpoint({ goal: 'make the proof', remaining: ['make the proof'], open_questions: ['None — the brief covers every case.', 'n/a', '—'] });
    const adapter = adapterOf((o) => async function* send(input: string): AsyncGenerator<WorkerEvent> {
      sent.push(input);
      yield await Promise.resolve(sent.length === 1 ? { type: 'output', output: nothingAsked } : committed(o.cwd, PROOF));
    });
    const { b, seen, id } = await ranOne(adapter, await tempRepo(), 'make the proof');
    expect([board(b.store, id)?.state, sent.length, seen.filter((e) => e.type === 'question.asked')]).toEqual(['done', 2, []]);
    await b.stop();
  }, 60_000);
});
