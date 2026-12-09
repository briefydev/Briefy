// E171 — scale, no model (the goal, 2026-10-18): one daemon serves every repo from one loop (`harness/repos.ts`
// "One daemon, every repo"), and on this machine a single look held that loop 26 s, RPCs waited 17 s, a fresh
// client took 854 MB and 66 test processes leaked for days. This stands the load up without a model: five repos
// with 2,000-task histories, eight scripted workers (`workload.ts`) and two rooms streaming as an agent's CLI does,
// in a daemon of its own (`daemon.ts`), with two real clients (`client.ts`) clicking down the sidebar — for
// `BRIEFY_E171_MINUTES` minutes, 30 unless told. It measures click→paint p95, the daemon loop's longest hold and
// the five longest its loop watch named, each with its work and its process (the slow-loop lines on the daemon's
// stderr, `serve.ts holdsIn`), the resident memory of the daemon, the clients and the workers apart, the swap, and what was left alive after — how
// long the workload took to go, its daemon by its own idle exit, and the workers it left — and the
// machine's one memory budget: the bytes its starts booked, the budget free memory left, the windows that held a
// start or a check back. It gates on click→paint p95 under 100 ms, no hold over 100 ms, memory flat, nothing left and
// every check lane at the heaviest check tree weighed within the least budget met (`measure.ts`) — each repo declares
// a stand-in check the lane weighs (`workload.ts declareCheck`), and the weight is this run's daemon's own. The daemon then idles out (`e171-idle`; until scale
// step 4 retired repo hosts, `e171-recovery` crashed one of two hosted repos under the load as well). Every
// reading, the gates and each verdict go to `evals/results/e171-<stamp>.json`; a reading that could not be taken
// is a failed gate with its reason, never a pass. Not in the CI or timing sets: `scripts/evals.sh scale`.
// The baseline, the owner's host run at a521fb29 (2026-10-18 23:0x, load ~5, `BRIEFY_E171_MINUTES=2
// scripts/evals.sh scale`): click→paint p95 10,000 ms (gate < 100), longest loop hold 18,732 ms (≤ 100), resident
// growth +173.8 MB (≤ 50) — 2 of 5 gates held. The jail cannot bind the stand's socket: this is host-only.
// The old click ceiling included refused failed-host attaches; click.ts now skips them and tracks the chosen repo.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { attempt } from '../../core/result.js';
import { summarize } from '../../core/stats.js';
import { sleep } from '../../core/time.js';
import { OK_COLUMN, runEval, write } from '../kit.js';
import { scoreChecks, type Check, type Metrics } from '../daemon-fixture.js';
import { psTable, swapMb, weigh, type Weight } from './machine.js';
import { footprintReader } from '../../workers/footprint.js';
import { admissionLine, admissionOf, CASES, checksShare, cleanup, failedLine, growth, holdsLine, holdsOf, leftWorkers, leftoversOf, missing, MS_PER_MINUTE, NAMES, taken, THRESHOLDS, verdict, type AdmissionWindow, type Measurements, type Reading } from './measure.js';
import { holdsIn, type Hold } from '../../harness/serve.js';
import { DRIVERS, HISTORY, REPOS, ROOMS } from './workload.js';
import { render100, type Render100 } from './render.js';
import { boardScale, type BoardScale } from './board.js';
import { incidentVerdict, type Incident } from './incident.js';

const DEFAULT_MINUTES = 30;
const MINUTES = Number(process.env['BRIEFY_E171_MINUTES'] ?? DEFAULT_MINUTES);
const SAMPLE_EVERY_MS = 10_000;
/** The daemon seeds 10,000 rows before it says where it stands: minutes, not seconds. */
const DAEMON_BOOT_MS = 600_000;
const CLIENT_BOOT_MS = 60_000;
const EXIT_MS = 60_000;
/** After every process was told to end, how long they have to be gone before what is left counts, read this often. */
const GRACE_MS = 5_000;
const CLEANUP_POLL_MS = 250;
const CLIENTS = 2;
const MARKER_BYTES = 4;
const STAMP = new Date().toISOString().replaceAll(/[:.]/gu, '-');
const MARKER = `e171-${STAMP}-${randomBytes(MARKER_BYTES).toString('hex')}`;
const RECORD = `evals/results/e171-${STAMP}.json`;
const DAEMON = fileURLToPath(new URL('./daemon.ts', import.meta.url));
const CLIENT = fileURLToPath(new URL('./client.ts', import.meta.url));
/** How much of a child's stderr, or of its first lines, a failure quotes; how much of a leftover's command. */
const QUOTED_LINES = 3;
const QUOTED_CHARS = 80;
const JSON_INDENT = 2;

