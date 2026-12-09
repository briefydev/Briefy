import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { sleep } from '../../core/time.js';
import { inputToPaint } from '../e91/stand.js';
import { parseJsonl } from '../runner.js';
import { err, ok } from '../../core/result.js';
import { runCheck, weighChecksInto } from '../../harness/check-lane.js';
import { gitIn, tempRepo } from '../../workers/fixture.js';
import { onHost } from '../../workers/jail-fixture.js';
import { incidentVerdict } from './incident.js';
import { declareCheck } from './workload.js';
import { admissionLine, admissionOf, CASES, checksShare, cleanup, failedLine, WARM_UP_MS, growth, holdsLine, holdsOf, leftWorkers, leftoversOf, missing, parsePs, parseSwap, taken, verdict, type AdmissionWindow, type Measurements, type PsRow } from './measure.js';

/** Stamps on the fake terminal's clock, far enough apart that which frame was taken cannot be mistaken. */
const STREAM_FRAME = 1_000_000;
const SELECTED_FRAME = 2 * STREAM_FRAME;

const GREEN: Measurements = { clickPaintP95Ms: taken(40), loopHoldMs: taken(30), growthMb: taken(5), leftovers: taken(0), checksPct: taken(77) };

const failed = (m: Partial<Measurements>): readonly string[] =>
  verdict({ ...GREEN, ...m })
    .results.filter((r) => !r.ok)
    .map((r) => r.name);

describe('E171: the gates', () => {
  it('passes a run inside every limit', () => {
    expect(verdict(GREEN).ok).toBe(true);
  });

  it('fails click→paint p95 at exactly 100 ms and passes it at 99', () => {
    expect(failed({ clickPaintP95Ms: taken(100) })).toEqual(['clickPaintP95Ms']);
    expect(failed({ clickPaintP95Ms: taken(99) })).toEqual([]);
  });

  // Front-door E6: the day the front door failed, at once — the incident phase gates its answers, its losses, its senders.
  it('passes the incident under 1 s p95 and 2 s p99 with nothing lost and every sender named, and fails each miss', () => {
    const fast = Array.from({ length: 28 }, (_, k) => 20 + k);
    expect(incidentVerdict({ ms: fast, lost: 0, unnamed: 0, twice: 0, wrongStops: 0 }).ok).toBe(true);
    // One answer at 2 s is the p99 of 28, and the limit itself fails; two at 1 s are the p95.
    expect(incidentVerdict({ ms: [...fast.slice(1), 2_000], lost: 0, unnamed: 0, twice: 0, wrongStops: 0 }).ok).toBe(false);
    expect(incidentVerdict({ ms: [...fast.slice(2), 1_000, 1_000], lost: 0, unnamed: 0, twice: 0, wrongStops: 0 }).ok).toBe(false);
    expect(incidentVerdict({ ms: fast, lost: 1, unnamed: 0, twice: 0, wrongStops: 0 }).ok).toBe(false);
    expect(incidentVerdict({ ms: fast, lost: 0, unnamed: 1, twice: 0, wrongStops: 0 }).ok).toBe(false);
    expect(incidentVerdict({ ms: fast, lost: 0, unnamed: 0, twice: 1, wrongStops: 0 }).ok).toBe(false);
    expect(incidentVerdict({ ms: fast, lost: 0, unnamed: 0, twice: 0, wrongStops: 1 }).ok).toBe(false);
    expect(incidentVerdict({ ms: [], lost: 0, unnamed: 0, twice: 0, wrongStops: 0 }).line).toContain('no answer timed');
    expect(incidentVerdict({ ms: fast, lost: 0, unnamed: 0, twice: 0, wrongStops: 0 }).line).toContain('28 answers p95 46 ms / p99 47 ms');
  });

  it('fails a 101 ms loop hold and passes a 100 ms one', () => {
    expect(failed({ loopHoldMs: taken(101) })).toEqual(['loopHoldMs']);
    expect(failed({ loopHoldMs: taken(100) })).toEqual([]);
  });

  it('fails growth over the limit and one leftover', () => {
    expect(failed({ growthMb: taken(51) })).toEqual(['growthMb']);
    expect(failed({ growthMb: taken(50) })).toEqual([]);
    expect(failed({ leftovers: taken(1) })).toEqual(['leftovers']);
  });

  it('keeps every reading and names each failed gate when several fail', () => {
    const m: Measurements = { clickPaintP95Ms: taken(854), loopHoldMs: taken(26_000), growthMb: taken(5), leftovers: taken(66), checksPct: taken(77) };
    const v = verdict(m);
    expect(v.ok).toBe(false);
    expect(v.measurements).toEqual(m);
    expect(v.results.map((r) => [r.name, r.value, r.ok])).toEqual([
      ['clickPaintP95Ms', 854, false],
      ['loopHoldMs', 26_000, false],
      ['growthMb', 5, true],
      ['leftovers', 66, false],
      ['checksPct', 77, true],
    ]);
    expect(v.results.filter((r) => !r.ok).map(failedLine)).toEqual([
      'click→paint p95: 854 ms against under 100 ms',
      'the longest daemon loop hold: 26000 ms against at most 100 ms',
      'workload processes alive after cleanup: 66 processes against at most 0 processes',
    ]);
  });

  it('fails a reading that was not taken, with its error', () => {
    const v = verdict({ ...GREEN, leftovers: missing('ps: Operation not permitted') });
    expect(v.ok).toBe(false);
    expect(v.results.filter((r) => !r.ok)).toEqual([{ name: 'leftovers', value: null, limit: 0, ok: false, error: 'ps: Operation not permitted' }]);
    expect(v.results.filter((r) => !r.ok).map(failedLine)).toEqual(['workload processes alive after cleanup: not measured (ps: Operation not permitted) against at most 0 processes']);
  });

  it('judges every case in the set, so the default run drops none — the host crash included', async () => {
    const set = await parseJsonl('src/evals/sets/e171.jsonl', z.object({ id: z.string() }));
    expect([...CASES].sort()).toEqual(set.map((c) => c.id).sort());
    expect(CASES).toContain('e171-idle');
  });
});

