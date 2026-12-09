import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import * as processes from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { fakeTerm } from '../../engine/fake.js';
import { asStamped, type Stamped } from '../../core/events.js';
import type { Client } from '../../ui/client.js';
import { sleep } from '../../core/time.js';
import { bootClocked, clocked, DAEMON, spawnDaemon, stand, streamOf, STREAM_DONE, until, type Stand } from './stand.js';
import { main, verdict, captureInput, captureTurns, certifyCapture, CAPTURE_ENV, type Sample, type CaptureInput, type GitRead } from './soak.js';
import { countedOrdering, recordRetention, retentionHost, retentionInputMatches, retentionOwnership, retentionObservationSchema, type RetentionHost,
  type RetentionRecorder } from './retention.js';
import type { Session } from '../../engine/session.js';
import type { Effects } from '../../engine/effects.js';
import { createEffects } from '../../engine/effects.js';
import type { boardEffect } from '../../engine/board-fetch.js';
import type { timelineEffect } from '../../engine/timeline-fetch.js';
import { stand as sessionStand } from '../../engine/loop-fixture.js';
import { notify } from '../../ui/notify.js';
import { ended, onHost, signalPid } from '../../workers/jail-fixture.js';
import { retentionRace, retentionVisit, type Journey } from './retention-journey.js';
import { toClick, clickOn } from '../e171/click.js';
import { BOARD_HISTORIES, boardScale, type BoardScale } from '../e171/board.js';
import { summarize } from '../../core/stats.js';
import { fakeClient } from '../frame-fixture.js';
import { retentionWire } from './retention-wire.js';
import { retentionTurn, retentionStepSchema, type RetentionStep } from './retention-load.js';
import { baselineCapture, captureInstrumentation, captureWithCleanup, compareCapture } from './retention-pair.js';
import { captureHeap } from './retention-heap.js';
import { boardRow } from '../board-fixture.js';
import { dropTab, newTab, selectBoardTab } from '../../ui/cockpit-tree.js';

const controls = vi.hoisted(() => ({
  host: false,
  sleep: vi.fn<typeof sleep>(),
  stand: vi.fn<typeof stand>(),
  record: vi.fn<typeof recordRetention>(),
  append: vi.fn<typeof appendFile>(),
}));
const observed = vi.hoisted((): {
  s: Session | null; fx: Effects | null; wire: ReturnType<typeof retentionWire> | null; sessions: number;
  board: Partial<ReturnType<typeof boardEffect>> | null;
  timeline: Partial<ReturnType<typeof timelineEffect>> | null;
  ordering: { folders: number | null };
} => ({ s: null, fx: null, wire: null, sessions: 0, board: null, timeline: null, ordering: { folders: 0 } }));
vi.mock('../../core/time.js', async (original) => {
  const module = await original<typeof import('../../core/time.js')>();
  return { ...module, sleep: (...args: Parameters<typeof module.sleep>) => controls.host ? module.sleep(...args) : controls.sleep(...args) };
});
vi.mock('./retention.js', async (original) => {
  const module = await original<typeof import('./retention.js')>();
  return { ...module, recordRetention: (...args: Parameters<typeof module.recordRetention>) => controls.host ? module.recordRetention(...args) : controls.record(...args) };
});
vi.mock('node:fs/promises', async (original) => {
  const module = await original<typeof import('node:fs/promises')>();
  return { ...module, appendFile: (...args: Parameters<typeof module.appendFile>) => controls.host ? module.appendFile(...args) : controls.append(...args) };
});
vi.mock('node:child_process', async (original) => {
  const module = await original<typeof import('node:child_process')>();
  return { ...module, execFileSync: (...args: Parameters<typeof module.execFileSync>) => controls.host ? module.execFileSync(...args) : 'measured-tree\n' };
});
vi.mock('./stand.js', async (original) => {
  const module = await original<typeof import('./stand.js')>();
  return { ...module,
    stand: (...args: Parameters<typeof module.stand>) => controls.host ? module.stand(...args) : controls.stand(...args),
    until: (...args: Parameters<typeof module.until>) => controls.host ? module.until(...args) : Promise.resolve(true),
  };
});
vi.mock('../../engine/session.js', async (original) => {
  const module = await original<typeof import('../../engine/session.js')>();
  return { ...module, createSession: (...args: Parameters<typeof module.createSession>) => {
    observed.sessions += 1;
    observed.s = module.createSession(...args);
    return observed.s;
  } };
});
vi.mock('../../engine/effects.js', async (original) => {
  const module = await original<typeof import('../../engine/effects.js')>();
  return { ...module, createEffects: (...args: Parameters<typeof module.createEffects>) => {
    observed.board = null; observed.timeline = null; observed.ordering = { folders: 0 };
    observed.fx = module.createEffects(...args);
    return observed.fx;
  } };
});
vi.mock('../../engine/board-fetch.js', async (original) => {
  const module = await original<typeof import('../../engine/board-fetch.js')>();
  return { ...module, boardEffect: (...args: Parameters<typeof module.boardEffect>) => {
    const effect = module.boardEffect(...args);
    observed.board = effect;
    return effect;
  } };
});
vi.mock('../../engine/timeline-fetch.js', async (original) => {
  const module = await original<typeof import('../../engine/timeline-fetch.js')>();
  return { ...module, timelineEffect: (...args: Parameters<typeof module.timelineEffect>) => {
    const effect = module.timelineEffect(...args);
    observed.timeline = effect;
    return effect;
  } };
});
vi.mock('../../engine/attached-reads.js', async (original) => (await import('./retention.js')).countedOrderings(() => observed.ordering, original));
vi.mock('./retention-wire.js', async (original) => {
  const module = await original<typeof import('./retention-wire.js')>();
  return { ...module, retentionWire: (...args: Parameters<typeof module.retentionWire>) => {
    observed.wire = module.retentionWire(...args);
    return observed.wire;
  } };
});

