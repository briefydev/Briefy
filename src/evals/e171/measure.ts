// E171's arithmetic, apart from its processes: what a `ps` table and a swap line say, how much a series of
// samples grew, which of the workload's processes outlived it, and the verdict against the five gates the goal
// set (2026-10-18) — click→paint p95 under 100 ms, no loop hold over 100 ms, memory flat, nothing left behind, and
// every check lane's weighed memory within the machine's budget — and how long the workload took to go, with how many
// workers it left.
// Pure, so the gates are tested on fixed numbers and not on a 30-minute run (`measure.test.ts`).
import { ok, type Result as Got } from '../../core/result.js';
import { floorRise } from '../../core/stats.js';
import type { Hold } from '../../harness/serve.js';
import type { Proc } from '../../workers/weigh.js';

/** A reading, or why there is none: a measurement that could not be taken is never a pass and never skipped. */
export type Reading = { readonly value: number; readonly error?: undefined } | { readonly value: null; readonly error: string };

export const taken = (value: number): Reading => ({ value });
export const missing = (error: string): Reading => ({ value: null, error });

/** The five gates, in the order a report says them. */
const GATES = ['clickPaintP95Ms', 'loopHoldMs', 'growthMb', 'leftovers', 'checksPct'] as const;
export type Gate = (typeof GATES)[number];

/** Each gate's case in the e171 set. */
export const NAMES: Readonly<Record<Gate, string>> = { clickPaintP95Ms: 'e171-click-paint', loopHoldMs: 'e171-loop-hold', growthMb: 'e171-memory-flat', leftovers: 'e171-leftovers', checksPct: 'e171-check-memory' };
/** Every case a run judges — the gates, the host crash and the record — so the default run takes them all. */
export const CASES: readonly string[] = [...Object.values(NAMES), 'render-100', 'e171-board', 'e171-incident', 'e171-idle', 'e171-record'];

/** `below`: the reading must stay under the limit, so the limit itself fails; `atMost`: the limit itself passes. */
export type Threshold = { readonly limit: number; readonly must: 'below' | 'atMost'; readonly unit: string; readonly what: string };

const FRAME_BUDGET_MS = 100;
/** How far Briefy's own footprint — the daemon and its clients, not the workers' CLIs they start — may rise from its
 *  first third's floor to its last's: an assumption, not the goal's number — "memory flat" names no figure. */
const GROWTH_LIMIT_MB = 50;
/** The run's start, which no floor is read from (the owner's rule, 2026-10-24): the clients and the daemon fill to their
 *  working set in it — five boards of 2,000 tasks, compiled code, caches — and the first third's floor was always the
 *  first sample, before any of it: +140-156 MB on runs whose floors were flat from the second minute on. */
export const MS_PER_MINUTE = 60_000;
const WARM_UP_MINUTES = 2;
export const WARM_UP_MS = WARM_UP_MINUTES * MS_PER_MINUTE;
/** Every check lane at the heaviest tree weighed may take the whole of the least budget met, and no more. */
const WHOLE_PCT = 100;

export const THRESHOLDS: Readonly<Record<Gate, Threshold>> = {
  clickPaintP95Ms: { limit: FRAME_BUDGET_MS, must: 'below', unit: 'ms', what: 'click→paint p95' },
  loopHoldMs: { limit: FRAME_BUDGET_MS, must: 'atMost', unit: 'ms', what: 'the longest daemon loop hold' },
  growthMb: { limit: GROWTH_LIMIT_MB, must: 'atMost', unit: 'MB', what: 'Briefy\'s own footprint (daemon + clients) after its first two minutes, the last third\'s floor against the first\'s' },
  leftovers: { limit: 0, must: 'atMost', unit: 'processes', what: 'workload processes alive after cleanup' },
  checksPct: { limit: WHOLE_PCT, must: 'atMost', unit: '%', what: 'every check lane at the heaviest tree weighed, of the least budget met' },
};

export type Measurements = Readonly<Record<Gate, Reading>>;
export type Result = { readonly name: Gate; readonly value: number | null; readonly limit: number; readonly ok: boolean; readonly error?: string };
export type Verdict = { readonly measurements: Measurements; readonly thresholds: typeof THRESHOLDS; readonly results: readonly Result[]; readonly ok: boolean };