describe("E171: a click's frame", () => {
  // The review of #814: two rooms and eight workers repaint the clients on their own, and `inputToPaint` took the
  // next write of any cause as the click's — a stream frame just after the press understated click→paint.
  it('is the one its row is selected in, not a frame painted for something else first', async () => {
    const waiters: ((at: number) => void)[] = [];
    const term = { feed: (): void => undefined, nextWrite: (): Promise<number> => new Promise((resolve) => waiters.push(resolve)) };
    const paint = (at: number): void => {
      for (const w of waiters.splice(0)) w(at);
    };
    let selected = false;
    // The press is stamped on a clock that stands at 0, so each frame's stamp is its own distance from the press.
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const timed = inputToPaint({ term }, 'click', () => selected);
      paint(STREAM_FRAME);
      await sleep(0);
      selected = true;
      paint(SELECTED_FRAME);
      expect(await timed).toBe(SELECTED_FRAME);
    } finally {
      vi.useRealTimers();
    }
    expect(waiters).toEqual([]);
  });
});

describe('E171: what the machine says', () => {
  it('reads a ps table with commands, skipping lines that are not rows', () => {
    const text = '  PID  PPID   RSS COMMAND\n  101     1  2048 /usr/bin/bun daemon.ts e171-x\n  202   101   512 node -e setTimeout(()=>{},2000) e171-x\n';
    expect(parsePs(text)).toEqual([
      { pid: 101, ppid: 1, kb: 2048, command: '/usr/bin/bun daemon.ts e171-x' },
      { pid: 202, ppid: 101, kb: 512, command: 'node -e setTimeout(()=>{},2000) e171-x' },
    ]);
  });

  it("reads macOS's and Linux's swap in MB", () => {
    expect(parseSwap('total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)')).toBe(1024.5);
    expect(parseSwap('total = 4.00G  used = 1.50G  free = 2.50G')).toBe(1536);
    expect(parseSwap('MemTotal:       16000000 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n')).toBe(1024);
    expect(parseSwap('nothing here')).toBeNull();
  });

  it('measures growth past the start, the last third against the first, by their floors', () => {
    const timed = (mbs: readonly number[], from = WARM_UP_MS) => mbs.map((mb, i) => ({ at: from + i * 10_000, mb }));
    // The daemon's collector (2026-10-23): late peaks, troughs where they were — nothing kept, so nothing grew.
    expect(growth(timed([190, 200, 590, 192, 590, 560, 191, 580, 570]))).toEqual(taken(1));
    expect(growth(timed([100, 101, 300, 160, 162, 161, 200, 201, 202]))).toEqual(taken(100));
    expect(growth(timed([100, 100, 100, 100, 100, 100]))).toEqual(taken(0));
    // The start fills to the working set (2026-10-24): 489 MB → 556 MB in two minutes, flat after — nothing grew.
    expect(growth([...timed([489, 520, 550, 649], 0), ...timed([560, 556, 570, 558, 565, 559])])).toEqual(taken(3));
    expect(growth([...timed([100], 0), ...timed([100])])).toEqual(missing('1 memory sample(s) past the first 2 minutes, at least 2 needed'));
  });

  it("finds what outlived the workload by pid and command, or by the run's marker, and not a reused pid", () => {
    const seen = new Map([
      [101, 'bun daemon.ts e171-x'],
      [202, 'node stand-in'],
    ]);
    const after = parsePs(' 101 1 10 bun daemon.ts e171-x\n 202 1 10 /bin/zsh\n 303 1 10 node -e x e171-x\n 404 1 10 vim\n');
    expect(leftoversOf(seen, after, 'e171-x').map((p) => p.pid)).toEqual([101, 303]);
  });

  it('counts what was left as workers, not the run’s own daemon and clients', () => {
    const left = parsePs(' 101 1 10 bun daemon.ts e171-x\n 202 101 10 node test.js\n 203 101 10 git status\n 301 1 10 bun client.ts e171-x\n');
    expect(leftWorkers(left, [101, 301])).toBe(2);
  });

  it('sums the one budget’s windows: the most booked against the least budget, and the windows that held work back', () => {
    const calm = { reservedMb: 1602, budgetMb: 8192, taken: 2, waiting: 0, checksTaken: 1, checksWaiting: 0, checkMb: null, checkLanes: 3 };
    const pressed = { reservedMb: 2403, budgetMb: 2730, taken: 3, waiting: 4, checksTaken: 2, checksWaiting: 3, checkMb: 700, checkLanes: 3 };
    expect(admissionOf([calm, pressed, { ...calm, budgetMb: null }])).toEqual({
      windows: 3, peakReservedMb: 2403, leastBudgetMb: 2730, peakTaken: 3, heldWindows: 1, peakWaiting: 4, peakChecks: 2, checksHeldWindows: 1, peakCheckMb: 700, checksMb: 2100, checksFit: true,
    });
    expect(admissionLine(admissionOf([calm, pressed]))).toBe('admission: booked at most 2403 MB of a budget at least 2730 MB · starts held in 1 of 2 windows (most waiting 4, most running 3) · checks: at most 2 at once, held in 1 windows, heaviest 700 MB, 2100 MB across every lane — within the budget');
    // Three lanes of a 1 GB tree are more than the least budget met: the line says so, never rounds it into a pass.
    expect(admissionLine(admissionOf([{ ...pressed, checkMb: 1000 }]))).toMatch(/3000 MB across every lane — over the budget$/u);
    expect(admissionLine(admissionOf([calm]))).toMatch(/, no check weighed$/u);
    expect(admissionOf([{ ...calm, budgetMb: null }])?.leastBudgetMb).toBeNull();
    expect(admissionOf([])).toBeNull();
    expect(admissionLine(null)).toBe('admission: the daemon said no window');
  });

  // Review of #818: check memory was a report line only, and a run that weighed no check could never fail on it.
  it('gates every check lane at the heaviest tree on the least budget, and fails a run that weighed no check or read no budget', () => {
    // Three lanes of a 700 MB tree against a 2100 MB budget at its least: the whole of it, and no more.
    const window: AdmissionWindow = { reservedMb: 2403, budgetMb: 2100, taken: 3, waiting: 4, checksTaken: 2, checksWaiting: 3, checkMb: 700, checkLanes: 3 };
    const gate = (w: Partial<AdmissionWindow>) => verdict({ ...GREEN, checksPct: checksShare(admissionOf([{ ...window, ...w }])) }).results.filter((r) => r.name === 'checksPct');
    expect(gate({})).toEqual([{ name: 'checksPct', value: 100, limit: 100, ok: true }]);
    expect(gate({ checkMb: 701 })).toEqual([{ name: 'checksPct', value: 101, limit: 100, ok: false }]);
    expect(gate({ checkMb: null })).toEqual([{ name: 'checksPct', value: null, limit: 100, ok: false, error: 'no check was weighed' }]);
    expect(gate({ budgetMb: null })).toEqual([{ name: 'checksPct', value: null, limit: 100, ok: false, error: 'no budget was read' }]);
    expect(verdict({ ...GREEN, checksPct: checksShare(admissionOf([])) }).results.at(-1)).toEqual({ name: 'checksPct', value: null, limit: 100, ok: false, error: 'the daemon said no window' });
  });

  // The owner's host run at 954f8541 read the gate "not measured (no check was weighed)": the workload's repos declared
  // no check. Each now commits one holding incompressible bytes past the lane's first weighing, even under memory
  // pressure. The process table is the machine's: onHost.
  onHost('declares and commits a check the lane weighs, so the gate has a reading', async () => {
    const repo = await tempRepo();
    await declareCheck(repo, 'e171-test');
    const declared = z.object({ checks: z.array(z.object({ name: z.string(), run: z.string() })) }).parse(JSON.parse(gitIn(repo, ['show', 'HEAD:.briefy.json'])));
    const [check] = declared.checks;
    const weighed: number[] = [];
    weighChecksInto((bytes) => { weighed.push(bytes); });
    try {
      const ran = await runCheck(repo, { file: '/bin/sh', args: ['-c', check?.run ?? 'false'] }, { ms: 60_000 });
      expect([declared.checks.length, check?.name, ran.exit, ran.stdout.startsWith('1 passing')]).toEqual([1, 'test', 0, true]);
      expect(ran.peakBytes).toBeGreaterThan(64 * 1_048_576);
      expect(weighed).toEqual([ran.peakBytes]);
    } finally {
      weighChecksInto();
    }
  });

  // The owner's host run at c079ceb1 held the loop 37 s and could not say in what: each hold now names its work.
  it('names the worst loop holds and charges each to the work running in it, most first', () => {
    const ours = { process: 'the daemon', pid: 101 } as const;
    const holds = [
      { ms: 140, cpuMs: 130, running: [], ...ours },
      { ms: 37_400, cpuMs: 36_900, running: ['rpc repos.list', 'event task.done'], ...ours },
      { ms: 2_100, cpuMs: 2_000, running: ['rpc prs.list'], ...ours },
      { ms: 9_000, cpuMs: 8_800, running: ['rpc repos.list'], ...ours },
      { ms: 800, cpuMs: 700, running: ['rpc repo.state'], ...ours },
      { ms: 300, cpuMs: 280, running: ['look main-watch'], ...ours },
    ];
    const h = holdsOf(holds, 101);
    // Six said, the longest five named, each whole: its time, its work and its process together.
    expect([h.count, h.worst.map((w) => w.ms)]).toEqual([6, [37_400, 9_000, 2_100, 800, 300]]);
    expect(h.worst[0]).toEqual(holds[1]);
    expect(h.blamed).toEqual([
      { running: 'rpc repos.list', ms: 46_400, holds: 2 },
      { running: 'event task.done', ms: 37_400, holds: 1 },
      { running: 'rpc prs.list', ms: 2_100, holds: 1 },
      { running: 'rpc repo.state', ms: 800, holds: 1 },
      { running: 'look main-watch', ms: 300, holds: 1 },
      { running: 'nothing marked', ms: 140, holds: 1 },
    ]);
    // Fewer than five: every one, the count said, nothing padded.
    expect(holdsLine(holdsOf(holds.slice(0, 2), 101))).toBe('loop holds of the daemon (pid 101): 2 past the watch ceiling, the longest 2: 37400 ms (36900 ms CPU) in rpc repos.list, event task.done · 140 ms (130 ms CPU) in nothing marked — by work: rpc repos.list 37400 ms in 1 · event task.done 37400 ms in 1 · nothing marked 140 ms in 1');
    expect(holdsLine(holdsOf([], 101))).toBe('loop holds of the daemon (pid 101): none past the watch ceiling');
  });

  // The daemon's log holds its repo hosts' lines too, and a host's loop is not the daemon's.
  it("ranks only the evaluated daemon's holds, and says its repo hosts' apart", () => {
    const holds = [
      { ms: 140, cpuMs: 130, running: ['rpc task.hunks'], process: 'the daemon', pid: 101 },
      { ms: 9_000, cpuMs: 20, running: [], process: 'a repo host', pid: 202 },
      { ms: 600, cpuMs: 500, running: [], process: 'a repo host', pid: 203 },
      { ms: 50_000, cpuMs: 49_000, running: ['rpc repos.list'], process: 'the daemon', pid: 999 },
    ] as const;
    const h = holdsOf(holds, 101);
    expect([h.count, h.worst, h.hosts]).toEqual([1, [holds[0]], { count: 2, longestMs: 9_000 }]);
    expect(holdsLine(h)).toBe('loop holds of the daemon (pid 101): 1 past the watch ceiling, the longest 1: 140 ms (130 ms CPU) in rpc task.hunks — by work: rpc task.hunks 140 ms in 1 · its repo hosts: 2 past the ceiling, the longest 9000 ms');
    expect(holdsLine(holdsOf(holds.slice(1, 2), 101))).toBe('loop holds of the daemon (pid 101): none past the watch ceiling · its repo hosts: 1 past the ceiling, the longest 9000 ms');
  });
});

