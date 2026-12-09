// Progress is repo state (M11.4, plan §0c C). A running task's row used to show the name of the last tool the
// model called — activity, never correctness — and the verifier ran once, after the report, so a wrong turn at
// minute two was found at minute forty, fully paid for. Now the cheapest declared check runs after every quiet
// moment that follows a write, and after each commit: a watch on the worktree that the worker cannot avoid.
// Red → green is the row's progress; green → red that stays red is a run going backwards, and the runner hears
// about it in minutes. On a clean, committed tree the run is the gate's own, through the receipt book, so what the
// verifier would run there has run while the worker writes its report (`gate-run.ts`, 2026-11-16).
import { watch, type FSWatcher } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { PROGRESS } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { attempt, tryCatch, type Result } from '../core/result.js';
import { TIMED_OUT } from '../core/words.js';
import { withoutAnsi } from '../workers/filter.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { Jail } from '../workers/jail.js';
import { checkLimitMs, type DeclaredCheck } from './checks.js';
import { runCheck, type CheckRun } from './check-lane.js';
import { failingFiles } from './check-words.js';
import { ranNothing } from './nothing-ran.js';
import { aloneGroups, withFiles } from './red-alone.js';
import { TEST_FILE } from './steady.js';
import { changedIn, type Check } from './verify.js';
import { formOf, scopeOf } from './verify-scope.js';

const MAX_BUFFER = 4_000_000;
/** `XY path`, NUL-ended; a rename or a copy is followed by its source, skipped unless `origins` asks for it — a kept
 *  commit (`salvage.ts keep`) needs the path a rename took away as much as the one it made. */
const ENTRY = /^(?<code>..) (?<path>.+)$/su;
const entryOf = (field: string | undefined): { readonly code: string; readonly path: string } => {
  const { code = '', path = '' } = ENTRY.exec(field ?? '')?.groups ?? {};
  return { code, path };
};
export const named = (status: string, origins = false): string[] => {
  const fields = status.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    const { code, path } = entryOf(fields[i]);
    if (path === '') continue;
    paths.push(path);
    if (!/[RC]/u.test(code)) continue;
    const from = fields[(i += 1)] ?? '';
    if (origins && from !== '') paths.push(from);
  }
  return paths;
};
/** A file already ` M` keeps its status line through every later edit (§25.100 row 13), so each path git names is
 *  looked at too. A path gone between the status and the look (a deletion, a race) reads as gone. */
const look = async (cwd: string, path: string): Promise<string> => {
  const s = await tryCatch(() => lstat(join(cwd, path)));
  return s.ok ? `${String(s.value.size)}@${String(s.value.mtimeMs)}` : 'gone';
};
type Reading = { readonly head: string; readonly status: string; readonly looks: ReadonlyMap<string, string> };
/** A change is a change to what git sees: a check that writes its own cache (pytest, coverage, tsbuildinfo)
 *  re-triggered itself six times in fourteen seconds (R20 review, M5). The tree's status, and a look at every path
 *  it names, is the reading. Read without the index lock, which a worker's own `git commit` needs, since the poll
 *  below reads it mid-leg.
 *
 *  **And the commit it sits on** (2026-11-16): a status alone reads a commit, an amend or a second commit over a clean
 *  tree as no change at all, so the tree a worker reported on went unjudged where the reading before it was clean too —
 *  on 4 of 23 agent legs (2026-11-15/16) the watch never ran on the final tree. '' where there is no commit yet. */