const holds = (t: Threshold, value: number): boolean => (t.must === 'below' ? value < t.limit : value <= t.limit);

/** Every gate judged, the failed ones named, every reading kept beside them. */
export const verdict = (measurements: Measurements): Verdict => {
  const results = GATES.map((name): Result => {
    const t = THRESHOLDS[name];
    const r = measurements[name];
    return r.value === null ? { name, value: null, limit: t.limit, ok: false, error: r.error } : { name, value: r.value, limit: t.limit, ok: holds(t, r.value) };
  });
  return { measurements, thresholds: THRESHOLDS, results, ok: results.every((r) => r.ok) };
};

/** A failed result as a line: the gate, the reading or why there was none, the limit. */
export const failedLine = (r: Result): string => {
  const t = THRESHOLDS[r.name];
  return `${t.what}: ${r.value === null ? `not measured (${r.error ?? 'no reason given'})` : `${String(r.value)} ${t.unit}`} against ${t.must === 'below' ? 'under' : 'at most'} ${String(t.limit)} ${t.unit}`;
};

/** A row of `ps -A -o pid=,ppid=,rss=,command=`: weigh.ts's row, and the command a leftover is known by. */
export type PsRow = Proc & { readonly command: string };

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u;

export const parsePs = (text: string): readonly PsRow[] =>
  text.split('\n').flatMap((line) => {
    const m = PS_ROW.exec(line);
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), kb: Number(m[3]), command: m[4] ?? '' }];
  });

const KB_PER_MB = 1024;
const UNIT_MB: Readonly<Record<string, number>> = { K: 1 / KB_PER_MB, M: 1, G: KB_PER_MB };
const DARWIN_USED = /used = ([\d.]+)([KMG])/u;
const SWAP_TOTAL = /^SwapTotal:\s+(\d+) kB$/mu;
const SWAP_FREE = /^SwapFree:\s+(\d+) kB$/mu;

/** Swap in use, in MB: macOS's `sysctl -n vm.swapusage` line, or Linux's `/proc/meminfo`. Null where neither says it. */
export const parseSwap = (text: string): number | null => {
  const darwin = DARWIN_USED.exec(text);
  if (darwin !== null) return Number(darwin[1]) * (UNIT_MB[darwin[2] ?? 'M'] ?? 1);
  const total = SWAP_TOTAL.exec(text);
  const free = SWAP_FREE.exec(text);
  return total === null || free === null ? null : (Number(total[1]) - Number(free[1])) / KB_PER_MB;
};

const MIN_SAMPLES = 2;

/** How much a series rose past the run's start (`WARM_UP_MS`): the lowest reading of its last third less the lowest
 *  of its first (`core/stats.ts floorRise`, E91's rule). The medians read the daemon's collector, its footprint
 *  swinging 190-590 MB and back, as 250 MB of growth with nothing kept (the owner's rule, 2026-10-23); a leak lifts
 *  the troughs too. `at` is ms into the run. */
export const growth = (samples: readonly { readonly at: number; readonly mb: number }[]): Reading => {
  const settled = samples.filter((s) => s.at >= WARM_UP_MS).map((s) => s.mb);
  if (settled.length < MIN_SAMPLES) return missing(`${String(settled.length)} memory sample(s) past the first ${String(WARM_UP_MINUTES)} minutes, at least ${String(MIN_SAMPLES)} needed`);
  return taken(floorRise(settled));
};

/** What outlived the workload: a process seen in its tree that is still there under the same command (a pid
 *  handed to something new is not a leftover), and anything at all whose command carries the run's marker. */
export const leftoversOf = (seen: ReadonlyMap<number, string>, after: readonly PsRow[], marker: string): readonly PsRow[] =>
  after.filter((p) => seen.get(p.pid) === p.command || p.command.includes(marker));

/** How the workload went, read as it ends: the process table read again after each `wait` until nothing `left`
 *  finds is alive, or `until` has passed. `ms` is how long from `since` that took, or what was still alive at the
 *  cap; `rows` is what the last reading left, the leftovers gate's count. A table that cannot be read ends it. */
