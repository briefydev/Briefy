// E91's soak (the owner, 2026-10-18: a client up 2 h 25 min idled at 24-30% CPU, a fresh one at ~3%, and it
// "went frozen with broken UI"): E91's stand — the real daemon in its own process, the real client on a fake
// terminal — with the worker streaming for as long as it is told, then running on with nothing to say. The
// window is out of focus throughout, as the owner's was. Every `SAMPLE_MS` it prints this process's CPU (the
// client's alone: the daemon is the other process), its memory and the frames written; at the end it reads the
// idle CPU at the start and at the end of the run, with the client aged by the stream, and says whether the idle
// stayed under `IDLE_CPU_MAX` and the memory flat.
//
//   bun src/evals/e91/soak.ts [stream minutes, 30] [idle seconds, 60] [new snapshot directory]
//
// It needs a socket and a second process, so it is a host run (outside the jail); `BRIEFY_HOME` is best a
// home of its own, as `scripts/evals.sh` makes one.
/*
 * Retention baseline continuation (2026-10-27)
 *
 * Files: src/evals/e91/soak.ts, src/evals/e91/soak.test.ts
 * Accept: WHEN retention configuration is invalid, THE SYSTEM SHALL refuse it with a caller-visible error.
 * Accept: WHEN the measured tree is dirty or production differs from the baseline, THE SYSTEM SHALL refuse capture.
 * Accept: WHEN the host workload runs, THE SYSTEM SHALL drive the seeded journey through one measured client.
 * Accept: WHEN the three-hour baseline completes, THE SYSTEM SHALL preserve its configuration, samples and snapshots.
 * Interface: Existing soak source/tests, recorder, seeded source, socket controls and E171 boardScale.
 *
 * The opt-in host case in soak.test.ts uses one existing E91 client with a separate seeded daemon.
 * It visits up to 64 distinct historical subjects per attachment, then streams eight saturation turns
 * per project before eight switching turns. It cycles all four inner tabs, loads lazy files and closes
 * transient widths 1–32. Each switching phase reconnects and runs all three transcript races.
 * Completed turns carry actual event counts and bus sequences, including row notifications.
 * Defaults: seed 17191, 2,000 tasks,
 * eight warm-up turns, 2,000 ms between measured turns, 180 measured minutes.
 *
 * Measurement boundary: the client runs in a warmed test worker; heap/RSS/footprint include harness
 * overhead and exclude the separate daemon. Task selection and transcript focus are explicit Session
 * fixture transitions; terminal transcript reachability remains unproved. Factory wrappers retain
 * only the live Session/effects/socket; host calls bypass mock-call histories. Journey logs contain
 * scalar observations, not retained frames or answers.
 *
 * Reuse the installed-Bun recorder: sample client heap/RSS/footprint every 30 seconds; snapshot after
 * warm-up and at 30/90/180 minutes, then after client closure and release of factory references.
 * Snapshot pauses/missed sample slots are recorded. A final 30-second drain precedes closure.
 * Existing E171 boardScale runs separately after cleanup for 30/2,000/20,000 rows and writes board.json.
 * These schedules are implemented; no host samples, snapshots or board distributions exist yet.
 *
 * Successful focused check batch on the code committed as 29e36c3cf (do not repeat unchanged):
 * BRIEFY_E91_CAPTURE='{"directory":"evals/results/retention-17191","load":{"seed":17191,"tasks":2000}}' bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/soak.test.ts; npm run typecheck; bun --bun node_modules/eslint/bin/eslint.js src/evals/e91/soak.ts src/evals/e91/soak.test.ts; npm run -s dup
 * Tails: Test Files 1 passed (1); Tests 29 passed | 1 skipped (30).
 * Typecheck: scripts/tsc.sh --noEmit && scripts/tsc.sh -p extension --noEmit completed.
 * Focused lint emitted no diagnostics; dup: Found 0 clones.
 * The 29 cases preserve 15 original soak cases and 14 provenance/factory cases. Inherited journey
 * coverage separately passed 12 cases, including cached restoration and all three transcript races.
 *
 * Real certificate command already executed against a clean committed tree:
 * BRIEFY_HOME="$PWD/evals/results/retention-checks/home" BRIEFY_E91_CAPTURE='{"directory":"evals/results/retention-17191","load":{"seed":17191,"tasks":2000}}' bun -e 'import { execFileSync } from "node:child_process"; import { captureInput, certifyCapture } from "./src/evals/e91/soak.ts"; const configuration = captureInput(process.env); if (configuration === null) throw new Error("capture configuration missing"); console.log(JSON.stringify(certifyCapture(configuration, args => execFileSync("git", [...args], {encoding: "utf8"})), null, 2));'
 * Output: revision 29e36c3cf697a061938159e77b347e088ad8aa06; clean true;
 * tree 8cd38a58c1f26ee07e802a0f4f6868e79f3f85c5;
 * unpatchedAgainst 772dcc7e14bcdf1dea9e71d1483f75af019e89fc;
 * configurationHash 946aa132efdc721dd04b33fbc1ac08fedc36f14367adee664d14ed2652d2d5f6.
 * The hash includes this checkout's absolute destination path. Each real capture certifies its own
 * current HEAD; this historical certificate is not evidence of a completed baseline.
 *
 * One-minute integration command already invoked (host-only):
 * BRIEFY_HOME="$PWD/evals/results/retention-checks/home" BRIEFY_E91_CAPTURE='{"directory":"evals/results/retention-17191-smoke","load":{"seed":17191,"tasks":2000},"minutes":1}' bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/soak.test.ts -t 'captures the seeded many-task baseline'
 * Three-hour command already invoked (host-only):
 * BRIEFY_HOME="$PWD/evals/results/retention-checks/home" BRIEFY_E91_CAPTURE='{"directory":"evals/results/retention-17191","load":{"seed":17191,"tasks":2000}}' bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/soak.test.ts -t 'captures the seeded many-task baseline'
 * Both tails: Test Files 1 skipped (1); Tests 30 skipped (30). The selected case is host-only;
 * the other 29 cases were filtered out. No stand started and no capture artifacts were produced.
 * Keep BRIEFY_JAILED unchanged. On the host run the inherited real-socket reconnect smoke first,
 * establish the short capture, then run three hours on a clean tree without concurrent checks.
 * Use a fresh destination for each attempt. A standalone import also needs checkout-local BRIEFY_HOME.
 *
 * Remaining owner evidence (all actual counts, snapshot retaining paths and RSS attribution unknown):
 * F1: cached lazy rows -> historical FrameInput and other task nodes.
 * F2: external readers -> retained generations and answer routes after entry invalidation.
 * F3: newestWins ordering tickets -> completed retained generations.
 * F4: historical tab identities -> held boardReads diff payloads after closure.
 * F5: timeline windows -> prior attachments' task windows and raw events.
 * F6: extra.peeks -> historical finished subjects beyond the transcript row cap.
 * F7: session tests observe late page installation for close-before-answer, reopen and project switch;
 *     these observations establish stale state, not its contribution to RSS.
 * C1: local tab/selection/scroll restoration without another hunk read is proven; full synchronous
 *     project/frame/data restoration and zero calls across every client method remain unproved.
 * Do not substitute RPC/activity counts for actual owners or introduce global eviction.
 * Empty-state rendering does not apply: no UI is added. Error/input/type boundaries pass focused
 * checks; real host failure handling and the complete three-hour acceptance remain unproved.
 *
 * Review follow-up: certification now pins the full required baseline independently of caller input.
 * Its diff covers the checkout, excluding only evals, unit tests and the test-only export audit.
 * The skipped commands above and static F1–F6 paths do not settle the measurement findings: a host
 * must still collect the three-hour artifacts and count owners along post-collection retaining paths.
 *
 * Local verification of the provenance fix committed as a5a2105ca:
 * bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/soak.test.ts -t 'pins the required baseline|refuses production changes outside'
 * Before the fix: Test Files 1 failed (1); Tests 9 failed | 30 skipped (39).
 * BRIEFY_E91_CAPTURE='{"directory":"evals/results/retention-17191","load":{"seed":17191,"tasks":2000}}' bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/soak.test.ts; npm run typecheck; bun --bun node_modules/eslint/bin/eslint.js src/evals/e91/soak.ts src/evals/e91/soak.test.ts; npm run -s dup
 * After the fix: Test Files 1 passed (1); Tests 38 passed | 1 skipped (39).
 * Typecheck completed, lint emitted no diagnostics, dup: Found 0 clones. The skipped case is the capture.
 * The real certificate command above also ran on clean a5a2105cadfee8dc09da02672137742fc0060e66:
 * tree ed82e0ff228bc6e10ddffc4f69612b67dd7530f3; clean true;
 * unpatchedAgainst 772dcc7e14bcdf1dea9e71d1483f75af019e89fc;
 * configurationHash 6f01cc1e0c6ff330e332f275681c3683d11d1eb59c12b1749d7a232184c7cd95.
 * This verifies provenance only; no host stand, memory samples, snapshots or board distributions ran.
 */
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { attempt } from '../../core/result.js';
import { floorRise } from '../../core/stats.js';
import { sleep } from '../../core/time.js';
import { ENTER, stand, STREAM_DONE, until, type Stand } from './stand.js';
import { recordRetention, retentionDirectory, retentionInputMatches, retentionOwnership, type RetentionCheckpoint, type RetentionRecorder } from './retention.js';
import { retentionLoad, retentionStepSchema, RETENTION_ENV, type RetentionStep } from './retention-load.js';
import { captureInstrumentation, captureProvenance, captureProvenanceSchema, captureWorkloadHash, RETENTION_BASELINE } from './retention-pair.js';

