import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, watch, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROGRESS } from '../core/budgets.js';
import { sleep as settle } from '../core/time.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { checkQueue, useCheckLane } from './check-lane.js';
import { recording } from './fixture.js';
import { JUDGED_MS, ONE_RUN_MS, UNJUDGED_MS } from './task-fixture.js';
import { bentCheckout, headSha, tempRepo } from '../workers/fixture.js';
import { unjailed, type Jail } from '../workers/jail.js';
import { ended, onHost } from '../workers/jail-fixture.js';
import type { DeclaredCheck } from './checks.js';
import { excerpt, restedAt, watchProgress, type ProgressOptions, type ProgressWatch } from './progress.js';

vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).quickWatch(await importOriginal()));
// Only `watch` is wrapped, and it stays the real one until a case says otherwise.
vi.mock('node:fs', async () => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  return { ...fs, watch: vi.fn(fs.watch) };
});

/** How often the wait below looks, and how long it is prepared to. A fixed sleep of `ONE_RUN_MS` was racing the
 *  check - it is a real shell run behind a debounce - and lost whenever the suite was loaded enough to delay it,
 *  which two new tests elsewhere were enough to do. Waiting for the row rather than for the clock is the fix; the
 *  assertion after it still fails if the row never comes. */
const LOOK_EVERY_MS = 50;
const PATIENCE = 3;
/** The whole test is four of those waits over a real filesystem watcher, a debounce and a shell run, so it is
 *  given its own budget rather than the suite's 20 s — under a loaded suite the watcher's event is what is
 *  slow, and a timeout here says "the machine was busy", not "the code is wrong". */
const BUDGET_MS = 90_000;

/** Wait until `done`, or until patience runs out. */
const until = async (done: () => boolean, patienceMs = ONE_RUN_MS * PATIENCE): Promise<void> => {
  for (let waited = 0; waited < patienceMs && !done(); waited += LOOK_EVERY_MS) await settle(LOOK_EVERY_MS);
};
/** Wait until the watch has pushed `count` rows, or until patience runs out. */
const untilRows = (rows: readonly string[], count: number): Promise<void> => until(() => rows.length >= count);
/** Patience for a write the watcher may not have heard: a poll, then a run, twice over. */
const POLLED_MS = JUDGED_MS * 2;

/** A watch on `cwd` whose check is `run`: the rows it pushes, what it said went backwards, and what it emitted. */
const watching = (cwd: string, run: string): { readonly w: ProgressWatch; readonly rows: string[]; readonly backwards: string[]; readonly seen: readonly Stamped[] } => {
  const rows: string[] = [];
  const backwards: string[] = [];
  const { bus, seen } = recording();
  const w = watchProgress({ taskId: '1', cwd, base: '', jail: unjailed(), check: { name: 'probe', run }, bus, onRow: (l) => rows.push(l), onBackwards: (d) => backwards.push(d) });
  return { w, rows, backwards, seen };
};

/** `ok.txt` gone and `file` written with no turn of the loop between: the watch lives in this process, so its quiet window
 *  cannot end on the tree in the middle and judge one change as two. */
const brokenBy = (cwd: string, file: string): void => {
  rmSync(join(cwd, 'ok.txt'), { force: true });
  writeFileSync(join(cwd, file), 'x');
};

/** One streak: as many runs as the watch counts to call one going backwards, one write each with `ok.txt` gone, each
 *  waited for. */
const streak = async (cwd: string, rows: readonly string[], prefix: string): Promise<void> => {
  for (let i = 0; i < PROGRESS.backwardsRuns; i += 1) {
    const want = rows.length + 1;
    brokenBy(cwd, `${prefix}-${String(i)}.txt`);
    await untilRows(rows, want);
  }
};

/** Green once (`ok.txt` written, its row waited for), then `ok.txt` gone and one streak of runs without it. */
const greenThenStreak = async (cwd: string, rows: readonly string[], prefix = 'edit'): Promise<void> => {
  await writeFile(join(cwd, 'ok.txt'), 'x');
  await untilRows(rows, 1);
  await streak(cwd, rows, prefix);
};