export const cleanup = async (o: {
  readonly read: () => Promise<Got<readonly PsRow[], string>>;
  readonly left: (table: readonly PsRow[]) => readonly PsRow[];
  readonly since: number;
  readonly until: number;
  readonly now: () => number;
  readonly wait: () => Promise<void>;
}): Promise<Got<{ readonly ms: Reading; readonly rows: readonly PsRow[] }, string>> => {
  for (;;) {
    const table = await o.read();
    if (!table.ok) return table;
    const rows = o.left(table.value);
    const now = o.now();
    const ms = Math.round(now - o.since);
    if (rows.length === 0) return ok({ ms: taken(ms), rows });
    if (now >= o.until) return ok({ ms: missing(`${String(rows.length)} still alive ${String(ms)} ms after the end`), rows });
    await o.wait();
  }
};

/** What outlived the workload that is a worker: every row but the processes the run started itself (`own`: the daemon
 *  and the clients). */
export const leftWorkers = (left: readonly PsRow[], own: readonly number[]): number => left.filter((p) => !own.includes(p.pid)).length;

/** One ten-second window of the machine's one budget as `daemon.ts` says it: the most its starts booked, ran and held
 *  waiting, the budget as the window ended (null where no free memory was read), and the check queue's lanes: how many
 *  it has, and the heaviest check tree weighed so far (null before one was). */
export type AdmissionWindow = { readonly reservedMb: number; readonly budgetMb: number | null; readonly taken: number; readonly waiting: number; readonly checksTaken: number; readonly checksWaiting: number; readonly checkMb: number | null; readonly checkLanes: number };

/** The run's admission at a glance (goal brief 4): the most booked against the least budget met, how many windows
 *  held a start or a check back and the most waiting at once; and the heaviest check weighed, times the lanes, against
 *  that least budget — check memory is bounded when every lane at that weight still fits. */
type Admission = {
  readonly peakCheckMb: number | null;
  readonly checksMb: number | null;
  readonly checksFit: boolean | null;
  readonly windows: number;
  readonly peakReservedMb: number;
  readonly leastBudgetMb: number | null;
  readonly peakTaken: number;
  readonly heldWindows: number;
  readonly peakWaiting: number;
  readonly peakChecks: number;
  readonly checksHeldWindows: number;
};

/** The run's `Admission`, or null where the daemon said no window — never zeros. */
export const admissionOf = (windows: readonly AdmissionWindow[]): Admission | null => {
  if (windows.length === 0) return null;
  const most = (pick: (w: AdmissionWindow) => number): number => Math.max(...windows.map(pick));
  const budgets = windows.flatMap((w) => (w.budgetMb === null ? [] : [w.budgetMb]));
  const leastBudgetMb = budgets.length === 0 ? null : Math.min(...budgets);
  const weighed = windows.flatMap((w) => (w.checkMb === null ? [] : [w.checkMb]));
  const peakCheckMb = weighed.length === 0 ? null : Math.max(...weighed);
  const checksMb = peakCheckMb === null ? null : peakCheckMb * most((w) => w.checkLanes);
  return {
    peakCheckMb,
    checksMb,
    checksFit: checksMb === null || leastBudgetMb === null ? null : checksMb <= leastBudgetMb,
    windows: windows.length,
    peakReservedMb: most((w) => w.reservedMb),
    leastBudgetMb,
    peakTaken: most((w) => w.taken),
    heldWindows: windows.filter((w) => w.waiting > 0).length,
    peakWaiting: most((w) => w.waiting),
    peakChecks: most((w) => w.checksTaken),
    checksHeldWindows: windows.filter((w) => w.checksWaiting > 0).length,
  };
};

/** The check-memory gate's reading: every lane at the heaviest tree weighed, as a share of the least budget met. A run
 *  whose daemon said no window, weighed no check or read no budget has shown nothing, and fails. Rounded up, so lanes
 *  over the budget by a fraction never round into a pass. */
export const checksShare = (a: Admission | null): Reading => {
  if (a === null) return missing('the daemon said no window');
  if (a.checksMb === null) return missing('no check was weighed');
  if (a.leastBudgetMb === null) return missing('no budget was read');
  return taken(Math.ceil((a.checksMb * WHOLE_PCT) / a.leastBudgetMb));
};

