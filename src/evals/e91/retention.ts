// Client-only evidence for the soak. The runtime writes its own heap format; no synthetic heap, daemon
// memory or forced collection is substituted. This recorder holds no history of samples or snapshots.
import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { cpus, hostname, totalmem } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { writeHeapSnapshot } from 'node:v8';
import { z } from 'zod';
import { footprintReader } from '../../workers/footprint.js';
import { machineLoad } from '../../harness/pressure.js';
import type { State } from '../../engine/session.js';
import type * as reads from '../../engine/attached-reads.js';

const SAMPLE_MS = 30_000;
const MINUTE_MS = 60_000;
const EARLY_MINUTES = 30;
const MIDDLE_MINUTES = 90;
const FINAL_MINUTES = 180;
const CHECKPOINTS = [EARLY_MINUTES, MIDDLE_MINUTES, FINAL_MINUTES] as const;
const JSON_INDENT = 2;
const MAX_OWNER_KINDS = 32;
const MAX_OWNER_NAME = 64;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const prefixSchema = z.object({ turns: count, events: count, through: count }).strict();
/** Baselines recorded before paired capture have counts but no bus sequence. */
export const retentionCheckpointSchema = prefixSchema.partial({ through: true });
export type RetentionCheckpoint = z.infer<typeof retentionCheckpointSchema>;
export const retentionInputMatches = (actual: RetentionCheckpoint | undefined, expected: RetentionCheckpoint): boolean =>
  actual?.turns === expected.turns && actual.events === expected.events
  && (expected.through === undefined || actual.through === expected.through);
const turnSchema = z.object({ turn: count, emitted: count, through: count }).strict();
const ownershipSchema = z.object({
  owners: z.record(z.string().min(1).max(MAX_OWNER_NAME), count.nullable())
    .refine((owners) => Object.keys(owners).length <= MAX_OWNER_KINDS),
  payloadObjects: count, payloadStrings: count, payloadUtf8Bytes: count,
}).strict();

export type RetentionOwnership = z.infer<typeof ownershipSchema>;
export const retentionObservationSchema = z.object({ completedInput: prefixSchema, ownership: ownershipSchema });
type CompletedInput = z.infer<typeof prefixSchema>;
type CompletedTurn = z.infer<typeof turnSchema>;
const inputCheckpoint = z.object({ minute: z.number(), completedInput: retentionCheckpointSchema }).strict();

const payloadCounts = (roots: readonly unknown[]): Omit<RetentionOwnership, 'owners'> => {
  const objects = new Set<object>();
  const strings = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') strings.add(value);
    if (typeof value !== 'object' || value === null || objects.has(value)) continue;
    objects.add(value);
    const children: unknown[] = value instanceof Set ? [...value] : Object.values(value);
    for (const child of children) pending.push(child);
  }
  let payloadUtf8Bytes = 0;
  for (const text of strings) payloadUtf8Bytes += Buffer.byteLength(text, 'utf8');
  return { payloadObjects: objects.size, payloadStrings: strings.size, payloadUtf8Bytes };
};

/** Count the observable session roots, including saved projects. Temporary identity/content sets die
 * before the snapshot. UTF-8 content bytes are not the heap's retained size or snapshot file bytes;
 * Null scalar counts explicitly mark unavailable historical accessors, never zero owners.
 * Optional scalar counts come from the live effects' own accessors; their payloads and dominators still
 * require inspection of the runtime heap. */
export const retentionOwnership = (state: State | null, effectOwners?: Readonly<Record<string, number | null>>): RetentionOwnership => {
  const places = Object.values(state?.places ?? {});
  const sessions = state === null ? [] : [state];
  const rooms = [...sessions, ...places.map((place) => place.room)];
  const caches = [...sessions.map((session) => session.extra), ...places.map((place) => place.cache)];
  const owners = {
    ...effectOwners,
    sessions: sessions.length,
    savedProjects: places.length,
    tasks: rooms.reduce((n, room) => n + Object.keys(room.tree.tasks).length, 0),
    boardReads: caches.reduce((n, cache) => n + Object.values(cache.boardReads ?? {}).filter((v) => v !== null).length, 0),
    peeks: caches.reduce((n, cache) => n + Object.keys(cache.peeks).length, 0),
    timelineSubjects: rooms.reduce((n, room) => n + Object.keys(room.watched.calls).length, 0),
    timelineRows: rooms.reduce((n, room) => n + Object.values(room.watched.calls).reduce((sum, rows) => sum + rows.length, 0), 0),
    transcriptRows: rooms.reduce((n, room) => n + room.screen.lines.length, state?.paged?.length ?? 0),
  };
  return { owners, ...payloadCounts([
    ...rooms.flatMap((room) => [room.tree, room.watched, room.screen]), ...caches, state?.paged,
    ...sessions.map((session) => session.editor), ...places.map((place) => place.editor),
  ]) };
};