const lineOf = z.record(z.string(), z.unknown());
type Line = z.infer<typeof lineOf>;
const standing = z.object({ socket: z.string(), repos: z.array(z.string()), pid: z.number() });
const incidentLine = z.object({ ms: z.array(z.number()), lost: z.number(), unnamed: z.number(), twice: z.number(), wrongStops: z.number() });
const admissionWindow = z.object({ reservedMb: z.number(), budgetMb: z.number().nullable(), taken: z.number(), waiting: z.number(), checksTaken: z.number(), checksWaiting: z.number(), checkMb: z.number().nullable(), checkLanes: z.number() });

/** A stdout line as JSON, or as the text it was when it is not JSON. */
const parsedLine = (text: string): Line => {
  const json = attempt((): unknown => JSON.parse(text));
  const parsed = lineOf.safeParse(json.ok ? json.value : null);
  return parsed.success ? parsed.data : { type: 'stdout', text };
};

/** A child of the run's: its stdout as JSON lines, its stderr kept, and an end that says whether it went in time. */
type Lined = { readonly pid: number; readonly lines: Line[]; readonly stderr: () => string; readonly first: Promise<Line | null>; readonly end: (ms: number) => Promise<boolean> };

const spawnLined = (script: string, args: readonly string[]): Lined => {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  const lines: Line[] = [];
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => { resolve(); }));
  const first = new Promise<Line | null>((resolve) => {
    createInterface({ input: child.stdout }).on('line', (text) => {
      const line = parsedLine(text);
      lines.push(line);
      resolve(line);
    });
    void exited.then(() => { resolve(null); });
  });
  return {
    pid: child.pid ?? -1,
    lines,
    stderr: () => stderr,
    first,
    end: async (ms) => {
      child.stdin.end();
      return Promise.race([exited.then(() => true), sleep(ms).then(() => false)]);
    },
  };
};

const within = <T>(p: Promise<T>, ms: number, otherwise: T): Promise<T> => Promise.race([p, sleep(ms).then(() => otherwise)]);
const ofType = (lines: readonly Line[], type: string): readonly Line[] => lines.filter((l) => l['type'] === type);
/** The lines that hold `schema`'s shape, as it reads them; the rest dropped. */
const parsedOf = <T>(lines: readonly Line[], schema: z.ZodType<T>): readonly T[] =>
  lines.flatMap((l) => {
    const p = schema.safeParse(l);
    return p.success ? [p.data] : [];
  });
const numberOf = (line: Line, key: string): number | null => {
  const value = line[key];
  return typeof value === 'number' ? value : null;
};
/** A child's stderr, its head and its tail: the head says the error, the tail where it ended. */
const quoted = (text: string): string => {
  const lines = text.trim().split('\n');
  const said = lines.length <= QUOTED_LINES + QUOTED_LINES ? lines : [...lines.slice(0, QUOTED_LINES), '…', ...lines.slice(-QUOTED_LINES)];
  return said.join(' · ') || 'nothing on stderr';
};

/** What went wrong while it ran, each said once with how often. */
type Errors = Map<string, number>;
const noteError = (errors: Errors, what: string): void => {
  errors.set(what, (errors.get(what) ?? 0) + 1);
};

type Seen = Map<number, string>;
/** `weights` by resident pages (ps), kept for the record; `charged` by what the system charges each process — its physical
 *  footprint, Activity Monitor's Memory, the weight the daemon admits workers by (`workers/footprint.ts`, scale step 5).
 *  Resident pages count what the system may take back at any time: an E171 client read 552 MB by ps and 162 MB by its
 *  footprint (vmmap, 2026-10-23), and its growth gate read the difference as growth. */
const BYTES_PER_KB = 1024;
type Series = { readonly weights: Weight[]; readonly charged: Weight[]; readonly swap: { readonly at: number; readonly mb: number }[]; psFailed: string | null };

/** One reading of the machine, every row of the workload's tree added to what was seen. */
const sample = async (o: { readonly daemon: number; readonly clients: readonly number[]; readonly t0: number; readonly seen: Seen; readonly series: Series; readonly errors: Errors }): Promise<void> => {
  const at = Math.round(performance.now() - o.t0);
  const [table, swap] = await Promise.all([psTable(), swapMb()]);
  if (swap.ok) o.series.swap.push({ at, mb: swap.value });
  else noteError(o.errors, swap.error);
  if (!table.ok) {
    o.series.psFailed = table.error;
    noteError(o.errors, table.error);
    return;
  }
  const { weight, rows } = weigh(table.value, o.daemon, o.clients, at);
  o.series.weights.push(weight);
  const read = await footprintReader();
  const charged = await Promise.all(table.value.map(async (p) => ({ ...p, kb: ((await read(p.pid)) ?? p.kb * BYTES_PER_KB) / BYTES_PER_KB })));
  o.series.charged.push(weigh(charged, o.daemon, o.clients, at).weight);
  for (const p of rows) o.seen.set(p.pid, p.command);
};

