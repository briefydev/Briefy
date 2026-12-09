// E171's daemon, in a process of its own (as E91's is, and for its reason: a stand that ran the client in the same
// process would charge the client's clock with the daemon's work). One daemon, five repos — `daemon.ts` serves every
// repo from one loop (`harness/repos.ts`) — each with a 2,000-row history and one declared check the lane weighs
// (`workload.ts declareCheck`), eight drivers filing and running scripted tasks round the five, and two rooms
// streaming as an agent's CLI does, while its own loop is read on a 10 ms tick.
// Stdout carries one JSON line per fact for `run.ts`: where it stands first, then the loop's holds every ten
// seconds, every error as it happens, the work it did when its stdin ends, and its idle exit after.
// Stderr is its log: the loop watch's slow-loop lines, each hold with its work and pid.
// **Nothing imports this file**: its top level *is* the daemon.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { driftSampler } from '../../core/drift.js';
import { paths } from '../../core/paths.js';
import { sleep } from '../../core/time.js';
import type { Shared } from '../../harness/boot.js';
import type { Booted } from '../../harness/booted.js';
import { ownCheckLane } from '../../harness/check-lane.js';
import { idleServer } from '../../harness/idle.js';
import { machineMemory } from '../../harness/pressure.js';
import { watchLoop } from '../../harness/serve.js';
import { tempRepo } from '../../workers/fixture.js';
import { standUp, listen } from '../daemon-fixture.js';
import { parentEnded } from '../parent-ended.js';
import { NO_AUTH } from '../kit.js';
import { programSource } from '../e155/program.js';
import { roomWorker } from '../room-worker.js';
import { createBus } from '../../core/events.js';
import { incident } from './incident.js';
import { failed, leave, say } from './lines.js';
import type { AdmissionWindow } from './measure.js';
import { answerVerifyCards, declareCheck, DRIVERS, endOf, REPOS, ROOMS, scaleWorker, seed, type Ending } from './workload.js';

/** A scripted leg is seconds long; a task that has not ended in two minutes is counted, not waited on. */
const TASK_MS = 120_000;
/** The loop read on a tick finer than a frame, every drift kept: the gate is on the longest hold, not a ceiling. */
const TICK_MS = 10;
/** A hold a person could see: past one frame at 60 Hz. */
const FRAME_MS = 16;
const REPORT_EVERY_MS = 10_000;
const ADMISSION_TICK_MS = 1_000;
const MB = 1_048_576;
const TOP_HOLDS = 20;
/** How long the drivers' tasks in flight may take to end once the run is over, before the daemon closes anyway. */
const DRAIN_MS = 15_000;
/** The incident (`incident.ts`) begins once the drivers have had this long to load the daemon. */
const INCIDENT_AFTER_MS = 30_000;
/** The stand's idle wait: the daemon's own is 15 minutes (`IDLE_MS`), which a scale run is not about to wait out. */
const IDLE_WAIT_MS = 3_000;
const NO_HOLDS = { working: false, waiting: 0, schedules: 0, phone: false, browser: false, learning: false };

const [, , marker = 'e171-unmarked'] = process.argv;

type Tally = Record<Ending | 'started', number>;

/** One driver: a task filed and run on its repo, then the next, until the run is over. */
const drive = async (b: Booted, n: number, tally: Tally, over: () => boolean): Promise<void> => {
  for (let k = 0; !over(); k += 1) {
    const line = `scale ${String(n)}.${String(k)}: add a line to the scale file`;
    const filed = b.store.addTask(line, 'implement');
    if (!filed.ok) {
      failed(`driver ${String(n)} filing a task`, filed.error);
      return;
    }
    const ended = endOf(b, filed.value, TASK_MS);
    b.tasks.start(filed.value, line, 'implement');
    tally.started += 1;
    tally[await ended] += 1;
  }
};

/** A reading taken on its own tick and said every ten seconds, until stopped. */
const windowed = (every: number, read: () => void, report: () => void): { readonly stop: () => void } => {
  const tick = setInterval(read, every);
  const said = setInterval(report, REPORT_EVERY_MS);
  return {
    stop: () => {
      clearInterval(tick);
      clearInterval(said);
    },
  };
};

/** The loop's holds, read on its own tick and said every ten seconds: the longest in the window and the worst few.
 *  The daemon's own loop watch runs beside it (`serve.ts watchLoop`, as `daemon.ts` runs it): its lines, and its repo
 *  hosts', go to stderr, where `run.ts` reads each hold with its work and its process. */
const readLoop = (): { readonly stop: () => void } => {
  let max = 0;
  let holds: number[] = [];
  const drift = driftSampler({
    every: TICK_MS,
    ceiling: 0,
    now: () => performance.now(),
    say: (ms) => {
      max = Math.max(max, ms);
      if (ms > FRAME_MS) holds.push(Math.round(ms));
    },
  });
  const watch = watchLoop('the daemon');
  const read = windowed(TICK_MS, drift.tick, () => {
    say({ type: 'loop', max: Math.round(max), holds: holds.sort((a, b) => b - a).slice(0, TOP_HOLDS) });
    max = 0;
    holds = [];
  });
  return {
    stop: () => {
      read.stop();
      watch.stop();
    },
  };
};

/** The machine's one budget as the drivers press on it (goal brief 4), read each second and said every ten: the most
 *  its starts booked, ran and held waiting, the budget as the window ends, and the check queue's lanes beside it, with
 *  the heaviest check tree weighed so far — what the checks can hold at once is that, a lane each. */