/** Under this share of one core the client is idle; the owner's aged client was at 24-30. */
const IDLE_CPU_MAX = 2;
/** Either memory floor may rise this much from the stream's first third to its last and still be flat: the
 *  least of a third's samples reduces collection and allocator noise without forcing collection (T13).
 *  RSS includes resident allocations outside the JS heap, so either floor growing fails the run. */
const FLAT_MB = 16;
const SAMPLE_MS = 30_000;
/** A row every 50 ms: a busy CLI, 1,200 rows a minute — 36,000 in half an hour. */
const EVERY_MS = 50;
const MS_PER_MINUTE = 60_000;
const ROWS_PER_MINUTE = MS_PER_MINUTE / EVERY_MS;
const MINUTES = 30;
const IDLE_S = 60;
/** The worker runs on, silent, longer than the soak watches it: the quiet phase is idle with work on the board. */
const QUIET_MARGIN_MS = 600_000;
const LINE = 'delegate: add a hello function to hello.mjs';
const FOCUS_OUT = '\u001b[O';
const KB = 1024;
const MB = KB * KB;
const PERCENT = 100;
const MICROS_PER_MS = 1000;
const MS_PER_S = 1000;
const THIRDS = 3;
const TIMEOUT_FACTOR = 2;
/** Where the command line's numbers sit in `process.argv`, after the runtime and the script. */
const MINUTES_ARG = 2;
const IDLE_ARG = 3;
const SNAPSHOTS_ARG = 4;
/** The columns of a sample's line: seconds, phase, cpu, heap, rss and frames. */
const PAD = { at: 5, phase: 6, cpu: 6, heap: 7, rss: 5, frames: 5 } as const;
const CPU_DIGITS = 2;

