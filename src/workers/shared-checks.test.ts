// The checks that stand for work as a whole run as that work's own commands did, on a real store, repo and check: a script
// that passes only where it has a variable of the terminal the work was typed in.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, describe, expect } from 'vitest';
import { createBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { holdSettings } from '../core/setting.js';
import { baseRedOn } from '../harness/base-red.js';
import { verifiedGoal } from '../harness/goal-check.js';
import { freshStore } from '../harness/fixture.js';
import { ranIn } from '../harness/merge-after.js';
import { gateMerge } from '../harness/pr-gate.js';
import { git } from '../harness/results.js';
import { bareOrigin } from '../harness/task-fixture.js';
import { checkoutAt } from '../harness/throwaway.js';
import { verifyWorktree, withRefused, type Check } from '../harness/verify.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { ok } from '../core/result.js';
import { valueOf } from '../memory/fixture.js';
import { filedWhere, type Origin } from '../memory/work-origin.js';
import { branchesIn } from '../tools/fixture.js';
import { workerLaunch } from '../tools/worker-launch.js';
import type { Decision, PermissionRequest, WorkerRef } from './adapter.js';
import { reachingAs } from './check-door.js';
import { commitFiles, fixtureRepo, gitSync, headSha, tempDir } from './fixture.js';
import { jailFor, real, unjailed } from './jail.js';
import { hostBackend, onHost } from './jail-fixture.js';
import { emptyReport } from './report.js';
import { opensOn, type OpenLaunch } from './sandbox-for.js';
import { checksFollow } from './sandbox-move.js';
import { sharedChecksBy } from './shared-checks.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';

const TYPED = 'as typed there';
const SEES = `test "$TYPED" = '${TYPED}'`;
const LAUNCH: OpenLaunch = {
  way: () => Promise.resolve(ok('config')), others: () => Promise.resolve([]),
  launch: (_cwd, onPermission) => ({ onPermission, asYou: launchWith() }),
};

const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); holdSettings({}); });

/** A repo whose one check is `run`, with a commit of work on it, where the user's own work runs with no sandbox. `said`: what
 *  the person answers to a push. */
const project = async (run: string, o: { readonly files?: Readonly<Record<string, string>>; readonly own?: readonly string[]; readonly open?: OpenLaunch; readonly said?: (ref: WorkerRef, req: PermissionRequest) => Decision } = {}) => {
  const checks = [{ name: 'check', run, ...(o.own === undefined ? {} : { own: [...o.own] }) }];
  const repo = await fixtureRepo({ '.briefy.json': `${JSON.stringify({ checks })}\n`, ...o.files }, 'the project'), base = headSha(repo);
  await commitFiles(repo, { 'a.ts': 'export {};\n' }, 'the work');
  const store = freshStore(), own = ownWorkIn(() => store, () => undefined), terminal = terminalWith({ TYPED });
  holdSettings({ [repo]: { ownWork: 'open' } });
  const { shared } = opensOn({
    jail: hostBackend(), repo, bus: createBus(), traced: own.traced, terminalOf: own.terminalOf, sharedRun: own.sharedRun, open: o.open ?? LAUNCH,
    onPermission: (ref, req) => Promise.resolve(o.said?.(ref, req) ?? 'deny'),
  });
  stops.push(sharedChecksBy(repo, shared), () => { store.close(); });
  const filed = (origin: Origin): Origin => filedWhere(origin, () => true), typed = filed(own.asPersonIn(terminal)({ kind: 'typed', ref: 't1' }));
  /** A task whose worker ran with no sandbox. */
  const task = (origin: Origin = typed, goalId?: string): string => {
    const id = valueOf(store.addTaskFrom(origin, 'add the box', 'implement'));
    if (goalId !== undefined) valueOf(store.updateTask(id, { goalId }));
    own.started(id, 'open');
    return id;
  };
  const lands = (work: string): Promise<readonly Check[]> => reachingAs(repo, work, () => ranIn(git, repo, { sha: headSha(repo), from: base, checks }));
  const passes = async (work: string): Promise<boolean> => (await lands(work)).every((c) => c.ok);
  return { repo, base, store, own, terminal, typed, filed, task, lands, passes };
};

