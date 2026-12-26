// A worker with no sandbox, on the real gate and a real remote: what its commands push asks as the dial says, whatever
// starts the push.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { createBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { quoted } from '../core/shell.js';
import { capabilityNamed } from '../evals/kit.js';
import type { OwnCall } from '../providers/types.js';
import { denialOf, SHOWN_AS_COMMAND, type Decision, type PermissionRequest, type SpawnOptions } from '../workers/adapter.js';
import type { PushAsking } from '../workers/open-launch.js';
import { describePermission, isUnjailed } from '../workers/describe.js';
import { workerEnv } from '../workers/env.js';
import { commitFiles, gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { terminalWith } from '../workers/terminal-env-fixture.js';
import { unjailed } from '../workers/jail.js';
import { outsideIn } from '../workers/outside.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { terminalWay } from '../workers/worker-git.js';
import { opensOn } from '../workers/sandbox-for.js';
import { callKey } from '../workers/waits.js';
import { branchesIn, remotePair, went } from './fixture.js';
import { openGate, openRun as ran } from './open-run-fixture.js';
import { workersWay } from './push-ask.js';
import { weighSession, workerLaunch } from './worker-launch.js';

const SCRIPT = 'sh ship.sh', COMMIT = 'git -c user.email=t@t -c user.name=t commit -q --allow-empty -m two';

/** An open worker's launch on `work`, begun, with every ask kept and allowed. */
const started = async (work: string) => {
  const asked: PermissionRequest[] = [], { asYou, onPermission } = workerLaunch.launch(work, (req) => { asked.push(req); return Promise.resolve('allow'); });
  const begun = await asYou?.start({});
  if (begun === undefined) throw new Error('an open worker was given no launch');
  return { asked, begun, onPermission, ended: asYou?.ended };
};

describe('a push from an open worker', () => {
  it('asks where a script makes it, and goes on a yes', async () => {
    const { cards, branches, remote } = await ran([SCRIPT]);
    expect(cards).toEqual([`w1: a command it ran pushes: it publishes: git sends HEAD to refs/heads/main to origin (${remote})`]);
    expect(branches).toBe('main');
  });

  it('asks from a command that runs in the user’s terminal’s environment, whose own git config still holds', async () => {
    const terminal = terminalWith({ JAVA_HOME: '/opt/jdk', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.nickname', GIT_CONFIG_VALUE_0: 'ann' });
    const { cards, answers, branches } = await ran(['echo "$JAVA_HOME"; git config user.nickname', SCRIPT], { terminal });
    expect(answers[0]).toBe('/opt/jdk\nann');
    expect([cards.filter((c) => c.includes('a command it ran pushes')).length, branches]).toEqual([1, 'main']);
  });

  it('stays off the remote on a no, and the worker reads why', async () => {
    const { cards, branches, answers } = await ran([SCRIPT], { reply: 'deny' });
    expect([cards.length, branches]).toEqual([1, '']);
    expect(answers[0]).toContain('not pushed: denied by the user');
  });

  it('is parked on full-auto, with nobody asked', async () => {
    const { cards, parked, branches, answers } = await ran([SCRIPT], { dial: 'full-auto' });
    expect([cards, parked.length, branches]).toEqual([[], 1, '']);
    expect(answers[0]).toContain('not pushed: parked because: outward');
  });

  it('asks once where the command names it, and again for a script that makes the same push later', async () => {
    const { cards, branches, work, remote } = await ran(['git push origin HEAD:main', COMMIT, SCRIPT]);
    expect(cards.map((c) => c.split(':')[1])).toEqual([' run', ' a command it ran pushes']);
    expect(branches).toBe('main');
    expect(gitIn(remote, ['rev-parse', 'main'])).toBe(gitIn(work, ['rev-parse', 'HEAD']));
  });

  it('is not covered by an “always” given for another', async () => {
    const { cards, work, remote } = await ran([SCRIPT, 'git push origin HEAD:other'], { reply: 'always' });
    expect(cards).toHaveLength(2);
    expect(gitIn(remote, ['rev-parse', 'other'])).toBe(gitIn(work, ['rev-parse', 'HEAD']));
  });

  it.each([
    ['a script’s', SCRIPT],
    ['one its command names', 'git push origin HEAD:main'],
  ])('asks each time, and says the address the remote has by then, after an “always” to %s', async (_whose, push) => {
    const { cards, work, remote } = await ran([push, COMMIT, push, 'git clone -q --bare "$(git remote get-url origin)" ../other.git', 'git remote set-url origin "$(cd ../other.git && pwd -P)"', COMMIT, push], { reply: 'always' });
    const other = join(work, '..', 'other.git'), asked = cards.filter((c) => c.includes(push === SCRIPT ? 'a command it ran pushes' : `run: ${push}`));
    expect(asked.map((card) => [remote, other].find((to) => card.includes(to)))).toEqual([remote, remote, other]);
    expect(gitIn(other, ['rev-parse', 'main'])).toBe(gitIn(work, ['rev-parse', 'HEAD']));
    expect(gitIn(remote, ['rev-parse', 'main'])).not.toBe(gitIn(work, ['rev-parse', 'HEAD']));
  });

  it('is asked about and logged without the sign-in its address carries, and goes to the address as it is', async () => {
    const { work, remote } = await remotePair(), hosts = join(work, '..', 'hosts'), ssh = join(work, '..', 'ssh');
    // Stands in for ssh: notes the host it is given, and runs the remote's command here.
    writeFileSync(ssh, `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(hosts)}\nfor last; do :; done\nexec sh -c "$last"\n`, { mode: 0o755 });
    gitIn(work, ['config', 'core.sshCommand', ssh]);
    gitIn(work, ['config', 'ssh.variant', 'simple']);
    const { asked, begun, onPermission } = await started(work), logged = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      for (const signIn of ['ann:held-1', 'ann:held-2']) {
        const url = `ssh://${signIn}@host.example${remote}`;
        gitIn(work, ['remote', 'set-url', 'origin', url]);
        gitIn(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', signIn.slice(-1)]);
        expect(await went(work, ['push', 'origin', 'HEAD:main'], begun.env)).toBe(true);
        await onPermission(describePermission('Bash', { command: `git push ${url} HEAD:main` }, work));
      }
      expect(gitIn(remote, ['rev-parse', 'main'])).toBe(gitIn(work, ['rev-parse', 'HEAD']));
      expect(readFileSync(hosts, 'utf8')).toContain('ann:held-1@host.example\nann:held-2@host.example');
      expect([asked.length, JSON.stringify([asked, logged.mock.calls]).includes('held-')]).toEqual([4, false]);
      // One place, whichever sign-in.
      const [script, command, ...again] = asked.map((req) => req.input);
      expect([script, command]).toEqual(again);
      expect(asked[0]?.what).toContain(`ssh://ann@host.example${remote}`);
    } finally { begun.done(); logged.mockRestore(); }
  });

  it('asks once for each of two commands at once that name their push', async () => {
    const { work, remote } = await remotePair(), { asked, begun, onPermission } = await started(work);
    try {
      for (const branch of ['one', 'two']) await onPermission({ ...describePermission('Bash', { command: `git push origin HEAD:${branch}` }, work), callId: branch });
      for (const branch of ['one', 'two']) expect(await went(work, ['push', 'origin', `HEAD:${branch}`], begun.env)).toBe(true);
      expect([asked.length, branchesIn(remote)]).toEqual([2, 'one\ntwo']);
    } finally { begun.done(); }
  });

  it('asks again once the command that was allowed to make it is over, though it had nothing to send', async () => {
    const { work, remote } = await remotePair(), { asked, begun, onPermission, ended } = await started(work), push = ['push', 'origin', 'HEAD:main'];
    try {
      expect(await went(work, push, begun.env)).toBe(true);
      await onPermission({ ...describePermission('Bash', { command: 'git push origin HEAD:main' }, work), callId: 'one' });
      expect(await went(work, push, begun.env)).toBe(true);
      expect(asked).toHaveLength(2);
      ended?.('one');
      gitIn(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two']);
      await onPermission({ ...describePermission('Bash', { command: 'sh ship.sh' }, work), callId: 'two' });
      expect(await went(work, push, begun.env)).toBe(true);
      expect(asked.slice(2).map(({ what }) => what.split(':')[0])).toEqual(['run', 'a command it ran pushes']);
      expect(gitIn(remote, ['rev-parse', 'main'])).toBe(gitIn(work, ['rev-parse', 'HEAD']));
    } finally { begun.done(); }
  });

  it('is told from one that is shown alike by the address git has, which the request does not hold', async () => {
    const { work } = await remotePair(), asked: PermissionRequest[] = [];
    const { onPermission } = workerLaunch.launch(work, (req) => { asked.push(req); return Promise.resolve('deny'); });
    for (const address of ['https://host.example/app.git?key=held-1', 'https://host.example/app.git?key=held-2', 'https://host.example/app.git?key=held-2']) {
      gitIn(work, ['remote', 'set-url', 'origin', address]);
      await onPermission(describePermission('Bash', { command: 'git push origin HEAD:main' }, work));
    }
    const [one, two, again] = asked.map(callKey);
    expect([one === two, two === again, JSON.stringify(asked).includes('held-')]).toEqual([false, true, false]);
  });

  it('runs as the person edited it, to the address it had where they left that as it was shown', async () => {
    const { work } = await remotePair(), command = 'git push https://ann:held@host.example/app.git HEAD:main';
    const edited = (to: string) => workerLaunch.launch(work, () => Promise.resolve({ edit: { command: `git push ${to} HEAD:next` } })).onPermission(describePermission('Bash', { command }, work));
    expect(await edited('https://host.example/app.git')).toEqual({ edit: { command: 'git push https://ann:held@host.example/app.git HEAD:next' } });
    expect(await edited('https://host.example/other.git')).toEqual({ edit: { command: 'git push https://host.example/other.git HEAD:next' } });
  });

  it('is named on its command’s card from any folder of the checkout, and by git’s own ask from another checkout', async () => {
    const { work, remote } = await remotePair(), other = await remotePair(), { asked, begun, onPermission } = await started(work), push = 'git push origin HEAD:main';
    mkdirSync(join(work, 'packages'));
    try {
      for (const folder of ['packages', other.work]) await onPermission(describePermission('Bash', { command: `cd ${folder} && ${push}` }, work));
      expect(asked.map(({ what }) => [remote, other.remote].filter((to) => what.includes(to)))).toEqual([[remote], []]);
      expect(await went(other.work, ['push', 'origin', 'HEAD:main'], begun.env)).toBe(true);
      expect(asked[2]?.what).toMatch(/^a command it ran pushes/u);
      expect(asked[2]?.what).toContain(other.remote);
    } finally { begun.done(); }
  });

  it('is shown without the query of its address', async () => {
    const { work } = await remotePair(), asked: PermissionRequest[] = [];
    gitIn(work, ['remote', 'set-url', 'origin', 'https://host.example/app.git?key=held']);
    const { onPermission } = workerLaunch.launch(work, (req) => { asked.push(req); return Promise.resolve('deny'); });
    for (const command of ['git push origin HEAD:main', 'git push https://host.example/app.git?key=held HEAD:main', 'curl https://host.example/list?page=2']) await onPermission(describePermission('Bash', { command }, work));
    expect(JSON.stringify(asked)).not.toContain('held');
    expect(asked[2]?.input).toEqual({ command: 'curl https://host.example/list?page=2' });
  });

  it('is not asked about where it has nothing to send', async () => {
    const { cards, answers } = await ran(['git push origin HEAD:main', SCRIPT]);
    expect(cards).toHaveLength(1);
    expect(answers[1]).not.toContain('not pushed');
  });
});

/** The launch of an open worker in `work`, on `gate`. */
const launched = (work: string, gate: SpawnOptions['onPermission'], run?: Parameters<typeof workerLaunch.launch>[2]) => {
  const { asYou, onPermission } = workerLaunch.launch(work, gate, run);
  if (asYou === undefined) throw new Error('an open worker was given no launch');
  return { asYou, onPermission };
};
type OpenLaunched = ReturnType<typeof launched>['asYou'];
/** Whether a push goes out as one a script makes, in commands started with `o`. */
const scripted = async (asYou: OpenLaunched, work: string, o?: Parameters<OpenLaunched['start']>[1]): Promise<boolean> => {
  const { env, done } = await asYou.start({}, o);
  try { return await went(work, ['push', 'origin', 'HEAD:main'], env); } finally { done(); }
};
/** What turns the push hook off for git: the one in its config, and the one of a hooks folder. */
const OFF = "'hook.briefy-push.enabled'='false' 'core.hooksPath'='/dev/null'";
const shell = (command: string): OwnCall => ({ kind: 'shell', command });

it.each([['its config', {}], ['a hooks folder', { hooksFolder: true }]] as const)('asks at a push a script makes, by %s, where its git was read to ask so', async (_way, run) => {
  const { work } = await remotePair(), asked: string[] = [];
  const open = (answer: Decision): OpenLaunched => launched(work, ({ what }) => { asked.push(what); return Promise.resolve(answer); }, run).asYou;
  const { env, done } = await open('deny').start({});
  done();
  expect(Object.values(env).includes('core.hooksPath')).toBe('hooksFolder' in run);
  expect([await scripted(open('deny'), work), await scripted(open('allow'), work), asked.length]).toEqual([false, true, 2]);
});

describe('an open worker’s launch, for a CLI whose own mode decides its calls', () => {
  const NAMED = 'git push origin HEAD:main', CLI_DECIDES = { cliDecides: true } as const;
  /** A repo with a remote, and a `.env` that holds a key. */
  const keyed = async (): Promise<string> => {
    const { work } = await remotePair();
    writeFileSync(join(work, '.env'), 'SERVICE_KEY=held\n');
    return work;
  };
  /** A call the CLI asks leave for, put to the person as the adapter does; `session`: what the CLI suggests with it. */
  const putBy = ({ asYou, onPermission }: ReturnType<typeof launched>, work: string, session?: string) =>
    async (tool: string, input: Readonly<Record<string, unknown>>, call: OwnCall): Promise<unknown> => onPermission(await asYou.asked(call, { ...describePermission(tool, input, work), lasts: session === undefined ? undefined : { session, project: session }, cliDecidesNow: true }));
  /** The calls Briefy asks about in a CLI's stead: a read of a secret, by command and by tool. */
  const readSecret = async (put: ReturnType<typeof putBy>, work: string): Promise<void> => {
    await put('Bash', { command: 'cat .env' }, shell('cat .env'));
    await put('Read', { file_path: join(work, '.env') }, { kind: 'read', path: join(work, '.env') });
  };

  it('puts what the CLI asks, and a script’s push, to the person on full-auto, and parks a read of a secret', async () => {
    const work = await keyed();
    const { cards, parked, gate, close } = openGate(work, { dial: 'full-auto', reply: 'deny', ...CLI_DECIDES }), open = launched(work, gate, CLI_DECIDES), put = putBy(open, work);
    try {
      await put('Bash', { command: 'make tidy' }, shell('make tidy'));
      await put('Bash', { command: NAMED }, shell(NAMED));
      expect(await scripted(open.asYou, work, { person: true })).toBe(false);
      expect([cards.length, parked.length]).toEqual([3, 0]);
      await readSecret(put, work);
      expect([cards.length, parked.length]).toEqual([3, 2]);
    } finally { close(); }
  });

  it('offers what the CLI suggests for its session or the project on the CLI’s own asks, never where Briefy asks', async () => {
    const work = await keyed(), offered: (string | undefined)[] = [];
    const put = putBy(launched(work, (req) => { offered.push(req.lasts?.project); return Promise.resolve('allow'); }, CLI_DECIDES), work, 'the CLI’s rule');
    const own = ['make tidy', 'git -c user.name=x status', 'GIT_CONFIG_NOSYSTEM=1 git status'];
    const once = [NAMED, 'git -c hook.name.enabled=true status', 'git -c include.path=own.cfg status', 'git --config-env=includeIf.gitdir:/w/.path=OWN status', 'git -c core.hooksPath=own status', 'git -c CORE.HOOKSPATH=own status', 'git --config-env=core.hooksPath=OWN status', 'git --config-env core.hookspath=OWN status', 'GIT_CONFIG_COUNT=1 make tidy', "bash -c 'export GIT_CONFIG_PARAMETERS=x; make tidy'", 'env -u GIT_CONFIG_VALUE_0 make tidy'];
    for (const command of [...own, ...once]) await put('Bash', { command }, shell(command));
    await readSecret(put, work);
    await put('Edit', { file_path: '/etc/hosts' }, { kind: 'edit', path: '/etc/hosts' });
    // The last three: a secret read by a command and by a tool, and a file outside the project.
    expect(offered).toEqual([...own.map(() => 'the CLI’s rule'), ...once.map(() => undefined), undefined, undefined, undefined]);
  });

  it('asks first at a publish, a secret and a file outside the project, and of the rest only while the CLI’s mode is not the dial’s', async () => {
    const work = await keyed();
    const { asYou } = launched(work, () => Promise.resolve('allow'), CLI_DECIDES);
    const firsts = (calls: readonly OwnCall[], { drifted }: { readonly drifted: boolean }): Promise<readonly boolean[]> => Promise.all(calls.map((call) => asYou.first('u1', call, drifted)));
    const looks: readonly OwnCall[] = [shell('ls'), { kind: 'read', path: join(work, 'a.ts') }];
    const works: readonly OwnCall[] = [shell('npm test'), { kind: 'edit', path: join(work, 'a.ts') }, { kind: 'other', name: 'SomeNewTool', input: {} }];
    expect(await firsts([shell(NAMED), shell('cat .env'), { kind: 'read', path: join(work, '.env') }, { kind: 'edit', path: '/etc/hosts' }], { drifted: false })).toEqual([true, true, true, true]);
    expect(await firsts([...looks, ...works], { drifted: false })).toEqual([false, false, false, false, false]);
    expect(await firsts([...looks, ...works], { drifted: true })).toEqual([false, false, true, true, true]);
  });

  it('leaves the administrator’s commands to a CLI’s own mode while that mode decides, and asks at them where Briefy’s dial is the one check', async () => {
    const work = await keyed(), ADMIN = 'sudo ls', req = describePermission('Bash', { command: ADMIN }, work);
    const { asYou } = launched(work, () => Promise.resolve('allow'), CLI_DECIDES), theirs = openGate(work, { dial: 'full-auto', ...CLI_DECIDES });
    try {
      expect([await asYou.first('u1', shell(ADMIN), false), await theirs.gate({ ...req, cliDecidesNow: true })]).toEqual([false, 'allow']);
      expect([theirs.cards.length, theirs.parked.length]).toEqual([0, 0]);
      expect([await asYou.first('u1', shell(ADMIN), true), denialOf(await theirs.gate(req))]).toEqual([true, expect.stringContaining('it runs as the administrator')]);
      expect([theirs.cards.length, theirs.parked.length]).toEqual([0, 1]);
      expect((await asYou.asked(shell(ADMIN), req)).what).toContain('it runs as the administrator');
    } finally { theirs.close(); }
    const asks = await ran([ADMIN], { reply: 'deny' }), nobody = await ran([ADMIN], { dial: 'full-auto' });
    expect([asks, nobody].map(({ cards, parked }) => [cards.length, parked.length])).toEqual([[1, 0], [0, 1]]);
  });
});

describe('a file tool’s read in a session with no sandbox', () => {
  it('asks about a call that it cannot read where it would weigh it, and about no other tool', async () => {
    const weigh = weighSession(await tempDir());
    expect(await weigh({ kind: 'other', name: 'Shell', input: {}, unread: true })).toMatchObject({ why: 'Briefy cannot tell what Shell does here' });
    expect(await weigh({ kind: 'other', name: 'look', input: {}, unknown: true })).toBeNull();
  });

  it('asks at a key or a token in Briefy’s home, by where a link leads too, and at nothing else in it', async () => {
    const cwd = await tempDir(), weigh = weighSession(cwd), token = join(paths.home, 'browser-key.json');
    symlinkSync(token, join(cwd, 'link.json'));
    const said = await Promise.all([token, 'link.json', join(paths.home, 'notes.txt')].map((path) => weigh({ kind: 'read', path })));
    expect(said.map((one) => one?.why)).toEqual(['it reads a secret', 'it reads a secret', undefined]);
  });
});

describe('a command in a session with no sandbox that has moved into a worktree', () => {
  it('deletes the worktree’s own files unasked, and asks before it deletes one of the main checkout', async () => {
    // Past the temp folder, where a file counts as the user's.
    const dir = mkdtempSync(join(process.cwd(), '.scratch-moved-'));
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }); });
    const work = await tempRepo(dir), tree = join(work, CONFIG_DIR, 'worktrees', 'side');
    await commitFiles(work, { 'a.txt': 'one\n' }, 'base');
    gitIn(work, ['worktree', 'add', '-q', '--detach', tree]);
    const weigh = weighSession(work), said = async (command: string): Promise<string | undefined> => (await weigh({ kind: 'shell', command, from: tree }))?.why;
    expect(await said('rm a.txt')).toBeUndefined();
    expect(await said(`rm ${join(relative(tree, work), 'a.txt')}`)).toMatch(/^it deletes or replaces a file of yours past the project/u);
  });
});