const argv = process.argv;
const temporary: string[] = [];
afterEach(async () => {
  process.argv = argv;
  controls.host = false;
  observed.s = null; observed.fx = null; observed.wire = null; observed.sessions = 0;
  observed.board = null; observed.timeline = null; observed.ordering = { folders: 0 };
  vi.restoreAllMocks();
  vi.clearAllMocks();
  controls.append.mockReset();
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const sample = (o: Partial<Sample> = {}): Sample => ({ at: 0, phase: 'stream', cpu: 1, heapMb: 50, rssMb: 150, frames: 0, ...o });

describe('the streaming soak', () => {
  it.each([
    [0, 0, true],
    [16, 0, false],
    [0, 16, false],
    [8, 8, true],
  ])('judges heap growth %i MB and RSS growth %i MB independently', (heap, rss, ok) => {
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    expect(verdict({
      rows: 36_000, minutes: 30, fresh: sample(), aged: sample(),
      streamed: [sample(), sample(), sample({ heapMb: 50 + heap, rssMb: 150 + rss })],
    })).toBe(ok);
    expect(output.mock.calls.flat().join('')).toContain(`rss floor ${rss.toFixed(1)} MB`);
  });

  it('refuses unmeasured memory and either idle CPU reaching 2%', () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const base = { rows: 36_000, minutes: 30, fresh: sample(), aged: sample(), streamed: [sample(), sample(), sample()] };
    expect(() => verdict({ ...base, streamed: [sample()] })).toThrow('memory flatness is unmeasured');
    expect(verdict({ ...base, fresh: sample({ cpu: 2 }) })).toBe(false);
    expect(verdict({ ...base, aged: sample({ cpu: 2 }) })).toBe(false);
  });

  it.each([
    { ending: 'marker', recording: false, refusal: '', streams: 4, credited: 0 },
    { ending: 'failure', recording: false, refusal: 'before the last-row marker', streams: 4, credited: 0 },
    { ending: 'timeout', recording: false, refusal: 'before the last-row marker', streams: 4, credited: 0 },
    { ending: 'marker', recording: true, refusal: '', streams: 4, credited: 1001 },
    { ending: 'collection failure', recording: true, refusal: 'collection unavailable', streams: 0, credited: 0 },
    // Window 2's 250 events are credited; the first refused one ends the prefix until the next sample reports it.
    { ending: 'completion failure', recording: true, refusal: 'client footprint unavailable', streams: 2, credited: 251 },
  ])('waits for completion and closes the stand on $ending (recording $recording)', async ({ ending, recording, refusal, streams, credited }) => {
    process.argv = ['bun', 'soak.ts', '0.01', '1', ...(recording ? ['evals/results/test-retention'] : [])];
    const { s } = sessionStand();
    const ownership: ReturnType<typeof retentionOwnership>[] = [];
    const observe = () => {
      const read = controls.record.mock.calls.at(-1)?.[0].observe;
      if (read !== undefined) ownership.push(read());
    };
    // As in retention.ts, a stored asynchronous collection failure is rethrown by check() and so by complete().
    let collection: Error | null = null;
    const check = (): undefined => { if (collection !== null) throw collection; };
    const complete = vi.fn<RetentionRecorder['complete']>(check);
    const stop = vi.fn(() => { observe(); return Promise.resolve(); });
    controls.record.mockImplementation(() => {
      if (ending === 'collection failure') return Promise.reject(new Error('collection unavailable'));
      observe();
      return Promise.resolve({ check, complete, stop });
    });
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.spyOn(process, 'cpuUsage').mockReturnValue({ user: 0, system: 0 });
    let receive: (e: Stamped) => void = () => undefined;
    // ui/client.ts calls listeners from its socket handler: whatever one throws escapes every caller there.
    const escaped: unknown[] = [];
    const deliver = (e: Stamped) => { try { receive(e); } catch (thrown) { escaped.push(thrown); } };
    const off = vi.fn();
    const wire: Client = {
      call: () => Promise.resolve({ ok: true, value: null }), attach: () => undefined, close: () => undefined,
      onEvent: (f) => { receive = f; return off; },
    };
    const close = vi.fn(() => Promise.resolve());
    const heard = ['task.started'];
    const app = { state: s.state, frame: () => [], plan: () => [], regionAt: () => null, flush: () => undefined, quit: () => undefined, done: Promise.resolve(), parting: () => '' };
    controls.stand.mockResolvedValue({
      app,
      term: clocked(fakeTerm({ cols: 120, rows: 40 })),
      wire: { ...wire, calls: () => 0, methods: () => [] },
      heard, repo: '', other: '', bootMs: 0, daemonLog: () => '', daemonExit: () => 0, close,
    });
    let windows = 0;
    controls.sleep.mockImplementation((ms) => {
      now += ms;
      windows += 1;
      if (windows === 3 && ending === 'completion failure') collection = new Error('retention: client footprint unavailable');
      if (windows >= 2 && windows <= 5) {
        for (let n = 0; n < 250; n += 1) deliver({ type: 'worker.text', text: 'row\n', taskId: '1', workerId: 'w1', seq: (windows - 2) * 250 + n, at: now });
        s.dispatch({ type: 'local.note', text: `window ${String(windows)}` });
        observe();
      }
      if (windows === 5) {
        if (ending === 'marker') deliver({ type: 'worker.text', text: STREAM_DONE, taskId: '1', workerId: 'w1', seq: 1, at: now });
        if (ending === 'failure') heard.push('task.failed');
        if (ending === 'timeout') now += 1_000_000;
      }
      return Promise.resolve();
    });
    if (ending === 'marker') expect(await main()).toBe(true);
    else await expect(main()).rejects.toThrow(refusal);
    const lines = output.mock.calls.map(([line]) => String(line));
    expect(lines.filter((line) => line.includes(' s  ')).map((line) => line.trim().split(/\s+/u)[2])).toEqual(['fresh', ...Array<string>(streams).fill('stream'), ...(ending === 'marker' ? ['quiet'] : [])]);
    expect(escaped).toEqual([]);
    expect(complete).toHaveBeenCalledTimes(credited);
    expect(off).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    if (recording && ending !== 'collection failure') {
      expect(stop).toHaveBeenCalledOnce();
      expect(close.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0] ?? 0);
    }
    if (recording && ending === 'marker') {
      expect(controls.record.mock.calls[0]?.[0]).toMatchObject({
        directory: 'evals/results/test-retention', revision: 'measured-tree',
        workload: { kind: 'e91-single-task', minutes: 0.01, idleMs: 1000, rows: 12,
          input: 'one turn per delivered daemon event after warm-up' },
      });
      // Each row's bus sequence is its turn here; the last-row marker is delivered with seq 1.
      expect(complete.mock.calls).toEqual(Array.from({ length: 1001 }, (_, turn) => [{ turn, emitted: 1, through: turn < 1000 ? turn : 1 }]));
      expect(ownership.map((row) => row.owners['sessions'])).toEqual([1, 1, 1, 1, 1, 0]);
      expect(ownership.map((row) => row.owners['transcriptRows'])).toEqual([0, 1, 2, 3, 4, 0]);
      expect(ownership.at(-1)).toEqual(retentionOwnership(null));
    }
  });

  it.each(['0', '-1', 'NaN', 'Infinity'])('refuses an unusable duration %s before opening a stand', async (raw) => {
    process.argv = ['bun', 'soak.ts', raw];
    await expect(main()).rejects.toThrow('not a positive number');
    expect(controls.stand).not.toHaveBeenCalled();
  });

  it.each(['stops', 'fails to boot'])('ends a daemon that outlives its stdin when the stand %s', async (end) => {
    // The real clock and the real stand: the stand's grace is a real wait.
    controls.host = true;
    const dir = await mkdtemp(join(tmpdir(), 'e91-stand-'));
    const entry = join(dir, 'daemon.mjs');
    // A daemon whose close never lets go, as the nine orphans of 2026-10-28 did: it reads its stdin to the end and
    // runs on. Its pid goes to a file; its socket is none, so a stand's wire to it throws.
    const pidFile = join(dir, 'pid');
    await writeFile(entry, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nprocess.stdout.write(JSON.stringify({ socket: ${JSON.stringify(join(dir, 'none.sock'))}, repo: '', other: '' }) + '\\n');\nprocess.stdin.resume();\nsetInterval(() => {}, 1000);\n`);
    try {
      if (end === 'stops') {
        const daemon = await spawnDaemon(streamOf({}), null, { entry, graceMs: 200 });
        await daemon.stop();
        expect(daemon.log()).toContain('the E91 stand killed its daemon: still running 200 ms after its stdin ended');
      } else await expect(stand(streamOf({}), null, { entry, graceMs: 200 })).rejects.toThrow('none.sock');
      expect(ended(Number(await readFile(pidFile, 'utf8')))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { code: 'EPERM', table: '601 S\n', reports: true, targets: [-601] },
    { code: 'EPERM', table: '601 Z\n', reports: false, targets: [-601] },
    { code: 'EPERM', table: 'malformed\n', reports: true, targets: [-601] },
    { code: 'EPERM', table: null, reports: true, targets: [-601] },
    { code: 'ESRCH', table: '', reports: false, targets: [-601, 601] },
  ])('reports a refused daemon group kill before its exit handler returns: $code, $table', async ({ code, table, reports, targets }) => {
    const child = new processes.ChildProcess();
    const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
    Object.defineProperties(child, { pid: { value: 601 }, stdin: { value: stdin }, stdout: { value: stdout }, stderr: { value: stderr } });
    vi.spyOn(processes, 'spawn').mockReturnValueOnce(child);
    vi.spyOn(processes, 'execFileSync').mockImplementation(() => {
      if (table === null) throw new Error('process table denied');
      return table;
    });
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(new Error('daemon group denied'), { code }); }).mockReturnValue(true);
    const report = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const listeners = new Set(process.listeners('exit'));
    try {
      const starting = spawnDaemon(streamOf({}), null);
      stdout.write('{"socket":"stand-in.sock","repo":"","other":""}\n');
      await starting;
      const orphaned = process.listeners('exit').find((listener) => !listeners.has(listener));
      if (orphaned === undefined) throw new Error('no daemon exit handler');
      orphaned(0);
      if (reports) expect(report).toHaveBeenCalledExactlyOnceWith('the E91 stand could not stop its daemon: daemon group denied\n');
      else expect(report).not.toHaveBeenCalled();
      expect(kill.mock.calls).toEqual(targets.map((pid) => [pid, 'SIGKILL']));
    } finally {
      for (const listener of process.listeners('exit')) if (!listeners.has(listener)) process.off('exit', listener);
      stdin.destroy(); stdout.destroy(); stderr.destroy();
    }
  });

  // The real daemon ends on its own whatever becomes of its stand, and stands nothing up for one already gone — its
  // end never waits on a boot a loaded machine draws out (g217's goal check, 2026-10-29): its stdin ending before it
  // has loaded, or its parent gone at once while the pipe it was handed stays open elsewhere — launchd's child, as the
  // nine orphans were.
  it.each(['its stdin ends while it boots', 'its parent dies and its stdin stays open'])('the E91 daemon exits when %s', async (end) => {
    const dir = await mkdtemp(join(tmpdir(), 'e91-daemon-'));
    const parent = join(dir, 'parent.mjs');
    // The parent hands the write end of the daemon's stdin to a holder that outlives it, tells both pids and goes at
    // once, before the daemon has loaded: only the parent's going can end the daemon then.
    await writeFile(parent, `import { spawn } from 'node:child_process';\nconst d = spawn(process.execPath, [process.argv[2]], { stdio: ['pipe', 'ignore', 'inherit'] });\nconst h = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: [d.stdin, 'ignore', 'ignore'] });\nprocess.stdout.write(d.pid + ' ' + h.pid + '\\n');\nprocess.exit(0);\n`);
    const child = spawn(process.execPath, end === 'its stdin ends while it boots' ? [DAEMON] : [parent, DAEMON], { stdio: ['pipe', 'pipe', 'ignore'] });
    let pid = child.pid;
    let holder: number | undefined;
    let said = '';
    try {
      if (end === 'its stdin ends while it boots') {
        child.stdout.on('data', (chunk) => { said += String(chunk); });
        child.stdin.end();
      } else [pid, holder] = String(await once(child.stdout, 'data')).trim().split(' ').map(Number);
      await vi.waitFor(() => { expect(ended(pid)).toBe(true); }, { timeout: 30_000, interval: 200 });
      expect(said).toBe('');
    } finally {
      if (!ended(pid)) signalPid(pid, 'SIGKILL');
      if (!ended(holder)) signalPid(holder, 'SIGKILL');
      child.stdin.destroy();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  it('exposes the live session through the normal client boot without retaining an old state', async () => {
    const raw = fakeClient((method) => method === 'repo.attach' ? { repo: '/demo', folder: '/demo', note: '' } : null);
    const { app, term } = await bootClocked(raw.client, '/demo', 0);
    try {
      const before = retentionOwnership(app.state());
      term.feed('🦊');
      expect(app.state().editor.text).toBe('🦊');
      const changed = retentionOwnership(app.state());
      expect(changed.payloadStrings - before.payloadStrings).toBe(1);
      expect(changed.payloadUtf8Bytes - before.payloadUtf8Bytes).toBe(4);
    } finally {
      app.quit();
      await app.done;
    }
  });

  it('counts terminal frames without retaining their ANSI history', async () => {
    const term = clocked(fakeTerm({ cols: 120, rows: 40 }));
    const painted = term.nextWrite();
    for (let n = 0; n < 1000; n += 1) term.write(`frame ${String(n)}`);
    await painted;
    expect(term.writes()).toBe(1000);
    expect(term.written).toEqual([]);
    const empty = term.nextWrite();
    term.write('');
    await empty;
    expect(term.writes()).toBe(1000);
  });
});

// Opt-in E91 host journey: one client, streamed changes, visits, all inner tabs, lazy files, closure,
// project switches, reconnects and transcript races. Transcript focus remains a session fixture transition.
const MINUTE_MS = 60_000;
const TRANSITION_MS = 20_000;
const TAB_WIDTHS = 32;
const CAPTURE_TIMEOUT = 4 * 60 * MINUTE_MS;
const gitRead: GitRead = (args) => execFileSync('git', [...args], { encoding: 'utf8' });
const input = captureInput(process.env);
const sampleInput = (over: Readonly<Record<string, unknown>> = {}): CaptureInput => {
  const parsed = captureInput({ [CAPTURE_ENV]: JSON.stringify({ directory: 'evals/results/retention-capture-test', load: { seed: 17191, tasks: 2000 }, ...over }) });
  if (parsed === null) throw new Error('capture fixture missing');
  return parsed;
};
const captureClock = (): void => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  controls.sleep.mockImplementation((ms) => { now += ms; return Promise.resolve(); });
};
const patchText = 'diff --git a/src/engine/board-fetch.ts b/src/engine/board-fetch.ts\napproved cleanup\n';
const patchInput = (baselineDirectory = 'evals/results/paired-baseline') => ({
  kind: 'patched' as const, baselineRevision: 'a'.repeat(40), patchRevision: 'b'.repeat(40),
  baselineDirectory,
});
const pairGit: GitRead = (args) => {
  if (args[0] === 'status') return '';
  // Both arms carry one frozen eval tree, so every revision lists the same instrumentation.
  if (args[0] === 'ls-tree') return 'capture instrumentation';
  if (args[0] === 'diff') return args.includes('--binary') ? patchText : '';
  const ref = args[2] ?? '';
  if (ref.endsWith('^{tree}')) return (ref.startsWith('a') ? 'c' : 'd').repeat(40);
  return (ref === 'HEAD' ? 'b' : 'a').repeat(40);
};
// Each arm still attests its own revision, but the eval trees differ between them.
const driftedGit: GitRead = (args) => args[0] === 'ls-tree' ? `capture instrumentation at ${args[2] ?? ''}` : pairGit(args);
const baselineExpected = (o: { readonly workloadHash: string }) => ({ configurationHash: o.workloadHash,
  instrumentationHash: captureInstrumentation(pairGit, 'b'.repeat(40)), host: retentionHost() });
const boardEvidence = (sample: (tasks: number, i: number) => number = () => 1): BoardScale => {
  return { ok: true, readings: BOARD_HISTORIES.map((tasks) => {
    const summary = summarize(Array.from({ length: 100 }, (_, i) => sample(tasks, i)));
    const tab = summarize(Array.from({ length: 400 }, (_, i) => sample(tasks, i)));
    return { tasks, down: summary, row: summary, wheel: summary, selection: summary, project: summary, calls: [],
      tabs: [false, true].map((worker) => ({ worker, next: tab, previous: tab, click: tab })),
    };
  }) };
};
const manifestEvidence = z.object({
  version: z.number(), finalized: z.boolean(), certificate: z.unknown(),
  checkpoints: z.array(z.object({ label: z.string(), completedInput: z.unknown() })), completedInput: z.unknown(),
  files: z.array(z.object({ file: z.string(), bytes: z.number(), sha256: z.string() })),
});
const expectUnusablePair = async (options: Parameters<typeof compareCapture>[0], error?: string, read: GitRead = pairGit) => {
  await expect(compareCapture(options, read)).rejects.toThrow(error);
  await expect(readFile(join(options.directory, 'comparison.json'), 'utf8')).rejects.toThrow('ENOENT');
};
type PairArms = { readonly read?: GitRead; readonly baselineHost?: RetentionHost;
  /** The patched arm's first sample in this checkpoint's window recorded no footprint, as null or by omission. */
  readonly unsampled?: { readonly label: string; readonly footprint: null | undefined } };
// Unless a test drifts one, both arms ran one frozen eval tree on this machine.
const pairArms = (arms: PairArms = {}) => ({ read: arms.read ?? pairGit, baselineHost: arms.baselineHost ?? retentionHost() });
/** Readings in recorder order: one warm sample, stream samples, then the cleanup window's reading after teardown. */
const WINDOW_PHASES: Readonly<Record<string, readonly string[]>> = { warm: ['warm'], cleanup: ['stream', 'cleanup'] };
// The baseline's heap floor rises 10 a checkpoint and the patched arm's holds; RSS and footprint scale the heap reading.
const windowSamples = (o: { readonly patched: boolean; readonly label: string; readonly i: number; readonly arms: PairArms | undefined }) =>
  (WINDOW_PHASES[o.label] ?? ['stream', 'stream']).map((phase, k) => {
    const heapBytes = phase === 'cleanup' ? 40 : 100 + (o.patched ? 0 : 10 * o.i) + 5 * k;
    const unsampled = o.patched && k === 0 && o.arms?.unsampled?.label === o.label;
    return { type: 'sample', phase, heapBytes, rssBytes: heapBytes * 2, footprintBytes: unsampled ? o.arms.unsampled.footprint : heapBytes * 3 };
  });
const pairedEvidence = async (legacyBaseline = false, partial = false,
  boards: readonly [BoardScale, BoardScale] = [boardEvidence(), boardEvidence()], arms?: PairArms) => {
  const root = await mkdtemp(join(process.cwd(), 'retention-pair-test-'));
  temporary.push(root);
  const baseline = join(root, 'baseline'), patched = join(root, 'patched');
  const approval = patchInput(baseline);
  const duration = partial ? { minutes: 1, partial } : {};
  const { read, baselineHost } = pairArms(arms);
  const configuration = sampleInput({ directory: patched, provenance: approval, ...duration });
  const patchedCertificate = certifyCapture(configuration, read);
  const baselineConfiguration = sampleInput({ directory: baseline, ...duration });
  const baselineCertificate = certifyCapture(baselineConfiguration, (args) => args[0] === 'rev-parse'
    ? (args[2]?.endsWith('^{tree}') ? 'c' : 'a').repeat(40) : read(args));
  for (const [directory, certificate, entries, board, host] of [
    [baseline, baselineCertificate, 64, boards[0], baselineHost], [patched, patchedCertificate, 2, boards[1], retentionHost()],
  ] as const) {
    await mkdir(directory);
    const run = { revision: certificate.revision, bun: 'test-runtime', platform: 'darwin', arch: 'arm64',
      host, startLoad: { avg: 1, cores: 10 }, sampleMs: 30_000, checkpointsMinutes: [30, 90, 180], snapshotPolicy: 'runtime collection',
      ownershipPolicy: 'unique identities and UTF-8 content', workload: { certificate } };
    await writeFile(join(directory, 'run.json'), JSON.stringify(run));
    const rows = [];
    const labels = partial ? ['warm', 'cleanup'] : ['warm', '30m', '90m', '180m', 'cleanup'];
    const snapshotAt = async (label: string, i: number) => {
      // Tiny heap stand-ins test artifact routing, never supply memory evidence.
      const file = `${label}.heapsnapshot`;
      await writeFile(join(directory, file), 'heap stand-in');
      const cleanup = label === 'cleanup';
      const prefix = Math.min(partial ? i * 3 : i, 3);
      return { type: 'snapshot', label, file, bytes: Buffer.byteLength('heap stand-in'), at: i * 60_000,
        completedInput: { turns: prefix * 100 + 8, events: prefix * 600 + 48, through: prefix * 600 + 1000 },
        ownership: { ...ownership(), owners: { ...ownership().owners, sessions: cleanup ? 0 : 1,
          boardReaders: partial && directory === baseline && !cleanup ? null : 0, boardEntries: cleanup ? 0 : entries },
          payloadObjects: cleanup ? 0 : entries * 2, payloadStrings: cleanup ? 0 : entries, payloadUtf8Bytes: cleanup ? 0 : entries * 32 } };
    };
    for (const [i, label] of labels.entries()) {
      const snapshot = await snapshotAt(label, i);
      rows.push(...windowSamples({ patched: directory === patched, label, i, arms })
        .map((sample) => ({ ...sample, completedInput: snapshot.completedInput, ownership: snapshot.ownership })), snapshot);
    }
    rows.push({ type: 'complete', fullBaseline: !partial, completedInput: { turns: 308, events: 1848, through: 2800 },
      endLoad: { avg: 1, cores: 10 } });
    await writeFile(join(directory, 'samples.jsonl'), rows.map((row) => JSON.stringify(
      legacyBaseline && directory === baseline ? { ...row, completedInput: {
        turns: row.completedInput.turns, events: row.completedInput.events,
      } } : row,
    )).join('\n'));
    await writeFile(join(directory, 'journey.jsonl'), `${JSON.stringify({
      turn: 307, emitted: 6, prefix: { turns: 308, events: 1848, through: 2800 },
    })}\n`);
    // A failed board verdict is reported by its capture yet still finalizes the arm's artifacts.
    const captured = captureWithCleanup(directory, () => Promise.resolve(), () => Promise.resolve(board));
    await (board.ok ? captured : expect(captured).rejects.toThrow('E171 board verdict failed'));
  }
  return { directory: patched, provenance: approval, workloadHash: patchedCertificate.configurationHash, partial };
};
/** One window's expected readings: RSS and footprint scale the heap reading as windowSamples writes them. */
const sampledMemory = (samples: number, floor: number, peak: number) => ({ samples, heapBytes: { floor, peak },
  rssBytes: { floor: floor * 2, peak: peak * 2 }, footprintBytes: { floor: floor * 3, peak: peak * 3 } });
const expectBoardRegression = async (boards: readonly [BoardScale, BoardScale], error = 'patched board p50/p95 regression') => {
  const options = await pairedEvidence(false, false, boards);
  await expect(compareCapture(options, pairGit)).rejects.toThrow(error);
  const saved = z.object({ boardOk: z.boolean(), boards: z.array(z.unknown()) })
    .parse(JSON.parse(await readFile(join(options.directory, 'comparison.json'), 'utf8')));
  expect(saved).toEqual({ boardOk: false, boards });
};

// Resolve counts from the current effects, never keep old generations, frames or answers in the observer.
const boardOwners = () => {
  const board = observed.board === null ? { entries: 0, answers: 0, drawn: 0 }
    : observed.board.counts?.() ?? { entries: null, answers: null, drawn: null };
  return {
    boardReaders: observed.board === null ? 0 : observed.board.readers?.() ?? null,
    boardEntries: board.entries, boardAnswers: board.answers, boardDrawn: board.drawn,
  };
};
const timelineOwners = () => {
  const timeline = observed.timeline === null ? { windows: 0, raw: 0, reads: 0, buffered: 0 }
    : observed.timeline.held?.() ?? { windows: null, raw: null, reads: null, buffered: null };
  return { timelineWindows: timeline.windows, timelineRaw: timeline.raw, timelineReads: timeline.reads, timelineBuffered: timeline.buffered };
};
const ownership = () => {
  const pending = (method: string): number => {
    const count = observed.wire?.count(method);
    return count === undefined ? 0 : count.calls - count.answers;
  };
  return retentionOwnership(observed.s?.state() ?? null, {
    ...boardOwners(), ...timelineOwners(),
    orderingFolders: observed.ordering.folders,
    pendingHunks: pending('task.hunks'), pendingTimelines: pending('task.timeline'), pendingTranscripts: pending('transcript.tail'),
  });
};
const readyJourney = (): Journey & { readonly wire: NonNullable<typeof observed.wire> } => {
  const { s, fx, wire, sessions } = observed;
  if (s === null || fx === null || wire === null || sessions !== 1) throw new Error('capture requires exactly one observed E91 client and its effects/socket controls');
  return { s, fx, wire, observe: ownership, settle: async (ready) => {
    if (!(await until(ready, TRANSITION_MS))) throw new Error('retention capture transition did not settle');
  } };
};
const moveProject = async (st: Stand, o: Journey, project: string): Promise<void> => {
  if (o.s.state().attached.folder === project) return;
  await o.settle(() => toClick(st.app).length === 1);
  const row = toClick(st.app)[0];
  if (row === undefined || await clickOn(st, row, TRANSITION_MS) === null) throw new Error('retention capture has no other project to select');
  await o.settle(() => o.s.state().attached.folder === project);
};
const driveTurn = async (st: Stand, configuration: CaptureInput, turn: number): Promise<Readonly<Record<string, unknown>> & Pick<RetentionStep, 'prefix'>> => {
  const o = readyJourney();
  const planned = retentionTurn(configuration.load, turn);
  await moveProject(st, o, planned.project === 0 ? st.repo : st.other);
  const answer = await o.s.props.client.call('eval.retention.step', { turn });
  if (!answer.ok) throw new Error(answer.error);
  const step = retentionStepSchema.parse(answer.value);
  const identity = ['turn', 'project', 'phase', 'phaseTurn', 'taskId', 'visitTaskId', 'token'] as const;
  if (identity.some((key) => step[key] !== planned[key])) throw new Error('retention source answered the wrong planned step');
  await o.settle(() => o.s.state().tree.tasks[step.taskId]?.lastAction.includes(step.token) === true);
  const visit = await retentionVisit(o, { ...step, visitTaskId: step.phase === 'saturated' ? step.taskId : step.visitTaskId },
    1 + Math.floor(turn / 2) % TAB_WIDTHS);
  if (step.phase === 'switches' && step.phaseTurn === 0) {
    const before = o.wire.connections();
    const answers = o.wire.count('board.list').answers;
    o.wire.disconnect();
    await o.settle(() => o.wire.connections() > before && o.wire.count('board.list').answers > answers);
  }
  const races = [];
  if (step.phase === 'switches' && step.phaseTurn === 1) {
    for (const race of ['close', 'reopen', 'project-switch'] as const) {
      races.push(await retentionRace({ ...o, moveAway: () => moveProject(st, o, o.s.state().attached.folder === st.repo ? st.other : st.repo) }, race));
    }
  }
  return { turn, phase: step.phase, phaseTurn: step.phaseTurn, project: step.project, updated: step.taskId, emitted: step.emitted,
    prefix: step.prefix, visit, races, connections: o.wire.connections() };
};
const checkWarm = (completedInput: RetentionStep['prefix'], baseline: Awaited<ReturnType<typeof baselineCapture>> | null): void => {
  const warm = baseline?.snapshots[0]?.completedInput;
  if (warm !== undefined && !retentionInputMatches(completedInput, warm)) {
    throw new Error('retention: warm completed-input prefix differs from baseline');
  }
};
const runCapture = async (configuration: CaptureInput, recorderAt: (r: RetentionRecorder) => void, read = gitRead): Promise<void> => {
  const certificate = certifyCapture(configuration, read);
  const baseline = configuration.provenance.kind === 'patched'
    ? await baselineCapture(configuration.provenance, { ...certificate, host: retentionHost(), partial: configuration.partial }, read) : null;
  const st = await stand(undefined, configuration.load);
  try {
    readyJourney();
    let turn = 0;
    let completedInput = { turns: 0, events: 0, through: 0 };
    while (turn < configuration.warmupTurns) {
      completedInput = (await driveTurn(st, configuration, turn)).prefix;
      turn += 1;
    }
    checkWarm(completedInput, baseline);
    const recorder = await recordRetention({ directory: configuration.directory, revision: certificate.revision,
      observe: ownership,
      completedInput,
      ...(baseline === null ? {} : { inputCheckpoints: baseline.snapshots.slice(1, -1).map((snapshot) => ({
        minute: Number.parseInt(snapshot.label, 10), completedInput: snapshot.completedInput,
      })) }),
      workload: { kind: 'e91-many-task', certificate, firstMeasuredTurn: turn,
        boundary: 'one E91 client in a warmed Vitest worker; selection and transcript focus are fixture transitions' } });
    recorderAt(recorder);
    await captureTurns(configuration, recorder, async () => {
      const result = await driveTurn(st, configuration, turn);
      turn += 1;
      return result;
    }, { from: completedInput, ...(baseline === null ? {} : { through: baseline.complete.completedInput }) });
    const after = certifyCapture(configuration, read);
    if (after.revision !== certificate.revision || after.tree !== certificate.tree) throw new Error('measured revision changed during capture');
  } finally {
    try { await st.close(); }
    finally {
      observed.s = null; observed.fx = null; observed.wire = null;
      observed.board = null; observed.timeline = null; observed.ordering = { folders: 0 };
    }
  }
};

describe('retention capture provenance', () => {
  it('advances the completed-input prefix only after each journey turn is written', async () => {
    captureClock();
    const recorder = { check: vi.fn(), begin: vi.fn(), complete: vi.fn(), stop: vi.fn(() => Promise.resolve()) };
    let turn = 8;
    controls.append.mockImplementation(() => {
      expect(recorder.complete).toHaveBeenCalledTimes(turn - 9);
      return Promise.resolve();
    });
    const next = vi.fn(() => {
      expect(recorder.begin).toHaveBeenCalledTimes(turn - 7);
      const emitted = turn === 9 ? 1006 : 6;
      const events = turn === 8 ? 54 : turn === 9 ? 1060 : 1066;
      return Promise.resolve({ turn: turn++, emitted, prefix: { turns: turn, events, through: 953 + events }, visited: 'task' });
    });
    await captureTurns(sampleInput({ minutes: 1, betweenTurnsMs: 20_000 }), recorder, next);
    expect(next).toHaveBeenCalledTimes(3);
    expect(recorder.complete.mock.calls).toEqual([
      [{ turn: 8, emitted: 6, through: 1007 }], [{ turn: 9, emitted: 1006, through: 2013 }], [{ turn: 10, emitted: 6, through: 2019 }],
    ]);
    expect(controls.append.mock.calls.map(([file, text]) => [file, text])).toEqual([
      '{"turn":8,"emitted":6,"prefix":{"turns":9,"events":54,"through":1007},"visited":"task"}\n',
      '{"turn":9,"emitted":1006,"prefix":{"turns":10,"events":1060,"through":2013},"visited":"task"}\n',
      '{"turn":10,"emitted":6,"prefix":{"turns":11,"events":1066,"through":2019},"visited":"task"}\n',
    ].map((text) => [join(sampleInput().directory, 'journey.jsonl'), text]));
    expect(recorder.check).toHaveBeenCalledTimes(4);
  });
  it.each(['input', 'write', 'rejected'])('reports a journey %s failure without advancing completed input', async (failure) => {
    const recorder = { check: vi.fn(), complete: vi.fn(), stop: vi.fn(() => Promise.resolve()) };
    controls.append.mockRejectedValueOnce(new Error('journey write failed'));
    const next = vi.fn(() => failure === 'rejected' ? Promise.reject(new Error('source rejected turn')) : Promise.resolve({
      turn: failure === 'input' ? -1 : 8, emitted: 6, prefix: { turns: 9, events: 54, through: 1007 },
    }));
    await expect(captureTurns(sampleInput(), recorder, next)).rejects.toThrow(
      failure === 'input' ? 'Too small' : failure === 'write' ? 'journey write failed' : 'source rejected turn',
    );
    expect(recorder.complete).not.toHaveBeenCalled();
    expect(controls.append).toHaveBeenCalledTimes(failure === 'write' ? 1 : 0);
    expect(next).toHaveBeenCalledOnce();
  });
  it('refuses a mismatched source prefix before logging or completing the turn', async () => {
    const recorder = { check: vi.fn(), complete: vi.fn(), stop: vi.fn(() => Promise.resolve()) };
    await expect(captureTurns(sampleInput(), recorder, () => Promise.resolve({
      turn: 8, emitted: 6, prefix: { turns: 9, events: 100, through: 120 },
    }), { from: { turns: 8, events: 48, through: 114 } })).rejects.toThrow('mismatched completed-input prefix');
    expect(controls.append).not.toHaveBeenCalled();
    expect(recorder.complete).not.toHaveBeenCalled();
  });
  it('refuses a final bus sequence that differs despite matching turn and event counts', async () => {
    captureClock();
    const recorder = { check: vi.fn(), complete: vi.fn(), stop: vi.fn(() => Promise.resolve()) };
    await expect(captureTurns(sampleInput({ minutes: 1, betweenTurnsMs: 60_000 }), recorder, () => Promise.resolve({
      turn: 8, emitted: 6, prefix: { turns: 9, events: 54, through: 1007 },
    }), { from: { turns: 8, events: 48, through: 1001 }, through: { turns: 9, events: 54, through: 1008 } }))
      .rejects.toThrow('final completed-input prefix differs from baseline');
  });
  it('matches legacy warm and final counts while rejecting different counts', async () => {
    const options = await pairedEvidence(true);
    const baseline = await baselineCapture(options.provenance, baselineExpected(options), pairGit);
    expect(baseline.snapshots[0]?.completedInput).toEqual({ turns: 8, events: 48 });
    expect(() => { checkWarm({ turns: 8, events: 48, through: 1000 }, baseline); }).not.toThrow();
    expect(() => { checkWarm({ turns: 8, events: 49, through: 1000 }, baseline); })
      .toThrow('warm completed-input prefix differs from baseline');
    captureClock();
    const recorder = { check: vi.fn(), complete: vi.fn(), stop: vi.fn(() => Promise.resolve()) };
    const next = vi.fn(() => Promise.resolve({
      turn: 307, emitted: 6, prefix: { turns: 308, events: 1848, through: 2800 },
    }));
    for (const events of [1848, 1849]) {
      const result = captureTurns(sampleInput({ minutes: 1, betweenTurnsMs: 60_000 }), recorder, next, {
        from: { turns: 307, events: 1842, through: 2794 }, through: { ...baseline.complete.completedInput, events },
      });
      if (events === 1848) await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toThrow('final completed-input prefix differs from baseline');
    }
    expect(next).toHaveBeenCalledTimes(2);
    expect(recorder.complete.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ turn: 307, emitted: 6, through: 2800 }]));
  });
  it('refuses caller approval of an arbitrary production patch', () => {
    const unreviewed = `${patchText}unrelated edit\n`;
    const read: GitRead = (args) => args[0] === 'diff' && args.includes('--binary') ? unreviewed : pairGit(args);
    expect(() => certifyCapture(sampleInput({ provenance: {
      ...patchInput(), approvedDiffSha256: createHash('sha256').update(unreviewed).digest('hex'),
    } }), read)).toThrow();
  });
  it('refuses a warm bus sequence that differs despite matching turn and event counts', async () => {
    const options = await pairedEvidence();
    const baseline = await baselineCapture(options.provenance, baselineExpected(options), pairGit);
    expect(() => { checkWarm({ turns: 8, events: 48, through: 1001 }, baseline); })
      .toThrow('warm completed-input prefix differs from baseline');
  });
  it('pins the required baseline even if a caller supplies the measured revision', () => {
    const configuration = { ...sampleInput(), unpatchedAgainst: 'a'.repeat(40) };
    const read: GitRead = (args) => args[0] === 'status' ? '' : args[0] === 'diff'
      ? args.includes('772dcc7e14bcdf1dea9e71d1483f75af019e89fc') ? 'src/engine/board-fetch.ts' : ''
      : 'a'.repeat(40);
    expect(() => certifyCapture(configuration, read)).toThrow('production code differs');
    expect(() => sampleInput({ unpatchedAgainst: configuration.unpatchedAgainst })).toThrow();
  });
  it.each([
    'src/core/time.ts', 'src/harness/config.ts', 'src/workers/thread.ts',
    'bin/briefy.js', 'extension/background.ts', 'package.json', 'package-lock.json', 'scripts/binary.mjs',
  ])('refuses production changes outside the original two directories: %s', (file) => {
    const read: GitRead = (args) => args[0] === 'status' ? '' : args[0] === 'diff'
      ? args.includes('.') ? file : ''
      : 'a'.repeat(40);
    expect(() => certifyCapture(sampleInput(), read)).toThrow(file);
  });
  it('certifies the clean detached tree and deterministic seeded configuration', () => {
    const configuration = sampleInput();
    const read = vi.fn<GitRead>((args) => args[0] === 'status' || args[0] === 'diff' ? '' : args[2] === 'HEAD^{tree}' ? 'b'.repeat(40) : 'a'.repeat(40));
    const certificate = certifyCapture(configuration, read);
    expect(certificate).toMatchObject({ revision: 'a'.repeat(40), tree: 'b'.repeat(40), clean: true,
      unpatchedAgainst: '772dcc7e14bcdf1dea9e71d1483f75af019e89fc',
      configuration: { load: { seed: 17191, tasks: 2000 }, minutes: 180, warmupTurns: 8, betweenTurnsMs: 2000 } });
    expect(certifyCapture(configuration, read).configurationHash).toBe(certificate.configurationHash);
    expect(certifyCapture(sampleInput({ load: { seed: 17192, tasks: 2000 } }), read).configurationHash).not.toBe(certificate.configurationHash);
    expect(certifyCapture(sampleInput({ directory: 'evals/results/other-arm' }), read).configurationHash).toBe(certificate.configurationHash);
    expect(read).toHaveBeenCalledWith(['diff', '--name-only', '--no-renames',
      '772dcc7e14bcdf1dea9e71d1483f75af019e89fc', 'a'.repeat(40), '--', '.',
      ':(exclude)src/evals', ':(exclude,glob)**/*.test.ts', ':(exclude,glob)**/*.test.tsx',
      ':(exclude)scripts/product-exports.mjs']);
  });
  it.each([false, true])('certifies only the approved production patch against an independently pinned baseline (partial: %s)', (partial) => {
    const configuration = sampleInput({ provenance: patchInput(), partial });
    expect(certifyCapture(configuration, pairGit).provenance).toEqual({
      kind: 'patched', baselineRevision: 'a'.repeat(40), baselineTree: 'c'.repeat(40),
      patchRevision: 'b'.repeat(40), patchTree: 'd'.repeat(40),
      approvalRevision: '91150743517c09940b3e298de904282f2dbe40ad',
      approvedDiffSha256: createHash('sha256').update(patchText).digest('hex'),
    });
    const changed: GitRead = (args) => args[0] === 'diff' && args.includes('--binary') && args.includes('b'.repeat(40))
      ? `${patchText}unrelated edit\n` : pairGit(args);
    expect(() => certifyCapture(configuration, changed)).toThrow('approved diff digest');
    expect(() => sampleInput({ provenance: { ...patchInput(), approvedDiffSha256:
      createHash('sha256').update(`${patchText}unrelated edit\n`).digest('hex') } })).toThrow();
    const wrongBaseline: GitRead = (args) => args[0] === 'diff' && args.includes('772dcc7e14bcdf1dea9e71d1483f75af019e89fc')
      ? 'src/engine/board-fetch.ts' : pairGit(args);
    expect(() => certifyCapture(configuration, wrongBaseline)).toThrow('unpatched revision');
    const extra: GitRead = (args) => args[0] === 'diff' && args.includes('--name-only') && args[3] === patchInput().patchRevision
      ? 'src/core/time.ts' : pairGit(args);
    expect(() => certifyCapture(configuration, extra)).toThrow('unapproved production changes');
    expect(() => certifyCapture(sampleInput({ provenance: { ...patchInput(), patchRevision: 'a'.repeat(40) } }), pairGit))
      .toThrow('distinct immutable revisions');
  });
  it.each([false, true])('pairs counts from one host and one frozen instrumentation, with both board distributions (legacy: %s)', async (legacy) => {
    const options = await pairedEvidence(legacy);
    const result = await compareCapture(options, pairGit);
    expect(result.partial).toBe(false);
    expect(result.boardOk).toBe(true);
    // This once pinned differing hashes as pairable. A different eval tree changes the recorder and driver
    // the numbers come from, so both arms run one frozen tree on one host (patched-soak-report.md I1/H3).
    expect(result.baseline.workload.certificate.instrumentationHash)
      .toBe(result.patched.workload.certificate.instrumentationHash);
    expect([result.baseline.host, result.patched.host]).toEqual([retentionHost(), retentionHost()]);
    expect(result.checkpoints.map((checkpoint) => [checkpoint.label,
      checkpoint.baseline.ownership.owners['boardEntries'], checkpoint.patched.ownership.owners['boardEntries'],
      checkpoint.baseline.ownership.payloadUtf8Bytes, checkpoint.patched.ownership.payloadUtf8Bytes]))
      .toEqual(['warm', '30m', '90m', '180m'].map((label) => [label, 64, 2, 2048, 64]).concat([['cleanup', 0, 0, 0, 0]]));
    const saved = z.object({ checkpoints: z.array(z.object({ completedInput: z.object({ turns: z.number(), events: z.number(), through: z.number().optional() }) })),
      boards: z.array(z.object({ readings: z.array(z.object({ wheel: z.object({ n: z.number() }),
        selection: z.object({ n: z.number() }), project: z.object({ n: z.number() }) })) })), memory: z.unknown() })
      .parse(JSON.parse(await readFile(join(options.directory, 'comparison.json'), 'utf8')));
    expect(saved.checkpoints.at(-1)?.completedInput).toEqual(legacy ? { turns: 308, events: 1848 }
      : { turns: 308, events: 1848, through: 2800 });
    expect(saved.boards.map((board) => board.readings.map((row) => [row.wheel.n, row.selection.n, row.project.n])))
      .toEqual(Array.from({ length: 2 }, () => Array.from({ length: 3 }, () => [100, 100, 100])));
    // Each window's floor and peak are its lowest and highest sampled reading, baseline beside patched.
    expect(result.checkpoints.map(({ label, baseline, patched }) => [label, baseline.memory, patched.memory])).toEqual([
      ['warm', sampledMemory(1, 100, 100), sampledMemory(1, 100, 100)], ['30m', sampledMemory(2, 110, 115), sampledMemory(2, 100, 105)],
      ['90m', sampledMemory(2, 120, 125), sampledMemory(2, 100, 105)], ['180m', sampledMemory(2, 130, 135), sampledMemory(2, 100, 105)],
      ['cleanup', sampledMemory(2, 40, 140), sampledMemory(2, 40, 100)],
    ]);
    const { basis, ...run } = result.memory;
    expect(basis).toMatch(/^floor\/peak: lowest\/highest reading sampled every 30000 ms, not continuous extremes;/u);
    expect(run).toEqual({ baseline: sampledMemory(8, 100, 140), patched: sampledMemory(8, 100, 105) });
    expect(saved.memory).toEqual(result.memory);
    for (const [directory, run] of [[options.provenance.baselineDirectory, result.baseline], [options.directory, result.patched]] as const) {
      const manifest = manifestEvidence.parse(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')));
      expect(manifest).toMatchObject({ version: 1, finalized: true, certificate: run.workload.certificate,
        checkpoints: result.checkpoints.map(({ label, completedInput }) => ({ label, completedInput })),
        completedInput: { turns: 308, events: 1848, ...(legacy && directory !== options.directory ? {} : { through: 2800 }) },
      });
      expect(manifest.files.map(({ file }) => file)).toEqual(['run.json', 'samples.jsonl', 'journey.jsonl',
        'warm.heapsnapshot', '30m.heapsnapshot', '90m.heapsnapshot', '180m.heapsnapshot', 'cleanup.heapsnapshot', 'board.json']);
      for (const artifact of manifest.files) {
        const bytes = await readFile(join(directory, artifact.file));
        expect(artifact.bytes).toBe(bytes.length);
        expect(artifact.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      }
    }
  });
  it.each([null, undefined])('reads a window whose sample recorded no footprint (%s) as unavailable, never as zero', async (footprint) => {
    const options = await pairedEvidence(false, false, undefined, { unsampled: { label: '90m', footprint } });
    const result = await compareCapture(options, pairGit);
    const unavailable = (memory: ReturnType<typeof sampledMemory>) => ({ ...memory, footprintBytes: 'unavailable' });
    expect(result.checkpoints.map(({ label, baseline, patched }) => [label, baseline.memory.footprintBytes, patched.memory])).toEqual([
      ['warm', { floor: 300, peak: 300 }, sampledMemory(1, 100, 100)], ['30m', { floor: 330, peak: 345 }, sampledMemory(2, 100, 105)],
      ['90m', { floor: 360, peak: 375 }, unavailable(sampledMemory(2, 100, 105))],
      ['180m', { floor: 390, peak: 405 }, sampledMemory(2, 100, 105)], ['cleanup', { floor: 120, peak: 420 }, sampledMemory(2, 40, 100)],
    ]);
    expect([result.memory.baseline, result.memory.patched]).toEqual([sampledMemory(8, 100, 140), unavailable(sampledMemory(8, 100, 105))]);
    const saved = await readFile(join(options.directory, 'comparison.json'), 'utf8');
    expect(saved.match(/"footprintBytes": "unavailable"/gu)).toHaveLength(2);
  });
  it.each([
    ['"heapBytes":100,', '"heapBytes":-1,', 'heapBytes'], ['"rssBytes":200,', '"rssBytes":200.5,', 'rssBytes'],
    ['"phase":"stream"', '"phase":"drain"', 'phase'],
  ])('refuses a sample reading it cannot use (%s as %s)', async (from, to, field) => {
    const options = await pairedEvidence();
    const file = join(options.directory, 'samples.jsonl');
    await writeFile(file, (await readFile(file, 'utf8')).replace(from, to));
    await expectUnusablePair(options, field);
  });
  it('refuses arms whose own revisions attest different instrumentation, before a patched drive starts', async () => {
    const options = await pairedEvidence(false, false, undefined, { read: driftedGit });
    await expectUnusablePair(options, 'paired arms ran different instrumentation', driftedGit);
    await expect(runCapture(sampleInput({ directory: options.directory, provenance: options.provenance }), () => undefined, driftedGit))
      .rejects.toThrow('paired arms ran different instrumentation');
    expect(controls.stand).not.toHaveBeenCalled();
  });
  it.each([
    ['hostname', { hostname: 'other-host.local' }], ['cpuModel', { cpuModel: 'Other CPU' }], ['totalMemoryBytes', { totalMemoryBytes: 1024 }],
  ] as const)('refuses arms captured on a different host (%s), before a patched drive starts', async (_, other) => {
    const options = await pairedEvidence(false, false, undefined, { baselineHost: { ...retentionHost(), ...other } });
    await expectUnusablePair(options, 'paired arms ran on different hosts');
    await expect(runCapture(sampleInput({ directory: options.directory, provenance: options.provenance }), () => undefined, pairGit))
      .rejects.toThrow('paired arms ran on different hosts');
    expect(controls.stand).not.toHaveBeenCalled();
  });
  it.each([false, true])('starts an explicitly partial patched smoke and saves a partial pair without certifying three hours (legacy: %s)', async (legacy) => {
    const options = await pairedEvidence(legacy, true);
    const configuration = sampleInput({ directory: options.directory, provenance: options.provenance, partial: true, minutes: 1 });
    await expect(runCapture({ ...configuration, minutes: 2 }, () => undefined, pairGit))
      .rejects.toThrow('paired workload configurations differ');
    expect(controls.stand).not.toHaveBeenCalled();
    controls.stand.mockRejectedValueOnce(new Error('stand opened'));
    await expect(runCapture(configuration, () => undefined, pairGit)).rejects.toThrow('stand opened');
    expect(controls.stand).toHaveBeenCalledExactlyOnceWith(undefined, configuration.load);
    const result = await compareCapture(options, pairGit);
    expect(result.partial).toBe(true);
    expect(result.checkpoints.map((checkpoint) => [checkpoint.label, checkpoint.completedInput]))
      .toEqual([['warm', { turns: 8, events: 48, ...(legacy ? {} : { through: 1000 }) }],
        ['cleanup', { turns: 308, events: 1848, ...(legacy ? {} : { through: 2800 }) }]]);
    expect(result.checkpoints[0]?.baseline.ownership.owners['boardReaders']).toBeNull();
    expect(JSON.parse(await readFile(join(options.directory, 'comparison.json'), 'utf8')))
      .toMatchObject({ partial: true });
    await expect(compareCapture({ ...options, partial: false }, pairGit)).rejects.toThrow('cannot satisfy three-hour acceptance');
    await expect(baselineCapture(options.provenance, baselineExpected(options), pairGit))
      .rejects.toThrow('cannot satisfy three-hour acceptance');
  });
  it('rejects an otherwise-passing uniformly slower patched board and saves the failed pair', async () => {
    await expectBoardRegression([boardEvidence(), boardEvidence(() => 1.001)]);
  });
  it('saves the failed pair when the patched board fails its own scaling gate', async () => {
    // Faster than the baseline at every size, so only the patched arm's within-arm gate rejects it.
    const growing = boardEvidence((size) => 1 + BOARD_HISTORIES.indexOf(size));
    await expectBoardRegression([boardEvidence(() => BOARD_HISTORIES.length), { ...growing, ok: false }],
      'E171 board verdict failed after memory cleanup');
  });
  it.each(BOARD_HISTORIES.flatMap((tasks) => (['p50', 'p95'] as const).flatMap((percentile) => [
    ...(['down', 'row', 'wheel', 'selection', 'project'] as const).map((channel) => ({ tasks, percentile, channel, worker: null })),
    ...[false, true].flatMap((worker) => (['next', 'previous', 'click'] as const)
      .map((channel) => ({ tasks, percentile, channel, worker }))),
  ])))('rejects matched-size $tasks $channel.$percentile regression (worker: $worker)', async ({ tasks, percentile, channel, worker }) => {
    // Falling latencies keep both arms within their scaling gates and distinguish matching sizes.
    const baseline = boardEvidence((size, i) => BOARD_HISTORIES.length - BOARD_HISTORIES.indexOf(size) + (i % 2) / 2);
    const slower = (summary: ReturnType<typeof summarize>) => ({
      ...summary, [percentile]: summary[percentile] + 0.001, max: summary.max + 0.001,
    });
    const patched = { ...baseline, readings: baseline.readings.map((reading) => {
      if (reading.tasks !== tasks) return reading;
      if (channel === 'next' || channel === 'previous' || channel === 'click') return {
        ...reading, tabs: reading.tabs.map((tab) => tab.worker === worker ? { ...tab, [channel]: slower(tab[channel]) } : tab),
      };
      return { ...reading, [channel]: slower(reading[channel]) };
    }) };
    await expectBoardRegression([baseline, patched]);
  });
  it.each([false, true].flatMap((partial) => ['prefix', 'through', 'missing-through', 'patched-counts', 'baseline-missing-through',
    'legacy-prefix', 'legacy-events', 'legacy-through', 'legacy-mixed',
    'owners', 'cleanup', 'workload', 'runtime', 'instrumentation',
    'baseline-instrumentation', 'tree', 'baseline', 'heap', 'empty', 'board', 'partial', 'baseline-partial', 'incomplete']
    .filter((failure) => !partial || failure !== 'owners').map((failure) => ({ partial, failure }))))(
    'refuses unusable paired $failure evidence (partial: $partial)', async ({ partial, failure }) => {
      const legacy = failure.startsWith('legacy-');
      const options = await pairedEvidence(legacy, partial);
      const fromBaseline = failure === 'baseline' || ['legacy-', 'baseline-'].some((prefix) => failure.startsWith(prefix));
      const evidenceDirectory = fromBaseline ? options.provenance.baselineDirectory : options.directory;
      const file = join(evidenceDirectory, failure === 'board' ? 'board.json' : 'samples.jsonl');
      const content = await readFile(file, 'utf8');
      const { turns, events, through } = partial ? { turns: 308, events: 1848, through: 2800 }
        : { turns: 108, events: 648, through: 1600 };
      const replacements: Readonly<Record<string, readonly [string | RegExp, string]>> = {
        prefix: [`"turns":${String(turns)}`, `"turns":${String(turns + 1)}`],
        through: [`"through":${String(through)}`, `"through":${String(through + 1)}`],
        'legacy-prefix': [`"turns":${String(turns)}`, `"turns":${String(turns + 1)}`],
        'legacy-events': [`"events":${String(events)}`, `"events":${String(events + 1)}`],
        'legacy-through': [`"events":${String(events)}}`, `"events":${String(events)},"through":-1}`],
        'legacy-mixed': [`"events":${String(events)}}`, `"events":${String(events)},"through":${String(through)}}`],
        'missing-through': [`,"through":${String(through)}`, ''], 'baseline-missing-through': [`,"through":${String(through)}`, ''],
        'patched-counts': [/,"through":\d+/gu, ''],
        owners: ['"boardReaders":0,', ''],
        cleanup: ['"payloadObjects":0', '"payloadObjects":1'],
        board: ['"ok": true', '"ok": false'],
        incomplete: ['"type":"complete"', '"type":"unfinished"'],
      };
      const replacement = replacements[failure];
      if (replacement !== undefined) await writeFile(file, content.replaceAll(...replacement));
      if (failure === 'empty') await writeFile(file, '');
      if (failure === 'heap') await rm(join(options.directory, partial ? 'warm.heapsnapshot' : '90m.heapsnapshot'));
      const runFile = join(evidenceDirectory, 'run.json');
      const run = await readFile(runFile, 'utf8');
      const runReplacements: Readonly<Record<string, readonly [string, string]>> = {
        workload: ['"configurationHash":"', `"configurationHash":"${'f'.repeat(64)}","ignored":"`],
        runtime: ['test-runtime', 'other-runtime'],
        instrumentation: ['"instrumentationHash":"', `"instrumentationHash":"${'e'.repeat(64)}","ignored":"`],
        'baseline-instrumentation': ['"instrumentationHash":"', `"instrumentationHash":"${'e'.repeat(64)}","ignored":"`],
        baseline: ['a'.repeat(40), 'f'.repeat(40)],
        tree: ['"tree":"', `"tree":"${'f'.repeat(40)}","ignored":"`],
        partial: [`"partial":${String(partial)}`, `"partial":${String(!partial)}`],
        'baseline-partial': [`"partial":${String(partial)}`, `"partial":${String(!partial)}`],
      };
      const change = runReplacements[failure];
      if (change !== undefined) await writeFile(runFile, run.replace(...change));
      // The edited samples also break the manifest's digest, so only the cleanup check's own words prove it refused them.
      const refusals: Readonly<Record<string, string>> = { cleanup: 'measured owners survived memory cleanup' };
      await expectUnusablePair(options, refusals[failure]);
    },
  );
  it.each(['baseline', 'patched'])('refuses complete ownership proof when the completed %s capture has unavailable counts', async (kind) => {
    const options = await pairedEvidence();
    const file = join(kind === 'baseline' ? options.provenance.baselineDirectory : options.directory, 'samples.jsonl');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replaceAll('"boardReaders":0', '"boardReaders":null'));
    await expectUnusablePair(options, 'capture lacks complete ownership proof');
  });
  it.each(['baseline', 'patched'].flatMap((kind) =>
    ['heap', 'run', 'sample', 'journey', 'board', 'provenance', 'checkpoint', 'finalized', 'missing', 'omitted', 'extra']
      .map((failure) => ({ kind, failure }))))(
    'authenticates $kind artifacts and rejects $failure corruption before comparison', async ({ kind, failure }) => {
      const options = await pairedEvidence();
      const directory = kind === 'baseline' ? options.provenance.baselineDirectory : options.directory;
      const files: Readonly<Record<string, string>> = {
        heap: '90m.heapsnapshot', run: 'run.json', sample: 'samples.jsonl', journey: 'journey.jsonl', board: 'board.json',
      };
      const file = join(directory, files[failure] ?? 'manifest.json');
      const original = await readFile(file, 'utf8');
      const replacements: Readonly<Record<string, readonly [string, string]>> = {
        heap: ['heap stand-in', 'heap stand-XX'],
        run: ['test-runtime', 'test-runtimX'],
        sample: ['"boardEntries":', '"boardEntries":1'],
        journey: ['"emitted":6', '"emitted":7'],
        board: ['"p50": 1', '"p50": 2'],
        provenance: [`"baselineRevision": "${'a'.repeat(40)}"`, `"baselineRevision": "${'f'.repeat(40)}"`],
        checkpoint: ['"turns": 8', '"turns": 9'],
        finalized: ['"finalized": true', '"finalized": false'],
        omitted: ['"run.json"', '"omitted.json"'],
        extra: ['"version": 1', '"extra": true, "version": 1'],
      };
      if (failure === 'missing') await rm(file);
      else {
        const replacement = replacements[failure];
        if (replacement === undefined) throw new Error('missing corruption fixture');
        await writeFile(file, original.replace(...replacement));
      }
      if (failure === 'heap') expect((await readFile(file)).byteLength).toBe(Buffer.byteLength(original));
      await expectUnusablePair(options, failure === 'missing' ? 'ENOENT' : 'capture manifest');
    },
  );
  it('finishes memory cleanup before the board verdict and surfaces cleanup and board failures', async () => {
    const fresh = async () => {
      const { directory } = await pairedEvidence();
      await rm(join(directory, 'manifest.json'));
      return directory;
    };
    const root = await fresh();
    const order: string[] = [];
    const recorder = { check: vi.fn(), complete: vi.fn(), stop: vi.fn(async () => { await Promise.resolve(); order.push('cleanup'); }) };
    const run = (recordAt: (r: RetentionRecorder) => void) => { recordAt(recorder); order.push('drive'); return Promise.resolve(); };
    const board = vi.fn(() => { order.push('board'); return Promise.resolve(boardEvidence()); });
    await captureWithCleanup(root, run, board);
    expect(order).toEqual(['drive', 'cleanup', 'board']);
    recorder.stop.mockRejectedValueOnce(new Error('cleanup failed'));
    const unfinished = await fresh();
    await expect(captureWithCleanup(unfinished, run, board)).rejects.toThrow('cleanup failed');
    expect(board).toHaveBeenCalledOnce();
    await expect(readFile(join(unfinished, 'manifest.json'), 'utf8')).rejects.toThrow('ENOENT');
    const failed = await fresh();
    await expect(captureWithCleanup(failed, run, () => Promise.resolve({ ...boardEvidence(), ok: false })))
      .rejects.toThrow('E171 board verdict failed');
    const boardText = await readFile(join(failed, 'board.json'), 'utf8');
    expect(boardText).toContain('"ok": false');
    const manifest = manifestEvidence.parse(JSON.parse(await readFile(join(failed, 'manifest.json'), 'utf8')));
    expect(manifest.finalized).toBe(true);
    expect(manifest.files.find(({ file }) => file === 'board.json')).toEqual({
      file: 'board.json', bytes: Buffer.byteLength(boardText), sha256: createHash('sha256').update(boardText).digest('hex'),
    });
    const bad = boardEvidence();
    await expect(captureWithCleanup(await fresh(), run, () => Promise.resolve({
      ...bad, readings: bad.readings.map((row) => row.tasks === 20_000 ? { ...row, calls: ['task.hunks'] } : row),
    }))).rejects.toThrow('E171 board verdict failed');
  });
  it.each([
    { method: 'status', output: '?? new-source.ts', error: 'clean measured tree' },
    { method: 'diff', output: 'src/engine/board-fetch.ts', error: 'production code differs' },
    { method: 'rev-parse', output: '', error: 'resolve HEAD' },
  ])('refuses unusable $method evidence', ({ method, output, error }) => {
    const read: GitRead = (args) => args[0] === method ? output : args[0] === 'status' || args[0] === 'diff' ? '' : 'a'.repeat(40);
    expect(() => certifyCapture(sampleInput(), read)).toThrow(error);
  });
  it.each([
    { directory: '../outside' }, { load: { seed: -1, tasks: 2000 } }, { load: { seed: 1, tasks: 2 } },
    { minutes: 0 }, { minutes: 181 }, { betweenTurnsMs: 0 }, { warmupTurns: 1 }, { unpatchedAgainst: '--help' },
    { provenance: { ...patchInput(), baselineDirectory: '../outside' } },
    { provenance: { ...patchInput(), approvedDiffSha256: 'unreviewed' } },
    { provenance: { ...patchInput(), patchRevision: 'HEAD' } },
    { provenance: patchInput('evals/results/retention-capture-test') },
  ])('refuses unusable capture input %j', (over) => { expect(() => sampleInput(over)).toThrow(); });
  it('does not enable a capture without configuration and reports invalid JSON', () => {
    expect(captureInput({})).toBeNull();
    expect(() => captureInput({ [CAPTURE_ENV]: '{' })).toThrow('needs a JSON capture configuration');
  });
  it('records unavailable historical effect owners without changing ordering behavior or inventing zeros', () => {
    // Immutable 772dcc7e1 exposes board ahead/wanted, timeline run/ahead and ordering ask/lands only.
    sessionStand({ props: { board: [boardRow(0, 'running')] } });
    observed.board = Object.assign(() => undefined, { ahead: () => undefined, wanted: () => [] });
    observed.timeline = Object.assign({}, { run: () => undefined, ahead: () => undefined });
    let sent = 0;
    const drawn = new Map<string, number>();
    const ordering = countedOrdering(observed.ordering, {
      ask: () => sent += 1,
      lands: (ticket, folder) => {
        if (ticket < (drawn.get(folder) ?? 0)) return false;
        drawn.set(folder, ticket);
        return true;
      },
    });
    const first = ordering.ask('/demo'), second = ordering.ask('/demo');
    expect(ordering.lands(second, '/demo')).toBe(true);
    expect(ordering.lands(first, '/demo')).toBe(false);
    expect(ordering.lands(first, '/other')).toBe(true);
    expect(ordering.done).toBeUndefined();
    const recorded = retentionObservationSchema.parse(JSON.parse(JSON.stringify({
      completedInput: { turns: 0, events: 0, through: 0 }, ownership: ownership(),
    })));
    expect(recorded.ownership.owners).toMatchObject({
      boardReaders: null, boardEntries: null, boardAnswers: null, boardDrawn: null, orderingFolders: null,
      timelineWindows: null, timelineRaw: null, timelineReads: null, timelineBuffered: null,
      sessions: 1, tasks: 1, pendingHunks: 0, pendingTimelines: 0, pendingTranscripts: 0,
    });
    expect(observed.ordering.folders).toBeNull();
  });
  it('reports observation failures and rejects invalid counts instead of treating them as unavailable', () => {
    observed.board = { readers: () => { throw new Error('observer failed'); } };
    expect(ownership).toThrow('observer failed');
    observed.board = { readers: () => Number.NaN };
    expect(() => retentionObservationSchema.parse({
      completedInput: { turns: 0, events: 0, through: 0 }, ownership: ownership(),
    })).toThrow();
  });
  it('counts actual pending and retired effect owners and refuses a second measured client', async () => {
    expect(readyJourney).toThrow('exactly one');
    const settle = async (ready: () => boolean): Promise<void> => {
      for (let pass = 0; pass < 30; pass += 1) {
        await Promise.resolve();
        if (ready()) return;
      }
      throw new Error('effect owners did not settle');
    };
    const raw = fakeClient((method) => method === 'task.hunks' ? { hunks: [] } : null);
    const wire = retentionWire(raw.client, () => Promise.resolve(raw.client));
    try {
      const { s } = sessionStand({ size: { cols: 160, rows: 44 },
        props: { client: wire.current(), board: [boardRow(0, 'running'), boardRow(1, 'running')] } });
      const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined,
        setMouse: () => undefined, copy: () => undefined, say: () => undefined });
      expect(readyJourney()).toMatchObject({ s, fx, wire });
      const hold = wire.hold('task.hunks');
      s.patch({ cockpit: selectBoardTab(newTab(s.state().ui.cockpit), 'changes'), selected: '1' });
      fx.run();
      expect(hold.waiting()).toBe(1);
      await settle(() => ownership().owners['orderingFolders'] === 1);
      expect(ownership().owners).toMatchObject({ boardReaders: 1, boardEntries: 1, boardAnswers: 0,
        orderingFolders: 1, pendingHunks: 1 });
      hold.release();
      await settle(() => ownership().owners['orderingFolders'] === 0);
      expect(ownership().owners).toMatchObject({ boardReaders: 1, boardEntries: 1, boardAnswers: 1,
        orderingFolders: 0, pendingHunks: 0, timelineReads: 0 });
      const timeline = wire.hold('task.timeline');
      s.patch({ cockpit: selectBoardTab(newTab(s.state().ui.cockpit), 'changes'), selected: '2' });
      fx.run();
      expect(timeline.waiting()).toBe(1);
      for (let seq = 1; seq <= 4500; seq += 1) {
        const event = asStamped({ type: 'worker.text', taskId: '2', workerId: 'w1', text: `event ${String(seq)}\n` },
          { seq, at: seq, repo: s.state().attached.folder });
        s.event(event);
        raw.emit(event);
      }
      expect(ownership().owners).toMatchObject({ timelineReads: 1, timelineBuffered: 4000, pendingTimelines: 1 });
      s.patch({ cockpit: dropTab(s.state().ui.cockpit, 1), selected: '1' });
      fx.run();
      // Returning to a valid tab may start its own read; drain it while the obsolete answer stays held.
      await settle(() => ownership().owners['timelineReads'] === 0);
      expect(ownership().owners).toMatchObject({ timelineReads: 0, timelineBuffered: 0, pendingTimelines: 1 });
      timeline.release();
      await settle(() => ownership().owners['pendingTimelines'] === 0);
      expect(ownership().owners['pendingTimelines']).toBe(0);
      s.patch({ cockpit: dropTab(s.state().ui.cockpit, 0), selected: null });
      s.set({ tree: { ...s.state().tree, tasks: {}, order: [] } });
      fx.run();
      expect(ownership().owners).toMatchObject({ boardReads: 0, boardReaders: 0, boardEntries: 0, boardAnswers: 0,
        timelineWindows: 0, timelineRaw: 0, timelineReads: 0, timelineBuffered: 0 });
      sessionStand();
      expect(readyJourney).toThrow('exactly one');
    } finally { wire.close(); }
  });
});

const captureOnHost = input === null ? onHost.skip : onHost;
captureOnHost('captures the seeded many-task baseline and separate E171 board distributions', async () => {
  if (input === null) throw new Error('capture configuration missing');
  controls.host = true;
  await captureWithCleanup(input.directory, (recordAt) => runCapture(input, recordAt), boardScale);
  const lines = (await readFile(join(input.directory, 'samples.jsonl'), 'utf8')).trim().split('\n');
  const complete = z.object({ type: z.literal('complete'), fullBaseline: z.boolean() }).parse(JSON.parse(lines.at(-1) ?? 'null'));
  if (input.minutes === 180) expect(complete.fullBaseline).toBe(true);
  if (input.provenance.kind === 'patched') await compareCapture({
    directory: input.directory, provenance: input.provenance, workloadHash: certifyCapture(input, gitRead).configurationHash,
    partial: input.partial,
  }, gitRead);
  // After every measurement: each arm's own verified heaps, read once the measured client is gone. Its cleanup heap
  // is the cleanup check: no closed owner may stay reachable, nor sit in a Map or Set where no path can prove it gone.
  await captureHeap(input.directory);
}, CAPTURE_TIMEOUT);