/** How the run went: how long from its first end until nothing of it was alive, and by kind what was left. */
type Cleanup = { readonly left: Reading; readonly ms: Reading; readonly workers: Reading };

/** What outlived the run, read until it is gone or the grace is up, and every one of them killed after it was
 *  counted. `own` is the daemon and the clients; `since` when the run began to end them. */
const leftovers = async (seen: Seen, own: readonly number[], since: number): Promise<Cleanup> => {
  const end = await cleanup({ read: psTable, left: (table) => leftoversOf(seen, table, MARKER), since, until: performance.now() + GRACE_MS, now: () => performance.now(), wait: () => sleep(CLEANUP_POLL_MS) });
  if (!end.ok) return { left: missing(end.error), ms: missing(end.error), workers: missing(end.error) };
  const left = end.value.rows;
  const workers = leftWorkers(left, own);
  for (const p of left) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      // Gone between the table and the kill: what it was is already counted.
    }
  }
  if (left.length > 0) write(`  · killed ${String(left.length)} leftover(s) after counting them: ${left.map((p) => `${String(p.pid)} ${p.command.slice(0, QUOTED_CHARS)}`).join(' · ')}`);
  return { left: taken(left.length), ms: end.value.ms, workers: taken(workers) };
};

/** What the run saw, before it is judged. `idleMs` is how long after its work ended its idle exit took it down — null
 *  where it said none. */
type Run = { readonly measurements: Measurements; readonly series: Series; readonly admission: readonly AdmissionWindow[]; readonly named: readonly Hold[]; readonly pid: number; readonly work: Line | null; readonly clicks: number; readonly errors: Errors; readonly boots: readonly number[]; readonly cleanup: Cleanup; readonly idleMs: number | null; /** The incident phase's reading (`incident.ts`); null where the daemon said none. */ readonly incident: Incident | null };

/** The raw readings, and `why`: the children's stderr, said when a reading is missing. */
type Raw = { readonly clicks: readonly number[]; readonly holds: readonly number[]; readonly series: Series; readonly left: Reading; readonly admission: readonly AdmissionWindow[]; readonly why: string };

const measurementsOf = ({ clicks, holds, series, left, admission, why }: Raw): Measurements => ({
  clickPaintP95Ms: clicks.length === 0 ? missing(`no click was timed (${why})`) : taken(Math.round(summarize(clicks).p95)),
  loopHoldMs: holds.length === 0 ? missing(`the daemon said no loop reading (${why})`) : taken(Math.max(...holds)),
  // Briefy's own: the workers are the workload's CLIs, 77-407 MB each as their legs come and go (2026-10-23).
  growthMb: series.psFailed === null ? growth(series.charged.map((w) => ({ at: w.at, mb: w.daemonMb + w.clientsMb }))) : missing(series.psFailed),
  leftovers: left,
  checksPct: checksShare(admissionOf(admission)),
});

