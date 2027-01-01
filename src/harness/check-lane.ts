// The machine's one queue for heavy checks, each of which would run as if it had the machine to itself. The daemon
// keeps one semaphore of lanes (`checkLanes`) on its shared boot, so every repo's checks wait in the same line. A check
// waits for a lane before it starts and never after: nothing running is ever stopped or held.
import { spawn, type ChildProcess } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { CHECK_BYTES, checkLanes } from '../core/limits.js';
import { paths, writeWhole } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { passesHidden } from '../core/secrets.js';
import { createSemaphore, type Rank, type Semaphore } from '../core/semaphore.js';
import { endedGroupIn, endedState } from '../pid.js';
import { atCheckDoor, keptSaid, lookedInto, refusalsOf, type RefusedHosts } from '../workers/check-door.js';
import { checkEnv, freePort } from '../workers/env.js';
import type { Jailed } from '../workers/jail.js';
import { psLines } from '../workers/owned.js';
import { treeBytes } from '../workers/weigh.js';
import { groupGone, killGroup } from '../core/shell.js';
import { useReceipts } from './receipts.js';
import { withoutAnsi } from '../workers/filter.js';
import type { Ran } from './nothing-ran.js';
import { cancellationIO } from '../core/abort.js';

/** Where the daemon says how many checks wait in its queue, `<waiting> <pid>`, gone while none does. The machine's
 *  full run (`scripts/gate.sh --full`) holds its next step while one waits for a lane; nothing running is stopped. */
const CHECKS_WAITING = join(paths.home, 'checks-waiting');
let told: { readonly queue: Semaphore; readonly file: string; said: number; written: Promise<unknown> } | null = null;
/** Said only when the count moves, whole (a rename), and never thrown into a take: a write that failed holds no step.
 *  Off the loop and in order (the sync-call ratchet, `daemon-loop.test.ts`): each write after the one before. */
const tell = (queue: Semaphore): void => {
  if (told?.queue !== queue) return;
  const at = told;
  const { waiting } = queue.state();
  if (waiting === at.said) return;
  at.said = waiting;
  at.written = at.written.then(() => tryCatch(async () => {
    if (waiting === 0) { await rm(at.file, { force: true }); return; }
    await writeWhole(at.file, `${String(waiting)} ${String(process.pid)}\n`);
  }));
};

/** The daemon's queue: as many heavy checks at once as the machine has lanes (`checkLanes`), each running check's
 *  weighed bytes booked in the daemon's one memory budget (`inLane`); the semaphore decides whose turn it is, across
 *  every repo. The machine's load never admits: niced work raises it while every lane sits free. Each take that joins or
 *  leaves the line, granted, stopped or refused, says the count (`CHECKS_WAITING`). */
export const checkQueue = (cores: () => number = () => cpus().length): Semaphore => {
  const room = (): number => checkLanes(cores());
  const queue = createSemaphore({ all: room, here: room });
  const lanes: Semaphore = {
    ...queue,
    take: async (...args) => {
      const taken = queue.take(...args);
      tell(lanes);
      try {
        await taken;
      } finally {
        tell(lanes);
      }
    },
  };
  return lanes;
};

type Waiting = { readonly say: (line: string) => void; pending: number };
const waiting = new AsyncLocalStorage<Waiting>();
/** The task row hears only its own checks' waits, including selection, rules and isolated retries.
 *  **A verifier's checks wait ahead of the progress watch's**, in the review rank (`core/semaphore.ts`): the verdict a
 *  merge waits on, before a row's reading, which ages up past them and is never held for ever. A landing's checks still
 *  go first (`mergeChecks`). */
export const withCheckWaiting = <T>(say: (line: string) => void, run: () => Promise<T>): Promise<T> => waiting.run({ say, pending: 0 }, run);

/** A free lane says nothing. A host hears its own place when the daemon's mirror arrives; parallel waits share one
 *  row, so only the last wait ending clears it. */
const hearWait = (s: Semaphore, id: string): (() => void) => {
  const row = waiting.getStore();
  if (row === undefined) return () => undefined;
  let shown = false;
  const show = (): void => {
    if (shown || s.positionOf(id) === 0) return;
    shown = true;
    row.pending += 1;
    if (row.pending === 1) row.say('checks waiting for room in the machine’s check queue');
  };
  show();
  return () => {
    if (!shown) return;
    row.pending -= 1;
    if (row.pending === 0) row.say('');
  };
};