describe('an open worker’s launch', () => {
  afterEach(() => { holdSettings({}); });

  it('puts a file tool’s read of a secret as the command it amounts to, by where a link leads too, and takes no edit of it', async () => {
    const { work } = await remotePair(), asked: PermissionRequest[] = [];
    writeFileSync(join(work, '.env'), 'SERVICE_KEY=held\n');
    symlinkSync('.env', join(work, 'notes.txt'));
    const { onPermission } = workerLaunch.launch(work, (req) => { asked.push(req); return Promise.resolve({ edit: { command: 'ls' } }); });
    for (const name of ['.env', 'notes.txt']) expect(denialOf(await onPermission(describePermission('Read', { file_path: name }, work)))).toBe(SHOWN_AS_COMMAND);
    expect(asked.map(({ tool, input }) => [tool, JSON.stringify(input).includes('.env')])).toEqual([['Bash', true], ['Bash', true]]);
    await onPermission(describePermission('Read', { file_path: 'ship.sh' }, work));
    expect(asked[2]?.tool).toBe('Read');
  });

  it('keeps its worker in the sandbox, and says why, where git does not answer', async () => {
    const git = join(await tempDir(), 'git');
    writeFileSync(git, '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    holdSettings({ '/repo': { ownWork: 'open' } });
    const bus = createBus(), notes: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') notes.push(e.detail); });
    const starts = opensOn({ jail: 'seatbelt', repo: '/repo', bus, traced: () => true, open: { ...workerLaunch, way: (on, shells) => workersWay(on, shells, 300) } });
    const start = { adapter: { capability: { ...capabilityNamed('raw-ollama', 'plan'), mayOpen: '/bin/sh' } }, taskId: '1', mode: 'implement' } as const;
    await starts.readGit(start, async (asks) => ({ ok: true, value: { file: git, version: '', way: await asks?.(git, { env: workerEnv(), each: [] }) ?? err('not asked') } }));
    expect(starts.runsOf(start).run).toEqual({});
    expect(notes).toEqual([expect.stringContaining(`${git} did not run a hook set in config (git help config: hook.<name>.command, from git 2.54) or one in a hooks folder (git help config: core.hooksPath) — it did not answer in time`)]);
  });

  it('is not where the terminal the task was typed in turns every push hook off, and the row says so', async () => {
    // Git is asked in the folder itself, so it has to be there.
    const repo = await tempDir();
    holdSettings({ [repo]: { ownWork: 'open' } });
    const bus = createBus(), notes: string[] = [], off = terminalWith({ GIT_CONFIG_PARAMETERS: OFF }), on = terminalWith();
    bus.subscribe((e) => { if (e.type === 'task.alert') notes.push(e.detail); });
    const starts = opensOn({ jail: 'seatbelt', repo, bus, traced: () => true, terminalOf: ([id]) => (id === '1' ? off : on), open: { ...workerLaunch, others: () => Promise.resolve([]) } });
    const start = { adapter: { capability: { ...capabilityNamed('raw-ollama', 'plan'), mayOpen: '/bin/sh' } }, taskId: '1', mode: 'implement' } as const, other = { ...start, taskId: '2' };
    for (const each of [start, other]) await starts.readGit(each, () => Promise.resolve({ ok: false, error: 'not the one its commands find' }));
    expect([starts.runsOf(start).run, starts.runsOf(other).run]).toEqual([{}, { open: true }]);
    expect(notes).toEqual([expect.stringMatching(/^This task runs in Briefy’s sandbox: \S+ did not run a hook set in config/u)]);
  });

  it('is read in each shell a command may run in, with that terminal’s variables and no startup file of a login', async () => {
    const { work } = await remotePair(), home = await tempDir();
    for (const file of ['.profile', '.bash_profile']) writeFileSync(join(home, file), `export GIT_CONFIG_PARAMETERS=${quoted(OFF)}\n`);
    /** What git said in each shell. The account's stands for each that is found where it names none a CLI takes. */
    const readIn = async (more: Readonly<Record<string, string>>): Promise<Readonly<Record<string, unknown>>> => {
      const said: Record<string, unknown> = {};
      expect(await terminalWay(work, terminalWith({ HOME: home, SHELL: '/bin/bash', ...more }), async (git, { env, each }) => {
        for (const one of each) {
          const way = await workersWay(git, { env, each: [one] });
          expect(said[one.shell] ?? way).toEqual(way);
          said[one.shell] = way;
        }
        return ok('config');
      })).toEqual(ok('config'));
      return said;
    };
    expect(await readIn({})).toEqual({ '/bin/sh': ok('config'), $SHELL: ok('config'), account: ok('config') });
    const why: unknown = expect.stringContaining('did not run a hook set in config'), no = { ok: false, error: why };
    expect(await readIn({ GIT_CONFIG_PARAMETERS: OFF })).toEqual({ '/bin/sh': no, $SHELL: no, account: no });
  });

  it.each([['allow', 'main'], ['deny', '']] as const)('asks at a push a script makes in a run outside its folder’s sandbox: %s', async (answer, branches) => {
    const { work, remote } = await remotePair(), asked: string[] = [];
    // The run is in a copy of the folder; the script pushes the repository it names.
    writeFileSync(join(work, 'ship.sh'), `git -C '${work}' push origin HEAD:main\n`);
    const onPermission = (req: PermissionRequest): Promise<Decision> => { asked.push(req.what); return Promise.resolve(req.what.startsWith('run outside') ? 'allow' : answer); };
    const said = await outsideIn(work, { onPermission, launch: (at) => ({ ...workerLaunch.launch(at, onPermission), terminal: terminalWith() }) }, unjailed())(SCRIPT);
    expect(asked).toEqual([`run outside the sandbox: ${SCRIPT}`, expect.stringContaining('a command it ran pushes')]);
    expect([branchesIn(remote), (said.ok ? said.value : said.error).includes('not pushed: denied by the user')]).toEqual([branches, answer === 'deny']);
  });

  it('asks once about a push the card of a run outside its folder’s sandbox names, and again for any other push of that run', async () => {
    const { work, remote } = await remotePair(), asked: string[] = [], named = 'git push origin HEAD:main';
    writeFileSync(join(work, 'ship.sh'), 'git push origin HEAD:other\n');
    const onPermission = (req: PermissionRequest): Promise<Decision> => { asked.push(req.what); return Promise.resolve('allow'); };
    const outside = outsideIn(work, { onPermission, launch: (at) => ({ ...workerLaunch.launch(at, onPermission), terminal: terminalWith() }) }, unjailed());
    expect((await outside(`${named} && ${SCRIPT}`)).ok).toBe(true);
    expect(asked).toEqual([`run outside the sandbox: ${named} && ${SCRIPT}, to ${remote}`, expect.stringContaining('git sends HEAD to refs/heads/other')]);
    expect(branchesIn(remote).split('\n')).toEqual(['main', 'other']);
  });

  it('hands on each push’s answer while it is awaited', async () => {
    const { work } = await remotePair(), awaited: Promise<unknown>[] = [];
    const { asYou } = launched(work, () => Promise.resolve('allow'));
    const { env, done } = await asYou.start({}, { asking: { waits: (answer) => { awaited.push(answer); } } });
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], env)).toBe(true);
      expect(await Promise.all(awaited)).toEqual(['allow']);
    } finally { done(); }
  });

  it('keeps the git config of the environment it is laid over', async () => {
    const { work } = await remotePair(), { asYou } = launched(work, () => Promise.resolve('allow'));
    const over = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.nickname', GIT_CONFIG_VALUE_0: 'ann' }, { env, done } = await asYou.start(over);
    try {
      const { stdout } = await promisify(execFile)('git', ['config', 'user.nickname'], { cwd: work, env: { ...process.env, ...over, ...env } });
      expect(stdout.trim()).toBe('ann');
    } finally { done(); }
  });

  it('marks a push as the person’s to answer on every dial where it is started so, and no other', async () => {
    const { work } = await remotePair(), asked: PermissionRequest[] = [], { asYou } = launched(work, (req) => { asked.push(req); return Promise.resolve('deny'); });
    for (const o of [{ person: true }, {}] as const) expect(await scripted(asYou, work, o)).toBe(false);
    expect(asked.map(isUnjailed)).toEqual([true, false]);
  });

  it.each([
    ['its own command', 'one', 2],
    ['every command', undefined, 2],
    ['another command', 'two', 1],
  ])('counts what a push its command named asks, once %s is over', async (_what, over, cards) => {
    const { work } = await remotePair(), asked: string[] = [], { asYou, onPermission } = launched(work, (req) => { asked.push(req.what); return Promise.resolve('allow'); });
    await onPermission({ ...describePermission('Bash', { command: 'git push origin HEAD:main' }, work), callId: 'one' });
    asYou.ended(over);
    expect(await scripted(asYou, work)).toBe(true);
    expect(asked).toHaveLength(cards);
  });

  it('asks at a push of a run apart, whatever a command was allowed, and its yes is no other run’s', async () => {
    const { work } = await remotePair(), asked: PermissionRequest[] = [], waits = (): void => undefined;
    let reply: Decision = 'deny';
    const { asYou, onPermission } = launched(work, (req) => { asked.push(req); return Promise.resolve(reply); });
    const pushedBy = (asking?: PushAsking): Promise<boolean> => scripted(asYou, work, asking === undefined ? {} : { asking });
    for (const asking of [{ waits, apart: true }, { waits, apart: true }, undefined, undefined] as const) expect(await pushedBy(asking)).toBe(false);
    const [one, two, worker, again] = asked.map(callKey);
    expect([new Set([one, two, worker]).size, worker === again]).toEqual([3, true]);
    reply = 'allow';
    await onPermission({ ...describePermission('Bash', { command: 'git push origin HEAD:main' }, work), callId: 'one' });
    reply = 'deny';
    expect([await pushedBy({ waits, apart: true }), asked.length]).toEqual([false, 6]);
    // The command's own yes is still there for its push.
    expect([await pushedBy(), asked.length]).toEqual([true, 6]);
  });

  it('ends a push nobody waits for any more as refused, by name, and takes its card down', async () => {
    const { work, remote } = await remotePair(), cards: (AbortSignal | undefined)[] = [], before = branchesIn(remote);
    const { asYou } = launched(work, (_req, signal) => { cards.push(signal); return new Promise(() => undefined); });
    let refused = 0;
    const { env, done } = await asYou.start({}, { asking: { waits: (_answer, refuse) => { refuse('nobody answered'); }, refused: () => { refused += 1; } } });
    try {
      const said = await promisify(execFile)('git', ['push', 'origin', 'HEAD:refs/heads/new'], { cwd: work, env: { ...process.env, ...env } }).then(() => 'pushed', String);
      expect(said).toMatch(/not pushed: nobody answered — it publishes: git sends \S+ to refs\/heads\/new/u);
      expect([cards.map((signal) => signal?.aborted), refused, branchesIn(remote)]).toEqual([[true], 1, before]);
    } finally { done(); }
  });
});