export type Sample = { readonly at: number; readonly phase: string; readonly cpu: number; readonly heapMb: number; readonly rssMb: number; readonly frames: number };

export const CAPTURE_ENV = 'BRIEFY_E91_CAPTURE';
const FULL_MINUTES = 180;
const DEFAULT_BETWEEN_MS = 2000;
const MAX_BETWEEN_MS = 60_000;
const MIN_WARM_TURNS = 2;
const WARM_TURNS = 8;
const MAX_WARM_TURNS = 64;
const captureSchema = z.object({
  directory: z.string().trim().min(1),
  load: z.unknown(),
  minutes: z.number().positive().max(FULL_MINUTES).default(FULL_MINUTES),
  /** Smoke evidence must opt in on both arms and cannot certify three-hour acceptance. */
  partial: z.boolean().default(false),
  betweenTurnsMs: z.number().int().positive().max(MAX_BETWEEN_MS).default(DEFAULT_BETWEEN_MS),
  warmupTurns: z.number().int().min(MIN_WARM_TURNS).max(MAX_WARM_TURNS).default(WARM_TURNS),
  provenance: captureProvenanceSchema.default({ kind: 'baseline' }),
}).strict();

/** The opt-in many-task host case lives alongside the original soak in soak.test.ts. */
export const captureInput = (env: NodeJS.ProcessEnv): CaptureInput | null => {
  const text = env[CAPTURE_ENV];
  if (text === undefined) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch { throw new Error(`${CAPTURE_ENV} needs a JSON capture configuration`); }
  const parsed = captureSchema.parse(raw);
  const load = retentionLoad({ [RETENTION_ENV]: JSON.stringify(parsed.load) });
  if (load === null) throw new Error('retention capture needs a seeded load');
  if (parsed.provenance.kind === 'patched'
    && retentionDirectory(parsed.provenance.baselineDirectory) === retentionDirectory(parsed.directory)) {
    throw new Error('retention: baseline and patched evidence need separate directories');
  }
  return { ...parsed, load, directory: retentionDirectory(parsed.directory) };
};
export type CaptureInput = Omit<z.infer<typeof captureSchema>, 'load'> & {
  readonly load: NonNullable<ReturnType<typeof retentionLoad>>;
};
export type GitRead = (args: readonly string[]) => string;
type Certificate = {
  readonly revision: string;
  readonly tree: string;
  readonly unpatchedAgainst: string;
  readonly clean: true;
  readonly configurationHash: string;
  readonly instrumentationHash: string;
  readonly configuration: CaptureInput;
  readonly provenance: ReturnType<typeof captureProvenance>;
};

