// Main is never red for long (`main-watch.ts`): every new tip checked with the repo's own checks, jailed; red is one
// heal task on full-auto, including shadow, and said on every other dial.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { parseBriefLine } from '../core/intent.js';
import { err, ok } from '../core/result.js';
import { commitFiles, fixtureRepo, gitSync } from '../workers/fixture.js';
import { bootHarness, held } from './fixture.js';
import { fakeDone } from './completion-fixture.js';
import { isHealLine, watchMain } from './main-watch.js';
import type { Profile } from './modes.js';
import { bareOrigin } from './task-fixture.js';
import type { Check } from './verify.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import * as checks from './checks.js';
import * as mergeAfter from './merge-after.js';
import * as checkLane from './check-lane.js';
import { printedFailure } from './check-words.js';
import * as redAlone from './red-alone.js';
import * as results from './results.js';
import * as slowChecks from './slow-checks.js';
import * as daemonGit from '../workers/daemon-git.js';
import * as mainWatch from './main-watch.js';
import { readTip } from './main-tip.js';
import { createPrRoad } from './pr-auto.js';
import { exportGateVerdict } from '../../scripts/gate-verdict.mjs';
import { claimIncident, markOf, signaturesOf } from './root-cause.js';
// onHost cases (from main's #523) need a real nested check, which a jail refuses (S168): they skip inside the jail and run on the host.

vi.mock('node:os', { spy: true });
/** The fetches of the tip run in this process: the daemon reads its tip on the jobs thread, which loads its own git. */
const onLoop = vi.hoisted(() => ({ fetches: 0 }));
vi.mock('../core/git-output.js', async (load) => (await import('../core/git-fixture.js')).gitCounted(load<typeof import('../core/git-output.js')>, (args) => { if (args[0] === 'fetch') onLoop.fetches += 1; }));

const darwin = process.platform === 'darwin';

/** A repo with these files, then `pushed` committed on its main and pushed to its origin. */
const pushedMain = async (files: Readonly<Record<string, string>>, pushed: Readonly<Record<string, string>>): Promise<string> => {
  const repo = await fixtureRepo(files, 'base');
  bareOrigin(repo);
  const branch = gitSync(repo, ['symbolic-ref', '--short', 'HEAD']);
  await commitFiles(repo, pushed, 'a push');
  gitSync(repo, ['push', '-q', 'origin', branch]);
  gitSync(repo, ['remote', 'set-head', 'origin', branch]);
  return repo;
};

/** A repo whose check fails once `bad` exists, with `bad` pushed to its main. */
const redMain = (): Promise<string> => pushedMain({ '.briefy.json': '{"checks":[{"name":"clean","run":"test ! -f bad"}]}\n', 'README.md': 'x\n' }, { bad: 'x\n' });

const NODE_TESTS = { '.briefy.json': '{"checks":[{"name":"test","run":"node --test"}]}\n', 'package.json': '{"type":"module"}\n', '.gitignore': 'shared.txt\n' };
/** A test that writes one shared file, waits, and reads its own word back: alone it holds, beside its twin it cannot. */
const racing = (word: string): string =>
  `import { readFileSync, writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('keeps its word', async () => { writeFileSync('shared.txt', '${word}'); await new Promise((r) => setTimeout(r, 400)); assert.equal(readFileSync('shared.txt', 'utf8'), '${word}'); });\n`;
const FAILS = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('adds', () => assert.equal(1 + 1, 3));\n";

const looked = async (repo: string, dial: Profile): Promise<{ readonly h: ReturnType<typeof bootHarness>; readonly started: { id: string; from: string }[] }> => {
  const h = bootHarness();
  const started: { id: string; from: string }[] = [];
  const main = watchMain({ cwd: repo, store: h.store, bus: h.bus, start: (id, _line, _mode, o) => started.push({ id, from: o?.from ?? '' }), dial: () => dial, publishes: () => Promise.resolve(true), everyMs: 3_600_000 });
  await main.tick();
  await main.tick();
  main.stop();
  return { h, started };
};

/** What the watch said last, in its own words. */
const lastSaid = (seen: readonly Stamped[]): string => seen.filter((e): e is Extract<Stamped, { type: 'task.alert' }> => e.type === 'task.alert').at(-1)?.detail ?? '';

/** A main red with its suite and green alone, looked at on full-auto: nothing is filed, and it is said. */
const nothingFiled = async (repo: string): Promise<void> => {
  const { h, started } = await looked(repo, 'full-auto');
  expect(started).toEqual([]);
  expect(lastSaid(h.seen)).toContain('green alone');
};