describe('E171: cleanup', () => {
  /** Tables read in turn, each one poll later on a clock that moves `stepMs` per poll. */
  const polled = (tables: readonly (readonly PsRow[] | string)[], stepMs: number, capMs: number): { readonly run: ReturnType<typeof cleanup>; readonly reads: () => number } => {
    let reads = 0;
    let now = 0;
    const run = cleanup({
      read: () => {
        const t = tables[Math.min(reads, tables.length - 1)] ?? [];
        reads += 1;
        return Promise.resolve(typeof t === 'string' ? err(t) : ok(t));
      },
      left: (table) => table,
      since: 0,
      until: capMs,
      now: () => now,
      wait: () => {
        now += stepMs;
        return Promise.resolve();
      },
    });
    return { run, reads: () => reads };
  };
  const ROW = parsePs(' 202 101 10 node test.js\n');

  it('times the workload until nothing of it is alive', async () => {
    const p = polled([ROW, ROW, []], 250, 5000);
    expect(await p.run).toEqual(ok({ ms: taken(500), rows: [] }));
    expect(p.reads()).toBe(3);
  });

  it('says what was still alive at the cap, and leaves it to the leftovers gate', async () => {
    const p = polled([ROW], 250, 1000);
    expect(await p.run).toEqual(ok({ ms: missing('1 still alive 1000 ms after the end'), rows: ROW }));
    expect(p.reads()).toBe(5);
  });

  it('ends on a table that cannot be read', async () => {
    expect(await polled([ROW, 'ps: operation not permitted'], 250, 5000).run).toEqual(err('ps: operation not permitted'));
  });
});