/** Certify the current HEAD without moving its branch or changing production retention behavior. */
export const certifyCapture = (configuration: CaptureInput, read: GitRead): Certificate => {
  const revision = read(['rev-parse', '--verify', 'HEAD']).trim();
  const tree = read(['rev-parse', '--verify', 'HEAD^{tree}']).trim();
  if (!/^[a-f\d]{40}$/u.test(revision) || !/^[a-f\d]{40}$/u.test(tree)) throw new Error('retention capture could not resolve HEAD and its tree');
  const dirty = read(['status', '--porcelain=v1', '--untracked-files=normal']).trim();
  if (dirty !== '') throw new Error(`retention capture requires a clean measured tree:\n${dirty}`);
  const provenance = captureProvenance(configuration.provenance, revision, read);
  return { revision, tree, unpatchedAgainst: RETENTION_BASELINE, clean: true, configuration, provenance,
    configurationHash: captureWorkloadHash(configuration), instrumentationHash: captureInstrumentation(read, revision) };
};

const completedStep = retentionStepSchema.pick({ turn: true, emitted: true, prefix: true }).strip();
const matchingStep = (raw: unknown, turns: number, previous?: RetentionStep['prefix']): z.infer<typeof completedStep> => {
  const step = completedStep.parse(raw);
  if (step.turn !== turns || step.prefix.turns !== turns + 1
    || (previous !== undefined && step.prefix.events !== previous.events + step.emitted)) {
    throw new Error('retention: source returned a mismatched completed-input prefix');
  }
  return step;
};
type InputPrefix = RetentionStep['prefix'];
const capturePending = (untilAt: number, turns: number, through?: RetentionCheckpoint): boolean =>
  performance.now() < untilAt || (through !== undefined && turns < through.turns);
const checkThrough = (previous: InputPrefix | undefined, through?: RetentionCheckpoint): void => {
  if (through !== undefined && !retentionInputMatches(previous, through)) {
    throw new Error('retention: final completed-input prefix differs from baseline');
  }
};