type Ordering = ReturnType<typeof reads.newestWins>;
type Observed = Pick<Ordering, 'ask' | 'lands'> & Partial<Pick<Ordering, 'done' | 'size'>>;
type Counted = Omit<Observed, 'size'> & { readonly size: number | undefined };
/** Add one ordering's folder delta to `total` around every call. Historical orderings add folders in `lands`
 * and have no `done`; one without `size` makes the total unavailable (null), never zero. */
export const countedOrdering = (total: { folders: number | null }, ordering: Observed): Counted => {
  const counted = <A extends unknown[], R>(call: (...args: A) => R) => (...args: A): R => {
    const before = ordering.size;
    const result = call(...args);
    const after = ordering.size;
    total.folders = total.folders === null || before === undefined || after === undefined
      ? null : total.folders + after - before;
    return result;
  };
  counted(() => undefined)();
  const done = ordering.done;
  return {
    get size() { return ordering.size; },
    ask: counted(ordering.ask),
    lands: counted(ordering.lands),
    ...(done === undefined ? {} : { done: counted(done) }),
  };
};
/** The attached-reads module for a test's `vi.mock`, every ordering it makes counted into `total()`, read
 * when the ordering is made. */
export const countedOrderings = async (total: () => { folders: number | null }, original: () => Promise<typeof reads>):
  Promise<Omit<typeof reads, 'newestWins'> & { readonly newestWins: () => Counted }> => {
  const module = await original();
  return { ...module, newestWins: () => countedOrdering(total(), module.newestWins()) };
};

export type RetentionRun = {
  readonly directory: string;
  readonly revision: string;
  readonly workload: Readonly<Record<string, unknown>>;
  /** Resolve live roots at each boundary, never capture a frame or an old session in this callback. */
  readonly observe?: () => RetentionOwnership;
  /** Includes warm-up inputs; turns are the contiguous prefix starting at turn zero. */
  readonly completedInput?: CompletedInput;
  /** A patched drive stops at each independently captured baseline prefix until its elapsed checkpoint. */
  readonly inputCheckpoints?: readonly z.infer<typeof inputCheckpoint>[];
};
export type RetentionRecorder = {
  /** Report an asynchronous collection failure at the next workload boundary. */
  readonly check: () => void;
  /** Many-task drives mark unfinished input so a checkpoint waits for its completed boundary. */
  readonly begin?: () => void;
  /** Advance after completed input delivery; journey callers first write the completed turn to their log. */
  readonly complete: (turn: CompletedTurn) => undefined | Promise<void>;
  /** Drain the current reading, record cleanup, and report any collection failure. Idempotent. */
  readonly stop: () => Promise<void>;
};

export type RetentionHost = { readonly hostname: string; readonly cpuModel: string; readonly totalMemoryBytes: number };
/** The machine a capture ran on: arms from different machines measure different hosts and never pair. */
export const retentionHost = (): RetentionHost => ({ hostname: hostname(), cpuModel: cpus()[0]?.model ?? '', totalMemoryBytes: totalmem() });

/** Keep every artifact in this checkout, and refuse an empty destination or a second run over old evidence. */
export const retentionDirectory = (raw: string): string => {
  const directory = resolve(raw);
  const from = relative(process.cwd(), directory);
  if (raw.trim() === '' || from === '' || from === '..' || from.startsWith('../') || isAbsolute(from)) {
    throw new Error('retention: choose a new evidence directory inside the current checkout');
  }
  return directory;
};

