// **Work lands where your rule says** (task row 93): `always merge into dev` lands on dev past a checkout on main — the
// checkout never touched, the merge held to the gate before dev moves — and says what only your checkout can do. The
// repo sits beside the run's temp dir, never in it: the jail the gate runs in makes every temp dir scratch.
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { z } from 'zod';
import type { MergeWay } from '../core/prefer.js';
import { createBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { chmodSync, existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { commitAll, tempRepo } from '../workers/fixture.js';
import { declarationText } from './checks.js';
import { bootHarness, goalRunnerOn, keepRule, recording, reportDone, settled } from './fixture.js';
import { elsewhereOf, landElsewhere, landWhere, type Landing } from './merge-into.js';
import { git, mergeTask } from './results.js';
import { board, git as sh, readyTask, type Ready } from './task-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { goalIn, taskIn } from '../memory/store.js';
import * as checkLane from './check-lane.js';
import { createDisposition } from './disposition.js';
import { err, ok } from '../core/result.js';
import { advanceBranch } from '../workers/head.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { Worker } from '../workers/adapter.js';
import { unjailed } from '../workers/jail.js';
import { emptyReport } from '../workers/report.js';
import { answerRunner, fakeCompletionTree } from './model-fixture.js';
import { mergeWait } from './merge-wait.js';
import type { Once } from './planner.js';
import * as landingPaths from './landing.js';
import * as integration from './integrate.js';
import * as results from './results.js';
import * as verification from './verify.js';
import * as throwaway from './throwaway.js';
import * as diffBase from './diff-base.js';
import { evidenceBriefOf, toQueue } from './merge-queue.js';
import { certifyCleanReview, cleanReviewRecord } from './review-fixture.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** A developer on `main` with `dev` beside it, the repo's gate `guard` passing, and a worker's branch cut from dev. */
const repoWith = async (branch: Readonly<Record<string, string>>, onDev: Readonly<Record<string, string>> = {}): Promise<string> => {
  const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'into-')));
  writeFileSync(join(repo, '.briefy.json'), declarationText([{ name: 'guard', run: 'sh guard.sh' }]));
  writeFileSync(join(repo, 'guard.sh'), 'exit 0\n');
  writeFileSync(join(repo, 'x.txt'), 'x\n');
  commitAll(repo, 'declare the guard');
  sh(repo, ['branch', 'dev']);
  sh(repo, ['checkout', '-q', '-b', 'feat/x', 'dev']);
  for (const [path, text] of Object.entries(branch)) writeFileSync(join(repo, path), text);
  commitAll(repo, 'worker');
  sh(repo, ['checkout', '-q', 'dev']);
  for (const [path, text] of Object.entries(onDev)) writeFileSync(join(repo, path), text);
  if (Object.keys(onDev).length > 0) commitAll(repo, 'the developer on dev');
  sh(repo, ['checkout', '-q', 'main']);
  return repo;
};

const landing = (way: MergeWay = 'squash'): Landing => ({ branch: 'feat/x', id: '1', label: 'task #1', into: 'dev', way, message: 'Merge task #1: the work', still: () => null });
/** When the gate's record was made: a time, whichever. */
const AT: unknown = expect.any(Number);
const tip = (repo: string, ref: string): string => sh(repo, ['rev-parse', ref]).trim();
/** A branch carrying a log file as evidence, and a git whose pushes are only recorded. */
const evidenceRepo = async (): Promise<{ readonly repo: string; readonly push: Mock<typeof git>; readonly read: typeof git }> => {
  const repo = await repoWith({ 'worker.log': 'evidence\n' });
  const push = vi.fn<typeof git>().mockResolvedValue(ok(''));
  return { repo, push, read: (cwd, args) => args[0] === 'push' ? push(cwd, args) : git(cwd, args) };
};

it.each([null, 'Write `worker.log`.'])('checks committed evidence before a queue push using only its task brief: %s', async (brief) => {
  const { repo, push, read } = await evidenceRepo();
  const sha = tip(repo, 'feat/x');
  const result = await toQueue(read, repo, { label: 'task #1', ref: 'queue/task-1', sha, base: tip(repo, 'dev'), brief });
  if (brief === null) {
    expect(result.ok ? result.value : result.error).toContain('Blocked evidence: "worker.log"');
    expect(push).not.toHaveBeenCalled();
  } else {
    expect(result).toEqual({ ok: true, value: '' });
    expect(push).toHaveBeenCalledExactlyOnceWith(repo, ['push', '--force', 'origin', `${sha}:refs/heads/queue/task-1`]);
  }
});