const read = async (cwd: string): Promise<Reading | null> => {
  // Through Briefy's own record of the checkout's git dir (§1.51): this runs every few seconds, unjailed, in a
  // directory the worker is writing — a `.git` it pointed at a repo of its own ran that repo's fsmonitor as the user.
  const [r, head] = await Promise.all([
    daemonGit(cwd, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'], { raw: true, maxBuffer: MAX_BUFFER }),
    daemonGit(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']),
  ]);
  if (!r.ok) return null;
  const looks = await Promise.all(named(r.value).map(async (path) => [path, await look(cwd, path)] as const));
  return { head: head.ok ? head.value : '', status: r.value, looks: new Map(looks) };
};
const fingerprint = (r: Reading | null): string => (r === null ? '' : [r.head, r.status, ...r.looks.values()].join('\0'));
/** The paths a run rewrote under unchanged status lines on the same commit; null when a line or the commit changed, or
 *  the tree could not be read. */
const rewritten = (before: Reading | null, after: Reading | null): string | null => {
  if (before === null || after?.status !== before.status || after.head !== before.head) return null;
  return [...after.looks].filter(([path, seen]) => before.looks.get(path) !== seen).map(([path]) => path).join('\0');
};
/** What a watch ignores: git's object store churns on every command, installed modules on every install. In a
 *  linked worktree HEAD and the refs live under the main repo's .git, so a commit alone does not fire this watch;
 *  the writes before it did. */
const NOISE = /(^|\/)(\.git\/(objects|index|logs|ORIG_HEAD)|node_modules|\.venv|target|dist)(\/|$)/u;
const SHOWN_RUNS = 8;

export type ProgressOptions = {
  readonly taskId: string;
  readonly cwd: string;
  /** The task's fork point: what it changed since then scopes the check as the verifier scopes it. '': its full form. */
  readonly base: string;
  readonly jail: Jail;
  /** The check to run — the first one declared; a repo declares the cheapest first. Null: nothing to measure. */
  readonly check: DeclaredCheck | null;
  readonly bus: EventBus;
  /** The row's one-line reading of the history, e.g. `test ✗✗✓`, and what the run said when it was red ('' when not). */
  readonly onRow: (line: string, excerpt: string) => void;
  /** A run going backwards: green once, red for PROGRESS.backwardsRuns runs since. `streak` counts the times it has
   *  been said this task. `excerpt`: what the last red run said, which test is red and not only that one is. */
  readonly onBackwards: (detail: string, streak: number, excerpt: string) => void;
  /** A call the worker made is still open — its own test run, a write half done (S39): a run now would judge a tree
   *  nobody has left. None is started then, and one it was open at the end of is thrown away; either is run again once
   *  the call has returned, and the streak is left as it was. Absent: never busy. */
  readonly busy?: () => boolean;
  /** **The gate's own checks on a clean, committed tree**, through the receipt book (`gate-run.ts watchGate`), or null
   *  where the tree is not one: on such a tree the run is the gate's and the row reads its check off it, so the checks
   *  run while the worker writes its report and the verifier takes each pass from its receipt. Mid-edit runs are the
   *  check's scoped form, as ever. Absent: never the gate's. */
  readonly gate?: (signal: AbortSignal) => Promise<readonly Check[] | null>;
};

/** `history`: each run green or red — null for a run with no test in it, or one killed at its time cap, which are neither. */
export type ProgressWatch = { readonly stop: () => void; readonly history: () => readonly (boolean | null)[] };

/** A test file among the worktree's own changes: what a red run then says is about the tests, not the work. */
const testsInHand = (r: Reading | null): boolean => r !== null && [...r.looks.keys()].some((path) => TEST_FILE.test(path));

/** A run, and whether it was killed at its time cap. */
type Run = CheckRun;
/** One run, as the row reads it: `nothing` where it had no test in it — pytest's exit 5, go's or cargo's own word
 *  (row 41) — which the verdict reads as neither the work's failure nor a pass (`nothing-ran.ts`), and so does this.
 *  `timeout` where it was killed at its time cap and did not pass — the verifier's `timedOut` (`verify.ts command`), read
 *  in its order: it proved nothing either way. A suite that could not finish on a loaded machine says nothing about the
 *  work (2026-10-14: every task read `test` red at 900 s on a machine at load 80). */
type Judged = 'green' | 'red' | 'testing' | 'nothing' | 'timeout';
const judgedOf = (ran: Run | null, before: Reading | null): Judged => {
  if (ran !== null && ranNothing(ran)) return 'nothing';
  if (ran?.exit === 0) return 'green';
  if (ran?.timedOut === true) return 'timeout';
  return testsInHand(before) ? 'testing' : 'red';
};
/** What the timeline is told of each: a run of nothing is no failure, and is said as itself, never as a pass. */
const SAID: Readonly<Record<Judged, { readonly ok: boolean; readonly ungated?: true; readonly timedOut?: true }>> = { green: { ok: true }, red: { ok: false }, testing: { ok: false }, nothing: { ok: true, ungated: true }, timeout: { ok: false, timedOut: true } };
/** Each verdict's mark on the row. */
const GLYPH: Readonly<Record<Judged, string>> = { green: '✓', red: '✗', testing: '✗', nothing: '·', timeout: '⧖' };
/** What `history()` says of each: green or red, and null for a run that is neither. */
const OK: Readonly<Record<Judged, boolean | null>> = { green: true, red: false, testing: false, nothing: null, timeout: null };

/** A line naming a failing test, in the runners' own words: vitest's and jest's `FAIL`, `×`, `✗` and `●`, pytest's
 *  `FAILED`, go's `--- FAIL`, cargo's `test … FAILED`. */
const FAILING = /^\s*(?:FAIL\b|FAILED\b|--- FAIL\b|[×✗✕●])|\bFAILED$/u;
const clipped = (line: string): string => (line.length > PROGRESS.excerptLineChars ? `${line.slice(0, PROGRESS.excerptLineChars - 1)}…` : line);
/** What a red run said, bounded (task 188: test red three times, and nobody could tell which test): the lines naming
 *  failing tests, each said once, else the first lines it printed — PROGRESS.excerptLines of them, each cut to
 *  PROGRESS.excerptLineChars. '' for a run that printed nothing. */
export const excerpt = (output: string): string => {
  const lines = withoutAnsi(output).split(/\r?\n/u).map((line) => line.trimEnd()).filter((line) => line.trim() !== '');
  const failing = [...new Set(lines.filter((line) => FAILING.test(line)))];
  // Trimmed as a whole: the runner's own indent before its first line is noise, the indent of a stack frame under it is not.
  return (failing.length > 0 ? failing : lines).slice(0, PROGRESS.excerptLines).map(clipped).join('\n').trim();
};

const glyphs = (runs: readonly Judged[]): string => runs.slice(-SHOWN_RUNS).map((j) => GLYPH[j]).join('');
/** The row's line: the marks, and a last run killed at its cap said in words, since `⧖` alone is easy to misread. */
const rowLine = (name: string, runs: readonly Judged[]): string => `${name} ${glyphs(runs)}${runs.at(-1) === 'timeout' ? ` ${TIMED_OUT}` : ''}`;

/** What a run said, when it was red: both streams, since a runner prints its failures on stdout and a crash on
 *  stderr. A check that never ran says why. */
const saidOf = (verdict: Judged, r: Result<Run, Error>): string => (verdict !== 'red' && verdict !== 'testing' ? '' : excerpt(r.ok ? `${r.value.stdout}\n${r.value.stderr}` : r.error.message));

/** A run's verdict on the row and what it said when red. */
type Measured = { readonly verdict: Judged; readonly said: string };
/** The gate's word on the watch's own check, read as a run is (`judgedOf`): a run of nothing — or no such check in the
 *  gate — is neither, its cap a timeout, a pass green; else red, never `testing`, as a clean tree holds no test in hand. */
const gateVerdict = (c: Check | undefined): Judged => {
  if (c === undefined || c.ungated === true) return 'nothing';
  if (c.ok) return 'green';
  return c.timedOut === true ? 'timeout' : 'red';
};
const fromGate = (ran: readonly Check[], name: string): Measured => {
  const c = ran.find((r) => r.name === name);
  const verdict = gateVerdict(c);
  return { verdict, said: verdict === 'red' && c !== undefined ? excerpt(c.evidence) : '' };
};

/** One run of `line` in the check's jail: through the machine's one check queue, in a process group of its own, killed
 *  as a group at `ms` or when the watch stops (`check-lane.ts runCheck`). The watch runs the repo's own test runners
 *  and linters after every write, so they wait in the same line as the verifier's — run beside it they were each
 *  host's checks as if it had the machine to itself (review of #817). A lane that could not be had rejects, as a check
 *  that could not start does, and is said as one. A watch stopped while it waited starts nothing once the lane comes:
 *  its worktree may be gone by then (re-check of #834). */
const runLine = (o: Pick<ProgressOptions, 'cwd' | 'jail'>, line: string, ms: number, signal: AbortSignal): Promise<Run> =>
  runCheck(o.cwd, o.jail.forChecks().wrap('/bin/sh', ['-c', line]), { ms, signal });

/** What the task changed: since its base, and what git sees in the tree on top — a worker's writes are uncommitted for most of a leg. */
const withStatus = (changed: readonly string[] | null, r: Reading | null): readonly string[] | null => (changed === null ? null : [...new Set([...changed, ...(r?.looks.keys() ?? [])])]);

/** When the poll may read the tree again: a read that took long is not started again at once (`PROGRESS.pollRest`).
 *  A write `fs.watch` lost is then heard that much later on a tree that large, and still never lost. */
export const restedAt = (began: number, ended: number): number => ended + (ended - began) * PROGRESS.pollRest;

export const watchProgress = (o: ProgressOptions): ProgressWatch => {
  const { check } = o;
  const runs: Judged[] = [];
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let again = false;
  // Aborted by stop(): a check waiting for its lane leaves the line, one running is killed as a group.
  const life = new AbortController();
  const stoppedNow = (): boolean => life.signal.aborted;
  let sawGreen = false;
  let redRun = 0;
  let streaks = 0;
  let last = '';
  let seen = '';
  let rewrote: string | null = null;
  /** The first tree the watch judged: what the leg was handed — the base, or a tree a leg before already reported. */
  let began: string | null = null;
  /** What the last red run said; '' after a green one. */
  let said = '';

  /** `testing`: red while a test file is among the worktree's own changes — a test written first, or a probe the worker
   *  runs and deletes. Shown red and never counted as going backwards: proof run 20 lost a task to its own throwaway
   *  `probe.test.tsx`, killed on a second streak while the work itself had not gone back at all (2026-09-30).
   *  `nothing`: shown `·`, and neither green nor a step back — the streak it lands in is left as it was. So is
   *  `timeout`, shown `⧖`: a run that never finished is no word about the work. */
  const judge = (verdict: Judged): void => {
    if (check === null) return;
    const ok = verdict === 'green';
    runs.push(verdict);
    if (verdict === 'nothing' || verdict === 'timeout') return;
    if (ok) {
      sawGreen = true;
      redRun = 0;
      return;
    }
    if (!sawGreen || verdict === 'testing') return;
    redRun += 1;
    if (redRun < PROGRESS.backwardsRuns) return;
    // Said, then re-armed: as many red runs again are said again. The runner only notes it on the row (`tasks.ts`).
    streaks += 1;
    o.onBackwards(`${check.name} was green and has been red for ${String(redRun)} runs: ${glyphs(runs)}`, streaks, said);
    redRun = 0;
  };

  /** **Each failing file a red run named, run alone** (S43), one after another by the check's own command, as the
   *  verifier's re-runs do (`steady.ts alone`, S176): a red under load — the worker's own suite beside it, a busy
   *  machine — is no step back. Green only where every one passed alone and ran a test; a run naming no file stays red. */
  const greenAlone = async (red: Run): Promise<boolean> => {
    if (check === null) return false;
    const files = failingFiles(withoutAnsi(`${red.stdout}\n${red.stderr}`));
    if (files.length === 0) return false;
    for (const group of aloneGroups(files)) {
      const ran = await tryCatch(() => runLine(o, withFiles(check.run, group), checkLimitMs(check), life.signal));
      if (stoppedNow() || !ran.ok || ran.value.exit !== 0 || ranNothing(ran.value)) return false;
    }
    return true;
  };

  /** One run of the check on what the task changed, scoped as the verifier scopes it (`verify-scope.ts`): its full form
   *  ran the whole suite, 15 minutes, after every write. One that nothing changed fits is not run, and is a run of
   *  nothing. A red that would count toward a streak runs its failing files alone first (`greenAlone`); what
   *  the red run said stays its word. */
  const measure = async (before: Reading | null): Promise<Measured> => {
    if (check === null) return { verdict: 'nothing', said: '' };
    const scope = await scopeOf({ cwd: o.cwd, base: o.base }, async (cwd, range) => withStatus(await changedIn(cwd, range), before));
    const form = formOf(check, { cwd: o.cwd, scope });
    if (form === null) return { verdict: 'nothing', said: '' };
    const r = await tryCatch(() => runLine(o, form.run, checkLimitMs(check), life.signal));
    const verdict = judgedOf(r.ok ? r.value : null, before);
    const final = verdict !== 'red' || !sawGreen || !r.ok ? verdict : (await greenAlone(r.value)) ? 'green' : 'red';
    return { verdict: final, said: saidOf(final, r) };
  };

  /** **On a clean, committed tree, the gate's own run** (`gate`), the row's verdict its check's; on any other — mid-edit —
   *  the scoped form, as ever (`measure`). Never on the first tree the watch judged: an earlier leg's tree, reported and
   *  verified, or the base, holds none of this leg's work, and a red check of it would only run again. */
  const judgedNow = async (before: Reading | null, now: string): Promise<Measured> => {
    began ??= now;
    const { gate } = o;
    if (gate === undefined || check === null || now === began) return measure(before);
    // A gate that threw is measured as ever: an unawaited rejection here would leave `running` set and the watch silent.
    const ran = await tryCatch(() => gate(life.signal));
    return ran.ok && ran.value !== null ? fromGate(ran.value, check.name) : measure(before);
  };

  /** A run judged: on the row, on the bus, and into the streak. A check that writes a file git sees (a junit report
   *  nobody ignored) rewrites it on every run, and the look would take each rewrite for the worker's. The same paths
   *  rewritten by two runs in a row, and nothing else, are the check's own: they are not a change to judge. A worker's
   *  edit there waits for its next write or commit. */
  const heard = (run: Measured & { readonly before: Reading | null; readonly after: Reading | null; readonly ms: number }): void => {
    if (check === null) return;
    const { verdict } = run;
    const own = rewritten(run.before, run.after);
    if (own !== null && own === rewrote) last = fingerprint(run.after);
    rewrote = own;
    said = run.said;
    judge(verdict);
    o.bus.emit({ type: 'task.progress', taskId: o.taskId, check: check.name, ...SAID[verdict], ms: run.ms, runs: runs.length, ...(said === '' ? {} : { excerpt: said }) });
    o.onRow(rowLine(check.name, runs), said);
  };

  const busyNow = (): boolean => o.busy?.() === true;
  const once = async (): Promise<void> => {
    running = true;
    const before = await read(o.cwd);
    const now = fingerprint(before);
    seen = now;
    // A worker call still open leaves `last` as it was: the poll runs this again once the call has returned.
    if (check === null || now === last || stoppedNow() || busyNow()) {
      running = false;
      return;
    }
    last = now;
    const started = Date.now();
    const { verdict, said: told } = await judgedNow(before, now);
    const after = await read(o.cwd);
    running = false;
    if (stoppedNow()) return;
    // A call opened while it ran: what it judged may be half that call's work. Forgotten, so the poll runs it again.
    if (busyNow()) {
      last = '';
      return;
    }
    heard({ before, after, verdict, said: told, ms: Date.now() - started });
    if (again && timer === null) {
      again = false;
      void once();
    }
  };

  /** The one quiet moment for checks and row counts. Counts still hear it while a check or worker call is open. */
  const schedule = (): void => {
    if (stoppedNow()) return;
    if (timer === null) o.bus.emit({ type: 'task.worktree', taskId: o.taskId, quiet: false });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      o.bus.emit({ type: 'task.worktree', taskId: o.taskId, quiet: true });
      if (running) again = true;
      else void once();
    }, PROGRESS.quietMs);
  };

  const watcher = attempt((): FSWatcher => watch(o.cwd, { recursive: true }, (_event, name) => {
    if (typeof name === 'string' && NOISE.test(name)) return;
    schedule();
  }));
  if (watcher.ok) watcher.value.on('error', () => undefined);
  /** fs.watch loses writes on macOS: libuv keeps one FSEvents stream per process and rebuilds it "since now" when any
   *  watch starts or stops, and a write in that gap never arrives (edges row 4: `green`, written 3 ms after this watch
   *  started, unheard for 20 s under a loaded suite). So a tree with nothing pending is read again every poll, and a
   *  change nobody heard is scheduled like one that was: late by at most a poll, never lost. */
  const idle = (): boolean => !running && timer === null && !stoppedNow();
  let reading = false;
  let rested = 0;
  const poll = setInterval(() => {
    if (!idle() || reading || Date.now() < rested) return;
    reading = true;
    const began = Date.now();
    void read(o.cwd).then((now) => {
      reading = false;
      rested = restedAt(began, Date.now());
      // A tree git cannot read — a worktree removed under a watch nobody stopped (R20) — is nothing to judge.
      if (now === null || !idle()) return;
      const current = fingerprint(now);
      if (current !== seen) schedule();
      // A call can hold checks back without holding counts back. Retry that check without recounting the tree.
      else if (check !== null && current !== last) void once();
    });
  }, PROGRESS.pollMs);
  poll.unref();

  return {
    stop: () => {
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      if (watcher.ok) watcher.value.close();
      // A check still running in a worktree about to be removed (R20 review, M6), its runner with it.
      life.abort();
    },
    history: () => runs.map((j) => OK[j]),
  };
};