describe('a main gone red', () => {
  // Starts a sandbox to run the check: macOS refuses one inside the check sandbox, where it runs nothing (S168), so this
  // red runs on the host only.
  onHost('is healed on full-auto: one task, from the red tip, once however many looks — its tip read off the loop', async () => {
    const repo = await redMain();
    const fetched = onLoop.fetches;
    const { h, started } = await looked(repo, 'full-auto');
    expect(onLoop.fetches - fetched).toBe(0);
    expect(started).toEqual([{ id: '1', from: gitSync(repo, ['rev-parse', 'HEAD']) }]);
    const rows = h.store.tasks();
    expect(rows.ok && rows.value[0]?.brief).toContain('is red at');
    expect(lastSaid(h.seen)).toContain('healing it in #1');
  });

  // #184, 2026-10-13: nine heals of ten were for tests red in a loaded suite and green alone (the owner's rule 9.5).
  // Starts a sandbox to run the check: macOS refuses one inside the check sandbox, so this runs on the host only.
  it.runIf(darwin && !insideJail())('red with the suite and green alone: nothing is filed, and it is said', async () => {
    await nothingFiled(await pushedMain(NODE_TESTS, { 'src/a.test.js': racing('a'), 'src/b.test.js': racing('b') }));
  }, 60_000);

  // Starts a sandbox to run the check: macOS refuses one inside the check sandbox, so this runs on the host only.
  it.runIf(darwin && !insideJail())('red even alone: the heal names every failing file and the command that runs only them', async () => {
    const { h, started } = await looked(await pushedMain(NODE_TESTS, { 'src/a.test.js': FAILS }), 'full-auto');
    expect(started).toHaveLength(1);
    const rows = h.store.tasks();
    const brief = rows.ok ? (rows.value[0]?.brief ?? '') : '';
    expect(brief).toMatch(/^Fix main: it is red at /u);
    // …and the queue knows it for a heal by the same words (S58).
    expect(isHealLine(brief)).toBe(true);
    expect(brief).toContain("Run only them: `node --test 'src/a.test.js'`");
  }, 60_000);

  /** A main red with its suite, whose check runs `alone` where it is handed files. */
  const aloneSays = (alone: string): Promise<string> =>
    pushedMain({ ...NODE_TESTS, '.briefy.json': '{"checks":[{"name":"test","run":"sh t.sh"}]}\n', 't.sh': `if [ $# -eq 0 ]; then exec node --test; fi\n${alone}\n` }, { 'src/a.test.js': FAILS });

  // S156, 2026-10-16: a run alone that counted no test did not load, and its exit 0 is no green.
  it.runIf(darwin && !insideJail())('green alone with no test counted: still red, and healed', async () => {
    const { started } = await looked(await aloneSays('exit 0'), 'full-auto');
    expect(started).toHaveLength(1);
  }, 60_000);

  // Task #471's review: playwright's count is in no dialect read here, and its green alone is green all the same.
  it.runIf(darwin && !insideJail())('green alone in a count no dialect here reads: nothing is filed', async () => {
    await nothingFiled(await aloneSays("echo '  3 passed (2s)'; exit 0"));
  }, 60_000);

  // Starts a sandbox to run the check: macOS refuses one inside the check sandbox, where it runs nothing (S168), so this
  // red runs on the host only.
  onHost('is said on every other dial, and nothing is filed', async () => {
    const { h, started } = await looked(await redMain(), 'auto-edits');
    expect(started).toEqual([]);
    expect(lastSaid(h.seen)).toContain('clean failed');
  });
});

const TIP = 'a'.repeat(40);
const alerts = (seen: readonly Stamped[], taskId?: string): readonly string[] =>
  seen.flatMap((e) => (e.type === 'task.alert' && (taskId === undefined || e.taskId === taskId) ? [e.detail] : []));
const TREE = 'b'.repeat(40);
const SLOW = { name: 'full', verdict: 'verdicts/{tree}.json' };
const pending = { ...SLOW, tree: TREE, path: `verdicts/${TREE}.json`, status: 'pending' as const, evidence: 'No verdict published for this tree' };

/** Observe without a process, account or nested sandbox; unexpected git commands fail the test. */
const observing = (dial: Profile = 'full-auto', h = bootHarness()) => {
  vi.spyOn(daemonGit, 'defaultBranch').mockResolvedValue('main');
  vi.spyOn(results, 'git').mockImplementation((_cwd, args) => {
    if (args[0] === 'fetch') return Promise.resolve(ok(''));
    if (args[0] === 'rev-parse') return Promise.resolve(ok(args[1] === `${TIP}^{tree}` ? TREE : TIP));
    if (args[0] === 'log') return Promise.resolve(ok('a push'));
    if (args[0] === 'for-each-ref') return Promise.resolve(ok(''));
    if (args[0] === 'config') return Promise.resolve(ok('https://github.com/example/repo.git'));
    throw new Error(`Unexpected git command: ${args.join(' ')}`);
  });
  vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ checks: [{ name: 'test', run: 'never execute this' }], slowChecks: [SLOW], source: 'declared', note: 'declared' });
  const fast = vi.spyOn(mergeAfter, 'ranIn').mockResolvedValue([{ name: 'test', ok: true, evidence: 'scoped check passed' }]);
  const alone = vi.spyOn(redAlone, 'stillRed').mockResolvedValue([]);
  const slow = vi.spyOn(slowChecks, 'readSlowCheck').mockResolvedValue(ok(pending));
  const started = vi.fn();
  // The tip read here, in this process, where the spies above are: the daemon reads it on the jobs thread.
  const main = watchMain({ cwd: '.', store: h.store, bus: h.bus, start: started, dial: () => dial, publishes: () => Promise.resolve(true), everyMs: 3_600_000, read: (ask) => readTip(ask).then(ok) });
  main.stop();
  const tick = async (times = 1): Promise<void> => {
    for (let i = 0; i < times; i += 1) await main.tick();
  };
  return { h, tick, fast, alone, slow, started };
};

const counts = (w: ReturnType<typeof observing>) => ({
  fast: w.fast.mock.calls.length, slow: w.slow.mock.calls.length,
  alone: w.alone.mock.calls.length, started: w.started.mock.calls.length,
});
/** What one red commit healed once leaves counted: its scoped run and its run alone once each, the slow verdict read
 *  three times, one heal started. */
const ONE_HEAL = { fast: 1, slow: 3, alone: 1, started: 1 };

/** What each row filed asks for, as its brief says it. */
const askedOf = (w: ReturnType<typeof observing>): readonly string[] => {
  const rows = w.h.store.tasks();
  if (!rows.ok) throw rows.error;
  return rows.value.map((r) => parseBriefLine(r.brief).task);
};