onHost('lands evidence its brief named through the trial commit hook, and refuses it unnamed', async () => {
  const repo = await repoWith({ 'worker.log': 'evidence\n' });
  const hooks = mkdtempSync(join(tmpdir(), 'hooks-'));
  writeFileSync(join(hooks, 'pre-commit'), `#!/bin/sh\nexec bun ${JSON.stringify(resolve('src/harness/hook-paths.ts'))} --staged\n`);
  chmodSync(join(hooks, 'pre-commit'), 0o755);
  sh(repo, ['config', 'core.hooksPath', hooks]);
  const land = (brief?: string): ReturnType<typeof landWhere> => landWhere({ store: { byKind: () => ok([]) }, gits: { repo: git, checkout: results.inCheckout }, repo, into: null, message: 'Merge task #1: the work', still: () => null }, { branch: 'feat/x', id: '1', label: 'task #1', kind: 'task', worktree: null, ...(brief === undefined ? {} : { brief }) });
  const refused = await land();
  expect(refused.ok ? '' : refused.error).toContain('Blocked evidence: "worker.log"');
  expect(sh(repo, ['ls-tree', '--name-only', 'main'])).not.toContain('worker.log');
  const landed = await land('Write `worker.log`.');
  expect(landed.ok, landed.ok ? '' : landed.error).toBe(true);
  expect(sh(repo, ['show', 'main:worker.log'])).toBe('evidence\n');
});

it('lets a goal queue evidence its line or one of its task briefs named, and nothing else', async () => {
  const { repo, push, read } = await evidenceRepo();
  const goal = { id: 'g1', kind: 'goal', brief: 'Ship the replacement.' } as const;
  const queued = (briefs: readonly string[]): ReturnType<typeof toQueue> => toQueue(read, repo, { label: 'goal g1', ref: 'queue/g1', sha: tip(repo, 'feat/x'), base: tip(repo, 'dev'), brief: evidenceBriefOf({ goalTasks: () => ok(briefs.map((brief) => ({ brief }))) }, goal) });
  const refused = await queued(['Write `other.log`.']);
  expect(refused.ok ? refused.value : refused.error).toContain('Blocked evidence: "worker.log"');
  expect(push).not.toHaveBeenCalled();
  expect(await queued(['Write `other.log`.', 'Write `worker.log`.'])).toEqual({ ok: true, value: '' });
  expect(push).toHaveBeenCalledTimes(1);
  expect(evidenceBriefOf({ goalTasks: () => ok([]) }, { ...goal, kind: 'task' })).toBe('Ship the replacement.');
});