let lane: Semaphore | null = null;
type CheckMemory = { readonly reserve: Semaphore['reserve']; readonly cost: () => number; readonly workers: () => number };
let memory: CheckMemory | undefined;
const landing = new AsyncLocalStorage<true>();
/** A landing's selectors and checks precede waiting worker checks in the machine's existing queue. */
export const mergeChecks = <T>(run: () => Promise<T>): Promise<T> => landing.run(true, run);
/** Where a check waits: a landing's first, a verifier's next (`withCheckWaiting`), anything else — the progress watch's — last. */
const rankHere = (): Rank => {
  if (landing.getStore() === true) return 'first';
  return waiting.getStore() === undefined ? 'build' : 'review';
};
/** Whether a check that has its lane has the machine too, so nothing is held back for others (`checkEnv`): no other
 *  checkout's check runs, none waits, and no worker but the one it judges. A reading beside a worker shares with it. */
const alone = (cwd: string): boolean =>
  lane?.state().waiting === 0 && lane.state().taken === lane.here(cwd).running && (memory?.workers() ?? 0) <= (rankHere() === 'build' ? 0 : 1);
const UNWEIGHED = (): void => undefined;
let weigher: (bytes: number) => void = UNWEIGHED;

/** This process's way into the queue: the daemon's own semaphore. None runs each check at
 *  once, as a boot with no daemon behind it (a test, an eval) always has. */
export const useCheckLane = (s?: Semaphore, booking?: CheckMemory): void => {
  lane = s ?? null;
  memory = booking;
};

/** Where each check's weighed peak goes: the next running check's booking (`Fleet.weighCheck`). None drops it. */
export const weighChecksInto = (into?: (bytes: number) => void): void => {
  weigher = into ?? UNWEIGHED;
};

/** The daemon's own way in: its one queue, its one budget for each check's
 *  weight, and its store's receipts of checks that passed (`receipts.ts`) (`daemon.ts`, and E171's stand of it).
 *  Its queue's waiting count is said at `waitingAt`, at once too, so a count a daemon before it left is cleared. */
export const ownCheckLane = (shared: { readonly checks?: Semaphore; readonly slots?: Pick<Semaphore, 'reserve' | 'state' | 'reviews'>; readonly limits: { readonly weighCheck: (bytes: number) => void; readonly checkBytes?: () => number | null }; readonly store: Parameters<typeof useReceipts>[0] }, waitingAt = CHECKS_WAITING): void => {
  const { slots } = shared;
  useCheckLane(shared.checks, slots === undefined ? undefined : { reserve: slots.reserve, cost: () => shared.limits.checkBytes?.() ?? CHECK_BYTES, workers: () => slots.state().taken + slots.reviews().taken });
  weighChecksInto(shared.limits.weighCheck);
  useReceipts(shared.store);
  told = shared.checks === undefined ? null : { queue: shared.checks, file: waitingAt, said: -1, written: Promise.resolve() };
  if (shared.checks !== undefined) tell(shared.checks);
};

/** How often a running check's whole tree is weighed: often enough to catch eslint's peak, rare enough that a `ps`
 *  costs nothing beside it. */
const WEIGH_MS = 1_000;

/** What a check stopped while it waited for its lane says: it never ran. */
export const STOPPED_WAITING = 'the check was stopped while it waited for a lane';

/** `run` once a lane is free, and the lane back when it settles, thrown or not. Each run is its own place in the line.
 *  `signal` aborted while it waits takes it out of the line: it never runs, and holds nothing. */
export const inLane = async <T>(group: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
  const s = lane;
  const booking = memory;
  const stopped = (): boolean => signal?.aborted === true;
  if (stopped()) throw new Error(STOPPED_WAITING);
  if (s === null) return run();
  const id = `check:${randomUUID()}`;
  const leave = (): void => { s.cancel(id); };
  signal?.addEventListener('abort', leave, { once: true });
  let clear: (() => void) | undefined;
  try {
    const taken = s.take(id, group, rankHere());
    clear = hearWait(s, id);
    await taken.catch((e: unknown) => {
      throw stopped() ? new Error(STOPPED_WAITING) : e;
    });
  } finally {
    signal?.removeEventListener('abort', leave);
    clear?.();
  }
  let release: (() => void) | undefined;
  try {
    // Granted in the same moment it was stopped: the lane goes straight back, and nothing runs.
    if (stopped()) throw new Error(STOPPED_WAITING);
    release = booking?.reserve(booking.cost());
    return await run();
  } finally {
    release?.();
    s.release(group, id);
  }
};

/** The machine's one-minute load average when a check's run began, with its lane, and when it ended (`os.loadavg`). */
export type RunLoad = { readonly start: number; readonly end: number };
/** A check's run, whether its time cap killed it, and the most its whole process tree held resident while it ran
 *  (0: it ended before it was first weighed). `load`: the machine's load around it (`runCheck`).
 *  `cut`: ended by its `until`, as its words said it was done (`CheckOptions`), never by its cap. */