/** End a heal with durable completion evidence before the next observation. */
const endHeal = (h: ReturnType<typeof bootHarness>, id: string, state: 'done' | 'failed' = 'done'): void => {
  expect((state === 'done' ? fakeDone(h.store, id) : h.store.updateTask(id, { state })).ok).toBe(true);
  expect(h.store.task(id)).toMatchObject({ ok: true, value: { state } });
};

/** A later heal keeps the slow isolation evidence without repeating the earlier fast failure. */
const expectLateSlowHeal = (h: ReturnType<typeof bootHarness>, evidence: string): void => {
  const rows = h.store.tasks();
  const late = rows.ok ? rows.value[1]?.brief : '';
  expect(late).toContain(evidence);
  expect(late).not.toContain('Scoped failure');
};

/** Saved host evidence, including a signal during an isolation rerun whose main log and evals never finished. */
const savedFull = async (state: string, o: { readonly live: boolean; readonly failure: string }): Promise<string> => {
  const log = join(state, `logs/full-12345678.log${o.failure === 'signal' && o.live ? '.alone' : ''}`);
  await mkdir(join(state, 'logs'));
  const evidence = o.failure === 'signal'
    ? `gate: check killed by signal 9\ngate: test files started but unfinished (as shown in log):\nsrc/host.test.ts\n${Array.from({ length: 100 }, (_, i) => `src/unfinished-${String(i)}.test.ts`).join('\n')}`
    : `gate: waited 0s for load 0.5 below half of 10 cores\ngate: still red alone (${log}.alone): src/host.test.ts`;
  await writeFile(log, `${evidence}\n`);
  if (o.failure === 'isolated') {
    await writeFile(`${log}.evals`, 'CI evals passed\n');
    await writeFile(`${log}.alone`, ' FAIL  src/host.test.ts > host > holds\nAssertionError: expected 1 to be 2 // Object.is equality\n ❯ src/host.test.ts:9:15\n');
    await writeFile(`${log}.still`, 'src/host.test.ts\n');
  }
  await writeFile(join(state, 'full'), `${TREE} 12345678 2026-10-22 01:07 red ${o.failure === 'signal' ? 'check killed by signal 9' : 'src/host.test.ts'} (${log})\n`);
  // A hundred unfinished files overflow the brief's evidence: its first lines are kept, the rest is said to be left out.
  return o.failure === 'signal' ? evidence.split('\n').slice(0, 3).join('\n')
    : `Isolation confirmed: src/host.test.ts\nIsolation logs: ${log}.alone, ${log}.still\nFailures, as the isolation logs say them:\nFAIL  src/host.test.ts > host > holds\n  AssertionError: expected 1 to be 2 // Object.is equality\n  ❯ src/host.test.ts:9:15`;
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('slow observations of main', () => {
  it('keeps missing, unreadable and pending verdicts unresolved after fast checks settle, then caches green', async () => {
    const w = observing();
    w.slow.mockResolvedValueOnce(ok(pending))
      .mockResolvedValueOnce(err('full verdict: identity mismatch'))
      .mockResolvedValueOnce(ok({ ...pending, evidence: 'Full run queued' }))
      .mockResolvedValue(ok({ ...pending, status: 'green', evidence: 'CI eval and host-only cases passed' }));
    await w.tick();
    expect(w.slow).toHaveBeenCalledWith('.', SLOW, TREE);
    await w.tick();
    expect(lastSaid(w.h.seen)).toContain('full verdict: identity mismatch');
    await w.tick();
    expect(w.started).not.toHaveBeenCalled();
    await w.tick(2);
    expect(counts(w)).toEqual({ fast: 1, slow: 4, alone: 0, started: 0 });
  });

  it.each([
    { live: false, failure: 'isolated' }, { live: false, failure: 'signal' },
    { live: true, failure: 'isolated' }, { live: true, failure: 'signal' },
  ])('heals a saved $failure full run once, including after restart (live: $live)', async ({ live, failure }) => {
    const declaration = readFileSync(new URL('../../.briefy.json', import.meta.url), 'utf8');
    const declared = checks.declaredChecks;
    const read = slowChecks.readSlowCheck;
    const w = observing();
    w.fast.mockResolvedValue([{ name: 'test', ok: false, evidence: 'Red with the suite', failing: ['src/load.test.ts'] }]);
    vi.mocked(checks.declaredChecks).mockImplementation(declared);
    // The declaration is read with `git show <ref>:.briefy.json` (`checks.ts declaredChecks`): answered with this repo's own,
    // every other git call passed through.
    const git = daemonGit.daemonGit;
    vi.spyOn(daemonGit, 'daemonGit').mockImplementation((path, args, io) =>
      args[0] === 'show' && (args[1] ?? '').endsWith(':.briefy.json') ? Promise.resolve(ok(declaration)) : git(path, args, io));
    w.slow.mockImplementation(read);
    const root = await mkdtemp(join(process.cwd(), '.main-watch-'));
    vi.spyOn(os, 'homedir').mockReturnValue(root);
    const real = mainWatch.watchMain;
    const watching = vi.spyOn(mainWatch, 'watchMain').mockImplementation((d) => real({ ...d, read: (ask) => readTip(ask).then(ok) }));
    const road = () => createPrRoad({ ...w.h, cwd: '.', start: w.started, dial: () => 'full-auto', auto: () => live, gh: () => Promise.resolve(ok('')), everyMs: 3_600_000 });
    let pr = road();
    const tick = async (): Promise<void> => {
      const main = watching.mock.results.at(-1);
      if (main?.type !== 'return') throw new Error('Main watch was not constructed');
      await main.value.tick();
    };
    try {
      await tick();
      expect(w.slow).toHaveBeenCalledWith('.', { name: 'full', verdict: '~/.local/state/briefy-gate/verdicts/{tree}.json' }, TREE);
      expect(await w.slow.mock.results[0]?.value).toMatchObject({ ok: true, value: { status: 'pending' } });
      expect(w.started).not.toHaveBeenCalled();
      const dir = join(root, '.local/state/briefy-gate/verdicts');
      const path = join(dir, `${TREE}.json`);
      await mkdir(dir, { recursive: true });
      await writeFile(path, '{');
      await tick();
      expect(lastSaid(w.h.seen)).toContain('invalid JSON');
      expect(w.started).not.toHaveBeenCalled();
      const state = join(root, '.local/state/briefy-gate');
      const evidence = await savedFull(state, { failure, live });
      const verdict = await exportGateVerdict(state, TREE);
      expect(verdict).toMatchObject({ ok: true, value: { status: 'red' } });
      await tick();
      await tick();
      expect(w.started.mock.calls[0]?.[3]).toEqual({ from: TIP });
      const rows = w.h.store.tasks();
      const brief = rows.ok ? parseBriefLine(rows.value[0]?.brief ?? '').task : '';
      expect(brief).toContain(evidence);
      expect(brief).not.toContain('src/load.test.ts');
      if (failure === 'signal') {
        expect(brief).not.toContain('confirmed in isolation');
        expect(brief).toMatch(/\n… clipped to fit the heal's brief: \d+ more line\(s\) left out; only the host logs hold them whole/u);
      }
      expect(brief).toContain(path);
      expect(brief).toContain('do not rerun this check');
      expect(brief).toContain('That verdict and the log paths in it are host-only proof, not for you to read');
      expect(lastSaid(w.h.seen)).toContain('healing it in #1');
      expect(counts(w)).toEqual(ONE_HEAL);
      const executable = w.fast.mock.calls[0]?.[2].checks.map((c) => c.name);
      expect(executable).toEqual(expect.arrayContaining(['test', 'lint', 'typecheck']));
      expect(executable).not.toContain('full');
      await pr.stop();
      pr = road();
      await tick();
      await tick();
      expect(w.started).toHaveBeenCalledTimes(1);
      expect(w.h.store.tasks()).toMatchObject({ ok: true, value: [{ id: '1' }] });
      // The restarted watch took this red as #1's, so #1 ending files no second heal for it.
      endHeal(w.h, '1');
      await tick();
      expect(w.started).toHaveBeenCalledTimes(1);
    } finally {
      await pr.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps green quiet and reports confirmed slow reds with evidence once on every other dial', async () => {
    for (const dial of ['manual', 'auto-edits', 'plan'] as const) {
      for (const status of ['green', 'red'] as const) {
        const w = observing(dial);
        const evidence = `Post-push CI eval and host-only cases ${status}; isolation complete`;
        w.slow.mockResolvedValue(ok({ ...pending, status, evidence }));
        await w.tick(2);
        const alerts = w.h.seen.filter((e) => e.type === 'task.alert');
        if (status === 'red') {
          expect(alerts).toHaveLength(1);
          expect(lastSaid(w.h.seen)).toContain('full failed');
          expect(lastSaid(w.h.seen)).toContain(evidence);
        } else expect(alerts).toEqual([]);
        expect(counts(w)).toEqual({ fast: 1, slow: 1, alone: 0, started: 0 });
        vi.restoreAllMocks();
      }
    }
  });

  it('observes a slow-only declaration without executable checks and reports unusable declarations', async () => {
    const w = observing();
    vi.mocked(checks.declaredChecks).mockResolvedValue({ checks: [], slowChecks: [SLOW], source: 'declared', note: 'declares no checks' });
    await w.tick();
    expect(w.started).not.toHaveBeenCalled();
    w.slow.mockResolvedValue(ok({ ...pending, status: 'red', evidence: 'Host-only failure confirmed alone' }));
    await w.tick(2);
    expect(counts(w)).toEqual({ fast: 0, slow: 2, alone: 0, started: 1 });

    vi.restoreAllMocks();
    const refused = observing();
    vi.mocked(checks.declaredChecks).mockResolvedValue({ checks: [], source: 'malformed', note: 'slowChecks entries need a name and a verdict path' });
    await refused.tick(2);
    expect(lastSaid(refused.h.seen)).toContain('slowChecks entries need a name and a verdict path');
    expect(refused.h.seen.filter((e) => e.type === 'task.alert')).toHaveLength(1);
    expect(counts(refused)).toEqual({ fast: 0, slow: 0, alone: 0, started: 0 });
  });

  it.each(['done', 'failed'] as const)('recognizes a formatted active heal across restart, then handles a late slow red after it is %s', async (state) => {
    const w = observing();
    w.fast.mockResolvedValue([{ name: 'test', ok: false, evidence: 'Scoped failure (10ms)' }]);
    await w.tick();
    expect(w.started).toHaveBeenCalledTimes(1);
    const active = w.h.store.task('1');
    if (!active.ok || active.value === null) throw new Error('missing active heal');
    expect(w.h.store.updateTask('1', { brief: `## Task\n${active.value.brief}` }).ok).toBe(true);

    vi.restoreAllMocks();
    const restarted = observing('full-auto', w.h);
    restarted.fast.mockResolvedValue([{ name: 'test', ok: false, evidence: 'Scoped failure (20ms)' }]);
    await restarted.tick();
    expect(restarted.started).not.toHaveBeenCalled();
    endHeal(w.h, '1', state);
    await restarted.tick();
    expect(counts(restarted)).toEqual({ fast: 1, slow: 2, alone: 0, started: 0 });

    const evidence = 'Late post-push CI eval and host-only failure confirmed in isolation';
    restarted.slow.mockResolvedValue(ok({ ...pending, status: 'red', evidence }));
    await restarted.tick(2);
    expectLateSlowHeal(w.h, evidence);
    expect(counts(restarted)).toEqual({ fast: 1, slow: 3, alone: 0, started: 1 });
  });

  it('retains a late slow red during an active heal and a filing error, then handles it once without rerunning', async () => {
    const w = observing();
    w.fast.mockResolvedValue([{ name: 'test', ok: false, evidence: 'Scoped failure' }]);
    await w.tick();
    expect(w.started).toHaveBeenCalledTimes(1);
    const evidence = 'Late host-only failure confirmed in isolation';
    w.slow.mockResolvedValue(ok({ ...pending, status: 'red', evidence }));
    await w.tick(2);
    expect(w.started).toHaveBeenCalledTimes(1);
    endHeal(w.h, '1');

    const filing = vi.spyOn(w.h.store, 'addTask').mockReturnValueOnce(err(new Error('heal queue unavailable')));
    await w.tick();
    expect(filing).toHaveBeenCalledTimes(1);
    expect(lastSaid(w.h.seen)).toContain('heal queue unavailable');
    await w.tick();
    expect(w.started).toHaveBeenCalledTimes(2);
    expectLateSlowHeal(w.h, evidence);
    endHeal(w.h, '2');
    await w.tick();
    expect(counts(w)).toEqual({ fast: 1, slow: 2, alone: 0, started: 2 });
  });

  // Review of #1378 (S259): a task found src/a.test.ts red on its base and filed its heal while the watch was reading
  // main's red tip. The watch leaves that file to that heal, says so, and files only the file nobody heals.
  it('leaves a red test file to the heal not yet ended that names it, even one filed while it reads the tip', async () => {
    const w = observing();
    w.fast.mockResolvedValue([{ name: 'test', ok: false, evidence: 'Red with the suite', failing: ['src/a.test.ts', 'src/b.test.ts'] }]);
    w.alone.mockResolvedValue(['src/a.test.ts', 'src/b.test.ts']);
    const taskStarted = vi.fn();
    const read = vi.mocked(results.git).getMockImplementation();
    let filed = false;
    vi.mocked(results.git).mockImplementation((cwd, args) => {
      if (args[0] === 'log' && !filed) {
        filed = true;
        mainWatch.fileHeal({ ...w.h, cwd: '.', start: taskStarted }, { branch: 'main', sha: 'c'.repeat(40), subject: 'a task', red: [{ name: 'test', evidence: 'red on the base too', alone: { files: ['src/a.test.ts'], run: 'npm test' } }] });
      }
      return read === undefined ? Promise.resolve(ok('')) : read(cwd, args);
    });
    await w.tick(2);
    expect(taskStarted).toHaveBeenCalledTimes(1);
    expect(counts(w)).toEqual({ fast: 1, slow: 2, alone: 1, started: 1 });
    expect([mainWatch.healerOf(w.h.store, 'src/a.test.ts'), mainWatch.healerOf(w.h.store, 'src/b.test.ts')]).toEqual(['1', '2']);
    const watched = w.h.store.task('2');
    expect(watched.ok && parseBriefLine(watched.value?.brief ?? '').task.split('\n')).not.toContain('src/a.test.ts');
    expect(lastSaid(w.h.seen)).toBe(`main went red at ${TIP.slice(0, 8)} (test) — healing it in #2, on the day’s budget alone, as no request found it; #1 already heals src/a.test.ts`);
  });

  it('retains an unmatched alone-red file through a filing error', async () => {
    const w = observing();
    const missing = 'src/unmatched.test.ts';
    w.fast.mockResolvedValue([{ name: 'test', ok: false, failing: [missing], evidence: 'FAIL src/a.test.ts\nError: truncated evidence' }]);
    w.alone.mockResolvedValue([missing]);
    vi.spyOn(w.h.store, 'addTask').mockReturnValueOnce(err(new Error('unmatched heal unavailable')));
    await w.tick();
    expect(lastSaid(w.h.seen)).toContain('unmatched heal unavailable');
    expect(mainWatch.healerOf(w.h.store, missing)).toBeNull();
    await w.tick(2);
    expect(mainWatch.healerOf(w.h.store, missing)).toBe('1');
    const task = w.h.store.task('1');
    expect(task.ok && parseBriefLine(task.value?.brief ?? '').task).toContain(`Run only them: \`never execute this '${missing}'\``);
    expect(counts(w)).toEqual(ONE_HEAL);
  });

  it('names an unmatched alone-red file in the red commit’s one heal beside a matched one', async () => {
    const w = observing();
    const missing = 'src/unmatched.test.ts';
    const files = ['src/a.test.ts', missing];
    w.fast.mockResolvedValue([{ name: 'test', ok: false, failing: files, evidence: 'FAIL src/a.test.ts\nError: truncated evidence' }]);
    w.alone.mockResolvedValue(files);
    await w.tick(3);
    expect([mainWatch.healerOf(w.h.store, 'src/a.test.ts'), mainWatch.healerOf(w.h.store, missing)]).toEqual(['1', '1']);
    expect(counts(w)).toEqual(ONE_HEAL);
  });

  it('keeps one main repair for six affected files through restart, naming another cause in that run in the same heal', async () => {
    const w = observing();
    const files = ['a', 'b', 'c', 'd', 'e', 'f'].map((file) => `src/${file}.test.ts`);
    const shared = `${files.map((file) => `FAIL ${file}`).join('\n')}\nError: setup crashed\n ❯ setup src/setup.ts:8:1`;
    const independent = 'FAIL src/a.test.ts\nError: setup crashed\n ❯ other src/schema.ts:8:1';
    w.fast.mockResolvedValue([{ name: 'test', ok: false, failing: files, evidence: `${shared}\n${independent}` }]);
    w.alone.mockResolvedValue(files);
    await w.tick();
    // One red commit, one open fixer: the heal names both causes.
    expect(w.started).toHaveBeenCalledTimes(1);
    expect(askedOf(w)).toEqual([
      expect.stringMatching(/❯ setup src\/setup\.ts:8:1[\s\S]*❯ other src\/schema\.ts:8:1/u),
    ]);
    const remaining = 'src/b.test.ts';
    vi.restoreAllMocks();
    const restarted = observing('full-auto', w.h);
    restarted.alone.mockResolvedValue([remaining]);
    restarted.fast.mockResolvedValue([{ name: 'test', ok: false, failing: [remaining], evidence: shared }]);
    await restarted.tick();
    expect(restarted.started).not.toHaveBeenCalled();
  });
});

// 2026-12-04: #4856 and #4857 were filed for c7a939b2 three minutes apart. Its test cause was held by an incident claim
// still pending, so the look kept its reds and tried again; `dup` names no file, so nothing saw #4856 already had it.
describe('one red commit', () => {
  it('gets one open heal, naming every red, however many looks retry a cause still claimed elsewhere', async () => {
    const w = observing();
    const evidence = 'FAIL src/a.test.ts\nError: setup crashed\n ❯ setup src/setup.ts:8:1';
    const signature = signaturesOf({ type: 'task.alert', kind: 'queue-out', taskId: '9', detail: 'red', why: evidence, seq: 1, at: 0, repo: '' })[0] ?? '';
    const filing = held('repair pending');
    const claim = claimIncident({ ...w.h, file: filing.call }, { signature, line: 'Repair setup' });
    vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ checks: [{ name: 'test', run: 'never execute this' }, { name: 'dup', run: 'never execute this' }], slowChecks: [SLOW], source: 'declared', note: 'declared' });
    w.fast.mockResolvedValue([
      { name: 'test', ok: false, failing: ['src/a.test.ts'], evidence },
      { name: 'dup', ok: false, evidence: 'Found 12 clones.' },
    ]);
    w.alone.mockResolvedValue(['src/a.test.ts']);
    await w.tick(3);
    expect(w.started).toHaveBeenCalledTimes(1);
    const asked = askedOf(w);
    expect(asked).toHaveLength(1);
    expect(asked[0] ?? '').toMatch(/`test` fails[\s\S]*`dup` fails/u);
    filing.land();
    await claim;
  });
});

// The plan's rules for a heal, kept in code (2026-11-16 audit): a red a failed heal tried is not healed again until its
// evidence changes; a red the jail made is an environment limit, never a heal; a heal the watch files alone is on no request.
// 2026-11-24: #4809 was filed for a suite killed at its 5 minutes with nothing failed, on a Mac at load 450.
describe('a check that only ran out of time', () => {
  const QUIET = '2026-11-24T08:17:48.814Z attach /tmp/briefy-f7fYBn · first seen, marked\nbriefy-test-ran src/core/error-words.test.ts\n ✓ src/a.test.ts (3 tests) fails closed 20ms';
  const WRONG = 'AssertionError: expected 1 to be 2';
  const CASE = ' FAIL  src/a.test.ts > adds\nError: Test timed out in 120000ms.';
  type Run = { readonly said: string; readonly ended?: true };
  const unknown = (tip: string): string => `main at ${tip.slice(0, 8)}: \`test\` ran out of time twice and printed no failure — not known, neither red nor green, so nothing is filed for it. A hang may be the bug: if a later tip says the same, run it yourself, or give it more minutes in .briefy.json`;
  /** The check run twice, as `ranIn` runs a red one: killed at its cap, or ended red. The second run is its verdict. */
  const twice = (w: ReturnType<typeof observing>, ...runs: readonly Run[]): void => {
    w.fast.mockImplementation((_git, _repo, o) => {
      for (const { said, ended } of runs) o.timed?.('test', { exit: ended ? 1 : null, stdout: said, stderr: '', timedOut: ended !== true, peakBytes: 0, ranMs: 1 });
      const last = runs.at(-1);
      return Promise.resolve([{ name: 'test', ok: false, evidence: last?.said ?? '', ...(last?.ended === true ? {} : { timedOut: true }) }]);
    });
  };

  it.each(['full-auto', 'auto-edits'] as const)('is said at each new tip, files nothing and is run no more on %s', async (dial) => {
    const w = observing(dial);
    const next = 'c'.repeat(TIP.length);
    twice(w, { said: QUIET }, { said: QUIET });
    await w.tick(4);
    expect(counts(w)).toMatchObject({ fast: 1, alone: 0, started: 0 });
    const read = vi.mocked(results.git).getMockImplementation();
    vi.mocked(results.git).mockImplementation((cwd, args) => (args[0] === 'rev-parse' || read === undefined ? Promise.resolve(ok(next)) : read(cwd, args)));
    await w.tick(2);
    expect(counts(w)).toMatchObject({ fast: 2, alone: 0, started: 0 });
    expect(alerts(w.h.seen)).toEqual([unknown(TIP), unknown(next)]);
  });

  it.each([
    { how: 'its first run printed a failure', runs: [{ said: WRONG }, { said: QUIET }] },
    { how: 'its second run did', runs: [{ said: QUIET }, { said: WRONG }] },
    { how: 'its first run ended red', runs: [{ said: WRONG, ended: true as const }, { said: QUIET }] },
    { how: 'its second run ended red, saying nothing', runs: [{ said: QUIET }, { said: '', ended: true as const }] },
    { how: 'a case of it timed out', runs: [{ said: CASE, ended: true as const }, { said: CASE, ended: true as const }] },
    { how: 'it was run once', runs: [{ said: QUIET }] },
  ])('is red where $how', async ({ runs }) => {
    const w = observing();
    twice(w, ...runs);
    await w.tick(2);
    expect(counts(w)).toMatchObject({ fast: 1, started: 1 });
  });

  it.each([
    '✖ adds (3.1ms)', WRONG, 'src/a.ts(3,7): error TS2322: wrong', 'AssertionError: expected { a: 1,', 'tests/test_a.py ..F.                  [ 40%]', '.E.', 'FAILED tests/test_a.py::test_adds', '  1) adds', '  ․․!․', '  ✘  1 [chromium] › a.spec.ts:3:1 › adds (2s)', '··F·',
    '  ✕ adds (3 ms)', '--- FAIL: TestAdd (0.00s)', 'test adds ... FAILED', "thread 'adds' panicked at src/a.rs:3", 'not ok 1 - adds', 'briefy-test-setup src/a.test.ts', CASE, ' ❯ src/a.test.ts:3:7', 'Segmentation fault: 11', 'Killed: 9',
  ])('is red where it had printed %j', (said) => {
    expect([printedFailure(`${QUIET}\n${said}\nstill running`), printedFailure(`${QUIET}\nstill running`)]).toEqual([true, false]);
  });

  it('is read off both real runs, each with all it printed', async () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    const killed = { exit: null, stdout: QUIET, stderr: 'still running', timedOut: true, peakBytes: 0, ranMs: 1 };
    const run = vi.spyOn(checkLane, 'runCheck').mockResolvedValue(killed);
    const { h, started } = await looked(await redMain(), 'full-auto');
    expect(run).toHaveBeenCalledTimes(2);
    expect(started).toEqual([]);
    expect(lastSaid(h.seen)).toContain('`clean` ran out of time twice');
  });
});