/** Stream scalar observations; the existing recorder owns sample and snapshot scheduling. */
export const captureTurns = async (
  configuration: CaptureInput, recorder: RetentionRecorder,
  next: () => Promise<Readonly<Record<string, unknown>> & Pick<RetentionStep, 'prefix'>>,
  input?: { readonly from: InputPrefix; readonly through?: RetentionCheckpoint },
): Promise<void> => {
  const untilAt = performance.now() + configuration.minutes * MS_PER_MINUTE;
  const through = input?.through;
  let previous = input?.from;
  let turns = previous?.turns ?? configuration.warmupTurns;
  while (capturePending(untilAt, turns, through)) {
    recorder.check();
    if (turns === through?.turns) {
      await sleep(Math.min(SAMPLE_MS, Math.max(0, untilAt - performance.now())));
      continue;
    }
    recorder.begin?.();
    const result = await next();
    const { turn, emitted, prefix } = matchingStep(result, turns, previous);
    await appendFile(join(configuration.directory, 'journey.jsonl'), `${JSON.stringify(result)}\n`);
    await recorder.complete({ turn, emitted, through: prefix.through });
    turns = prefix.turns;
    previous = prefix;
    await sleep(configuration.betweenTurnsMs);
  }
  checkThrough(previous, through);
  await sleep(SAMPLE_MS);
  recorder.check();
};

const arg = (i: number, fallback: number): number => {
  const raw = process.argv[i];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`soak: ${JSON.stringify(raw)} is not a positive number`);
  return n;
};

const memory = (): { readonly heapMb: number; readonly rssMb: number } => {
  const m = process.memoryUsage();
  return { heapMb: m.heapUsed / MB, rssMb: m.rss / MB };
};

/** CPU over `ms` of the real clock, as a share of one core, and the frames the painter wrote in it. */
const window = async (st: Stand, ms: number): Promise<{ readonly cpu: number; readonly frames: number }> => {
  const cpu0 = process.cpuUsage();
  const w0 = st.term.writes();
  const t0 = performance.now();
  await sleep(ms);
  const used = process.cpuUsage(cpu0);
  return { cpu: ((used.user + used.system) / MICROS_PER_MS / (performance.now() - t0)) * PERCENT, frames: st.term.writes() - w0 };
};

const said = (s: Sample): string =>
  `${(s.at / MS_PER_S).toFixed(0).padStart(PAD.at)} s  ${s.phase.padEnd(PAD.phase)} cpu ${s.cpu.toFixed(CPU_DIGITS).padStart(PAD.cpu)}%  heap ${s.heapMb.toFixed(1).padStart(PAD.heap)} MB  rss ${s.rssMb.toFixed(0).padStart(PAD.rss)} MB  frames ${String(s.frames).padStart(PAD.frames)}`;

/** How far a memory floor rose from the stream's first third to its last (`core/stats.ts floorRise`). */
const fieldRise = (streamed: readonly Sample[], field: 'heapMb' | 'rssMb'): number => {
  if (streamed.length < THIRDS) throw new Error('soak: fewer than three stream samples; memory flatness is unmeasured');
  return floorRise(streamed.map((s) => s[field]));
};

export const verdict = (o: { readonly rows: number; readonly minutes: number; readonly fresh: Sample; readonly aged: Sample; readonly streamed: readonly Sample[] }): boolean => {
  const idleOk = o.fresh.cpu < IDLE_CPU_MAX && o.aged.cpu < IDLE_CPU_MAX;
  const grew = fieldRise(o.streamed, 'heapMb');
  const rssGrew = fieldRise(o.streamed, 'rssMb');
  const flat = grew < FLAT_MB && rssGrew < FLAT_MB;
  const idle = `idle cpu fresh ${o.fresh.cpu.toFixed(CPU_DIGITS)}% (${String(o.fresh.frames)} frames) → aged ${o.aged.cpu.toFixed(CPU_DIGITS)}% (${String(o.aged.frames)} frames), under ${String(IDLE_CPU_MAX)}%: ${idleOk ? 'held' : 'FAILED'}`;
  const floors = `heap floor ${grew.toFixed(1)} MB · rss floor ${rssGrew.toFixed(1)} MB growth, each under ${String(FLAT_MB)} MB: ${flat ? 'flat' : 'GREW'}`;
  process.stdout.write(`soak: ${String(o.rows)} rows over ${String(o.minutes)} min · ${idle} · ${floors}\n`);
  return idleOk && flat;
};

