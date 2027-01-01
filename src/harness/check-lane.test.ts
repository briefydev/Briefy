// The machine's one line for heavy checks: the daemon's queue, which every repo's checks take from.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { tempDir, tempRepo, until } from '../workers/fixture.js';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';
import { checkQueue, inLane, mergeChecks, ownCheckLane, runCheck, STOPPED_WAITING, useCheckLane, weighChecksInto, withCheckWaiting } from './check-lane.js';
import * as checks from './check-lane.js';
import { freshStore, settled } from './fixture.js';
import { receipted, useReceipts } from './receipts.js';
import { checkLimitMs } from './checks.js';
import { clean, command, type Check } from './verify.js';
import { scopedCheck } from './verify-scope.js';
import { aloneGroups } from './red-alone.js';
import { createFleet } from './limits.js';
import { createSemaphore } from '../core/semaphore.js';
import * as time from '../core/time.js';
import { groupGone, killGroup } from '../core/shell.js';
import * as groups from '../core/shell.js';
import * as owned from '../workers/owned.js';
import { launchWith, terminalWith } from '../workers/terminal-env-fixture.js';
import { createCancellation } from '../core/abort.js';

/** The machine as busy as the full run keeps it (load 7–10 on ten cores, 2026-10-27): its steps run niced, so they
 *  never take a lane, and nothing in the queue reads this load any more. */
const BUSY = 9;
vi.mock('node:child_process', async (readProcess) => {
  const processes = await readProcess<typeof import('node:child_process')>();
  return { ...processes, spawn: vi.fn(processes.spawn) };
});
vi.mock('node:os', { spy: true });
beforeEach(() => {
  vi.spyOn(os, 'loadavg').mockReturnValue([BUSY, BUSY, BUSY]);
});

/** The daemon's queue on a 3-core machine — one lane — which two repos' checks, /a's and /b's, take from, however
 *  busy the machine (`BUSY`). */
/** How long a count written off the loop may take to land. */
const WAIT_MS = 5000;
const MB = 1_048_576;

const stand = () => {
  const queue = checkQueue(() => 3);
  return { queue, a: queue, b: queue };
};

/** Whether a check that passed on a tree is passed there again from the store's receipt, not run (`receipts.ts`). */
const keepsReceipts = async (): Promise<boolean> => {
  const cwd = await tempRepo();
  const request = { purpose: 'run', declared: { name: 'unit', run: 'true' }, lines: ['true'], ms: checkLimitMs({}), changed: null, base: '' } as const;
  const ask = (): Promise<Check> => receipted({ cwd, request, boundary: { backend: 'off', net: 'local' }, tidy: () => clean(cwd, undefined) }, () => Promise.resolve({ name: 'unit', ok: true, evidence: '' }));
  await ask();
  return (await ask()).reused === true;
};

/** The stand, its one lane in use, and a folder for a real check to run in. */
const standReal = async () => {
  const s = stand();
  const cwd = await tempDir();
  const limits = createFleet({ global: () => ({ workers: 6 }), machine: { totalBytes: 2048 * MB, cores: 8 }, budget: (ceiling) => ceiling });
  limits.weigh('worker', 200 * MB);
  const slots = createSemaphore(limits.caps);
  ownCheckLane({ checks: s.queue, limits, slots, store: freshStore() }, join(cwd, 'checks-waiting'));
  return { s, cwd, limits, slots };
};

/** A check that runs until `end` is called. */
const held = () => {
  let end = (): void => undefined;
  const ran = new Promise<string>((resolve) => { end = () => { resolve('done'); }; });
  return { run: () => ran, end: () => { end(); } };
};

/** The one lane, free, with nothing waiting for it. */
const IDLE = { taken: 0, waiting: 0, limit: 1 };

const scriptedCheck = () => {
  const queue = checkQueue(() => 3);
  useCheckLane(queue);
  const child = new ChildProcess();
  Object.defineProperties(child, { pid: { value: 601 }, stdout: { value: new PassThrough() }, stderr: { value: new PassThrough() } });
  const spawned = vi.mocked(spawn).mockReturnValueOnce(child);
  return { child, spawned, queue };
};