describe('the plan’s rules for a heal', () => {
  const FILE = 'src/a.test.ts';
  /** A red the node runner prints: no vitest FAIL line, so it files without an incident mark. */
  const said = (which: string): string => `not ok 1 - ${which}\n  error: expected 1 to equal 3`;
  const redOf = (w: ReturnType<typeof observing>, evidence: string): void => {
    w.fast.mockResolvedValue([{ name: 'test', ok: false, failing: [FILE], evidence }]);
    w.alone.mockResolvedValue([FILE]);
  };

  it.each([
    { change: 'nothing', evidence: said('adds'), moved: false, started: 0 },
    { change: 'its failing case', evidence: said('subtracts'), moved: false, started: 1 },
    { change: 'its file', evidence: said('adds'), moved: true, started: 1 },
  ])('files no second heal after one failed on the same red, and one once $change changed', async ({ evidence, moved, started }) => {
    const w = observing();
    redOf(w, said('adds'));
    await w.tick();
    expect(w.started).toHaveBeenCalledTimes(1);
    const first = w.h.store.task('1');
    if (!first.ok || first.value === null) throw new Error('missing heal');
    // Found by the watch alone: no request is charged, and the row says it spends from the day's budget.
    expect(w.h.store.workRequest({ kind: 'task', id: '1', at: first.value.at })).toEqual(ok(null));
    expect(alerts(w.h.seen, '1')).toEqual([`main went red at ${TIP.slice(0, 8)} (test) — healing it in #1, on the day’s budget alone, as no request found it`]);
    endHeal(w.h, '1', 'failed');
    vi.restoreAllMocks();
    // A restart reads the same tip again: before this, the failed heal no longer counted and the same one was filed.
    const again = observing('full-auto', w.h);
    redOf(again, evidence);
    const read = vi.mocked(results.git).getMockImplementation();
    vi.mocked(results.git).mockImplementation((cwd, args) => (moved && args[2] === '--format=%H' ? Promise.resolve(ok(args[3] === TIP ? 'new' : 'old')) : read === undefined ? Promise.resolve(ok('')) : read(cwd, args)));
    await again.tick(2);
    expect(again.started).toHaveBeenCalledTimes(started);
    expect(alerts(w.h.seen, '1').slice(1)).toEqual(started === 0 ? [`${FILE} is not healed again: #1 failed on this same red, and its failing cases, first error and file are unchanged since ${TIP.slice(0, 8)}; /resume 1 to try again`] : []);
  });

  it('files four repairs in a day, whatever their kind, then says once that it files no more, until one is a day old', async () => {
    const h = bootHarness();
    const noon = Date.UTC(2026, 10, 24, 12);
    const DAY_MS = 86_400_000;
    /** A restarted watch looks at this red at `now`: how many heals it starts. */
    const startedOn = async (check: Check, now = noon): Promise<number> => {
      vi.restoreAllMocks();
      const w = observing('full-auto', h);
      vi.spyOn(Date, 'now').mockReturnValue(now);
      w.fast.mockResolvedValue([check]);
      w.alone.mockResolvedValue([...check.failing ?? []]);
      await w.tick();
      return w.started.mock.calls.length;
    };
    const inFile = (file: string, evidence: string): Check => ({ name: 'test', ok: false, failing: [file], evidence });
    const kinds: readonly Check[] = [
      { name: 'lint', ok: false, evidence: 'error: no semicolon' },
      { name: 'test', ok: false, evidence: 'stopped at 5m00s' },
      inFile('src/c.test.ts', said('reads')),
      inFile('src/d.test.ts', 'FAIL src/d.test.ts > reads\nError: none'),
    ];
    for (const [i, kind] of kinds.entries()) {
      expect(await startedOn(kind)).toBe(1);
      // Neither its ending, its dismissal nor a spec written under its line takes it off the count.
      const row = h.store.task(String(i + 1));
      const brief = row.ok ? (row.value?.brief ?? '') : '';
      expect(h.store.updateTask(String(i + 1), { state: i === 0 ? 'dropped' : 'failed', dismissedAt: noon, brief: `${brief}\nAccept: it is green` }).ok).toBe(true);
    }
    // A red main would file nothing for is answered as it was.
    expect(await startedOn(inFile('src/d.test.ts', 'FAIL src/d.test.ts > reads\nError: another'))).toBe(0);
    expect(lastSaid(h.seen)).toContain('reusing task 4');
    const fifth = inFile('src/e.test.ts', 'FAIL src/e.test.ts > reads\nError: none');
    for (const late of [fifth, { name: 'typecheck', ok: false, evidence: 'error TS2322' }, fifth]) expect(await startedOn(late)).toBe(0);
    const needsYou = alerts(h.seen).filter((s) => s.includes('needs you'));
    // Each red is said once while the same four fill the day: another's is never silent.
    expect(needsYou).toHaveLength(2);
    expect(needsYou[0]).toBe(`main went red at ${TIP.slice(0, 8)} (test) in src/e.test.ts — not healed: Briefy filed 4 repairs in this repo in the last 24 hours (#1, #2, #3, #4), the most it files in a day. This one needs you`);
    expect(needsYou[1]).toContain('(typecheck) — not healed: Briefy filed 4 repairs');
    expect(await startedOn(fifth, noon + DAY_MS + 1)).toBe(1);
  });

  it.each(['full-auto', 'auto-edits'] as const)('says a file the jail refused as an environment limit, never a heal, and heals only the rest on %s', async (dial) => {
    const w = observing(dial);
    const files = [FILE, 'src/b.test.ts'];
    w.fast.mockResolvedValue([{ name: 'test', ok: false, failing: files, evidence: `FAIL ${FILE} > lists\nError: spawn ps EPERM\nFAIL src/b.test.ts > adds\nAssertionError: expected 1 to be 2` }]);
    w.alone.mockResolvedValue(files);
    await w.tick();
    expect(alerts(w.h.seen)).toContain(`main at ${TIP.slice(0, 8)}: ${FILE} (Error: spawn ps EPERM) — red where the jail, or a tool or service it lacks, refused it: an environment limit, so no heal is filed; check it on the host`);
    expect(w.started).toHaveBeenCalledTimes(dial === 'full-auto' ? 1 : 0);
    const rows = w.h.store.tasks();
    expect(rows.ok && rows.value.map((r) => parseBriefLine(r.brief).task.split('\n').includes(FILE))).toEqual(dial === 'full-auto' ? [false] : []);
  });
});