const workload = async (): Promise<Run> => {
  const errors: Errors = new Map();
  const daemon = spawnLined(DAEMON, [MARKER]);
  const at = standing.safeParse(await within(daemon.first, DAEMON_BOOT_MS, null));
  if (!at.success) {
    await daemon.end(EXIT_MS);
    throw new Error(`the E171 daemon did not stand up: ${JSON.stringify(daemon.lines.slice(0, QUOTED_LINES))} ${quoted(daemon.stderr())}`);
  }
  write(`  · the daemon stands: ${String(at.data.repos.length)} repos seeded, pid ${String(at.data.pid)}`);
  const clients = Array.from({ length: CLIENTS }, (_, i) => spawnLined(CLIENT, [at.data.socket, at.data.repos[i] ?? at.data.repos[0] ?? '', MARKER]));
  const boots = (await Promise.all(clients.map((c) => within(c.first, CLIENT_BOOT_MS, null)))).map((l) => (l === null ? -1 : (numberOf(l, 'bootMs') ?? -1)));
  const seen: Seen = new Map();
  const series: Series = { weights: [], charged: [], swap: [], psFailed: null };
  const t0 = performance.now();
  const deadline = t0 + MINUTES * MS_PER_MINUTE;
  while (performance.now() < deadline) {
    await sample({ daemon: at.data.pid, clients: clients.map((c) => c.pid), t0, seen, series, errors });
    await sleep(Math.max(0, Math.min(SAMPLE_EVERY_MS, deadline - performance.now())));
  }
  const ending = performance.now();
  for (const [i, c] of clients.entries()) if (!(await c.end(EXIT_MS))) noteError(errors, `client ${String(i + 1)} did not exit within ${String(EXIT_MS)} ms`);
  if (!(await daemon.end(EXIT_MS))) noteError(errors, `the daemon did not exit within ${String(EXIT_MS)} ms`);
  const gone = await leftovers(seen, [daemon.pid, ...clients.map((c) => c.pid)], ending);
  for (const l of ofType([...daemon.lines, ...clients.flatMap((c) => c.lines)], 'error')) noteError(errors, `${String(l['what'])}: ${String(l['error'])}`);
  const clicks = clients.flatMap((c) => ofType(c.lines, 'click').flatMap((l) => numberOf(l, 'ms') ?? []));
  const holds = ofType(daemon.lines, 'loop').flatMap((l) => numberOf(l, 'max') ?? []);
  const why = [daemon, ...clients].map((c) => quoted(c.stderr())).join(' | ');
  const idle = ofType(daemon.lines, 'idle')[0];
  const admission = parsedOf(ofType(daemon.lines, 'admission'), admissionWindow);
  // Every hold its slow-loop lines said; `holdsOf` ranks only this daemon's, by its pid.
  const named = holdsIn(daemon.stderr());
  const hit = parsedOf(ofType(daemon.lines, 'incident'), incidentLine)[0] ?? null;
  return { measurements: measurementsOf({ clicks, holds, series, left: gone.left, admission, why }), series, admission, named, pid: at.data.pid, work: ofType(daemon.lines, 'work')[0] ?? null, clicks: clicks.length, errors, boots, cleanup: gone, idleMs: idle === undefined ? null : numberOf(idle, 'ms'), incident: hit };
};

/** The last weighing and the cleanup, said on the console. */
const sayCleanup = (r: Run): void => {
  const last = r.series.weights.at(-1);
  const charged = r.series.charged.at(-1);
  if (last !== undefined) write(`  · last weighing, resident: daemon ${last.daemonMb.toFixed(0)} MB · clients ${last.clientsMb.toFixed(0)} MB · workers ${last.workersMb.toFixed(0)} MB · swap ${String(r.series.swap.at(-1)?.mb ?? '?')} MB`);
  if (charged !== undefined) write(`  · last weighing, footprint (the gate's): daemon ${charged.daemonMb.toFixed(0)} MB · clients ${charged.clientsMb.toFixed(0)} MB · workers ${charged.workersMb.toFixed(0)} MB`);
  const said = (x: Reading): string => (x.value === null ? `not measured (${x.error})` : String(x.value));
  write(`  · cleanup: gone in ${said(r.cleanup.ms)} ms, its idle exit ${r.idleMs === null ? 'not said' : `${String(r.idleMs)} ms after its work`} · left ${said(r.cleanup.workers)} worker(s)`);
};

const LATENCY_DIGITS = 3;
const sayBoard = (board: BoardScale): void => {
  for (const b of board.readings) {
    write(`  · board ${String(b.tasks)} at 200×50, input→flush paint: ↓ p50 ${b.down.p50.toFixed(LATENCY_DIGITS)} ms / p95 ${b.down.p95.toFixed(LATENCY_DIGITS)} ms · task.row lastAction p50 ${b.row.p50.toFixed(LATENCY_DIGITS)} ms / p95 ${b.row.p95.toFixed(LATENCY_DIGITS)} ms · ${String(b.calls.length)} calls`);
    for (const via of ['wheel', 'selection', 'project'] as const) {
      write(`    ${via}: p50 ${b[via].p50.toFixed(LATENCY_DIGITS)} ms / p95 ${b[via].p95.toFixed(LATENCY_DIGITS)} ms`);
    }
    for (const t of b.tabs) {
      const times = (['next', 'previous', 'click'] as const).map((via) => `${via} p50 ${t[via].p50.toFixed(LATENCY_DIGITS)} ms / p95 ${t[via].p95.toFixed(LATENCY_DIGITS)} ms`).join(' · ');
      write(`    ${t.worker ? 'worker' : 'Briefy'} tabs: ${times}`);
    }
    if (b.drive !== undefined) write(`    retention: ${String(b.drive.turns)} turns / ${String(b.drive.events)} row events → ${b.drive.directory}`);
  }
  write(`  · ${board.ok ? 'ok ' : 'BAD'} board: no p50/p95 growth from 30 to 2,000 to 20,000 rows; no calls · absolute targets require a quiet real-terminal check before merge`);
};