/** A new repo, a bus that records, and the rows a watch on it pushes with what each said. */
type Rig = { readonly cwd: string; readonly bus: EventBus; readonly seen: readonly Stamped[]; readonly rows: string[]; readonly excerpts: string[] };
const rig = async (): Promise<Rig> => ({ cwd: await tempRepo(), ...recording(), rows: [], excerpts: [] });
/** A watch on `r`'s repo whose check is `check`, its rows and what each said pushed onto `r`. */
const watchOn = (r: Rig, check: DeclaredCheck, onBackwards: ProgressOptions['onBackwards'], more: Partial<Pick<ProgressOptions, 'jail' | 'busy'>> = {}): ProgressWatch =>
  watchProgress({ taskId: '1', cwd: r.cwd, base: '', jail: unjailed(), ...more, check, bus: r.bus, onRow: (l, e) => { r.rows.push(l); r.excerpts.push(e); }, onBackwards });

describe('progress is repo state', () => {
  it('runs the declared check after a write goes quiet, puts the reading on the row, and reports a run going backwards', async () => {
    // A repo, because the watch runs only when git sees a change (a check's own cache writes never re-trigger it).
    const r = await rig();
    const { cwd, seen, rows } = r;
    const backwards: string[] = [];
    const streaks: number[] = [];
    // Green while `ok.txt` exists, red once it is gone: the check reads the tree, not the worker's word.
    const w = watchOn(r, { name: 'probe', run: 'test -f ok.txt' }, (d, n) => { backwards.push(d); streaks.push(n); });
    await writeFile(join(cwd, 'ok.txt'), 'x');
    await untilRows(rows, 1);
    expect(rows.at(-1)).toBe('probe ✓');
    // The worker "deletes the test": red from here on, one run per quiet moment.
    await streak(cwd, rows, 'edit');
    const progress = seen.filter((e) => e.type === 'task.progress');
    expect(progress.length).toBeGreaterThanOrEqual(PROGRESS.backwardsRuns + 1);
    expect(progress[0]).toMatchObject({ check: 'probe', ok: true });
    expect(w.history().slice(-PROGRESS.backwardsRuns).every((ok) => !ok)).toBe(true);
    expect(backwards).toHaveLength(1);
    expect(backwards[0]).toContain('has been red for 3 runs');
    // **Re-armed**: as many red runs again are said again, as the second streak.
    await streak(cwd, rows, 'again');
    w.stop();
    expect(streaks).toEqual([1, 2]);
    expect(rows.at(-1)?.startsWith('probe ')).toBe(true);
  }, BUDGET_MS);

  it('never counts a red run while a test file is among the changes — a test written first, or a probe the worker deletes (proof run 20)', async () => {
    const cwd = await tempRepo();
    const rows: string[] = [];
    const backwards: string[] = [];
    // Red while a probe test is on the disk, as a failing probe turns the suite red.
    const w = watchProgress({ taskId: '1', cwd, base: '', jail: unjailed(), check: { name: 'probe', run: 'test ! -f probe.test.ts' }, bus: createBus(), onRow: (l) => rows.push(l), onBackwards: (d) => backwards.push(d) });
    await writeFile(join(cwd, 'a.txt'), 'x');
    await untilRows(rows, 1);
    expect(rows.at(-1)).toBe('probe ✓');
    for (let i = 0; i <= PROGRESS.backwardsRuns; i += 1) {
      const want = rows.length + 1;
      await writeFile(join(cwd, 'probe.test.ts'), `it('probe ${String(i)}')`);
      await untilRows(rows, want);
    }
    w.stop();
    expect(w.history().slice(-PROGRESS.backwardsRuns).every((ok) => !ok)).toBe(true);
    expect(backwards).toEqual([]);
  }, BUDGET_MS);

  // Row 41 (2026-10-01): a pytest that collected no tests exits 5, and this watch drew it red — a green run going
  // backwards, a streak from the task's kill — while the verdict reads it as a run of nothing (`nothing-ran.ts`).
  it('reads a run that ran no test as the verdict does: never red, and never a run going backwards', async () => {
    const cwd = await tempRepo();
    const { w, rows, backwards, seen } = watching(cwd, "test -f ok.txt || { printf 'no tests ran in 0.01s\\n'; exit 5; }");
    await greenThenStreak(cwd, rows);
    w.stop();
    expect(rows.at(-1)).toMatch(/^probe ✓·+$/u);
    expect(backwards).toEqual([]);
    expect(seen.filter((e) => e.type === 'task.progress').at(-1)).toMatchObject({ ok: true, ungated: true });
  }, BUDGET_MS);

  // edges row 4, measured: on macOS a write can land in the moment libuv rebuilds its one FSEvents stream, and its
  // event never comes — `green`, written 3 ms after the watch started, unheard for 20 s under a loaded suite.
  it('judges a write whose event never came, a poll later', async () => {
    const cwd = await tempRepo();
    const { bus } = recording();
    const rows: string[] = [];
    // A real watch, on a folder nobody writes to: this tree's events never come.
    const { watch: real } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const elsewhere = await mkdtemp(join(tmpdir(), 'unheard-'));
    vi.mocked(watch).mockImplementationOnce(() => real(elsewhere));
    const w = watchProgress({ taskId: '1', cwd, base: '', jail: unjailed(), check: { name: 'probe', run: 'test -f ok.txt' }, bus, onRow: (l) => rows.push(l), onBackwards: () => undefined });
    const polled = async (count: number): Promise<void> => {
      for (let waited = 0; waited < POLLED_MS && rows.length < count; waited += LOOK_EVERY_MS) await settle(LOOK_EVERY_MS);
    };
    await writeFile(join(cwd, 'ok.txt'), 'x');
    await polled(1);
    // And the next one too: the poll that scheduled a run goes on reading once the run is over.
    // Left dirty, so a tree git cannot read differs from the last one it could.
    brokenBy(cwd, 'note.txt');
    await polled(2);
    // A watch nobody stopped, on a worktree since removed: git cannot read it, and a poll judges nothing there.
    await rm(cwd, { recursive: true, force: true });
    await settle(2 * UNJUDGED_MS);
    w.stop();
    await rm(elsewhere, { recursive: true, force: true });
    expect(rows).toEqual(['probe ✓', 'probe ✓✗']);
  }, BUDGET_MS);

  // §25.100 row 13: a file already ` M` keeps its status line through every later edit, so the fix after a break
  // was never judged — `probe ✗` 14 s after the tree went green.
  it('judges a second edit to a file git already lists as modified', async () => {
    const cwd = await tempRepo();
    await writeFile(join(cwd, 'state.txt'), 'start');
    execFileSync('git', ['-C', cwd, 'add', 'state.txt']);
    execFileSync('git', ['-C', cwd, 'commit', '-q', '-m', 'state']);
    const { w, rows } = watching(cwd, 'grep -q green state.txt');
    // Every write the same size, so only the file's time tells the second from the first.
    await writeFile(join(cwd, 'state.txt'), 'broke');
    await untilRows(rows, 1);
    await writeFile(join(cwd, 'state.txt'), 'green');
    await untilRows(rows, 2);
    // ` D`: a path git names that is not there to look at is a reading too, never a throw.
    await rm(join(cwd, 'state.txt'));
    await untilRows(rows, 3);
    w.stop();
    expect(rows).toEqual(['probe ✗', 'probe ✗✓', 'probe ✗✓✗']);
  }, BUDGET_MS);

  // What the look above must not cost: a report git sees (a junit file nobody ignored) is rewritten by every run,
  // and each rewrite read as the worker's would run the check back to back for the whole task (M5).
  it("does not run the check back to back on its own writes, and still judges the worker's next edit", async () => {
    const cwd = await tempRepo();
    const { w, rows } = watching(cwd, 'date > report.txt; grep -q green ok.txt');
    await writeFile(join(cwd, 'ok.txt'), 'broke');
    await untilRows(rows, 1);
    // Room for four more runs and over of a check that re-triggers itself.
    await settle(2 * UNJUDGED_MS);
    expect(rows.length).toBeLessThanOrEqual(3);
    await writeFile(join(cwd, 'ok.txt'), 'green');
    await until(() => rows.at(-1)?.endsWith('✓') === true, POLLED_MS);
    w.stop();
    expect(rows.at(-1)?.endsWith('✓')).toBe(true);
  }, BUDGET_MS);

  // The other side of that: one rewrite is not yet the check's. A worker's fix that lands while the check runs,
  // after the check read the file, is judged by the run after.
  it('judges an edit that lands while the check runs', async () => {
    const cwd = await tempRepo();
    const marks = await mkdtemp(join(tmpdir(), 'mid-run-'));
    const read = join(marks, 'read');
    const { w, rows } = watching(cwd, `grep -q green ok.txt; s=$?; touch '${read}'; sleep 2; exit $s`);
    await writeFile(join(cwd, 'ok.txt'), 'broke');
    await until(() => existsSync(read));
    await writeFile(join(cwd, 'ok.txt'), 'green');
    await until(() => rows.length >= 2, POLLED_MS);
    w.stop();
    await rm(marks, { recursive: true, force: true });
    expect(rows).toEqual(['probe ✗', 'probe ✗✓']);
  }, BUDGET_MS);

  // Task 188: test red three times, about 320 s each, and nobody could tell which test was red.
  it('keeps what a red run said on the event, the row and the streak’s word, and nothing on a green one', async () => {
    const r = await rig();
    const { seen, rows, excerpts } = r;
    const backwards: string[] = [];
    // Green while `ok.txt` exists; red after, saying which test failed among lines that did not.
    const check = { name: 'probe', run: 'test -f ok.txt || { echo " ✓ src/kept.test.ts"; echo " FAIL  src/a.test.ts > adds"; echo boom >&2; exit 1; }' };
    const w = watchOn(r, check, (_detail, _streak, said) => backwards.push(said));
    await greenThenStreak(r.cwd, rows);
    w.stop();
    const progress = seen.filter((e) => e.type === 'task.progress');
    expect(progress[0]).toMatchObject({ ok: true });
    expect(progress[0]).not.toHaveProperty('excerpt');
    expect(progress.at(-1)).toMatchObject({ ok: false, excerpt: 'FAIL  src/a.test.ts > adds' });
    expect(excerpts[0]).toBe('');
    expect(excerpts.at(-1)).toBe('FAIL  src/a.test.ts > adds');
    expect(backwards).toEqual(['FAIL  src/a.test.ts > adds']);
  }, BUDGET_MS);

  // S39: a check run while a call the worker made was still open — its own test run loading the machine, a write half
  // done — judged a tree nobody had left, and its red counted toward the streak that stops the task.
  it('runs nothing while a worker call is open, leaves the streak as it was, and runs once the call returns', async () => {
    const r = await rig();
    let busy = false;
    const backwards: string[] = [];
    const w = watchOn(r, { name: 'probe', run: 'test -f ok.txt' }, (d) => backwards.push(d), { busy: () => busy });
    await writeFile(join(r.cwd, 'ok.txt'), 'x');
    await untilRows(r.rows, 1);
    busy = true;
    await rm(join(r.cwd, 'ok.txt'));
    for (let i = 0; i < PROGRESS.backwardsRuns; i += 1) {
      await writeFile(join(r.cwd, `busy-${String(i)}.txt`), 'x');
      await settle(UNJUDGED_MS);
    }
    await settle(UNJUDGED_MS);
    expect(r.rows).toEqual(['probe ✓']);
    busy = false;
    await until(() => r.rows.length >= 2, POLLED_MS);
    w.stop();
    expect(r.rows).toEqual(['probe ✓', 'probe ✓✗']);
    expect(backwards).toEqual([]);
  }, BUDGET_MS);

  it('throws away a run a worker call was open at the end of, and runs it again once the call returns', async () => {
    const r = await rig();
    const marks = await mkdtemp(join(tmpdir(), 'mid-call-'));
    const log = join(marks, 'runs'), over = join(marks, 'over');
    let busy = false;
    const w = watchOn(r, { name: 'probe', run: `echo run >> '${log}'; sleep 1; touch '${over}'; test -f ok.txt` }, () => undefined, { busy: () => busy });
    await writeFile(join(r.cwd, 'a.txt'), 'x');
    await until(() => existsSync(log));
    busy = true;
    await until(() => existsSync(over));
    await settle(UNJUDGED_MS);
    expect(r.rows).toEqual([]);
    busy = false;
    await until(() => r.rows.length >= 1, POLLED_MS);
    w.stop();
    const runs = (await readFile(log, 'utf8')).split('\n').filter((l) => l !== '');
    await rm(marks, { recursive: true, force: true });
    expect(r.rows).toEqual(['probe ✗']);
    expect(runs).toHaveLength(2);
  }, BUDGET_MS);

  // S43: a red under load — the worker's own suite beside the check, a busy machine — counted toward the streak that
  // stops the task. Each test file a red run names runs alone first, as the verifier's re-runs do (`steady.ts`, S176).
  it.each([
    { alone: 'green', when: 'test -n "$1"', row: 'probe ✓✓✓✓', streaks: 0 },
    { alone: 'red', when: 'false', row: 'probe ✓✗✗✗', streaks: 1 },
  ])('runs each failing file alone before a red counts: $alone alone', async ({ when, row, streaks }) => {
    const r = await rig();
    const backwards: string[] = [];
    // Red in the whole run, naming its file; given that file, as `withFiles` gives it, `when` decides.
    const run = `sh -c 'test -f ok.txt || ${when} || { echo " FAIL  src/a.test.ts > adds"; exit 1; }' probe`;
    const w = watchOn(r, { name: 'probe', run }, (d) => backwards.push(d));
    await greenThenStreak(r.cwd, r.rows);
    w.stop();
    expect(r.rows.at(-1)).toBe(row);
    expect(backwards).toHaveLength(streaks);
  }, BUDGET_MS);

  // A check that never ran printed nothing: its excerpt says why, never '' for the row and the worker to read as no word.
  /** One run of a check the jail `wrap`s as given, and what its event said. */
  const unrun = async (wrap: Jail['wrap']): Promise<readonly { readonly ok: boolean; readonly excerpt: string | undefined }[]> => {
    const r = await rig();
    const { seen, rows } = r;
    const jail: Jail = { ...unjailed(), forChecks: () => ({ ...unjailed(), wrap }) };
    const w = watchOn(r, { name: 'probe', run: 'true' }, () => undefined, { jail });
    await writeFile(join(r.cwd, 'a.txt'), 'x');
    await untilRows(rows, 1);
    w.stop();
    expect(rows).toEqual(['probe ✗']);
    return seen.flatMap((e) => (e.type === 'task.progress' ? [{ ok: e.ok, excerpt: e.excerpt }] : []));
  };

  it('says why a check that could not start never ran', async () => {
    const [said] = await unrun(() => ({ file: '/nonexistent/sh', args: [] }));
    expect(said?.ok).toBe(false);
    expect(said?.excerpt).toContain('ENOENT');
  }, BUDGET_MS);

  it('says the error a check that could not be run threw', async () => {
    expect(await unrun(() => { throw new Error('no jail for checks'); })).toEqual([{ ok: false, excerpt: 'no jail for checks' }]);
  }, BUDGET_MS);

  // Review of #817: the watch spawned the repo's runners and linters beside the machine's one check queue.
  it('waits for a lane of the machine’s check queue, and says the queue’s error when none can be had', async () => {
    useCheckLane({ ...checkQueue(), take: () => Promise.reject(new Error('the daemon has gone')) });
    try {
      expect(await unrun(unjailed().wrap)).toEqual([{ ok: false, excerpt: 'the daemon has gone' }]);
    } finally {
      useCheckLane();
    }
  }, BUDGET_MS);

  // Re-check of #834: a watch stopped while its check waited for a lane had no child to kill, and the check ran anyway
  // once the lane came — in a worktree that may already be gone.
  it('starts nothing once a lane comes to a watch stopped while it waited', async () => {
    const lanes = checkQueue(() => 1);
    await lanes.take('held', 'elsewhere');
    useCheckLane(lanes);
    const r = await rig();
    const marks = await mkdtemp(join(tmpdir(), 'laned-'));
    const log = join(marks, 'ran');
    try {
      const w = watchOn(r, { name: 'probe', run: `echo ran >> '${log}'` }, () => undefined);
      await writeFile(join(r.cwd, 'a.txt'), 'x');
      await until(() => lanes.state().waiting === 1, POLLED_MS);
      expect(lanes.state().waiting).toBe(1);
      w.stop();
      lanes.release('elsewhere', 'held');
      await until(() => lanes.state().taken === 0);
      expect(lanes.state().taken).toBe(0);
      expect(existsSync(log)).toBe(false);
      expect(r.rows).toEqual([]);
    } finally {
      useCheckLane();
      await rm(marks, { recursive: true, force: true });
    }
  }, BUDGET_MS);

  // 2026-10-14: a suite killed at 900 s on a machine at load 80 read red on every task, about nothing in the work — and
  // the cap killed sh alone: vitest's fork workers lived on under pid 1, one for 120 CPU minutes.
  /** Green while `ok.txt` exists, else `runner` — which writes its pid to the file it is given and outlives the cap: a
   *  fraction of a minute here, nine hundred seconds there — then a streak of capped runs, and what is left alive. */
  const capped = async (runner: (pids: string) => string): Promise<void> => {
    const r = await rig();
    const { seen, rows, excerpts } = r;
    const marks = await mkdtemp(join(tmpdir(), 'capped-'));
    const pids = join(marks, 'pids');
    const backwards: string[] = [];
    const run = `test -f ok.txt || { echo " FAIL  never.test.ts"; ${runner(pids)} }`;
    const w = watchOn(r, { name: 'probe', run, minutes: 0.02 }, (d) => backwards.push(d));
    await greenThenStreak(r.cwd, rows, 'slow');
    w.stop();
    const runners = (await readFile(pids, 'utf8')).split('\n').filter((l) => l !== '').map(Number);
    const alive = (): number[] => runners.filter((pid) => !ended(pid));
    await until(() => alive().length === 0);
    await rm(marks, { recursive: true, force: true });
    const progress = seen.filter((e) => e.type === 'task.progress');
    expect(progress.at(-1)).toMatchObject({ ok: false, timedOut: true });
    expect(progress.at(-1)).not.toHaveProperty('excerpt');
    expect(rows.at(-1)).toBe('probe ✓⧖⧖⧖ timed out');
    expect(excerpts.at(-1)).toBe('');
    expect(w.history()).toEqual([true, null, null, null]);
    expect(backwards).toEqual([]);
    expect(runners).toHaveLength(PROGRESS.backwardsRuns);
    expect(alive()).toEqual([]);
  };

  it('says a run killed at its time cap as timed out, never red, keeps it out of the streak, and leaves it dead', async () => {
    // The runner is the check's own process: killed by its group, or by its pid where no group could be made (a jail).
    await capped((pids) => `echo $$ >> '${pids}'; exec sleep 30;`);
  }, BUDGET_MS);

  // A process group is the machine's: inside a seatbelt jail none is made, and nothing could reach a runner under sh.
  onHost('kills the run’s whole group at its time cap, so no runner under sh is left alive', async () => {
    // Not `exec`: the runner is sh's child, as a test runner is.
    await capped((pids) => `sleep 30 & echo $! >> '${pids}'; wait;`);
  }, BUDGET_MS);

  // 2026-10-14: the check's full form, `npm run -s test` for 15 minutes, ran after every write while the repo declared a
  // scoped one. Scoped as the verifier scopes it (`verify-scope.ts`), on what the task changed, committed or not.
  it('runs the scoped form on the one file the task changed, and nothing where nothing changed fits it', async () => {
    const cwd = await tempRepo();
    const marks = await mkdtemp(join(tmpdir(), 'scoped-'));
    const log = join(marks, 'log');
    const rows: string[] = [];
    const { bus, seen } = recording();
    const check = { name: 'probe', run: `echo full >> '${log}'`, scoped: `echo scoped {tests} >> '${log}'` };
    const w = watchProgress({ taskId: '1', cwd, base: headSha(cwd), jail: unjailed(), check, bus, onRow: (l) => rows.push(l), onBackwards: () => undefined });
    // A source with no test beside it: no test of a changed file to run, so nothing runs, and that is no pass.
    await writeFile(join(cwd, 'a.ts'), 'x');
    await untilRows(rows, 1);
    // Its test, written: the scoped form runs on that one file.
    await writeFile(join(cwd, 'a.test.ts'), 'x');
    await untilRows(rows, 2);
    w.stop();
    const said = await readFile(log, 'utf8');
    await rm(marks, { recursive: true, force: true });
    expect(rows).toEqual(['probe ·', 'probe ·✓']);
    expect(seen.find((e) => e.type === 'task.progress')).toMatchObject({ ok: true, ungated: true });
    expect(said).toBe('scoped a.test.ts\n');
  }, BUDGET_MS);

  it('rests the poll for ten times what its last read of the tree took', async () => {
    const { PROGRESS: shipped } = await vi.importActual<typeof import('../core/budgets.js')>('../core/budgets.js');
    // A small tree's read (50 ms) is due again before the next 5 s tick; a 10 s read of a huge one is due 100 s later.
    expect(restedAt(1000, 1050)).toBe(1050 + 50 * PROGRESS.pollRest);
    expect(restedAt(1000, 1050) - 1050).toBeLessThan(shipped.pollMs);
    expect(restedAt(0, 10_000)).toBe(10_000 + 10_000 * PROGRESS.pollRest);
  });

  it('runs no check when the repo declares nothing to run', () => {
    const w = watchProgress({ taskId: '1', cwd: '/nonexistent', base: '', jail: unjailed(), check: null, bus: createBus(), onRow: () => undefined, onBackwards: () => undefined });
    expect(w.history()).toEqual([]);
    w.stop();
  });
});