export type CheckRun = Ran & RefusedHosts & { readonly timedOut: boolean; readonly peakBytes: number; readonly ranMs: number; readonly cut?: true; readonly load?: RunLoad };
const minuteLoad = (): number => loadavg()[0] ?? 0;
const MAX_BUFFER = 4_000_000;
/** How long a check's pipes may stay open after it exited before it is settled without them. */
const GRACE_MS = 2_000;

/** A refused signal is not a live group: macOS refuses zombie-only groups too. Prove the whole group's state,
 *  never just its leader's exit, using the same table and ended states as the process cleanup mechanisms. */
const refusedCheckGroup = async (child: ChildProcess, error: Error): Promise<string | null> => {
  const { pid } = child;
  if (pid === undefined) return error.message;
  const table = await psLines(['pgid', 'stat', 'pid', 'comm']);
  const refusal = `${error.message}; group ${String(pid)}: `;
  if (!table.ok) return `${refusal}process table unavailable: ${table.error}`;
  const lines = table.value.lines.filter((line) => line.trim() !== '');
  const rows = lines.flatMap((line) => {
    const row = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+(\S.*)$/u.exec(line);
    return row === null ? [] : [{ group: row[1] ?? '', state: row[2] ?? '', pid: row[3] ?? '', name: row[4]?.trimEnd() ?? '' }];
  });
  if (rows.length !== lines.length) return `${refusal}process table malformed`;
  const runningChild = child.exitCode === null && child.signalCode === null;
  const members = rows.filter((row) => row.group === String(pid) || (runningChild && row.pid === String(pid)));
  if (endedGroupIn(members.map((row) => `${String(pid)} ${row.state}`).join('\n'), pid)) return null;
  const live = members.filter((row) => !endedState(row.state));
  return `${refusal}live members: ${live.map((row) => `${row.pid} (${row.name}, ${row.state})`).join(', ')}`;
};

/** One run in a process group of its own, killed as a group at `ms` or when `signal` aborts, and settled only once that
 *  group is gone. Spawned, never execFile'd: execFile passes on no `detached`, so no group is made and the cap would
 *  kill sh alone, its runner holding the pipes. What sh left running when it ended
 *  goes as it ends. A run that never started (no shell, no directory) printed nothing, so what stopped it is what it
 *  said; so is a run cut off for printing past MAX_BUFFER. */
const grouped = (cwd: string, jailed: Jailed, o: CheckOptions, { env, waited, started: at }: { readonly env: Readonly<Record<string, string>>; readonly waited: () => number; readonly started?: ((pid: number) => void) | undefined }): Promise<CheckRun> =>
  new Promise<CheckRun>((resolve) => {
    o.signal?.throwIfAborted();
    const started = Date.now();
    const cap: { hit: boolean; timer?: NodeJS.Timeout; weighing?: NodeJS.Timeout; grace?: NodeJS.Timeout } = { hit: false };
    const said = { stdout: '', stderr: '', why: '', done: false, peakBytes: 0, cut: false };
    const child = spawn(jailed.file, [...jailed.args], { cwd, detached: true, env });
    const signals: Promise<void>[] = [];
    const kill = (): void => {
      signals.push(tryCatch(() => killGroup(child, 'SIGKILL')).then(async (sent) => {
        if (sent.ok) return;
        const refusal = await refusedCheckGroup(child, sent.error);
        if (refusal === null) return;
        said.why = `could not stop check group: ${refusal}`;
        end(null);
      }));
    };
    const end = (code: number | null): void => {
      if (said.done) return;
      said.done = true;
      clearTimeout(cap.timer);
      clearTimeout(cap.grace);
      clearInterval(cap.weighing);
      o.signal?.removeEventListener('abort', kill);
      kill();
      // A process that left the group (setsid, a double fork) may hold a pipe open past the end: let go of it.
      child.stdout.destroy();
      child.stderr.destroy();
      void Promise.all(signals).then(async () => {
        if (child.pid !== undefined) await groupGone(child.pid);
        resolve({ exit: said.why === '' ? code : null, stdout: said.stdout, stderr: [said.stderr, said.why].filter((s) => s !== '').join('\n'), timedOut: cap.hit, peakBytes: said.peakBytes, ranMs: Date.now() - started - waited(), ...(said.cut && !cap.hit ? { cut: true as const } : {}) });
      });
    };
    for (const name of ['stdout', 'stderr'] as const) {
      child[name].setEncoding('utf8');
      child[name].on('data', (chunk: string) => {
        said[name] += chunk;
        if (!said.cut && o.until?.(said[name]) === true) {
          said.cut = true;
          kill();
        }
        if (said[name].length <= MAX_BUFFER || said.why !== '') return;
        said[name] = said[name].slice(0, MAX_BUFFER);
        said.why = `${name} maxBuffer length exceeded`;
        kill();
      });
    }
    // Settled on 'close', once both pipes are drained — or GRACE_MS after the exit, whether its cap, a stop or its own
    // end brought it: a process that escaped the group and kept a pipe would otherwise hold the machine's one lane.
    child.on('exit', (code) => {
      kill();
      cap.grace = setTimeout(() => { end(code); }, GRACE_MS);
    });
    child.on('close', end);
    child.on('error', (error) => {
      said.why = error.message;
      end(null);
    });
    o.signal?.addEventListener('abort', kill, { once: true });
    const root = child.pid;
    if (root !== undefined) {
      at?.(root);
      // Its whole tree, the runner's workers and all: what the machine pays for this check, not what sh weighs.
      cap.weighing = setInterval(() => {
        void treeBytes(root).then((bytes) => { said.peakBytes = Math.max(said.peakBytes, bytes); });
      }, WEIGH_MS);
    }
    // The time a run waited on your answer to a site's card is given back to it.
    const capIn = (ms: number): NodeJS.Timeout => setTimeout(() => {
      const left = started + o.ms + waited() - Date.now();
      if (left > 0) { cap.timer = capIn(Math.max(left, WEIGH_MS)); return; }
      cap.hit = true;
      kill();
    }, ms);
    cap.timer = capIn(o.ms);
  });