it('lets a goal with an owner-killed task be judged, reported as stopped by you, and eligible to merge', async () => {
  const h = bootHarness();
  fakeCompletionTree();
  const owner = 'Ship the replacement implementation.\nDone when: the replacement works and all branch checks pass.';
  const ask = vi.fn<Once>().mockResolvedValue(ok('{"verdict":"met","gap":"The replacement meets the full goal."}'));
  const realLanding = landingPaths.createLanding;
  vi.spyOn(landingPaths, 'createLanding').mockImplementation((o) => ({
    ...realLanding(o), land: () => Promise.resolve(), docs: () => Promise.resolve(false),
    notIntegrated: () => Promise.resolve([]), integratedIds: () => Promise.resolve(new Set(['2'])),
  }));
  vi.spyOn(integration, 'goalReport').mockImplementation((_goal, summary) => Promise.resolve(emptyReport({ summary })));
  vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue(undefined);
  vi.spyOn(diffBase, 'diffBase').mockResolvedValue(ok('base'));
  vi.spyOn(results, 'git').mockResolvedValue(ok(''));
  const checks = vi.spyOn(verification, 'verifyWorktree').mockResolvedValue({
    passed: true, checks: [{ name: 'test', ok: true, evidence: 'Tests  1 passed (1)' }],
  });
  const s = goalRunnerOn(h, {
    plan: '{"tasks":[{"line":"old implementation"},{"line":"replacement implementation"}]}', answer: 'y',
    rungs: () => [{ name: 'scripted:judge', ask }],
  });
  const lease = {
    worker: { id: 'unused', capability: SCRIPTED, send: vi.fn<Worker['send']>(), interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
    worktree: { path: '/stand-in', repo: '', base: 'base', branch: 'feat/unused' },
    adapter: SCRIPTED.id, model: null, taskId: '1', mode: 'implement', jail: unjailed(), port: 0, warm: true,
  } as const;
  const { runner, acquire } = answerRunner(h, lease);
  try {
    s.goals.plan('Ship the replacement', owner);
    await vi.waitFor(() => { expect(s.started.map((r) => r.taskId)).toEqual(['1', '2']); });
    h.store.updateGoal('g1', { branch: 'goal/replacement', worktree: '/stand-in', base: 'base' });
    expect(runner.kill('1', '/kill')).toEqual(ok('task #1 was queued with no worker; it is stopped'));
    const stopped = taskIn(h.store, '1');
    expect(stopped).toMatchObject({ state: 'failed', summary: 'killed by you while queued' });
    // Resume an active goal: done goals are ignored, and advance() runs asynchronously.
    expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'running' });
    s.goals.resume();
    await settled();
    expect(s.started.map((r) => r.taskId)).toEqual(['1', '2']);
    expect(taskIn(h.store, '1')).toEqual(stopped);
    expect(acquire).not.toHaveBeenCalled();
    reportDone(h, '2');
    await vi.waitFor(() => { expect(h.seen.find((e) => e.type === 'goal.done')).toMatchObject({ goalId: 'g1' }); });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(checks).toHaveBeenCalledTimes(1);
    expect(checks.mock.calls[0]?.[0].report.summary).toBe('#1 stopped by you while queued · #2 done: 2 landed');
    expect(checks.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0] ?? 0);
    const prompt = ask.mock.calls[0]?.[0] ?? '';
    // …with the goal branch's own checks, just run, as the goal's newest (g165 waited on a /recheck for them, 2026-10-27).
    for (const words of [owner, 'Ship the replacement', '#1 stopped by you while queued', '#2 done: 2 landed', 'Goal branch checks, run on its final tree just now:\ntest ✓']) expect(prompt).toContain(words);
    const goal = goalIn(h.store, 'g1');
    expect(goal).toMatchObject({ state: 'done' });
    const report = results.reportOf(h.store, 'g1');
    expect(report.ok ? report.value : report.error).toContain('#1 stopped by you while queued');
    expect(goal?.report).not.toContain('#1 failed');
    expect(h.seen.find((e) => e.type === 'goal.done')).toMatchObject({
      done: 1, failed: 0, notes: 0, summary: '#1 stopped by you while queued · #2 done: 2 landed · goal branch: test ✓',
    });
    if (goal === undefined) throw new Error('no completed goal');
    const row = { ...goal, kind: 'goal' as const };
    expect(mergeWait(h.store, row, {})).toBeNull();
    expect(mergeWait(h.store, row, { auto: true })).toBeNull();
    // The owner's own /merge goes ahead while a review runs, said on its line; only an automatic merge waits for it.
    expect(mergeWait(h.store, row, { reviewing: (id) => id === '2' })).toBeNull();
    expect(mergeWait(h.store, row, { reviewing: (id) => id === '2', auto: true })).toContain('task #2, which is still being reviewed');
  } finally {
    s.goals.stop();
    vi.restoreAllMocks();
  }
});