/** /a's check `run` takes the one lane; /b's check, which says whether it ran, then waits in the line. */
const aThenB = async (s: ReturnType<typeof stand>, run: Parameters<typeof inLane<string>>[1], signal?: AbortSignal) => {
  useCheckLane(s.a);
  const a = inLane('/a', run);
  await settled();
  useCheckLane(s.b);
  let bRan = false;
  const b = inLane('/b', () => { bRan = true; return Promise.resolve('b'); }, signal);
  await settled();
  return { a, b, bRan: () => bRan };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  useCheckLane();
  weighChecksInto();
  useReceipts();
});

describe('the machine’s one check queue', () => {
  it('cancels a goal check through its scope and drains group cleanup before returning its lane', async () => {
    const { child, spawned, queue } = scriptedCheck();
    const sent = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    vi.spyOn(groups, 'killGroup').mockImplementation(() => { sent.resolve(undefined); child.emit('close', null); return release.promise; });
    vi.spyOn(groups, 'groupGone').mockResolvedValue();
    const scope = createCancellation();
    const run = scope.run(() => runCheck('/isolated', { file: 'fake-check', args: [] }, { ms: 60_000 }));
    const rejected = expect(run).rejects.toThrow('planned work stopped for shutdown');
    try {
      await vi.waitFor(() => { expect(spawned).toHaveBeenCalledTimes(1); });
      scope.stop();
      await rejected;
      await sent.promise;
      let drained = false;
      const idle = scope.drain().then(() => { drained = true; });
      await Promise.resolve();
      expect(drained).toBe(false);
      expect(queue.state().taken).toBe(1);
      release.resolve(undefined);
      await idle;
      expect(queue.state()).toEqual(IDLE);
    } finally { release.resolve(undefined); scope.stop(); await scope.drain(); }
  });

  it('keeps an exited check’s verdict after EPERM only when its whole group has no live members', async () => {
    const queue = checkQueue(() => 3);
    useCheckLane(queue);
    vi.spyOn(groups, 'killGroup').mockRejectedValue(Object.assign(new Error('signal refused'), { code: 'EPERM' }));
    vi.spyOn(groups, 'groupGone').mockResolvedValue();
    const listed = vi.spyOn(owned, 'psLines');
    const cwd = await tempDir();
    for (const [lines, code, exit, stderr] of [
      [[], 0, 0, ''],
      [['999 S 999 unrelated'], 0, 0, ''],
      [['601 Z 601 sh', '601 Z+ 602 runner'], 7, 7, ''],
      [['601 Z 601 sh', '601 S 602 runner'], 0, null, 'live members: 602 (runner, S)'],
      [['unreadable row'], 0, null, 'process table malformed'],
      [null, 0, null, 'process table unavailable: table denied'],
    ] as const) {
      const child = new ChildProcess();
      const stdout = new PassThrough();
      Object.defineProperties(child, { pid: { value: 601 }, exitCode: { value: code }, stdout: { value: stdout }, stderr: { value: new PassThrough() } });
      listed.mockResolvedValue(lines === null ? { ok: false, error: 'table denied' } : { ok: true, value: { lines, now: 0 } });
      const spawned = vi.mocked(spawn).mockReturnValueOnce(child);
      const started = spawned.mock.calls.length;
      const running = runCheck(cwd, { file: 'exited-check', args: [] }, { ms: 60_000 });
      expect(await until(() => spawned.mock.calls.length > started, WAIT_MS)).toBe(true);
      stdout.write('check verdict\n');
      child.emit('exit', code);
      child.emit('close', code);
      const ran = await running;
      expect([ran.exit, ran.stdout, ran.timedOut]).toEqual([exit, 'check verdict\n', false]);
      expect(ran.stderr).toBe(stderr === '' ? '' : `could not stop check group: signal refused; group 601: ${stderr}`);
      expect(queue.state()).toEqual(IDLE);
    }
  });

  it('reports a refused cleanup signal and releases the lane instead of leaving the check pending', async () => {
    const { child, spawned, queue } = scriptedCheck();
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('signal refused'), { code: 'EACCES' }); });
    vi.spyOn(owned, 'psLines').mockResolvedValue({ ok: true, value: { lines: ['601 S 601 check'], now: 0 } });
    const running = runCheck(await tempDir(), { file: 'stand-in', args: [] }, { ms: 60_000 });
    expect(await until(() => spawned.mock.calls.some(([file]) => file === 'stand-in'), WAIT_MS)).toBe(true);
    child.emit('close', 0);
    expect(await running).toMatchObject({ exit: null, timedOut: false, stderr: 'could not stop check group: signal refused; group 601: live members: 601 (check, S)' });
    expect(queue.state().taken).toBe(0);
  });

  it('waits for a lane, then recovers every batch timeout alone before a real red can hold the task (S253)', async () => {
    vi.useFakeTimers();
    const queue = checkQueue(() => 3);
    useCheckLane(queue);
    const other = held();
    const elsewhere = inLane('/elsewhere', other.run);
    const files = Array.from({ length: 21 }, (_, i) => `src/t${String(i)}.test.ts`);
    const batch = files.map((file) => ` FAIL  ${file} > suite > waits for (room)\nError: Test timed out in 20000ms.`).join('\n');
    let failure: 'none' | 'timeout' | 'assertion' | 'mixed' = 'none';
    const spawned = vi.spyOn(checks, 'runCheck').mockImplementation((_cwd, jailed) => {
      const line = jailed.args.at(-1) ?? '';
      const assertion = ' FAIL  src/t0.test.ts > suite > asserts\nAssertionError: expected 1 to be 2';
      let stdout = ' Tests  1 passed';
      if (line === 'vitest run batch') stdout = `${failure === 'assertion' ? '' : batch}\n${failure === 'assertion' || failure === 'mixed' ? assertion : ''}\n Tests  21 failed`;
      else if (line.includes("'src/t0.test.ts'") && failure === 'timeout') stdout = 'Error: Test timed out in 20000ms.\n Tests  1 failed';
      return Promise.resolve({ exit: stdout.includes('failed') ? 1 : 0, stdout, stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
    });
    const lines: string[] = [];
    const row: string[] = [];
    const verify = (o: { readonly wider?: true } = {}) => withCheckWaiting((line) => row.push(line), () => scopedCheck(
      { name: 'test', run: 'npm run -s test:near', scoped: 'vitest run {tests}' },
      { run: o.wider === true ? 'vitest run scoped' : 'vitest run batch', files },
      { run: (line) => inLane('/task', () => { lines.push(line); return command('/task', 'test', { file: '/bin/sh', args: ['-c', line] }); }), wider: { run: o.wider === true ? 'vitest run batch' : 'vitest run related', files }, ms: 1_000 },
    ));
    const pending = verify();
    await vi.advanceTimersToNextTimerAsync();
    expect([spawned.mock.calls.length, queue.state().waiting, row.at(-1)]).toEqual([0, 1, 'checks waiting for room in the machine’s check queue']);
    other.end();
    await elsewhere;
    const recovered = await pending;
    expect([recovered.ok, recovered.warning, row, queue.state().taken]).toEqual([true, true, ['checks waiting for room in the machine’s check queue', ''], 0]);
    expect(recovered.evidence).toContain('warning: load, not the change');
    expect(lines).toEqual(['vitest run batch', ...files.map((file) => `vitest run '${file}' --testNamePattern '^suite waits for \\(room\\)$'`), 'vitest run related']);
    expect(spawned).toHaveBeenCalledTimes(23);
    // The legacy grouping cutoff must not batch more than twenty red files together.
    expect(aloneGroups(files).map((group) => group.length)).toEqual(Array.from({ length: 21 }, () => 1));
    failure = 'timeout';
    const red = await verify();
    expect(red.ok).toBe(false);
    expect(red.evidence).toContain('not green alone either');
    expect(red.evidence).toContain('Error: Test timed out');
    expect(spawned).toHaveBeenCalledTimes(45);
    // Both an assertion-only batch and a mixed file stay red when every isolated run passes.
    for (const kind of ['assertion', 'mixed'] as const) {
      failure = kind;
      const asserted = await verify();
      expect(asserted.ok).toBe(false);
      expect(asserted.evidence).toContain('AssertionError: expected 1 to be 2');
      expect(asserted.evidence).not.toContain('warning: load, not the change');
      expect(spawned).toHaveBeenCalledTimes(kind === 'assertion' ? 48 : 72);
    }
    failure = 'none';
    const wider = await verify({ wider: true });
    expect([wider.ok, wider.warning]).toEqual([true, true]);
    expect(wider.evidence).toMatch(/^warning: load, not the change/u);
    expect(spawned).toHaveBeenCalledTimes(95);
    expect(row).toEqual(['checks waiting for room in the machine’s check queue', '']);
  });

  // 2026-10-22: task checks waited out whole full runs as pushes chained them, 45 and 56 min. The daemon says how many
  // wait for a lane; gate.sh's next full step holds while any does.
  onHost('holds the full run’s next step while a check waits for a lane, and only while one does', async () => {
    const s = stand();
    const lane = held();
    useCheckLane(s.queue);
    const holder = inLane('/held', lane.run);
    const home = await tempDir();
    const file = join(home, 'checks-waiting');
    ownCheckLane({ checks: s.queue, limits: { weighCheck: () => undefined }, store: freshStore() }, file);
    const said = (): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    // Written off the loop: each count is read once it has landed.
    const landed = (n: number): Promise<boolean> => until(() => said() === (n === 0 ? '' : `${String(n)} ${String(process.pid)}\n`), WAIT_MS);
    // gate.sh's own reading of what the daemon said: 0 holds its next full step.
    const wait = readFileSync(join(import.meta.dirname, '../../scripts/gate.sh'), 'utf8').split('\n').find((line) => line.startsWith('checks_wait() {')) ?? '';
    const holds = (): boolean => spawnSync('bash', ['-c', `${wait}\nchecks_wait`], { env: { ...process.env, BRIEFY_HOME: home } }).status === 0;
    let ran = 0;
    const check = (name: string) => () => { ran += 1; return Promise.resolve(name); };
    const stop = new AbortController();
    useCheckLane(s.a);
    const a = inLane('/a', check('a'), stop.signal);
    useCheckLane(s.b);
    const b = inLane('/b', check('b'));
    await settled();
    expect([await landed(2), ran, holds()]).toEqual([true, 0, true]);
    // One leaves the line: the other still waits, and still holds the step.
    stop.abort();
    await expect(a).rejects.toThrow(STOPPED_WAITING);
    await settled();
    expect([await landed(1), ran, holds()]).toEqual([true, 0, true]);
    // Only a free lane lets it in, and then nothing holds the step.
    lane.end();
    await holder;
    const done = await b;
    expect([await landed(0), done, ran, holds()]).toEqual([true, 'b', 1, false]);
  });

  // 2026-10-27: the full run's niced load held room at 0 while every lane sat free, a median 10.7 min before 55 builds'
  // checks started. A free lane admits at once however busy the machine; only full lanes make a check wait.
  it('leaves a free lane silent and clears the row only after the task’s last parallel wait', async () => {
    {
      const s = stand();
      useCheckLane(s.queue);
      const row: string[] = [];
      const queued = async (count: number): Promise<void> => {
        await settled();
        expect([s.queue.state().waiting, row]).toEqual([count, ['checks waiting for room in the machine’s check queue']]);
      };
      await withCheckWaiting((line) => row.push(line), async () => {
        expect(await inLane('/free', () => Promise.resolve('done'))).toBe('done');
        expect(row).toEqual([]);
        const first = held();
        const second = held();
        const a = inLane('/a', first.run);
        const b = inLane('/b', second.run);
        const c = inLane('/c', () => Promise.resolve('third'));
        await queued(2);
        first.end();
        await a;
        await queued(1);
        second.end();
        expect(await Promise.all([b, c])).toEqual(['done', 'third']);
        expect([s.queue.state().waiting, row]).toEqual([0, ['checks waiting for room in the machine’s check queue', '']]);
      });
    }
  });

  it('is the daemon’s own with its store: a check that passed on a tree is not run again there', async () => {
    expect(await keepsReceipts()).toBe(false);
    ownCheckLane({ limits: { weighCheck: () => undefined }, store: freshStore() });
    expect(await keepsReceipts()).toBe(true);
  });

  // 2026-10-29: task checks ran 3.8, 8.0 and 10.2 min against 3 — each of a verifier's checks, one after another, waited
  // behind the progress watch's runs of every running worker. A verifier's check goes before them; a merge's before all.
  it('runs a waiting merge ahead of a verifier, and a verifier ahead of the progress watch, once the lane is back', async () => {
    const s = stand();
    expect(s.queue.state().limit).toBe(1);
    const first = held();
    const { a, b, bRan } = await aThenB(s, first.run);
    expect([bRan(), s.queue.state()]).toEqual([false, { taken: 1, waiting: 1, limit: 1 }]);
    const order: string[] = [];
    const ran = (name: string) => () => { order.push(name); return Promise.resolve(name); };
    const watch = inLane('/b', () => { expect(bRan()).toBe(true); return ran('watch')(); });
    const verifier = withCheckWaiting(() => undefined, () => inLane('/v', () => { expect(bRan()).toBe(false); return ran('verifier')(); }));
    const merge = mergeChecks(() => inLane('/b', () => { expect(bRan()).toBe(false); return ran('merge')(); }));
    await settled();
    expect(s.queue.state()).toEqual({ taken: 1, waiting: 4, limit: 1 });
    first.end();
    expect([await a, await b, await merge, await verifier, await watch, order, s.queue.state()]).toEqual(['done', 'b', 'merge', 'verifier', 'watch', ['merge', 'verifier', 'watch'], IDLE]);
  });

  // A check was held to two threads and a 2 GB heap on an idle machine, slower than the same command in a terminal.
  it.each([
    { beside: 'nothing', workers: 0, other: false, judged: true, threads: undefined },
    { beside: 'the worker it judges', workers: 1, other: false, judged: true, threads: undefined },
    { beside: 'a second worker', workers: 2, other: false, judged: true, threads: '2' },
    { beside: 'another checkout’s check', workers: 0, other: true, judged: true, threads: '2' },
    { beside: 'the worker it reads the progress of', workers: 1, other: false, judged: false, threads: '2' },
  ])('gives a check beside $beside the threads $threads', async ({ workers, other, judged, threads }) => {
    const limits = createFleet({ global: () => ({ workers: 6 }), machine: { totalBytes: 65_536 * MB, cores: 32 }, budget: (ceiling) => ceiling });
    const slots = createSemaphore(limits.caps), cwd = await tempDir(), beside = held();
    for (let n = 0; n < workers; n += 1) await slots.take(`w${String(n)}`, '/repo');
    ownCheckLane({ checks: checkQueue(() => 9), limits, slots, store: freshStore() }, join(cwd, 'checks-waiting'));
    const running = other ? inLane('/other', beside.run) : Promise.resolve('');
    await settled();
    const run = (): ReturnType<typeof runCheck> => runCheck(cwd, { file: '/bin/sh', args: ['-c', 'echo "[$GOMAXPROCS]"'] }, { ms: 60_000 });
    const ran = await (judged ? withCheckWaiting(() => undefined, run) : run());
    beside.end();
    await running;
    expect(ran.stdout).toBe(`[${threads ?? ''}]\n`);
  });

  it('gives a lane back when its check throws, and says the error to the caller', async () => {
    const { s, limits, slots } = await standReal();
    await slots.take('worker', '/a');
    expect(slots.bytes?.().reserved).toBe(200 * MB);
    await inLane('/a', () => {
      expect(slots.bytes?.().reserved).toBe(850 * MB);
      return Promise.resolve();
    });
    limits.weighCheck(700 * MB);
    const first = held();
    const a = inLane('/a', first.run);
    await settled();
    expect([slots.bytes?.().reserved, slots.state().taken]).toEqual([900 * MB, 1]);
    const stop = new AbortController();
    let cancelledRan = false;
    const cancelled = inLane('/b', () => { cancelledRan = true; return Promise.resolve(); }, stop.signal);
    stop.abort();
    await expect(cancelled).rejects.toThrow(STOPPED_WAITING);
    expect([cancelledRan, slots.bytes?.().reserved]).toEqual([false, 900 * MB]);
    let started = false;
    const next = slots.take('next', '/b').then(() => { started = true; });
    await settled();
    expect([started, slots.state().waiting]).toEqual([false, 1]);
    const thrown = inLane('/b', () => {
      expect(slots.bytes?.().reserved).toBe(1100 * MB);
      return Promise.reject(new Error('eslint ran out of heap'));
    });
    first.end();
    await a;
    await expect(thrown).rejects.toThrow('eslint ran out of heap');
    await next;
    expect([started, slots.bytes?.().reserved, s.queue.state().taken]).toEqual([true, 400 * MB, 0]);
    // A stop in the grant/continuation gap returns the lane without booking or running a check.
    const granted = new AbortController();
    const stopped = inLane('/a', () => { cancelledRan = true; return Promise.resolve(); }, granted.signal);
    granted.abort();
    await expect(stopped).rejects.toThrow(STOPPED_WAITING);
    expect([cancelledRan, slots.bytes?.().reserved]).toEqual([false, 400 * MB]);
    // Multiple check lanes book separately even when their combined weight exceeds the worker budget.
    limits.weighCheck(2000 * MB);
    const lanes = checkQueue(() => 5);
    useCheckLane(lanes, { reserve: slots.reserve, cost: () => limits.checkBytes() ?? 0, workers: () => 0 });
    const x = held();
    const y = held();
    const checks = [inLane('/a', x.run), inLane('/b', y.run)];
    await settled();
    expect([slots.bytes?.().reserved, slots.state().taken, lanes.state().taken]).toEqual([4400 * MB, 2, 2]);
    x.end();
    y.end();
    await Promise.all(checks);
    expect(slots.bytes?.().reserved).toBe(400 * MB);
  });

  it('says why a check with no sandbox could not be launched, as one that did not run', async () => {
    const opened = { terminal: terminalWith(), asYou: launchWith({ start: () => Promise.reject(new Error('no folder to ask in')) }) }, dir = await tempDir();
    const c = await command(dir, 'lint', { file: '/bin/sh', args: ['-c', 'touch ran'], opened });
    expect([c.ok, c.notChecked, c.evidence, readdirSync(dir)]).toEqual([false, true, 'did not run: no folder to ask in', []]);
  });

  // Review of #817: the take inside the run's catch read its rejection as the run's — no exit, no output — and the check
  // said 'did not run, saying nothing', the queue's own words dropped.
  it('says the queue’s error when a verifier check could not take a lane, and runs nothing', async () => {
    useCheckLane({ ...checkQueue(), take: () => Promise.reject(new Error('the daemon has gone')) });
    const dir = await tempDir();
    const c = await command(dir, 'lint', { file: '/bin/sh', args: ['-c', 'touch ran'] });
    expect([c.ok, c.notChecked, c.evidence, readdirSync(dir)]).toEqual([false, true, 'did not run: no lane in the machine’s check queue — the daemon has gone', []]);
  });

  it('takes a check stopped while it waits out of the line: it never runs, and holds no lane', async () => {
    const s = stand();
    const first = held();
    const stop = new AbortController();
    const { a, b, bRan } = await aThenB(s, first.run, stop.signal);
    stop.abort();
    await expect(b).rejects.toThrow(STOPPED_WAITING);
    expect([bRan(), s.queue.state()]).toEqual([false, { taken: 1, waiting: 0, limit: 1 }]);
    first.end();
    await a;
    expect(s.queue.state()).toEqual(IDLE);
  });

  // A process group is the machine's: none is made inside a seatbelt jail.
  // 2 of 14 full runs (2026-10-27/28) gave the next check the lane while the last one's group was still there: a 5 s
  // clock ran out after a handful of looks a loaded machine starved. The looks are counted, never the clock.
  it('waits for a killed group by its looks, not the clock, when each look comes late', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let looks = 0;
    vi.spyOn(time, 'sleep').mockImplementation(() => { vi.setSystemTime(Date.now() + 1000); return Promise.resolve(); });
    vi.spyOn(process, 'kill').mockImplementation((): true => { looks += 1; if (looks < 10) return true; throw new Error('ESRCH'); });
    try {
      await groupGone(4242);
      expect(looks).toBe(10);
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  onHost('stops a running check’s whole group, and gives its lane to the next only once that group is gone', async () => {
    const { s, cwd, slots, limits } = await standReal();
    limits.weighCheck(700 * MB);
    const stop = new AbortController();
    const a = runCheck(cwd, { file: '/bin/sh', args: ['-c', 'sleep 30 & echo $! > runner.pid; wait'] }, { ms: 60_000, signal: stop.signal });
    const pidFile = join(cwd, 'runner.pid');
    const runnerOf = (): number => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0);
    expect(await until(() => runnerOf() > 0, 10_000)).toBe(true);
    const runner = runnerOf();
    expect(slots.bytes?.().reserved).toBe(700 * MB);
    const b = inLane('/b', () => {
      expect(slots.bytes?.().reserved).toBe(700 * MB);
      return Promise.resolve(ended(runner));
    });
    await settled();
    expect(s.queue.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
    stop.abort();
    expect((await a).exit).toBeNull();
    expect(await b).toBe(true);
    expect([s.queue.state(), slots.bytes?.().reserved]).toEqual([IDLE, 0]);
    const timeout = await runCheck(cwd, { file: '/bin/sh', args: ['-c', 'sleep 30'] }, { ms: 100 });
    expect([timeout.timedOut, s.queue.state(), slots.bytes?.().reserved]).toEqual([true, IDLE, 0]);
  });

  // The case above went red on 2026-10-28 (#2463, #2496): the stop's SIGKILL took sh before it collected `sleep 30`, which
  // waited on launchd as a zombie. macOS fails a probe of a group left with only a zombie (EPERM), so the lane rightly
  // passed; signal 0 to the zombie's own pid still answers, and the case read the runner alive.
  onHost('reads a group left with only an unreaped zombie as gone, and that zombie as ended', async () => {
    // The child leads a group of its own and exits at once; perl never collects it, so it stays a zombie for 30 s.
    const parent = spawn('perl', ['-MPOSIX', '-e', '$| = 1; my $c = fork; if (!$c) { setpgid(0, 0); exit 0 } setpgid($c, $c); print "$c\\n"; sleep 30'], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const said: unknown[] = await once(parent.stdout, 'data');
      const zombie = Number(String(said[0]).trim());
      await groupGone(zombie);
      // Signal 0 still reaches it: the case asks about a zombie, not a pid already gone.
      expect([signalPid(zombie, 0), ended(zombie)]).toEqual([true, true]);
      const child = new ChildProcess();
      Object.defineProperty(child, 'pid', { value: zombie });
      await killGroup(child, 'SIGKILL');
    } finally { parent.kill('SIGKILL'); }
  });

  // Review of #818: a check settled only on 'close', so a process that left its group holding stdout kept the run
  // unsettled and the machine's one lane taken for good, every repo's checks queued behind it.
  onHost('settles a check whose escaped process keeps its pipe open, and gives its lane to the next', async () => {
    const { s, cwd } = await standReal();
    const pidFile = join(cwd, 'escaped.pid');
    const pidLine = (): string => existsSync(pidFile) ? readFileSync(pidFile, 'utf8') : '';
    // Keep the shell alive until its child has escaped and published a complete PID line, even under load.
    const escaped = `perl -MPOSIX -e 'exit if fork; POSIX::setsid(); $| = 1; print "$$\\n"; open my $pid, ">", "escaped.pid" or die $!; print $pid "$$\\n"; close $pid; sleep 30'; while [ ! -s escaped.pid ]; do sleep 0.05; done`;
    const running = runCheck(cwd, { file: '/bin/sh', args: ['-c', escaped] }, { ms: 60_000 });
    expect(await until(() => /^\d+\n$/u.test(pidLine()), 10_000)).toBe(true);
    const pid = Number(pidLine().trim());
    expect(pid).toBeGreaterThan(1);
    const ran = await running;
    signalPid(pid, 'SIGKILL');
    expect([ran.exit, s.queue.state()]).toEqual([0, IDLE]);
  });

  // The process table is the machine's: a jail lists only itself.
  // #1514 (2026-10-23): the worker's server read the `$PORT` its brief names; the gate ran its tests with none, and they threw.
  onHost('gives a check a free $PORT of Briefy’s own, as its worker had', async () => {
    const { cwd } = await standReal();
    const ran = await runCheck(cwd, { file: '/bin/sh', args: ['-c', 'echo "$PORT"'] }, { ms: 60_000 });
    expect(Number(ran.stdout.trim())).toBeGreaterThan(21255);
  });

  onHost('weighs a check’s whole tree while it runs, its runner under sh and all, and books its peak', async () => {
    const weighed: number[] = [];
    weighChecksInto((bytes) => { weighed.push(bytes); });
    const cwd = await tempDir();
    // Random bytes resist macOS memory compression, keeping the runner's 200 MB visible beside sh's small weight.
    // Filled once, macOS can page them out within a second (S260), so the runner fills them again every 200 ms
    // until its 2.5 s hold ends: any weigh inside the hold sees them resident.
    const runner = `"${process.execPath}" -e "const { randomFillSync } = require('node:crypto'); const held = randomFillSync(Buffer.alloc(200e6)); const touch = setInterval(() => randomFillSync(held), 200); setTimeout(() => clearInterval(touch), 2500)"`;
    const ran = await runCheck(cwd, { file: '/bin/sh', args: ['-c', `${runner}; true`] }, { ms: 60_000 });
    expect(ran.exit).toBe(0);
    expect(ran.peakBytes).toBeGreaterThan(200e6);
    expect(weighed).toEqual([ran.peakBytes]);
  });
});