/** The report's admission line: what the one budget held, or that the daemon said nothing of it. */
export const admissionLine = (a: Admission | null): string =>
  a === null
    ? 'admission: the daemon said no window'
    : `admission: booked at most ${String(a.peakReservedMb)} MB of a budget at least ${String(a.leastBudgetMb ?? 'unread')} MB · starts held in ${String(a.heldWindows)} of ${String(a.windows)} windows (most waiting ${String(a.peakWaiting)}, most running ${String(a.peakTaken)}) · checks: at most ${String(a.peakChecks)} at once, held in ${String(a.checksHeldWindows)} windows, ${checksWeighed(a)}`;

/** The checks' memory as the run weighed it: the heaviest tree, the lanes at that weight, and whether they fit. */
const checksWeighed = (a: Admission): string =>
  a.peakCheckMb === null || a.checksMb === null
    ? 'no check weighed'
    : `heaviest ${String(a.peakCheckMb)} MB, ${String(a.checksMb)} MB across every lane — ${a.checksFit === null ? 'no budget read' : a.checksFit ? 'within the budget' : 'over the budget'}`;

/** How many holds, and how many pieces of work, the report's holds line names. */
const NAMED_HOLDS = 5;
const UNMARKED = 'nothing marked';

/** The work the loop holds ran in: each piece's hold time and count, most first. */
type Blame = { readonly running: string; readonly ms: number; readonly holds: number };
/** `pid` and `count`: the daemon under evaluation and how many of its holds the log said; `hosts`: its repo hosts'
 *  holds, kept aside — their own loops, never ranked with the daemon's. */
type Holds = { readonly pid: number; readonly count: number; readonly worst: readonly Hold[]; readonly blamed: readonly Blame[]; readonly hosts: { readonly count: number; readonly longestMs: number | null } };

/** The named loop holds of the daemon under evaluation (`serve.ts watchLoop`, past its ceiling; `pid`, so another
 *  daemon's or a host's lines are never its): the worst few, as many as there were and never padded, and what was
 *  running in them all — a hold charged to each piece of work in flight in it — so the report says which to bound
 *  first. */
export const holdsOf = (all: readonly Hold[], pid: number): Holds => {
  const holds = all.filter((h) => h.process === 'the daemon' && h.pid === pid);
  const hosts = all.filter((h) => h.process === 'a repo host');
  const blamed = new Map<string, Blame>();
  for (const h of holds) {
    for (const running of h.running.length === 0 ? [UNMARKED] : h.running) {
      const was = blamed.get(running) ?? { running, ms: 0, holds: 0 };
      blamed.set(running, { running, ms: was.ms + h.ms, holds: was.holds + 1 });
    }
  }
  return {
    pid,
    count: holds.length,
    worst: [...holds].sort((a, b) => b.ms - a.ms).slice(0, NAMED_HOLDS),
    blamed: [...blamed.values()].sort((a, b) => b.ms - a.ms),
    hosts: { count: hosts.length, longestMs: hosts.length === 0 ? null : Math.max(...hosts.map((h) => h.ms)) },
  };
};

/** The report's holds line: whose loop, how many holds it said, the worst of them, each with its CPU time and its work,
 *  then the work they ran in, and the repo hosts' apart. */
export const holdsLine = (h: Holds): string => {
  const hosts = h.hosts.longestMs === null ? '' : ` · its repo hosts: ${String(h.hosts.count)} past the ceiling, the longest ${String(h.hosts.longestMs)} ms`;
  const whose = `loop holds of the daemon (pid ${String(h.pid)})`;
  if (h.worst.length === 0) return `${whose}: none past the watch ceiling${hosts}`;
  // What held each (`core/held-by.ts`), where its line says: the code, not only the work in flight around it.
  const worst = h.worst.map((w) => `${String(w.ms)} ms (${String(w.cpuMs)} ms CPU) in ${w.running.join(', ') || UNMARKED}${(w.by ?? []).length === 0 ? '' : `, held by ${(w.by ?? []).join(', ')}`}`).join(' · ');
  const blamed = h.blamed.slice(0, NAMED_HOLDS).map((b) => `${b.running} ${String(b.ms)} ms in ${String(b.holds)}`).join(' · ');
  return `${whose}: ${String(h.count)} past the watch ceiling, the longest ${String(h.worst.length)}: ${worst} — by work: ${blamed}${hosts}`;
};

/** The resident MB of a set of rows. */
export const mbOf = (rows: readonly Proc[]): number => rows.reduce((sum, p) => sum + p.kb, 0) / KB_PER_MB;