const readAdmission = (shared: Shared): { readonly stop: () => void } => {
  const fresh = (): Omit<AdmissionWindow, 'budgetMb' | 'checkMb' | 'checkLanes'> => ({ reservedMb: 0, taken: 0, waiting: 0, checksTaken: 0, checksWaiting: 0 });
  let peak = fresh();
  const read = (): void => {
    const s = shared.slots.state();
    const c = shared.checks?.state() ?? { taken: 0, waiting: 0 };
    const reservedMb = Math.round((shared.slots.bytes?.().reserved ?? 0) / MB);
    peak = { reservedMb: Math.max(peak.reservedMb, reservedMb), taken: Math.max(peak.taken, s.taken), waiting: Math.max(peak.waiting, s.waiting), checksTaken: Math.max(peak.checksTaken, c.taken), checksWaiting: Math.max(peak.checksWaiting, c.waiting) };
  };
  return windowed(ADMISSION_TICK_MS, read, () => {
    const budget = shared.slots.bytes?.().budget ?? null;
    const check = shared.limits.checkBytes();
    const checkLanes = shared.checks?.state().limit ?? 0;
    say({ type: 'admission', ...peak, budgetMb: budget === null ? null : Math.round(budget / MB), checkMb: check === null ? null : Math.round(check / MB), checkLanes });
    peak = fresh();
  });
};

/** The two agent CLIs: Briefy's own pty worker over E155's streaming program, marked by its path. A room that cannot
 *  open — the jail cannot start one inside another — is said, and the run goes on without it. */
const openRooms = async (home: string): Promise<readonly { readonly close: () => Promise<void> }[]> => {
  const program = join(home, `${marker}-room.cjs`);
  await writeFile(program, programSource('stream'));
  const rooms: { readonly close: () => Promise<void> }[] = [];
  for (let n = 1; n <= ROOMS; n += 1) {
    const cwd = join(home, `room-${String(n)}`);
    await mkdir(cwd, { recursive: true });
    try {
      rooms.push(roomWorker({ id: `${marker}-room-${String(n)}`, program, cwd, bus: createBus() }));
    } catch (e) {
      failed(`room ${String(n)}`, e);
    }
  }
  return rooms;
};

const main = async (): Promise<void> => {
  const repos = await Promise.all(Array.from({ length: REPOS }, () => tempRepo()));
  // Each declares a check the lane weighs, so the check-memory gate reads this run's (`workload.ts declareCheck`).
  await Promise.all(repos.map((r) => declareCheck(r, marker)));
  await mkdir(paths.home, { recursive: true });
  const home = await mkdtemp(join(paths.home, 'e171-'));
  const [first = ''] = repos;
  const db = join(home, 'briefy.sqlite');
  // The host's own free memory, as the product's daemon reads it, so the one budget presses as it would there; its
  // load stays unread, so the box's load average never decides a number here.
  const stood = await standUp(first, { workers: 'cold', adapters: [scaleWorker(marker)], supervisor: [], auth: NO_AUTH, db, memory: machineMemory });
  // Its checks wait in the machine's one line, as `daemon.ts` (the product's) puts its own.
  ownCheckLane(stood.shared);
  const attached: Booted[] = [];
  for (const [i, repo] of repos.entries()) {
    // The first is attached already; `attach` hands it back as it is.
    const r = await stood.repos.attach(repo);
    if (!r.ok) throw new Error(`repo ${String(i)} did not attach: ${r.error}`);
    const b = r.value;
    await b.tasks.setReviewMode('off');
    answerVerifyCards(b);
    seed(b, i);
    attached.push(b);
  }
  const socket = await listen(stood, 'b171-');
  // The daemon goes as `daemon.ts` does, by its idle exit: until its work is over, that holds it; then the last
  // client gone, and the wait, take it down. The stand has no door, schedule or supervisor of its own.
  let ended = false;
  const idled = new Promise<void>((resolve) => {
    idleServer(socket.server, { afterMs: IDLE_WAIT_MS, holds: () => ({ ...NO_HOLDS, working: !ended, waiting: stood.shared.slots.state().waiting }), exit: resolve, log: (line) => { say({ type: 'idle.log', line }); } });
  });
  const loop = readLoop();
  const admission = readAdmission(stood.shared);
  say({ socket: socket.path, repos, pid: process.pid });
  const rooms = await openRooms(home);
  let over = false;
  const tally: Tally = { started: 0, done: 0, failed: 0, timeouts: 0 };
  const drivers = attached.length === 0 ? [] : Array.from({ length: DRIVERS }, async (_, n) => {
    const b = attached[n % attached.length];
    if (b !== undefined) await drive(b, n, tally, () => over).catch((e: unknown) => { failed(`driver ${String(n)}`, e); });
  });
  // The day the front door failed, at once, under the load (front-door E6): its answers timed over this socket.
  const [hit] = attached;
  const incidentRun = hit === undefined ? Promise.resolve() : sleep(INCIDENT_AFTER_MS).then(() => incident(hit, socket.path, '1')).then((r) => { say({ type: 'incident', ...r }); }, (e: unknown) => { failed('the incident', e); });
  await parentEnded();
  await incidentRun;
  over = true;
  await Promise.race([Promise.all(drivers), sleep(DRAIN_MS)]);
  await Promise.all(rooms.map((r) => r.close().catch((e: unknown) => { failed('closing a room', e); })));
  loop.stop();
  admission.stop();
  say({ type: 'work', ...tally });
  ended = true;
  const t0 = performance.now();
  await idled;
  say({ type: 'idle', ms: Math.round(performance.now() - t0) });
  await socket.close();
  await stood.close();
};

await main().catch((e: unknown) => {
  failed('the daemon', e);
  process.exitCode = 1;
});
await leave();
