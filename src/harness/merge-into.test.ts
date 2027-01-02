// **Work lands where your setting says** (task row 93): a target branch of dev lands on dev past a checkout on main — the
// checkout never touched, the merge held to the gate before dev moves — and says what only your checkout can do. The
// repo sits beside the run's temp dir, never in it: the jail the gate runs in makes every temp dir scratch.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MergeWay } from '../core/prefer.js';
import { createBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { commitAll, tempRepo } from '../workers/fixture.js';
import { declarationText } from './checks.js';
import { bootHarness, goalRunnerOn, markCutOff, markRemoved, recording, reportDone, settled } from './fixture.js';
import { elsewhereOf, landElsewhere, landWhere, type Landing } from './merge-into.js';
import { git, mergeTask } from './results.js';
import { board, git as sh, readyTask, type Ready } from './task-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { goalIn, openStore, taskIn } from '../memory/store.js';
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
import { commitsSeparate } from '../memory/task-filing.js';
import * as landingPaths from './landing.js';
import * as integration from './integrate.js';
import * as results from './results.js';
import * as verification from './verify.js';
import * as throwaway from './throwaway.js';
import * as mergeAfter from './merge-after.js';
import * as diffBase from './diff-base.js';
import { caughtUp, evidenceBriefOf } from './merge-queue.js';
import { fakeDone } from './completion-fixture.js';
import { createLandFix } from './land-fix.js';
import { cleanReviewRecord, recordCleanVerdict } from './review-fixture.js';
import { cutOffAsPushReads } from './cut-off-fixture.js';
import { holdSettings } from '../core/setting.js';
import { useKeptOut } from '../core/secrets.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** A developer on `main` with `dev` beside it, the repo's gate `guard` passing, and a worker's branch cut from dev.
 *  `guard.sh` is the check's own, as the file its command runs; `work.sh`, which it runs in turn, is the work's. */
const repoWith = async (branch: Readonly<Record<string, string>>, onDev: Readonly<Record<string, string>> = {}): Promise<string> => {
  const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'into-')));
  writeFileSync(join(repo, '.briefy.json'), declarationText([{ name: 'guard', run: 'sh guard.sh' }]));
  writeFileSync(join(repo, 'guard.sh'), 'sh work.sh\n');
  writeFileSync(join(repo, 'work.sh'), 'exit 0\n');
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

onHost('lands evidence its brief named through the trial commit hook, and refuses it unnamed', async () => {
  const repo = await repoWith({ 'worker.log': 'evidence\n' });
  const hooks = mkdtempSync(join(tmpdir(), 'hooks-'));
  writeFileSync(join(hooks, 'pre-commit'), `#!/bin/sh\nexec bun ${JSON.stringify(resolve('scripts/evidence.mts'))} --staged\n`);
  chmodSync(join(hooks, 'pre-commit'), 0o755);
  sh(repo, ['config', 'core.hooksPath', hooks]);
  const land = (brief?: string): ReturnType<typeof landWhere> => landWhere({ gits: { repo: git, checkout: results.inCheckout }, repo, into: null, message: 'Merge task #1: the work', still: () => null }, { branch: 'feat/x', id: '1', label: 'task #1', kind: 'task', worktree: null, ...(brief === undefined ? {} : { brief }) });
  const refused = await land();
  expect(refused.ok ? '' : refused.error).toContain('Blocked evidence: "worker.log"');
  expect(sh(repo, ['ls-tree', '--name-only', 'main'])).not.toContain('worker.log');
  const landed = await land('Write `worker.log`.');
  expect(landed.ok, landed.ok ? '' : landed.error).toBe(true);
  expect(sh(repo, ['show', 'main:worker.log'])).toBe('evidence\n');
});

it('gives the commit hook a goal’s own line with its tasks’ briefs, and a task its own', () => {
  const goal = { id: 'g1', kind: 'goal', brief: 'Ship it.' } as const;
  expect(evidenceBriefOf({ goalTasks: () => ok([]) }, goal)).toContain('Ship it.');
  expect(evidenceBriefOf({ goalTasks: () => ok([]) }, { ...goal, kind: 'task' })).toBe('Ship it.');
});