/** `ms`: the cap it is killed at, counted from its start, never from its wait for a lane or for your answer. `signal`: stops it waiting or running.
 *  `until`: read with each stream's whole text as it grows; true ends the run there, its group killed and its words
 *  kept — a runner that said it is done and then sat silent is not waited on to its cap (`verify.ts command`). */
export type CheckOptions = { readonly ms: number; readonly signal?: AbortSignal; readonly until?: (said: string) => boolean };

/** A run's words without the password of its door, while that door still knows it. */
const passHiddenIn = <R extends Ran>(ran: R): R => ({ ...ran, stdout: passesHidden(ran.stdout), stderr: passesHidden(ran.stderr) });
/** **A heavy check**, the one way any is run — the verifier's and the row's progress watch alike: it waits for a lane of
 *  the machine's one queue, runs with `checkEnv`'s heap and threads, capped unless it is `alone`, for all under it, and
 *  gives its lane back only once its whole group is gone, so the next check never starts beside a runner still dying.
 *  Stopped while it waits, it rejects with STOPPED_WAITING and never runs. It is given a free `$PORT` of its own, taken
 *  once it has its lane, as the worker was (`workers/env.ts spawnEnv`), whose brief says a server listens there.
 *  Never in `checkEnv` itself, which a receipt's key reads (`receipts.ts`). */
export const runCheck = (cwd: string, jailed: Jailed, asked: CheckOptions): Promise<CheckRun> => cancellationIO(async (signal) => {
  const o = signal === undefined ? asked : { ...asked, signal: asked.signal === undefined ? signal : AbortSignal.any([signal, asked.signal]) };
  return lookedInto(inLane(cwd, async () => {
    const start = minuteLoad(), port = String(await freePort());
    const ran = await atCheckDoor(jailed, async (at, door, waited, started) => keptSaid(at, passHiddenIn(await grouped(cwd, at, o, { env: { ...checkEnv(alone(cwd), at.opened?.terminal), ...door, PORT: port }, waited, started }))));
    if (ran.peakBytes > 0) weigher(ran.peakBytes);
    return { ...ran, load: { start, end: minuteLoad() } };
  }, o.signal), o.signal);
});

/** A run as the words that read it see it, without its colours (`check-words.ts failedBy`): killed at its cap, or cut by its `until`. */
export const ranOf = (r: CheckRun): Ran & { readonly killed: boolean; readonly cut?: true } => ({ exit: r.exit, stdout: withoutAnsi(r.stdout), stderr: withoutAnsi(r.stderr), killed: r.timedOut, ...(r.cut === true ? { cut: true as const } : {}) });
/** What a run tells a cap kill apart from a slow file, load or a hang by: how long it ran, and the load around it; and the hosts it was refused. */
export const runFacts = (run: CheckRun): { readonly ranMs: number; readonly load?: RunLoad } & RefusedHosts => ({ ranMs: run.ranMs, ...refusalsOf(run), ...(run.open === true ? { open: true as const } : {}), ...(run.boxed === undefined ? {} : { boxed: run.boxed }), ...(run.load === undefined ? {} : { load: run.load }) });