// S58: the queue puts a heal ahead of reviews and new work, so it must know one from a line that only sounds like it.
describe('a heal’s line', () => {
  it('reuses root-cause work for the same incident after restart but files a separate incident', async () => {
    const h = bootHarness();
    const why = (incident: 'shared' | 'independent' = 'shared'): string => `${incident === 'shared' ? 'FAIL src/a.test.ts\n' : ''}FAIL src/b.test.ts\nError: shared setup crashed\n ❯ setup src/setup.ts:8:1`;
    const signature = signaturesOf({ type: 'task.alert', kind: 'queue-out', taskId: '21', detail: 'red', why: why(), seq: 1, at: 0, repo: '' })[0] ?? '';
    const filing = held('repair pending');
    const options = { ...h, file: filing.call };
    const pendingClaim = claimIncident(options, { signature, line: 'Repair shared setup' });
    const start = vi.fn();
    const heal = (incident?: 'shared' | 'independent') => mainWatch.fileHeal({ ...h, cwd: '.', start }, {
      branch: 'main', sha: TIP, subject: 'setup', red: [{ name: 'test', evidence: why(incident), alone: { files: ['src/b.test.ts'], run: 'bun test' } }],
    });
    expect(heal()).toBeNull();
    expect(start).not.toHaveBeenCalled();
    filing.land();
    await pendingClaim;
    const goal = h.store.addGoal(`Repair shared setup (${markOf(signature)})`);
    if (!goal.ok) throw goal.error;
    expect(heal()?.get('src/b.test.ts')).toBe(goal.value);
    expect(start).not.toHaveBeenCalled();
    const independent = heal('independent');
    expect(start).toHaveBeenCalledTimes(1);
    expect(independent?.get('src/b.test.ts')).toBe('1');
    expect(heal('independent')?.get('src/b.test.ts')).toBe('1');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('is known by its own first words, and by nothing that merely says red', () => {
    expect(isHealLine('Fix main: it is red at abc12345 (after "x"). Make it green again')).toBe(true);
    expect(isHealLine('Fix feat/x: it is red at abc12345\n- `test` fails')).toBe(true);
    expect(isHealLine('Fix what the review of task #3 found. Blockers:')).toBe(false);
    // A branch name holds no space, so a sentence is not one.
    expect(isHealLine('Fix the docs: it is red at the top')).toBe(false);
    // Said on a later line, it is not the task's opening.
    expect(isHealLine('add a page\nFix main: it is red at abc12345')).toBe(false);
    expect(isHealLine('add a page\nConstraint: Fix main: it is red at abc12345')).toBe(false);
    expect(isHealLine('## Task\nAdd a page\n## Done when\nFix main: it is red at abc12345')).toBe(false);
    expect(isHealLine('Task: Fix main: it is red at abc12345')).toBe(true);
    expect(isHealLine('## Task\n- Fix feat/goal: it is red at abc12345\n## Constraints\n- keep the fix small')).toBe(true);
  });
});