// §1.51: this reading runs every few seconds, unjailed, in the directory the worker is writing — and it followed the
// checkout's `.git`, so a worker that pointed it at a repo of its own had that repo's fsmonitor run as the user.
describe('the reading a watch takes of a checkout', () => {
  it('goes through Briefy’s own git dir: a .git the worker pointed elsewhere runs nothing', async () => {
    const { w, fired } = await bentCheckout();
    const { w: watch, rows } = watching(w.path, 'true');
    await writeFile(join(w.path, 'edit.txt'), 'x');
    await until(fired, JUDGED_MS);
    watch.stop();
    expect(fired()).toBe(false);
    expect(rows).toEqual([]);
  }, BUDGET_MS);
});

describe('excerpt', () => {
  it('keeps the failing tests, each once, without colour', () => {
    const out = '\u001b[31m FAIL \u001b[39m src/a.test.ts > adds\n ✓ src/b.test.ts\n × src/c.test.ts > c\n FAIL  src/a.test.ts > adds\nTests 2 failed';
    expect(excerpt(out)).toBe('FAIL  src/a.test.ts > adds\n × src/c.test.ts > c');
  });

  it('falls back to the first lines when no test is named', () => {
    expect(excerpt('\n\nError: Cannot find module x\n    at load\n')).toBe('Error: Cannot find module x\n    at load');
  });

  it('is capped in lines and in each line’s length', () => {
    const out = Array.from({ length: PROGRESS.excerptLines * 3 }, (_, i) => `FAILED test_${String(i)} ${'x'.repeat(PROGRESS.excerptLineChars * 2)}`).join('\n');
    const lines = excerpt(out).split('\n');
    expect(lines).toHaveLength(PROGRESS.excerptLines);
    expect(lines.every((line) => line.length <= PROGRESS.excerptLineChars)).toBe(true);
    expect(lines[0]?.startsWith('FAILED test_0 ')).toBe(true);
  });

  it('is empty for a run that printed nothing', () => {
    expect(excerpt('  \n\n')).toBe('');
  });
});