const runSoak = async (minutes: number, idleMs: number, warm: (read: Stand['app']['state']) => Promise<RetentionRecorder | null>): Promise<boolean> => {
  const rows = Math.round(minutes * ROWS_PER_MINUTE);
  const st = await stand({ rows, every: EVERY_MS, quiet: idleMs + QUIET_MARGIN_MS });
  const stream = { finished: false };
  let recorder: RetentionRecorder | null = null;
  let delivered = 0;
  // The client runs listeners in its socket handler, where a throw escapes uncaught and skips this cleanup:
  // a refused completion stops crediting and waits for the next workload boundary, like the recorder's own failures.
  // This recorder has no input checkpoints, so complete never returns a checkpoint wait here.
  let refused: Error | null = null;
  const off = st.wire.onEvent((e) => {
    const credit = recorder;
    if (credit !== null && refused === null) {
      const done = attempt(() => { void credit.complete({ turn: delivered, emitted: 1, through: e.seq }); });
      if (done.ok) delivered += 1;
      else refused = done.error;
    }
    if (e.type === 'worker.text' && e.text === STREAM_DONE) stream.finished = true;
  });
  const boundary = (): void => {
    if (refused !== null) throw refused;
    recorder?.check();
  };
  const began = performance.now();
  const samples: Sample[] = [];
  const sample = async (phase: string, ms: number): Promise<Sample> => {
    boundary();
    const w = await window(st, ms);
    const s: Sample = { at: performance.now() - began, phase, ...w, ...memory() };
    samples.push(s);
    process.stdout.write(`${said(s)}\n`);
    return s;
  };
  try {
    st.term.feed(FOCUS_OUT);
    const fresh = await sample('fresh', idleMs);
    recorder = await warm(st.app.state);
    for (const ch of LINE) st.term.feed(ch);
    st.term.feed(ENTER);
    if (!(await until(() => st.heard.includes('task.started')))) throw new Error('soak: the streaming worker never started');
    // The daemon sleeps after each row: overshoot accumulates, so nominal duration is no completion signal.
    // Twice the nominal time is only a failure timeout; the last row's marker alone opens the quiet window.
    const deadline = performance.now() + rows * EVERY_MS * TIMEOUT_FACTOR + QUIET_MARGIN_MS;
    while (!stream.finished) {
      if (performance.now() > deadline || st.heard.includes('task.failed') || st.heard.includes('task.done')) throw new Error('soak: worker ended or timed out before the last-row marker');
      await sample('stream', SAMPLE_MS);
    }
    const aged = await sample('quiet', idleMs);
    boundary();
    return verdict({ rows, minutes, fresh, aged, streamed: samples.filter((s) => s.phase === 'stream') });
  } finally {
    off();
    await st.close();
  }
};

export const main = async (): Promise<boolean> => {
  const minutes = arg(MINUTES_ARG, MINUTES);
  const idleMs = Math.round(arg(IDLE_ARG, IDLE_S) * MS_PER_S);
  const directory = process.argv[SNAPSHOTS_ARG];
  const evidence: { recorder: RetentionRecorder | null; read: Stand['app']['state'] | null } = { recorder: null, read: null };
  try {
    return await runSoak(minutes, idleMs, async (read) => {
      if (directory === undefined) return null;
      evidence.read = read;
      evidence.recorder = await recordRetention({
        directory,
        revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        workload: { kind: 'e91-single-task', minutes, idleMs, rows: Math.round(minutes * ROWS_PER_MINUTE),
          input: 'one turn per delivered daemon event after warm-up' },
        observe: () => retentionOwnership(evidence.read?.() ?? null),
      });
      return evidence.recorder;
    });
  } finally {
    // runSoak has closed its stand and released its locals before the cleanup heap is collected.
    evidence.read = null;
    await evidence.recorder?.stop();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env['BRIEFY_JAILED'] && process.argv[SNAPSHOTS_ARG] !== undefined) {
    throw new Error('soak: snapshot workload is host-only; run outside the Briefy jail');
  }
  process.exit((await main()) ? 0 : 1);
}