it('lets a goal with a user-killed task finish, reported as stopped by you, and eligible to merge', async () => {
  const h = bootHarness();
  fakeCompletionTree();
  const owner = 'Ship the replacement implementation.\nDone when: the replacement works and all branch checks pass.';
  const realLanding = landingPaths.createLanding;
  vi.spyOn(landingPaths, 'createLanding').mockImplementation((o) => ({
    ...realLanding(o), land: () => Promise.resolve(),
    notIntegrated: () => Promise.resolve([]), integratedIds: () => Promise.resolve(new Set(['2'])),
  }));
  vi.spyOn(integration, 'goalReport').mockImplementation((_goal, summary) => Promise.resolve(emptyReport({ summary })));
  vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
  vi.spyOn(diffBase, 'diffBase').mockResolvedValue(ok('base'));
  vi.spyOn(results, 'git').mockResolvedValue(ok(''));
  const checks = vi.spyOn(verification, 'verifyWorktree').mockResolvedValue({
    passed: true, checks: [{ name: 'test', ok: true, evidence: 'Tests  1 passed (1)' }],
  });
  const s = goalRunnerOn(h, {
    plan: '{"tasks":[{"line":"old implementation"},{"line":"replacement implementation"}]}', answer: 'y',
  });
  const lease = {
    worker: { id: 'unused', capability: SCRIPTED, send: vi.fn<Worker['send']>(), interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
    worktree: { path: '/stand-in', repo: '', base: 'base', branch: 'feat/unused' },
    adapter: SCRIPTED.id, model: null, taskId: '1', mode: 'implement', jail: unjailed(), port: 0, warm: true,
  } as const;
  const { runner, acquire } = answerRunner(h, lease);
  try {
    s.goals.plan('Ship the replacement', undefined, owner);
    await vi.waitFor(() => { expect(s.started.map((r) => r.taskId)).toEqual(['1', '2']); });
    h.store.updateGoal('g1', { branch: 'goal/replacement', worktree: '/stand-in', base: 'base' });
    expect(runner.kill('1', 'user', '/kill')).toEqual(ok('task #1 was queued with no worker; it is stopped'));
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
    // No judge (wave 7): the goal finishes on its branch's own checks, run once on its final tree.
    expect(checks).toHaveBeenCalledTimes(1);
    expect(checks.mock.calls[0]?.[0].report.summary).toBe('#1 stopped by you — its work is not in g1 · #2 done: 2 landed');
    const goal = goalIn(h.store, 'g1');
    expect(goal).toMatchObject({ state: 'done' });
    const report = results.reportOf(h.store, 'g1');
    expect(report.ok ? report.value : report.error).toContain('#1 stopped by you — its work is not in g1');
    expect(goal?.report).not.toContain('#1 failed');
    expect(h.seen.find((e) => e.type === 'goal.done')).toMatchObject({
      done: 1, failed: 0, notes: 0, summary: '#1 stopped by you — its work is not in g1 · #2 done: 2 landed · goal branch: test ✓',
    });
    if (goal === undefined) throw new Error('no completed goal');
    const row = { ...goal, kind: 'goal' as const };
    expect(mergeWait(h.store, row, {})).toBeNull();
    expect(mergeWait(h.store, row, { auto: true })).toBeNull();
    // The user's own /merge goes ahead while a review runs, said on its line; only an automatic merge waits for it.
    expect(mergeWait(h.store, row, { reviewing: (id) => id === '2' })).toBeNull();
    expect(mergeWait(h.store, row, { reviewing: (id) => id === '2', auto: true })).toContain('task #2, which is still being reviewed');
  } finally {
    s.goals.stop();
    vi.restoreAllMocks();
  }
});

describe('work lands on the branch your setting names, past your checkout (row 93)', () => {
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

  /** A checkout of `dev` beside the repo, its packages installed. */
  const besideWithPackages = (repo: string): string => {
    const beside = join(mkdtempSync(join(tmpdir(), 'briefy-task-')), 'wt');
    sh(repo, ['worktree', 'add', '-q', '--detach', beside, 'dev']);
    mkdirSync(join(beside, 'node_modules'));
    writeFileSync(join(beside, 'node_modules', '.package-lock.json'), '{}');
    return beside;
  };
  const without = 'the checks ran without node_modules: the main checkout has none finished, and nor does this work';
  onHost('lands nothing, and calls no check red, where one fails with no packages to run on', async () => {
    const repo = await repoWith({ 'work.sh': 'exit 1\n' }), dev = tip(repo, 'dev'), red = vi.fn();
    besideWithPackages(repo);
    expect(await landElsewhere(git, repo, { ...landing(), onRed: red })).toEqual({ ok: false, error: `task #1 did not merge into dev: not checked on the merged tree — guard not checked (exited 1, saying nothing) · could not be checked for want of packages: ${without}; nothing landed` });
    expect([tip(repo, 'dev'), red.mock.calls]).toEqual([dev, []]);
  });
  onHost('lands a check that passes on the task’s own packages, or on none, and says which', async () => {
    const lineOf = async (o: { readonly own: boolean }): Promise<string> => {
      const repo = await repoWith({ 'y.txt': 'y\n' }), beside = besideWithPackages(repo);
      const landed = await landElsewhere(git, repo, { ...landing(), own: o.own ? beside : null });
      return landed.ok ? landed.value.line : landed.error;
    };
    expect([await lineOf({ own: true }), await lineOf({ own: false })]).toEqual(['guard ✓ · checked with the packages this task installed; Briefy could not install them itself', `guard ✓ · ${without}`]);
  });
  /** `guard` called red on dev, with the tip dev stood at when the merged tree was checked. */
  const calledRedAt = (red: ReturnType<typeof vi.fn>, dev: string): void => {
    expect(red.mock.calls).toEqual([['dev', ['guard'], dev]]);
  };
  it('calls a check that could not run for any other reason red, as ever', async () => {
    const repo = await repoWith({ 'y.txt': 'y\n' }), dev = tip(repo, 'dev'), red = vi.fn();
    const ran = vi.spyOn(mergeAfter, 'ranIn').mockResolvedValue([{ name: 'guard', ok: false, unrun: true, notChecked: true, evidence: 'not run' }]);
    onTestFinished(() => { ran.mockRestore(); });
    expect(await landElsewhere(git, repo, { ...landing(), onRed: red })).toEqual({ ok: false, error: 'task #1 did not merge into dev: red on the merged tree — guard ✗ (not run); nothing landed' });
    calledRedAt(red, dev);
  });
  onHost('calls a failure on the task’s own packages red', async () => {
    const repo = await repoWith({ 'work.sh': 'exit 1\n' }), dev = tip(repo, 'dev'), red = vi.fn();
    expect((await landElsewhere(git, repo, { ...landing(), own: besideWithPackages(repo), onRed: red })).ok).toBe(false);
    calledRedAt(red, dev);
  });

  onHost('holds the merge to the repo’s gate before dev moves: red, and dev is where it was', async () => {
    const repo = await repoWith({ 'work.sh': 'exit 1\n' });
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

  // A worker's own commit reaches its branch with no card: what would land is read for secrets before dev moves.
  it('lands nothing that adds a secret Briefy knows, whoever committed it, and dev is where it was', async () => {
    useKeptOut([{ said: 'the value of DB_PASSWORD', value: 'kept-out-fixture-value-0123456789' }]);
    onTestFinished(() => { useKeptOut([]); });
    const repo = await repoWith({ 'config.yml': 'password: kept-out-fixture-value-0123456789\n' }, { '.briefy.json': declarationText([]) });
    const dev = tip(repo, 'dev'), held = await landElsewhere(git, repo, landing());
    expect([held.ok ? '' : held.error, tip(repo, 'dev')]).toEqual([expect.stringMatching(/^task #1 did not merge into dev: config\.yml in [0-9a-f]+ holds a secret Briefy knows or a credential in its vendor’s format — .*; nothing landed$/u), dev]);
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

  it('end to end: /merge with dev as the target branch lands on dev, the row merged, your checkout untouched', async () => {
    // A test repo declares no checks from its first commit (`tempRepo`): the gate here is nothing to run.
    const r = await readyTask({ before: (repo) => sh(repo, ['branch', 'dev']) });
    holdSettings({ [r.repo]: { into: 'dev' } });
    onTestFinished(() => { holdSettings({}); });
    const main = tip(r.repo, 'main');
    const said = await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
    expect(said.ok ? said.value : said.error).toMatch(/^merged task #\d+ \(feat\/task-\d+\) into dev/u);
    expect([board(r.store, r.id)?.state, sh(r.repo, ['show', 'dev:WORK.md']), tip(r.repo, 'main'), sh(r.repo, ['status', '--porcelain'])]).toEqual(['merged', 'the worker wrote this\n', main, '']);
    // No checks declared, none ran: the merge lands, and no gate's record goes on its row (S2).
    expect(taskIn(r.store, r.id)?.gated).toBe('');
  });

  it('lands as it always did where your checkout is on that branch, and says a branch the repo does not have', async () => {
    const r = await readyTask();
    onTestFinished(() => { holdSettings({}); });
    holdSettings({ [r.repo]: { into: 'main' } });
    expect(await elsewhereOf(git, r.repo)).toEqual({ ok: true, value: null });
    holdSettings({ [r.repo]: { into: 'qa' } });
    expect(await elsewhereOf(git, r.repo)).toEqual({ ok: false, error: 'your setting says merge into qa, and this repo has no branch qa — make it, or change the target branch in /settings' });
  });
});

// A person who asks for separate commits gets them: the field the chat files (`delegate` `commits`) decides over the user's
// Merge method setting, and only the repository's own `merge` decides over it.
describe('separate commits asked for on the task', () => {
  /** A ready task of three commits, filed with the request where `asked`. */
  const three = async ({ asked, ...o }: NonNullable<Parameters<typeof readyTask>[0]> & { readonly asked: boolean }): Promise<Ready> => {
    const r = await readyTask(o);
    for (const name of ['second', 'third']) {
      writeFileSync(join(r.path, `${name}.txt`), `${name}\n`);
      sh(r.path, ['add', `${name}.txt`]);
      sh(r.path, ['commit', '-q', '-m', name]);
    }
    recording(r.store).bus.emit({ type: 'task.created', taskId: r.id, brief: 'add a file', compiled: null, ...(asked ? { commits: 'separate' as const } : {}) });
    expect(fakeDone(r.store, r.id).ok).toBe(true);
    return r;
  };
  /** How many parents the landing has, and the subjects main gained below it since `from`, oldest first. */
  const landedSince = (r: Ready, from: string): { readonly parents: number; readonly own: readonly string[] } => {
    const read = (args: readonly string[]): readonly string[] => sh(r.repo, args).trim().split('\n').filter((l) => l !== '');
    return { parents: read(['log', '-1', '--format=%P', 'main']).join(' ').split(' ').length, own: read(['log', '--no-merges', '--reverse', '--format=%s', `${from}..main`]) };
  };
  /** Merged by `/merge`, and what landed. */
  const landedAs = async (r: Ready): Promise<{ readonly parents: number; readonly own: readonly string[] }> => {
    const from = tip(r.repo, 'main');
    const done = await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
    expect(done.ok, done.ok ? '' : done.error).toBe(true);
    return landedSince(r, from);
  };
  const setting = (r: Ready, way: MergeWay): void => { holdSettings({ [r.repo]: { way } }); onTestFinished(() => { holdSettings({}); }); };
  const SEPARATE = { parents: 2, own: ['work', 'second', 'third'] };
  const declares = (merge: MergeWay) => (repo: string): void => { writeFileSync(join(repo, '.briefy.json'), JSON.stringify({ checks: [], merge })); commitAll(repo, `land by ${merge}`); };

  it('lands them as they are under a merge commit, and as one squashed commit where nobody asked', async () => {
    expect(await landedAs(await three({ asked: true }))).toEqual(SEPARATE);
    const squashed = await landedAs(await three({ asked: false }));
    expect([squashed.parents, squashed.own.length]).toEqual([1, 1]);
  });

  it('wins over the Merge method setting, which still decides for a task without the request', async () => {
    const asked = await three({ asked: true });
    setting(asked, 'squash');
    expect(await landedAs(asked)).toEqual(SEPARATE);
    const plain = await three({ asked: false });
    setting(plain, 'merge');
    expect(await landedAs(plain)).toEqual(SEPARATE);
  });

  it('leaves a rebase setting in force, which keeps the commits separate with no merge commit', async () => {
    const r = await three({ asked: true });
    setting(r, 'rebase');
    expect(await landedAs(r)).toEqual({ ...SEPARATE, parents: 1 });
  });

  it('gives way to the repository’s .briefy.json', async () => {
    const landed = await landedAs(await three({ asked: true, before: declares('squash') }));
    expect([landed.parents, landed.own.length]).toEqual([1, 1]);
  });

  it('is still asked for after the store is closed and opened again', async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'separate-')), 'briefy.sqlite');
    const r = await three({ asked: true, db });
    r.store.close();
    const again = openStore(db);
    if (!again.ok) throw again.error;
    onTestFinished(() => { again.value.close(); });
    expect(await landedAs({ ...r, store: again.value })).toEqual(SEPARATE);
  });

  it('holds for the task that settles the work’s conflict, which lands in its place', async () => {
    const r = await three({ asked: true, before: (repo) => { writeFileSync(join(repo, 'a.txt'), 'base\n'); commitAll(repo, 'a'); } });
    writeFileSync(join(r.path, 'a.txt'), 'the task\n');
    sh(r.path, ['commit', '-q', '-am', 'the task changes a']);
    expect(fakeDone(r.store, r.id).ok).toBe(true);
    writeFileSync(join(r.repo, 'a.txt'), 'yours\n');
    commitAll(r.repo, 'yours');
    const { bus } = recording(r.store);
    const fixer = createLandFix({ store: r.store, bus, repo: r.repo, tasks: { start: () => undefined, join: () => ok(''), kill: () => ok('') } });
    onTestFinished(() => { fixer.stop(); });
    expect((await mergeTask({ bus, store: r.store }, r.repo, r.id)).ok).toBe(false);
    const fix = r.store.tasks();
    const id = fix.ok ? fix.value.find((t) => t.origin?.kind === 'land')?.id ?? '' : '';
    expect([commitsSeparate(r.store, r.id), commitsSeparate(r.store, id)]).toEqual([{ separate: true }, { separate: true }]);
  });

  it('keeps the commits where the request cannot be read, and says so, unless the repository squashes', async () => {
    for (const [before, landed] of [[undefined, SEPARATE], [declares('squash'), { parents: 1 }]] as const) {
      const r = await three({ asked: false, ...(before === undefined ? {} : { before }) });
      const from = tip(r.repo, 'main');
      // Only the request's read fails: a completion's reads the whole log for the same event, and answers as it did.
      const store = { ...r.store, events: (...at: Parameters<typeof r.store.events>) => (at[2]?.join() === 'task.created' && at[1] < Number.MAX_SAFE_INTEGER ? err(new Error('disk I/O error')) : r.store.events(...at)) };
      const merged = await mergeTask({ bus: createBus(), store }, r.repo, r.id);
      expect(merged.ok ? merged.value : merged.error).toContain('whether separate commits were asked for could not be read (disk I/O error), so they are kept unless .briefy.json says squash');
      expect(landedSince(r, from)).toMatchObject(landed);
    }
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
  it('moves your checkout only once origin’s main is read, and says where it could not be', async () => {
    const asked: string[] = [];
    const on = (fetch: 'fails' | 'works', here = 'main') => (_repo: string, args: readonly string[]) => { asked.push(args[0] ?? ''); return Promise.resolve(args[0] === 'fetch' && fetch === 'fails' ? err('fatal: unable to access origin') : ok(`${here}\n`)); };
    expect(await caughtUp(on('fails'), '/r', { onto: 'main', queued: true })).toBe("your main did not move up to origin's (unable to access origin) — `git pull --ff-only` in your checkout");
    // On another branch, a pull or a merge would take main into that branch: the way out is the step itself.
    expect(await caughtUp(on('fails', 'feat/mine'), '/r', { onto: 'main', queued: true })).toBe("your main did not move up to origin's (unable to access origin) — `git fetch origin main:main` in your checkout");
    expect(asked.filter((verb) => verb === 'merge')).toEqual([]);
    expect(await caughtUp(on('works'), '/r', { onto: 'main', queued: true })).toBe('');
    expect(asked.at(-1)).toBe('merge');
  });

  it.each(['on it', 'on another branch'])('takes no unasked merge of a phone cut off while the commits are read, the checkout %s', async (where) => {
    const r = await queued();
    if (where === 'on another branch') {
      expect(r.store.updateTask(r.id, { landsOn: 'main' }).ok).toBe(true);
      sh(r.repo, ['checkout', '-q', '-b', 'other']);
    }
    cutOffAsPushReads(r.store, () => r.id);
    expect(said(await mergeTask(r.deps, r.repo, r.id, { auto: true }))).toContain('did not reach the merge queue: a phone that was cut off started it');
    expect([onOrigin(r.repo, r.ref), board(r.store, r.id)?.state]).toEqual(['', 'done']);
  });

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

  it('runs no changed host suite outside the sandbox on /merge', async () => {
    const r = await queued();
    writeFileSync(join(r.path, 'added.test.ts'), "onHost('host case', f);\nonSocket('socket case', f);\n");
    commitAll(r.path, 'add a host suite');
    await advanceBranch({ path: r.path, repo: r.repo, branch: board(r.store, r.id)?.branch ?? '' });
    recordCleanVerdict(cleanReviewRecord(r));
    const run = vi.spyOn(checkLane, 'runCheck');
    const reply = await mergeTask(r.deps, r.repo, r.id);
    expect(said(reply)).toContain(`waits in the merge queue as ${r.ref}`);
    expect(said(reply)).not.toContain('host run');
    expect(run).not.toHaveBeenCalled();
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
      expect(join).toHaveBeenCalledExactlyOnceWith('g7', `Fix what the merge queue found with goal g7 on main, so the whole suite passes with it:\n${why}`, 'implement', { dependsOn: [], origin: { kind: 'queue-fix', ref: 'g7' } });
      expect(resume).toHaveBeenCalledExactlyOnceWith(r.id, why, 'briefy');
    } finally {
      disposition.stop();
    }
  });

  // The queue's push publishes everything origin lacks, your own branch's unpushed commits too: all of it is read.
  it('sends nothing to the queue that would publish a secret Briefy knows past what origin holds', async () => {
    const r = await queued(), value = 'kept-out-fixture-value-0123456789';
    writeFileSync(join(r.repo, 'notes.txt'), `${value}\n`);
    commitAll(r.repo, 'note the value on main');
    useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
    onTestFinished(() => { useKeptOut([]); });
    expect([said(await mergeTask(r.deps, r.repo, r.id)), onOrigin(r.repo, r.ref)]).toEqual([expect.stringMatching(/did not reach the merge queue: notes\.txt in [0-9a-f]+ holds a secret Briefy knows/u), '']);
  });

  // Speed build 4 (2026-10-27): the gate on the trial merge ran the checks the queue's full run runs again — a /merge p90 of
  // 10.6 min, and its only reds that day were timeouts. A merge the queue takes runs none of the repo's declared checks here.
  it('queues a branch without running a declared check', async () => {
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

  it.each(['missing', 'running', 'blockers', 'failed'])('queues the work the user merged, running no host suite, when review has %s', async (review) => {
    const r = await queued();
    writeFileSync(join(r.path, 'host.test.ts'), "onHost('must wait for review', f);\n");
    commitAll(r.path, 'host suite');
    await advanceBranch({ path: r.path, repo: r.repo, branch: board(r.store, r.id)?.branch ?? '' });
    if (review === 'running') {
      recordCleanVerdict(cleanReviewRecord(r));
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
    }
    expect([reply.ok, said(reply).includes('host run')]).toEqual([true, false]);
    expect(run.mock.calls.filter((c) => JSON.stringify(c).includes('host.test.ts'))).toEqual([]);
    expect(onOrigin(r.repo, r.ref)).not.toBe('');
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
    expect(deps.seen.filter((e) => e.type === 'merge.red')).toMatchObject([{ taskId: r.id, into: 'main', checks: ['the whole suite'] }]);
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
    // Queued again by the user, then held by `mark` before the runner sends it back: it stays done, whatever the runner noted.
    const staysDone = async (at: string, mark: (store: typeof r.store, id: string) => void): Promise<void> => {
      await mergeTask(deps, r.repo, r.id);
      writeFileSync(join(state, 'queue'), `2026-10-27 ${at} out ${ref} ${onOrigin(r.repo, ref).slice(0, 8)} main's full run went red with it: src/a.test.ts (${log})\n`);
      mark(r.store, r.id);
      expect(await sentBack()).toContain(`it stays done; /merge ${r.id} queues it again, and scripts/gate.sh status says what failed`);
      expect(deps.seen.findLast((e) => e.type === 'task.alert' && e.kind === 'queue-out')).not.toHaveProperty('why');
    };
    // Work the user took off the board; back on the board, it is as before.
    await staysDone('13:22', markRemoved);
    r.store.updateTask(r.id, { dismissedAt: 0 });
    // Work a cut-off phone started.
    await staysDone('13:52', markCutOff);
  });
});