describe('a landing’s check', () => {
  onHost('has the variables of the terminal its task was typed in, until a sandboxed worker was started on it, which holds for good', async () => {
    const p = await project(SEES), id = p.task();
    expect(await p.passes(id)).toBe(true);
    p.own.started(id, 'sandboxed');
    expect(await p.passes(id)).toBe(false);
    p.own.started(id, 'open');
    expect(await p.passes(id)).toBe(false);
  });

  onHost('has them for a goal whose tasks are all the user’s, and not once one of them is another sender’s', async () => {
    const p = await project(SEES), goal = valueOf(p.store.addGoalFrom(p.typed, 'ship search'));
    p.task({ kind: 'goal', ref: goal }, goal);
    expect(await p.passes(goal)).toBe(true);
    p.task({ kind: 'phone', ref: 'm1' }, goal);
    expect(await p.passes(goal)).toBe(false);
  });

  onHost('goes back to the sandbox where that environment is not held, and its red says so', async () => {
    const p = await project(SEES), id = p.task(p.filed(p.own.asPerson({ kind: 'typed', ref: 't1' })));
    expect((await p.lands(id)).map((c) => [c.ok, withRefused(c).split('\n· ').at(-1)])).toEqual([[false, expect.stringMatching(/^it ran in Briefy’s sandbox: the environment of the terminal its work was typed in is not available/u)]]);
  });

  onHost('keeps a branch and a setting it writes out of the user’s repository, and leaves no checkout behind', async () => {
    const p = await project(`git branch made && git config user.nickname made && ${SEES}`);
    expect(await p.passes(p.task())).toBe(true);
    expect([branchesIn(p.repo), gitSync(p.repo, ['config', '--default', 'none', 'user.nickname']), gitSync(p.repo, ['worktree', 'list']).split('\n').length]).toEqual(['main', 'none', 1]);
  });

  /** An install that finished, holding one package. */
  const installed = (dir: string, name: string): void => {
    mkdirSync(join(dir, 'node_modules', name), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
  };
  onHost('is given copies of the packages of the user’s checkout, and none of another task’s', async () => {
    const p = await project(`test ! -e node_modules/theirs && test ! -L node_modules/mine && touch node_modules/mine/made && ${SEES}`), other = join(await tempDir(), 'wt');
    gitSync(p.repo, ['worktree', 'add', '-q', '--detach', other, 'HEAD']);
    installed(other, 'theirs');
    const id = p.task();
    // With none in the user's checkout it has none at all.
    expect((await p.lands(id)).map((c) => [c.ok, c.evidence.includes('node_modules/mine/made')])).toEqual([[false, true]]);
    installed(p.repo, 'mine');
    expect([await p.passes(id), existsSync(join(p.repo, 'node_modules', 'mine', 'made'))]).toEqual([true, false]);
  });

  onHost('runs in a folder no sandboxed process may write, which goes when it is over', async () => {
    const p = await project(SEES), id = p.task(), sandboxed = jailFor({ worktree: p.repo, home: homedir(), backend: hostBackend(), net: 'none', vendor: [], denied: [], guarded: [], writable: [p.repo] });
    const dir = await reachingAs(p.repo, id, async () => {
      const cut = await checkoutAt(git, p.repo, 'HEAD', { shared: true });
      if (!cut.ok) throw new Error(cut.error);
      expect(existsSync(join(cut.value.dir, 'a.ts'))).toBe(true);
      await cut.value.drop();
      return cut.value.dir;
    });
    const file = join(dir, 'a.ts');
    expect([dir.startsWith(`${join(real(paths.home), 'checks')}${sep}`), sandboxed.rules.writes(file), sandboxed.forChecks().rules.writes(file), existsSync(dir)]).toEqual([true, false, false, false]);
  });

  onHost('takes what a daemon that stopped left, its entry in the user’s repository included', async () => {
    const p = await project(SEES), left = join(paths.home, 'checks', `${String(spawnSync('true').pid)}.left`);
    mkdirSync(left, { recursive: true });
    writeFileSync(join(left, 'repo'), p.repo);
    gitSync(p.repo, ['worktree', 'add', '-q', '--detach', join(left, 'app'), 'HEAD']);
    expect(await p.passes(p.task())).toBe(true);
    expect([existsSync(left), gitSync(p.repo, ['worktree', 'list']).split('\n').length]).toEqual([false, 1]);
  });

  onHost.each([['goes on a yes', 'allow', false, true], ['stays on a no', 'deny', false, false], ['stays once its work has left for the sandbox', 'allow', true, false]] as const)('asks about a push at this machine under its task’s id, and it %s', async (_what, answer, leaves, went) => {
    // The remote is where no sandbox writes: a check that is red runs once more, by then in the sandbox.
    const asked: (readonly [WorkerRef, string])[] = [];
    const said = (ref: WorkerRef, { what }: PermissionRequest): Decision => { asked.push([ref, what]); if (leaves) p.own.started(id, 'sandboxed'); return answer; };
    const p = await project('git push -q origin HEAD:refs/heads/made', { open: workerLaunch, said }), id = p.task(), origin = bareOrigin(p.repo, dirname(paths.home));
    expect(await p.passes(id)).toBe(went);
    expect(asked[0]).toEqual([{ workerId: `checks-${id}`, taskId: id, mode: 'implement', open: true }, expect.stringContaining('refs/heads/made')]);
    expect(branchesIn(origin)).toBe(went ? 'made' : '');
  });
});

describe('every other check that stands for work', () => {
  // The run with the check's own files as the base has them, inside the task's own gate.
  onHost('has them where the task changed the check’s own files', async () => {
    const p = await project('sh scripts/check.sh', { files: { 'scripts/check.sh': `${SEES}\n` }, own: ['scripts/**'] }), goal = valueOf(p.store.addGoalFrom(p.typed, 'ship search')), part: Origin = { kind: 'goal', ref: goal }, id = p.task(part, goal);
    await commitFiles(p.repo, { 'scripts/check.sh': `# read again\n${SEES}\n` }, 'its own files');
    const jail = checksFollow(unjailed(), { kept: 'open', other: () => unjailed(), opened: { terminal: p.terminal, asYou: launchWith() }, isOpen: () => true });
    const report = emptyReport({ summary: 'the work', changes: ['a.ts', 'scripts/check.sh'].map((path) => ({ path, kind: 'modified', note: '' })) });
    const gated = async () => {
      const v = await reachingAs(p.repo, id, () => verifyWorktree({ cwd: p.repo, base: p.base, mode: 'implement', jail, report }));
      return v.checks.filter((c) => c.name === 'check').map((c) => [c.ok, c.pinned, c.boxed]);
    };
    expect(await gated()).toEqual([[true, ['scripts/check.sh'], undefined]]);
    // Another task of its goal ran in the sandbox, so this run does, and says it.
    p.own.started(p.task(part, goal), 'sandboxed');
    expect(await gated()).toEqual([[false, ['scripts/check.sh'], expect.stringContaining('not every task')]]);
  });

  /** A repo whose check fails one case of this name wherever it runs, and a reading of a red of `id` against its base. */
  const redBefore = async (name: string, open?: OpenLaunch) => {
    const said = (test: string): string => ` FAIL  a.test.ts > ${test}\n Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)\n`;
    const p = await project('sh said.sh', { files: { 'said.sh': `cat <<END\n${said(name)}END\nexit 1\n` }, ...(open === undefined ? {} : { open }) });
    const goal = valueOf(p.store.addGoalFrom(p.typed, 'ship search')), part = (): string => p.task({ kind: 'goal', ref: goal }, goal), id = part();
    valueOf(p.store.updateTask(id, { worktree: p.repo, base: p.base, repo: p.repo }));
    const before = async (more: Partial<Check>): Promise<number> => (await baseRedOn(p.store)(id, [{ name: 'check', ok: false, evidence: said(TYPED), ...more }])).red.length;
    return { ...p, id, part, before };
  };
  onHost('has them on the commit the task started from, and is compared only with a run that had them too', async () => {
    const { before } = await redBefore('$TYPED');
    expect([await before({ open: true }), await before({})]).toEqual([1, 0]);
  });

  onHost('is not taken as a red from before the task where its run on the base alone was sandboxed', async () => {
    const mixed = await redBefore(TYPED);
    mixed.own.started(mixed.part(), 'sandboxed');
    expect([await mixed.before({ open: true }), await mixed.before({})]).toEqual([0, 1]);
    // Its work leaves for the sandbox while the run on the base is being launched.
    const leaves: OpenLaunch = { ...LAUNCH, launch: (_cwd, onPermission) => ({ onPermission, asYou: launchWith({ start: () => { left.own.started(left.id, 'sandboxed'); return Promise.resolve({ env: {}, done: () => undefined }); } }) }) };
    const left = await redBefore(TYPED, leaves);
    expect(await left.before({ open: true })).toBe(0);
  });

  onHost('has them on a goal’s branch, in a checkout of its own', async () => {
    const p = await project(`test "$(basename "$PWD")" = app && ${SEES}`), goal = valueOf(p.store.addGoalFrom(p.typed, 'ship search')), path = `${p.repo}-goal`;
    p.task({ kind: 'goal', ref: goal }, goal);
    gitSync(p.repo, ['worktree', 'add', '-q', '-b', 'goal', path, 'HEAD']);
    await commitFiles(path, { 'b.ts': 'export {};\n' }, 'the goal’s work');
    const v = await verifiedGoal({ store: p.store, bus: createBus(), jail: () => unjailed() }, goal, { path, repo: p.repo, base: headSha(p.repo), branch: 'goal' }, 'search ships');
    expect(v.checks?.filter((c) => c.name === 'check').map((c) => c.ok)).toEqual([true]);
    expect(gitSync(p.repo, ['worktree', 'list']).split('\n')).toHaveLength(2);
  });

  onHost('has them on a pull request merged with its base, only where the user’s own branch holds that base', async () => {
    const p = await project(SEES), id = p.task();
    bareOrigin(p.repo);
    gitSync(p.repo, ['push', '-q', 'origin', 'main']);
    gitSync(p.repo, ['checkout', '-q', '-b', 'pr']);
    await commitFiles(p.repo, { 'b.ts': 'export {};\n' }, 'the pull request');
    const pr = { base: 'main', branch: 'pr', pushed: headSha(p.repo) }, gated = () => reachingAs(p.repo, id, () => gateMerge(git, p.repo, pr));
    gitSync(p.repo, ['checkout', '-q', 'main']);
    expect(await gated()).toEqual([]);
    await commitFiles(p.repo, { 'c.ts': 'export {};\n' }, 'another’s, merged there');
    gitSync(p.repo, ['push', '-q', 'origin', 'main']);
    gitSync(p.repo, ['reset', '-q', '--hard', 'HEAD~1']);
    expect((await gated()).map((c) => c.tail)).toEqual([expect.stringContaining('it ran in Briefy’s sandbox: commits of the pull request or of main are not in your local branches')]);
  });
});