export const recordRetention = async (o: RetentionRun): Promise<RetentionRecorder> => {
  const directory = retentionDirectory(o.directory);
  const bun = process.versions['bun'];
  if (bun === undefined) throw new Error('retention: run on the installed Bun runtime');
  if (o.revision.trim() === '') throw new Error('retention: the measured revision is required');
  let completedInput = prefixSchema.parse(o.completedInput ?? { turns: 0, events: 0, through: 0 });
  const targets = z.array(inputCheckpoint).parse(o.inputCheckpoints ?? []);
  if (targets.length > 0 && (targets.length > CHECKPOINTS.length
    || targets.some((target, i) => target.minute !== CHECKPOINTS[i]
      || target.completedInput.turns <= (targets[i - 1]?.completedInput.turns ?? completedInput.turns)))) {
    throw new Error('retention: matching input checkpoints must advance through a prefix of 30/90/180 minutes');
  }
  let observe = o.observe;
  const boundary = () => ({
    startedAt: at(), completedInput: { ...completedInput },
    ownership: observe === undefined ? null : ownershipSchema.parse(observe()),
  });
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  const log = join(directory, 'samples.jsonl');
  const readFootprint = await footprintReader();
  const began = performance.now();
  const written = new Set<number>();
  const line = (value: Readonly<Record<string, unknown>>): Promise<void> =>
    appendFile(log, `${JSON.stringify(value)}\n`);
  const at = (): number => performance.now() - began;
  const snapshot = async (label: string): Promise<void> => {
    const observation = boundary();
    const file = `${label}.heapsnapshot`;
    writeHeapSnapshot(join(directory, file));
    const { size: bytes } = await stat(join(directory, file));
    await line({ type: 'snapshot', label, file, ...observation, at: at(), bytes, pid: process.pid });
  };
  const sample = async (phase: string, scheduledAt: number): Promise<void> => {
    const observation = boundary();
    const memory = process.memoryUsage();
    const footprintBytes = await readFootprint(process.pid);
    if (footprintBytes === null) throw new Error(`retention: client footprint unavailable for pid ${String(process.pid)}`);
    await line({ type: 'sample', phase, scheduledAt, at: at(), pid: process.pid,
      heapBytes: memory.heapUsed, rssBytes: memory.rss, footprintBytes, ...observation });
  };
  await writeFile(join(directory, 'run.json'), `${JSON.stringify({
    revision: o.revision, workload: o.workload, pid: process.pid, executable: process.execPath, bun,
    argv: process.argv, platform: process.platform, arch: process.arch, startedAt: new Date().toISOString(),
    host: retentionHost(), startLoad: machineLoad(), sampleMs: SAMPLE_MS, checkpointsMinutes: CHECKPOINTS,
    clock: 'elapsed since warm-up completed, before warm snapshot',
    snapshotPolicy: 'runtime default collection; samples precede snapshots; checkpoints wait for completed turns; snapshot pauses are recorded',
    ownershipPolicy: 'observable session roots; unique object identities and string content; UTF-8 content bytes, not heap retained size',
    completedInput,
  }, null, JSON_INDENT)}\n`);
  await sample('warm', 0);
  await snapshot('warm');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<void> = Promise.resolve();
  let failure: Error | null = null;
  let stopped = false;
  let stoppedAt: Promise<void> | null = null;
  let nextAt = SAMPLE_MS;
  let inTurn = false;
  let turnWait: ReturnType<typeof Promise.withResolvers<undefined>> | null = null;
  let checkpointWait: ReturnType<typeof Promise.withResolvers<undefined>> | null = null;
  const check = (): void => { if (failure !== null) throw failure; };
  const begin = (): void => {
    check();
    if (stopped || inTurn) throw new Error('retention: cannot begin input after cleanup or during another turn');
    inTurn = true;
  };
  const complete = (raw: CompletedTurn): undefined | Promise<void> => {
    check();
    if (stopped) throw new Error('retention: cannot complete input after cleanup');
    const turn = turnSchema.parse(raw);
    if (turn.turn !== completedInput.turns) throw new Error('retention: completed turn must extend the contiguous input prefix');
    completedInput = prefixSchema.parse({ turns: completedInput.turns + 1,
      events: completedInput.events + turn.emitted, through: turn.through });
    inTurn = false;
    turnWait?.resolve(undefined);
    const target = targets.find((t) => !written.has(t.minute));
    if (target === undefined || completedInput.turns < target.completedInput.turns) return;
    if (!retentionInputMatches(completedInput, target.completedInput)) throw new Error('retention: completed input differs from baseline checkpoint');
    checkpointWait = Promise.withResolvers<undefined>();
    return checkpointWait.promise;
  };
  const read = async (): Promise<void> => {
    await sample('stream', nextAt);
    const elapsed = at();
    for (const minute of CHECKPOINTS) {
      if (written.has(minute) || elapsed < minute * MINUTE_MS) continue;
      if (inTurn) {
        turnWait = Promise.withResolvers<undefined>();
        await turnWait.promise;
        turnWait = null;
      }
      if (stopped) return;
      const target = targets.find((t) => t.minute === minute);
      if (target !== undefined && !retentionInputMatches(completedInput, target.completedInput)) throw new Error('retention: missed matching input checkpoint');
      await snapshot(`${String(minute)}m`);
      written.add(minute);
      checkpointWait?.resolve(undefined);
      checkpointWait = null;
    }
    // A snapshot can pause this process. Keep the original cadence and expose a missed slot in scheduledAt,
    // rather than collecting a burst of backdated samples or shifting every subsequent reading.
    nextAt = (Math.floor(at() / SAMPLE_MS) + 1) * SAMPLE_MS;
  };
  const arm = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      flight = read().then(arm).catch((e: unknown) => {
        failure = e instanceof Error ? e : new Error(String(e));
        checkpointWait?.reject(failure);
        process.stderr.write(`retention: ${failure.message}\n`);
      });
    }, Math.max(0, nextAt - at()));
  };
  arm();
  const finish = async (): Promise<void> => {
    stopped = true;
    clearTimeout(timer);
    turnWait?.resolve(undefined);
    try {
      await flight;
      check();
      if (checkpointWait !== null) {
        const error = new Error('retention: cleanup before matching input checkpoint');
        checkpointWait.reject(error);
        throw error;
      }
      await sample('cleanup', at());
      await snapshot('cleanup');
      await line({ type: 'complete', at: at(), completedInput, checkpointsMinutes: [...written],
        // Capture completion records elapsed checkpoints; complete ownership proof is checked separately.
        fullBaseline: CHECKPOINTS.every((minute) => written.has(minute)), endLoad: machineLoad() });
    } finally { observe = undefined; }
  };
  return { check, begin, complete, stop: () => { stoppedAt ??= finish(); return stoppedAt; } };
};