/** The incident's verdict, or a failed one where the daemon said no reading: never a pass for want of one. */
const incidentOf = (i: Incident | null): { readonly ok: boolean; readonly line: string } => (i === null ? { ok: false, line: 'the daemon said no incident reading' } : incidentVerdict(i));
const sayIncident = (hit: { readonly ok: boolean; readonly line: string }): void => { write(`  · ${hit.ok ? 'ok ' : 'BAD'} incident: ${hit.line}`); };

/** The record on disk, then the checks: each gate as its own case, and the record's own (written, nothing failed to read). */
const judged = async (r: Run, render: Render100, board: BoardScale): Promise<readonly Check[]> => {
  const v = verdict(r.measurements);
  const errors = [...r.errors].map(([what, times]) => ({ what, times }));
  const load = { repos: REPOS, history: HISTORY, workers: DRIVERS, rooms: ROOMS, clients: CLIENTS, work: r.work, clicks: r.clicks, clientBootMs: r.boots };
  const cleaned = { ms: r.cleanup.ms, workers: r.cleanup.workers, idleMs: r.idleMs };
  const admission = admissionOf(r.admission);
  const holds = holdsOf(r.named, r.pid);
  const hit = incidentOf(r.incident);
  const body = { eval: 'e171', at: STAMP, marker: MARKER, minutes: MINUTES, workload: load, ...v, ok: [v.ok, render.ok, board.ok, hit.ok].every(Boolean), render100: render, board, incident: { ...hit, reading: r.incident }, cleanup: cleaned, admission, holds, detail: { rss: r.series.weights, footprint: r.series.charged, swap: r.series.swap, admission: r.admission }, errors };
  const written = await mkdir('evals/results', { recursive: true }).then(() => writeFile(RECORD, `${JSON.stringify(body, null, JSON_INDENT)}\n`)).then(() => null, (e: unknown) => String(e));
  for (const res of v.results) write(`  · ${res.ok ? 'ok ' : 'BAD'} ${failedLine(res)}`);
  for (const e of errors) write(`  · error ×${String(e.times)}: ${e.what}`);
  write(`  · ${holdsLine(holds)}`);
  write(`  · ${admissionLine(admission)}`);
  sayCleanup(r);
  write(`  · ${render.ok ? 'ok ' : 'BAD'} render-100: median of five ${String(render.msPerEvent)} ms/event against at most 1 ms/event · pid ${String(render.pid)}`);
  sayBoard(board);
  sayIncident(hit);
  write(`  · record → ${written === null ? RECORD : `not written: ${written}`}`);
  return [
    ...v.results.map((res): Check => [NAMES[res.name], failedLine(res), res.ok]),
    ['render-100', 'E15: 100 tasks, median of five ≤1 ms/event, every task drawn, bounded rows and width', render.ok],
    ['e171-board', 'no board p50/p95 growth from 30 to 2,000 to 20,000 tasks; no calls', board.ok],
    ['e171-incident', hit.line, hit.ok],
    ['e171-idle', `the daemon idled out once its work was over: ${r.idleMs === null ? 'it said no idle exit' : `${String(r.idleMs)} ms after`}`, r.idleMs !== null],
    ['e171-record', `the record written, every reading taken: ${written ?? 'written'}, ${String(errors.length)} error(s)`, written === null && errors.length === 0],
  ];
};

await runEval<Metrics>({
  id: 'e171',
  casesPath: 'src/evals/sets/e171.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'steps', label: 'checks held', align: 'right' }],
  footer: `gate: five repos × 2,000 tasks, eight scripted workers and two rooms for ${String(MINUTES)} min — click→paint p95 under ${String(THRESHOLDS.clickPaintP95Ms.limit)} ms, no loop hold over ${String(THRESHOLDS.loopHoldMs.limit)} ms, growth at most ${String(THRESHOLDS.growthMb.limit)} MB, ${String(THRESHOLDS.leftovers.limit)} leftovers, check lanes at most ${String(THRESHOLDS.checksPct.limit)}% of the budget, the daemon idles out after`,
  run: async (cases) => {
    // E15's isolated reducer phase runs before the process workload, with its own samples and pid in the record.
    const render = render100();
    const board = await boardScale(undefined, undefined, {
      directory: `evals/results/e171-board-${STAMP}`,
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      workload: {},
    });
    return scoreChecks({ evalId: 'e171', candidate: 'scale', title: 'scale, no model', cases, results: await judged(await workload(), render, board) });
  },
});