describe('work lands on the branch your rule names, past your checkout (row 93)', () => {
  onHost('lands a squash on dev — one commit, dev its parent — while main and the checkout stay as they were', async () => {
    const repo = await repoWith({ 'y.txt': 'y\n' });
    const [main, dev] = [tip(repo, 'main'), tip(repo, 'dev')];
    const landed = await landElsewhere(git, repo, landing());
    expect(landed.ok, landed.ok ? '' : landed.error).toBe(true);
    expect([tip(repo, 'dev^'), sh(repo, ['show', 'dev:y.txt']), landed.ok && landed.value.files, landed.ok && landed.value.line]).toEqual([dev, 'y\n', ['y.txt'], 'guard ✓']);
    // S2: the gate's record is of the commit dev moved to, read against the contract dev declared before it.
    expect(landed.ok && landed.value.gated).toEqual({ sha: tip(repo, 'dev'), tree: tip(repo, 'dev^{tree}'), contractAt: dev, checks: [{ name: 'guard', verdict: 'pass' }], at: AT });
    expect([tip(repo, 'main'), sh(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), sh(repo, ['status', '--porcelain'])]).toEqual([main, 'main', '']);
  });

  onHost('keeps the branch under a merge commit where the work lands as a merge', async () => {
    const repo = await repoWith({ 'y.txt': 'y\n' });
    expect((await landElsewhere(git, repo, landing('merge'))).ok).toBe(true);
    expect(sh(repo, ['rev-list', '--parents', '-n', '1', 'dev']).trim().split(' ')).toHaveLength(3);
  });

  // `commit-tree` runs no hook: landing past the repo's commit-msg hook would be a `--no-verify` by another road (task #214).
  // Dev declares no checks here, so no gate runs and the test needs no host.
  it('holds its message to the repo’s commit-msg hook: refused, it lands in short and says what fell out', async () => {
    const repo = await repoWith({ 'y.txt': 'y\n' }, { '.briefy.json': declarationText([]) });
    const hooks = mkdtempSync(join(tmpdir(), 'briefy-hooks-'));
    writeFileSync(join(hooks, 'commit-msg'), `#!/bin/sh\nif grep -q acmecode "$1"; then echo 'blocked: names acmecode' >&2; exit 1; fi\n`);
    chmodSync(join(hooks, 'commit-msg'), 0o755);
    sh(repo, ['config', 'core.hooksPath', hooks]);
    const landed = await landElsewhere(git, repo, { ...landing(), message: 'Merge task #1: the work\n\nit quotes acmecode' });
    expect(landed.ok ? [landed.value.dropped, landed.value.why] : landed.error).toEqual([['it quotes acmecode'], 'blocked: names acmecode']);
    expect(sh(repo, ['log', '-1', '--format=%B', 'dev']).trim()).toBe('Merge task #1: the work\n\nTask #1.');
  });

  onHost('holds the merge to the repo’s gate before dev moves: red, and dev is where it was', async () => {
    const repo = await repoWith({ 'guard.sh': 'exit 1\n' });
    const dev = tip(repo, 'dev');
    expect(await landElsewhere(git, repo, landing())).toEqual({ ok: false, error: 'task #1 did not merge into dev: red on the merged tree — guard ✗ (exited 1, saying nothing); nothing landed' });
    expect(tip(repo, 'dev')).toBe(dev);
  });

  // S117: a verdict can land while the gate runs — the merge asks what holds it back once more, after the gate and
  // before dev moves. Dev declares no checks here, so no gate runs and the test needs no host.
  it('asks what holds it back once more before dev moves: a must-fix filed meanwhile, and dev is where it was', async () => {
    const repo = await repoWith({ 'y.txt': 'y\n' }, { '.briefy.json': declarationText([]) });
    const dev = tip(repo, 'dev');
    const held = await landElsewhere(git, repo, { ...landing(), still: () => 'task #1 has must-fix fix #2 still running against it' });
    expect([held, tip(repo, 'dev')]).toEqual([{ ok: false, error: 'task #1 did not merge: task #1 has must-fix fix #2 still running against it; nothing landed' }, dev]);
  });

  it('says what only your checkout can do — a rebase, a conflict, a change to the team’s gate — and lands nothing', async () => {
    const back = '`git switch dev`, then /merge 1';
    expect(await landElsewhere(git, await repoWith({ 'y.txt': 'y\n' }), landing('rebase'))).toEqual({ ok: false, error: `task #1 did not merge into dev: a rebase replays work onto your checkout's own branch — ${back}` });
    const clash = await repoWith({ 'x.txt': 'the worker’s x\n' }, { 'x.txt': 'the developer’s x\n' });
    const dev = tip(clash, 'dev');
    expect(await landElsewhere(git, clash, landing())).toEqual({ ok: false, error: `task #1 did not merge into dev: feat/x does not merge cleanly — ${back} to settle it there` });
    expect(tip(clash, 'dev')).toBe(dev);
    const gate = await repoWith({ '.briefy.json': declarationText([]) });
    expect(await landElsewhere(git, gate, landing())).toEqual({ ok: false, error: `task #1 did not merge into dev: feat/x changes .briefy.json, the team's gate — ${back}, where that change is weighed` });
  });

  it('end to end: /merge under "always merge into dev" lands on dev, the row merged, your checkout untouched', async () => {
    // A test repo declares no checks from its first commit (`tempRepo`): the gate here is nothing to run.
    const r = await readyTask({ before: (repo) => sh(repo, ['branch', 'dev']) });
    keepRule({ store: r.store }, 'always merge into dev', r.repo);
    const main = tip(r.repo, 'main');
    const said = await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
    expect(said.ok ? said.value : said.error).toMatch(/^merged task #\d+ \(feat\/task-\d+\) into dev/u);
    expect([board(r.store, r.id)?.state, sh(r.repo, ['show', 'dev:WORK.md']), tip(r.repo, 'main'), sh(r.repo, ['status', '--porcelain'])]).toEqual(['merged', 'the worker wrote this\n', main, '']);
    // No checks declared, none ran: the merge lands, and no gate's record goes on its row (S2).
    expect(taskIn(r.store, r.id)?.gated).toBe('');
  });

  it('lands as it always did where your checkout is on that branch, and says a branch the repo does not have', async () => {
    const r = await readyTask();
    keepRule({ store: r.store }, 'always merge into main', r.repo);
    expect(await elsewhereOf(git, r.store, r.repo)).toEqual({ ok: true, value: null });
    keepRule({ store: r.store }, 'always merge into staging', r.repo);
    const said = await elsewhereOf(git, r.store, r.repo);
    expect(said.ok ? '' : said.error).toMatch(/^your rule says merge into staging, and this repo has no branch staging — make it, or \/forget m\d+$/u);
  });
});

// **The merge queue** (root-fix step 1, `merge-queue.ts`): with the repo's queue on, `/merge` holds the merge to the gate as
// ever and puts its commit in the queue instead of moving main; the queue's own `/merge` lands the row once main has the
// commit, or says it was sent back. Here the runner (`scripts/gate.sh --queue`) is played by hand.
/** A ready task in a repo with an origin of its own, main pushed there, the queue on, and the daemon's bus, which keeps
 *  what it says in the store: a merge reads its own queue alerts back. */
const queued = async (o: Parameters<typeof readyTask>[0] = {}): Promise<Ready & { readonly deps: ReturnType<typeof recording> & { readonly store: Ready['store'] }; readonly ref: string }> => {
  const r = await readyTask(o);
  const origin = mkdtempSync(join(dirname(tmpdir()), 'queue-origin-'));
  sh(origin, ['init', '-q', '--bare']);
  sh(r.repo, ['remote', 'add', 'origin', origin]);
  sh(r.repo, ['push', '-q', 'origin', 'main']);
  sh(r.repo, ['config', 'briefy.queue', 'on']);
  return { ...r, deps: { ...recording(r.store), store: r.store }, ref: `queue/task-${r.id}` };
};
const onOrigin = (repo: string, ref: string): string => sh(repo, ['ls-remote', 'origin', `refs/heads/${ref}`]).split('\t')[0] ?? '';
const said = (r: Awaited<ReturnType<typeof mergeTask>>): string => (r.ok ? r.value : r.error);

describe('the merge queue (root-fix step 1)', () => {
  it('reports a refused merged row without reclaiming its checkout after the queue lands it', async () => {
    const r = await queued();
    try {
      expect(said(await mergeTask(r.deps, r.repo, r.id))).toContain('waits in the merge queue');
      const sha = onOrigin(r.repo, r.ref);
      sh(r.repo, ['push', '-q', 'origin', `${sha}:refs/heads/main`, `:refs/heads/${r.ref}`]);
      const write = r.store.writeRowEvent.bind(r.store);
      vi.spyOn(r.store, 'writeRowEvent').mockImplementation((row, event, publish) => row.patch.state === 'merged' ? err(new Error('save refused')) : write(row, event, publish));
      expect(await mergeTask(r.deps, r.repo, r.id)).toEqual(err(`task #${r.id} landed in git, but its merged state could not be saved: save refused`));
      expect([board(r.store, r.id)?.state, board(r.store, r.id)?.worktree, tip(r.repo, 'main')]).toEqual(['done', r.path, sha]);
      expect(existsSync(r.path)).toBe(true);
      expect(sh(r.repo, ['branch', '--list', 'feat/*'])).toContain(`feat/task-${r.id}`);
      expect(r.deps.seen.filter((e) => e.type === 'task.merged')).toEqual([]);
    } finally { vi.restoreAllMocks(); r.store.close(); }
  });

  it.each([0, 1])('runs only added and changed host suites once, sending exit %s through the merge path', async (exit) => {
    const r = await queued({ before: (repo) => {
      for (const file of ['changed.test.ts', 'untouched.test.ts', 'deleted.test.ts']) writeFileSync(join(repo, file), "onHost('old case', f);\n");
      writeFileSync(join(repo, 'vitest.config.ts'), "export default async () => ({ test: { include: ['**/*.test.ts'], includeSource: ['**/*.ts'], setupFiles: ['setup.ts'] } });\n");
      commitAll(repo, 'existing host suites');
    } });
    writeFileSync(join(r.path, 'changed.test.ts'), "onHost('changed case', f);\n");
    writeFileSync(join(r.path, 'added.test.ts'), "onHost.concurrent.each([1])('first case %s', f);\nonHost.concurrent.each([2])('second case %s', f);\n");
    writeFileSync(join(r.path, 'ordinary.test.ts'), "it('ordinary case', f);\n");
    writeFileSync(join(r.path, 'not-added.test.ts'), "it('unrelated substring match', f);\n");
    writeFileSync(join(r.path, 'helper.ts'), "onHost('not a test file', f);\n");
    unlinkSync(join(r.path, 'deleted.test.ts'));
    commitAll(r.path, 'change host suites');
    await advanceBranch({ path: r.path, repo: r.repo, branch: board(r.store, r.id)?.branch ?? '' });
    await certifyCleanReview(cleanReviewRecord(r));
    const main = tip(r.repo, 'main');
    const failure = ` FAIL  added.test.ts > first case 1\nAssertionError: expected 'received' to be 'expected'\n\n${'context\n'.repeat(100)} ❯ added.test.ts:4:21\n      4|   expect(answer).toBe('expected')\n       |                  ^\n- Expected\n+ Received\n`;
    const homes: string[] = [];
    const run = vi.spyOn(checkLane, 'runCheck').mockImplementation(async (cwd, jailed) => {
      expect(jailed).toEqual({ file: 'env', args: [expect.stringMatching(/^BRIEFY_HOME=.+/u), 'bun', '--bun', 'node_modules/vitest/vitest.mjs', 'run', '--configLoader', 'runner', '--config', expect.any(String), expect.any(String)] });
      const home = (jailed.args[0] ?? '').slice('BRIEFY_HOME='.length);
      expect(existsSync(home)).toBe(true);
      expect(home).not.toBe(process.env['BRIEFY_HOME']);
      homes.push(home);
      const file = jailed.args.at(-1) ?? '';
      const configPath = jailed.args.at(-2) ?? '';
      const config = z.object({ default: z.function({ input: [z.unknown()], output: z.unknown() }) }).parse(await import(`${pathToFileURL(configPath).href}?file=${file}`));
      expect(await config.default({})).toEqual({ test: { include: [file], includeSource: [], setupFiles: ['setup.ts'] } });
      expect(readFileSync(join(cwd, file), 'utf8')).toContain(file === 'added.test.ts' ? "onHost.concurrent.each([1])('first case %s'" : "onHost('changed case'");
      return { exit: file === 'added.test.ts' ? exit : 0, stdout: file === 'added.test.ts' ? failure : 'passed', stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 };
    });
    const resume = vi.fn(() => Promise.resolve(ok('resumed')));
    const disposition = createDisposition({ store: r.store, bus: r.deps.bus, cwd: r.repo, profile: () => 'auto-edits', merge: (id) => mergeTask(r.deps, r.repo, id), resume });
    try {
      const reply = await mergeTask(r.deps, r.repo, r.id);
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls.map(([, cmd]) => cmd.args.at(-1))).toEqual(['added.test.ts', 'changed.test.ts']);
      expect(homes.every((home) => !existsSync(home))).toBe(true);
      expect([tip(r.repo, 'main'), onOrigin(r.repo, 'main')]).toEqual([main, main]);
      // Briefy's own host run is no declared check of the project's (the owner, 2026-12-05, `merge-queue.ts
      // hostBeforeQueue`): red, it is a note on the merge's line — the work queues as it does green, and nothing is sent back.
      expect(said(reply)).toContain(`waits in the merge queue as ${r.ref}`);
      expect(onOrigin(r.repo, r.ref)).toBe(board(r.store, r.id)?.landed);
      expect(r.deps.seen.filter((e) => e.type === 'task.alert').map((e) => e.kind)).toEqual(['queued']);
      expect(resume).not.toHaveBeenCalled();
      const note = "note: Briefy's host run went red (host added.test.ts); the project's declared checks decide";
      expect(said(reply).split(' · ').filter((part) => part.startsWith('note:'))).toEqual(exit === 0 ? [] : [note]);
    } finally {
      disposition.stop();
    }
  });

  // g161, sent back at 00:58 and 03:26 (2026-10-28), sat done under "Briefy resumes it with the queue's red lines": a goal
  // is no task to resume. It gets one more task that carries them; a task is resumed with them, as before.
  it('gives a goal the queue sent back one more task with its red lines, and resumes a task with them', async () => {
    const r = await queued();
    const resume = vi.fn(() => Promise.resolve(ok('resumed')));
    const join = vi.fn(() => ok('→ implement #9 on goal g7'));
    const disposition = createDisposition({ store: r.store, bus: r.deps.bus, cwd: r.repo, profile: () => 'full-auto', merge: (id) => mergeTask(r.deps, r.repo, id), resume, join });
    try {
      const why = "The merge queue sent this back: main's full run went red with it\nRed lines:\nFAIL  src/a.test.ts > adds";
      r.deps.bus.emit({ type: 'task.alert', taskId: 'g7', kind: 'queue-out', detail: 'sent back', why });
      r.deps.bus.emit({ type: 'task.alert', taskId: r.id, kind: 'queue-out', detail: 'sent back', why });
      expect(join).toHaveBeenCalledExactlyOnceWith('g7', `Fix what the merge queue found with goal g7 on main, so the whole suite passes with it:\n${why}`, 'implement');
      expect(resume).toHaveBeenCalledExactlyOnceWith(r.id, why, 'briefy');
    } finally {
      disposition.stop();
    }
  });

  // Speed build 4 (2026-10-27): the gate on the trial merge ran the checks the queue's full run runs again — a /merge p90 of
  // 10.6 min, and its only reds that day were timeouts. A merge the queue takes runs none of the repo's declared checks here.
  it('queues a branch without matching files without asking for a host review or running a host check or a declared one', async () => {
    const r = await queued({ before: (repo) => {
      writeFileSync(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [{ name: 'guard', run: 'exit 0' }] })}\n`);
      commitAll(repo, 'declare the guard');
    } });
    const run = vi.spyOn(checkLane, 'runCheck');
    expect(said(await mergeTask(r.deps, r.repo, r.id))).toContain(`waits in the merge queue as ${r.ref}`);
    expect(onOrigin(r.repo, r.ref)).toBe(board(r.store, r.id)?.landed);
    expect(run).not.toHaveBeenCalled();
  });

  // E4 reconciliation (briefy-f2, 2026-10-27): `/merge` force-pushes its entry and only then tells the row, so a daemon gone
  // between the two left the entry unsaid, and the next `/merge` merged again and pushed over it.
  it('adopts the entry a gone daemon pushed and never said, and pushes over one of an older tip', async () => {
    for (const current of [true, false]) {
      const r = await queued();
      const branch = board(r.store, r.id)?.branch ?? '';
      const tree = current ? sh(r.repo, ['merge-tree', '--write-tree', 'main', branch]).split('\n')[0] ?? '' : sh(r.repo, ['rev-parse', 'main^{tree}']).trim();
      const left = sh(r.repo, ['commit-tree', tree, '-p', 'main', '-m', `Merge task #${r.id}`]).trim();
      sh(r.repo, ['push', '-q', 'origin', `${left}:refs/heads/${r.ref}`]);
      expect([current, said(await mergeTask(r.deps, r.repo, r.id))]).toEqual([current, expect.stringContaining(`waits in the merge queue as ${r.ref}`)]);
      expect([current, onOrigin(r.repo, r.ref) === left, board(r.store, r.id)?.landed === left]).toEqual([current, current, current]);
      expect(r.deps.seen.filter((e) => e.type === 'task.alert' && e.kind === 'queued')).toHaveLength(1);
    }
  });

  it.each(['missing', 'running', 'blockers', 'failed'])('runs no host test and queues nothing when review has %s', async (review) => {
    const r = await queued();
    writeFileSync(join(r.path, 'host.test.ts'), "onHost('must wait for review', f);\n");
    commitAll(r.path, 'host suite');
    await advanceBranch({ path: r.path, repo: r.repo, branch: board(r.store, r.id)?.branch ?? '' });
    if (review === 'running') {
      await certifyCleanReview(cleanReviewRecord(r));
      const filed = r.store.addTask('read the change', 'review');
      if (!filed.ok) throw new Error('review not filed');
      r.store.updateTask(filed.value, { reviewOf: r.id, state: 'running' });
    }
    if (review === 'blockers') r.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ severity: 'must-fix', path: 'host.test.ts', line: 1, claim: 'still broken' }]) });
    if (review === 'failed') r.store.updateTask(r.id, { reviewFindings: '[]', review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    const asked: string[] = [];
    const asker = createAsker(r.deps.bus);
    r.deps.bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      asked.push(e.text);
      asker.answer(e.questionId, 'merge anyway');
    });
    const run = vi.spyOn(checkLane, 'runCheck').mockResolvedValue({ exit: 0, stdout: 'passed', stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
    const reply = await mergeTask({ ...r.deps, asker }, r.repo, r.id);
    expect(asked).toHaveLength(['blockers', 'failed'].includes(review) ? 1 : 0);
    if (review === 'failed') {
      expect(asked[0]).toContain('not reviewed');
      expect(said(reply)).toBe(`task #${r.id} needs a completed review before its host tests run — /review ${r.id}, then /merge ${r.id}`);
    }
    expect(reply.ok).toBe(false);
    expect(said(reply)).toMatch(/review|must-fix/u);
    expect(run).not.toHaveBeenCalled();
    expect([onOrigin(r.repo, r.ref), board(r.store, r.id)?.state]).toEqual(['', 'done']);
    expect(r.deps.seen.filter((e) => e.type === 'task.alert' && e.kind === 'queued')).toHaveLength(0);
  });

  onHost('queues the gated merge without moving main, then lands the row once main has it', async () => {
    const r = await queued();
    const { deps, ref } = r;
    const main = tip(r.repo, 'main');
    expect(said(await mergeTask(deps, r.repo, r.id))).toMatch(new RegExp(`^task #${r.id} \\(feat/task-${r.id}\\) waits in the merge queue as ${ref}: `, 'u'));
    const sha = onOrigin(r.repo, ref);
    // The commit is the merge on main, held to the gate; main — here and on origin — has not moved, and the row is done.
    expect([tip(r.repo, `${sha}^`), tip(r.repo, 'main'), onOrigin(r.repo, 'main'), board(r.store, r.id)?.state, board(r.store, r.id)?.landed]).toEqual([main, main, main, 'done', sha]);
    expect(deps.seen.flatMap((e) => (e.type === 'task.alert' ? [e.kind] : []))).toEqual(['queued']);
    // Asked again while it waits: said, and not queued twice.
    expect(said(await mergeTask(deps, r.repo, r.id))).toBe(`task #${r.id} waits in the merge queue as ${ref}: main moves to it once the whole suite passes with it`);
    // The runner lands it: main on origin moves to the commit, and the entry goes.
    sh(r.repo, ['push', '-q', 'origin', `${sha}:refs/heads/main`, `:refs/heads/${ref}`]);
    expect(said(await mergeTask(deps, r.repo, r.id))).toBe(`merged task #${r.id} (feat/task-${r.id}) into main through the merge queue — 1 file landed: WORK.md`);
    expect([board(r.store, r.id)?.state, board(r.store, r.id)?.landed, tip(r.repo, 'main'), sh(r.repo, ['show', 'HEAD:WORK.md'])]).toEqual(['merged', sha, sha, 'the worker wrote this\n']);
    expect(deps.seen.filter((e) => e.type === 'task.merged').length).toBe(1);
  });

  // Front-door E5: #2051 sat done after its send-back on 2026-10-27 until its resume was typed with the red lines by hand.
  onHost('says a merge the queue sent back, keeps the row done, queues it again, and hands a noted send-back its red lines', async () => {
    // The gate's own folder, the test's: first a runner that noted no send-back, so the row stays as it was said.
    const state = mkdtempSync(join(tmpdir(), 'gate-state-'));
    vi.stubEnv('BRIEFY_GATE_STATE', state);
    const r = await queued();
    const { deps, ref } = r;
    await mergeTask(deps, r.repo, r.id);
    // The runner sends it back: the entry goes, main never moves; then the runner's `/merge`.
    const sentBack = async (): Promise<string> => { sh(r.repo, ['push', '-q', 'origin', `:refs/heads/${ref}`]); return said(await mergeTask(deps, r.repo, r.id)); };
    expect(await sentBack()).toBe(`the merge queue sent task #${r.id} back: the whole suite did not pass on main with it, so main never had it — it stays done; /merge ${r.id} queues it again`);
    expect([board(r.store, r.id)?.state, board(r.store, r.id)?.landed]).toEqual(['done', '']);
    expect(deps.seen.flatMap((e) => (e.type === 'task.alert' ? [e.kind] : []))).toEqual(['queued', 'queue-out']);
    expect(said(await mergeTask(deps, r.repo, r.id))).toMatch(/ waits in the merge queue as /u);
    const entry = onOrigin(r.repo, ref);
    expect(entry).not.toBe('');
    // Sent back again, noted by the runner with the full run's log: its red lines go back with it, for the recovery.
    const log = join(state, 'full.log');
    writeFileSync(log, ' FAIL  src/a.test.ts > adds\nAssertionError: expected 2 to be 3\n ❯ src/a.test.ts:4:7\n');
    writeFileSync(join(state, 'queue'), `2026-10-27 12:52 out ${ref} ${entry.slice(0, 8)} main's full run went red with it: src/a.test.ts (${log})\n`);
    expect(await sentBack()).toMatch(/Briefy resumes it with the queue's red lines/u);
    const out = deps.seen.findLast((e) => e.type === 'task.alert' && e.kind === 'queue-out');
    expect(out?.type === 'task.alert' ? out.why : '').toContain('AssertionError: expected 2 to be 3');
  });
});
