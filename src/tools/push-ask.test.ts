// A push asks at git's own signal, whatever form of the line starts it, and the repository's own hooks still run.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { z } from 'zod';
import { paths } from '../core/paths.js';
import { err } from '../core/result.js';
import type { CommandShell } from '../workers/open-launch.js';
import { userInfo } from 'node:os';
import { onPathAsync } from '../providers/cli-bins.js';
import { workerEnv } from '../workers/env.js';
import { answersOf } from '../workers/hooks.js';
import { workerGit, type ReadWay, type Way } from '../workers/worker-git.js';
import { branchesIn, remotePair, saidIn, went } from './fixture.js';
import { firstWay, gitsUnasked, othersKept, othersUnasked, pushAsks, pushSaid, pushWay, workersWay, type Push } from './push-ask.js';
import { gitIn, tempDir } from '../workers/fixture.js';
import { needs, onHost } from '../workers/jail-fixture.js';
import { turnsFolder } from '../workers/jail-turn.js';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

/** A home of this file's own: a hooks folder is shared by every process of one home, those of other test files too. */
const HOME = join(paths.home, 'push-ask-test'), AT_HOME = { ...process.env, BRIEFY_HOME: HOME };
Object.assign(paths, { pushHooks: join(HOME, 'push-hooks') });

/** What a push says once nobody can answer it. */
const GONE = 'not pushed: the Briefy run that started this has ended, so nobody can be asked. Push again from the chat or from your own terminal.';
/** What git said of a push that did not go. */
const whyNot = (cwd: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<string> =>
  new Promise((done) => { execFile('git', [...args], { cwd, env: { ...process.env, ...env } }, (_e, _out, said) => { done(said); }); });

/** A person's own hook for a push, set in the environment, which refuses every push. */
const REFUSING = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'hook.outer.event', GIT_CONFIG_VALUE_0: 'pre-push', GIT_CONFIG_KEY_1: 'hook.outer.command', GIT_CONFIG_VALUE_1: 'false' };

describe.each<Way>(['config', 'folder'])('a push asked at git’s own signal, from its %s', (way) => {
  it('asks once per push, through an alias too, with what it sends and where: a no keeps it off the remote', async () => {
    const { work, remote } = await remotePair();
    const ownHook = join(work, 'own-hook-ran');
    writeFileSync(join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch ${JSON.stringify(ownHook)}\n`);
    chmodSync(join(work, '.git', 'hooks', 'pre-push'), 0o755);
    const asked: Push[] = [], answers = [false, true];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(answers.shift() === true ? null : 'not pushed: denied by user'); }, { folder: work, way });
    try {
      expect(await went(work, ['-c', 'alias.ship=push', 'ship', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect(branchesIn(remote)).toBe('main');
      expect(asked).toEqual([0, 1].map(() => ({ at: realpathSync(work), remote: 'origin', url: remote, to: remote, refs: [expect.stringMatching(/^HEAD [0-9a-f]{40} refs\/heads\/main [0-9a-f]{40}$/u)] })));
      expect(pushSaid(asked[0] ?? { at: '', remote: '', url: '', to: '', refs: [] })).toBe(`it publishes: git sends HEAD to refs/heads/main to origin (${remote})`);
      // A ref sent to the same name is said once.
      expect(pushSaid({ at: '', remote: null, url: null, to: 'x', refs: ['refs/heads/a 1 refs/heads/a 0'] })).toBe('it publishes: git sends refs/heads/a to an address that cannot be shown');
      expect(existsSync(ownHook)).toBe(true);
    } finally { await pushes.close(); }
  });

  it('lets a push with nothing to send go unasked', async () => {
    const asked: Push[] = [], push = ['push', 'origin', 'HEAD:main'], { work, remote } = await remotePair();
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); }, { folder: work, way });
    try {
      expect([await went(work, push, pushes.env), await went(work, push, pushes.env)]).toEqual([true, true]);
      expect(asked.map(({ url, refs }) => [url, refs.length])).toEqual([[remote, 1]]);
    } finally { await pushes.close(); }
  });

  it('is asked in a folder that the run’s own sandbox writes, made for the user alone, with the answers apart from it', async () => {
    const { work, remote } = await remotePair(), TMPDIR = await tempDir(), kilo = join(TMPDIR, 'kilo'), requests: number[] = [];
    const pushes = await pushAsks(() => { requests.push(readdirSync(pushes.dir).length); return Promise.resolve(null); }, { env: { ...workerEnv(), TMPDIR }, folder: work, way, under: 'kilo' });
    try {
      expect(dirname(dirname(pushes.dir))).toBe(kilo);
      expect(statSync(kilo).mode & 0o777).toBe(0o700);
      expect(answersOf(pushes.dir).startsWith(TMPDIR)).toBe(false);
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect([requests, branchesIn(remote)]).toEqual([[1], 'main']);
    } finally { await pushes.close(); }
    expect(readdirSync(kilo)).toEqual([]);
  });

  it('is asked in Briefy’s own temp folder where that folder is a link, another user’s, written by others or not writable', async (ctx) => {
    needs(ctx, { 'a user whose writes are refused': process.getuid?.() !== 0 });
    const temp = await tempDir(), at = (name: string, mode: number): string => { mkdirSync(join(temp, name)); chmodSync(join(temp, name), mode); return name; };
    symlinkSync(await tempDir(), join(temp, 'linked'));
    const folders = [[temp, 'linked'], ['/', 'usr'], [temp, at('shared', 0o777)], [temp, at('shut', 0o500)], [join(temp, 'missing'), 'kilo'], ['relative', 'kilo']] as const;
    for (const [TMPDIR, under] of folders) {
      const pushes = await pushAsks(() => Promise.resolve(null), { env: { ...workerEnv(), TMPDIR }, folder: temp, way, under });
      try {
        expect([under, dirname(dirname(pushes.dir)), existsSync(pushes.dir)]).toEqual([under, join(tmpdir(), basename(turnsFolder())), true]);
      } finally { await pushes.close(); }
    }
  });

  it('asks at a push whose address cannot be shown, says so, and sends it nowhere on a no', async () => {
    const { work } = await remotePair(), asked: Push[] = [], pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve('not pushed: denied by user'); }, { folder: work, way });
    // A remote helper of the test's own takes any address and lists no ref, so git comes to its hook with no network.
    const bin = await tempDir();
    writeFileSync(join(bin, 'git-remote-kept'), '#!/bin/sh\nwhile read -r line; do case "$line" in capabilities) printf "push\\n\\n";; list*) printf "\\n";; "") exit 0;; esac; done\n', { mode: 0o755 });
    try {
      const said = await whyNot(work, ['push', 'kept::https://ann:held/1@host.example/app.git', 'HEAD:main'], { ...pushes.env, PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}` });
      expect(said).toContain('not pushed: denied by user');
      expect(asked.map((p) => pushSaid(p))).toEqual(['it publishes: git sends HEAD to refs/heads/main to an address that cannot be shown']);
      gitIn(work, ['remote', 'add', 'kept', 'kept::https://ann:held/1@host.example/app.git']);
      await whyNot(work, ['push', 'kept', 'HEAD:main'], { ...pushes.env, PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}` });
      expect(asked[1] === undefined ? '' : pushSaid(asked[1])).toBe('it publishes: git sends HEAD to refs/heads/main to kept (an address that cannot be shown)');
    } finally { await pushes.close(); }
  });

  onHost('lets a push with nothing to send go where its address cannot be shown either', async () => {
    const { work } = await remotePair(), asked: Push[] = [], pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); }, { folder: work, way });
    const command = new Map(pushes.pairs).get(way === 'config' ? 'hook.briefy-push.command' : 'briefy.push') ?? '', unshown = 'https://ann:held/1@host.example/app.git';
    try {
      const ended = (sent: string): Promise<boolean> => new Promise((done) => { execFile('sh', ['-c', `${command} "$@"`, 'hook', 'origin', unshown], { cwd: work }, (e) => { done(e === null); }).stdin?.end(sent); });
      expect(await ended('')).toBe(true);
      expect(asked).toEqual([]);
    } finally { await pushes.close(); }
  });

  it('reads a remote whose address holds a line break as the one address it is', async () => {
    const { work, remote } = await remotePair(), odd = join(work, '..', 'two\nlines.git'), sent: unknown[] = [];
    renameSync(remote, odd);
    const pushes = await pushAsks(({ to, refs }) => { sent.push([to, refs.length]); return Promise.resolve(null); }, { folder: work, way });
    try {
      expect(await went(work, ['push', odd, 'HEAD:main'], pushes.env)).toBe(true);
      expect(sent).toEqual([[odd, 1]]);
    } finally { await pushes.close(); }
  });

  it.each(['repository’s', 'user’s'])('asks at a script’s push whatever the %s git configuration for hooks says', async (whose) => {
    const { work, remote } = await remotePair(), own = join(work, '..', 'own-config');
    writeFileSync(own, '');
    writeFileSync(join(work, 'ship.sh'), 'git push origin HEAD:main\n');
    const at = whose === 'user’s' ? ['--file', own] : [], counted = { asks: 0 };
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve('not pushed: denied by user'); }, { folder: work, way });
    try {
      for (const key of ['hook.briefy-push.enabled', 'hook.pre-push.enabled']) {
        gitIn(work, ['config', ...at, key, 'false']);
        expect(await went(work, ['-c', 'alias.ship=!sh ship.sh', 'ship'], { ...pushes.env, GIT_CONFIG_GLOBAL: own })).toBe(false);
        gitIn(work, ['config', ...at, '--unset', key]);
      }
      expect([counted.asks, branchesIn(remote)]).toEqual([2, '']);
    } finally { await pushes.close(); }
  });

  it('keeps the git settings of the environment it is laid over', async () => {
    const { work, remote } = await remotePair(), { remote: other } = await remotePair(), counted = { asks: 0 };
    const own = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.pushurl', GIT_CONFIG_VALUE_0: other };
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve(null); }, { env: { ...process.env, ...own }, folder: work, way });
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], { ...own, ...pushes.env })).toBe(true);
      expect([counted.asks, branchesIn(remote), branchesIn(other)]).toEqual([1, '', 'main']);
    } finally { await pushes.close(); }
  });

  it('runs a hook the environment sets in git’s config beside its own, where this git runs such hooks', async () => {
    const { work, remote } = await remotePair(), counted = { asks: 0 }, asksIn = await pushWay('git', process.env);
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve(null); }, { env: { ...process.env, ...REFUSING }, folder: work, way });
    try {
      const sent = await went(work, ['push', 'origin', 'HEAD:main'], { ...REFUSING, ...pushes.env });
      expect([sent, counted.asks, branchesIn(remote)]).toEqual(asksIn.ok && asksIn.value === 'config' ? [false, 1, ''] : [true, 1, 'main']);
    } finally { await pushes.close(); }
  });

  it('says to git’s own output why a push did not go', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.resolve('not pushed: it holds a secret'), { folder: work, way });
    try {
      expect(await whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toContain('not pushed: it holds a secret');
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });

  it('refuses a push once its run is over, at once and with no card', async () => {
    const { work, remote } = await remotePair();
    const asked: Push[] = [];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); }, { folder: work, way });
    await pushes.close();
    expect((await whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env)).split('\n')[0]).toBe(GONE);
    expect([asked, branchesIn(remote)]).toEqual([[], '']);
  });

  it('refuses a push made after Briefy was killed with the run still open, and says so', async () => {
    const { work, remote } = await remotePair(), script = join(await tempDir(), 'briefy.ts');
    writeFileSync(script, `const { pushAsks } = await import(${JSON.stringify(join(import.meta.dirname, 'push-ask.ts'))});
      const { env } = await pushAsks(() => Promise.resolve(null), { folder: ${JSON.stringify(work)}, way: ${JSON.stringify(way)}, asked: { pid: process.pid, seenS: 1 } });
      console.log(JSON.stringify(env));
      setInterval(() => {}, 1000);`);
    const briefy = spawn(process.execPath, [script], { env: AT_HOME, stdio: ['ignore', 'pipe', 'inherit'] }), ended = once(briefy, 'exit');
    try {
      const env = z.record(z.string(), z.string()).parse(JSON.parse(String((await once(briefy.stdout, 'data'))[0])));
      briefy.kill('SIGKILL');
      await ended;
      expect((await whyNot(work, ['push', 'origin', 'HEAD:main'], env)).split('\n')[0]).toBe(GONE);
      expect(branchesIn(remote)).toBe('');
      const [, hooks] = Object.entries(env).find(([name, value]) => name.startsWith('GIT_CONFIG_VALUE_') && value.startsWith(paths.pushHooks)) ?? [];
      if (hooks !== undefined) chmodSync(hooks, 0o700);
    } finally { briefy.kill('SIGKILL'); }
  });

  it('waits for an answer that takes its time where the hook may not ask after Briefy’s process, once its request was seen', async () => {
    const { work, remote } = await remotePair(), asked: Push[] = [], { pid } = spawnSync(process.execPath, ['-e', '']);
    const pushes = await pushAsks(async (p) => { asked.push(p); await sleep(3000); return null; }, { folder: work, way, asked: { pid, seenS: 2 } });
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect([asked.length, branchesIn(remote)]).toEqual([1, 'main']);
    } finally { await pushes.close(); }
  });

  it('refuses a push that waits for its answer as its run ends, and says why', async () => {
    const { work, remote } = await remotePair(), raised = Promise.withResolvers<undefined>();
    const pushes = await pushAsks(() => { raised.resolve(undefined); return new Promise(() => undefined); }, { folder: work, way });
    const why = whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env);
    await raised.promise;
    await pushes.close();
    expect(await why).toContain(GONE);
    expect(branchesIn(remote)).toBe('');
  });

  it('asks about no push that arrives while its run ends', async () => {
    const { work, remote } = await remotePair();
    let asked = 0;
    const pushes = await pushAsks(() => { asked += 1; return Promise.reject(new Error('nothing is left to ask')); }, { folder: work, way });
    const dir = /'([^']+\/asks)'/u.exec(pushes.pairs.map(([, value]) => value).join('\n'))?.[1] ?? '';
    // A file in the folder keeps the end waiting, as a request whose push was killed does.
    writeFileSync(join(dir, 'left'), '');
    const over = pushes.close();
    expect(await whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toContain(GONE);
    await over;
    expect([asked, branchesIn(remote)]).toEqual([0, '']);
  });

  it('refuses a push whose card could not be raised', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.reject(new Error('the turn is over')), { folder: work, way });
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });
});

/** Asks at every push of a run in `folder` from a hooks folder, and lets each go. */
const fromFolder = async (folder: string, env?: NodeJS.ProcessEnv) => {
  const asked: Push[] = [], pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); }, { folder, way: 'folder', ...(env === undefined ? {} : { env }) });
  return { ...pushes, asked, hooks: new Map(pushes.pairs).get('core.hooksPath') ?? '' };
};
/** A hook of the repository's own that writes down its name as it was called, its arguments and its input, then ends with `status`. */
const ownHook = (dir: string, name: string, log: string, status = 0): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\necho "$0 $# $(cat | wc -l | tr -d ' ')" >> ${JSON.stringify(log)}\nexit ${String(status)}\n`, { mode: 0o755 });
};
const NOBODY = ['-c', 'user.email=t@t', '-c', 'user.name=t'], EMPTY = [...NOBODY, 'commit', '-q', '--allow-empty', '-m', 'two'];

describe('a hooks folder that asks', () => {
  it.each([null, '.husky/_', '~/shared-hooks'])('passes on to the repository’s own hooks as git runs them, with core.hooksPath at %s', async (path) => {
    const { work, remote } = await remotePair(), home = await tempDir(), log = join(home, 'log');
    const at = path === null ? '.git/hooks' : path.replace('~', home), dir = path === '.husky/_' || path === null ? join(work, at) : at;
    if (path !== null) gitIn(work, ['config', 'core.hooksPath', path]);
    const { env, asked, close } = await fromFolder(work);
    try {
      for (const name of ['pre-commit', 'commit-msg', 'pre-push']) ownHook(dir, name, log);
      expect(await went(work, EMPTY, { ...env, HOME: home })).toBe(true);
      expect(await went(work, ['push', 'origin', 'HEAD:main'], { ...env, HOME: home })).toBe(true);
      expect([saidIn(log), asked.length, branchesIn(remote)]).toEqual([[`${at}/pre-commit 0 0`, `${at}/commit-msg 1 0`, `${at}/pre-push 2 1`], 1, 'main']);
      ownHook(dir, 'pre-commit', log, 1);
      expect(await went(work, EMPTY, { ...env, HOME: home })).toBe(false);
    } finally { await close(); }
  });

  it('passes on in a worktree, and to a hook of the repository’s that refuses the push', async () => {
    const { work, remote } = await remotePair(), log = join(await tempDir(), 'log'), tree = `${work}-tree`;
    gitIn(work, ['worktree', 'add', '-q', tree]);
    ownHook(join(work, '.git', 'hooks'), 'pre-push', log, 1);
    const { env, asked, close } = await fromFolder(tree);
    try {
      expect(await went(tree, ['push', 'origin', 'HEAD:main'], env)).toBe(false);
      expect([saidIn(log).length, asked.length, branchesIn(remote)]).toEqual([1, 1, '']);
    } finally { await close(); }
  });

  it('runs a hook of every ref change only for a repository that has one, and a new repository can still be made', async () => {
    const { work } = await remotePair(), log = join(await tempDir(), 'log'), plain = await fromFolder(work);
    await plain.close();
    ownHook(join(work, '.git', 'hooks'), 'reference-transaction', log);
    const { env, hooks, close } = await fromFolder(work);
    try {
      expect([plain.hooks, hooks].map((dir) => readdirSync(dir).includes('reference-transaction'))).toEqual([false, true]);
      expect(await went(work, EMPTY, env)).toBe(true);
      expect(saidIn(log).length).toBeGreaterThan(0);
      expect(await went(await tempDir(), ['init', '-q'], env)).toBe(true);
    } finally { await close(); }
  });

  it.each<[string, (work: string) => void]>([
    ['the key it writes', (work) => { gitIn(work, ['config', 'lfs.repositoryformatversion', '0']); }],
    ['its folder', (work) => { mkdirSync(join(work, '.git', 'lfs')); }],
  ])('runs the hook Git LFS would have installed where the repository has none, told by %s', async (_sign, comes) => {
    const { work, remote } = await remotePair(), bin = await tempDir(), log = join(bin, 'log');
    writeFileSync(join(bin, 'git-lfs'), `#!/bin/sh\necho "$1 $# $(cat | wc -l | tr -d ' ')" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
    const { env, close } = await fromFolder(work), run = (...args: readonly string[]): Promise<boolean> => went(work, args, { ...env, PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}` });
    try {
      gitIn(work, ['config', 'filter.lfs.process', 'git-lfs filter-process']);
      expect(await run('push', 'origin', 'HEAD:one')).toBe(true);
      expect(saidIn(log)).toEqual([]);
      comes(work);
      expect(await run('push', 'origin', 'HEAD:two')).toBe(true);
      expect(saidIn(log)).toEqual(['pre-push 3 1']);
      ownHook(join(work, '.git', 'hooks'), 'pre-push', log);
      expect(await run('push', 'origin', 'HEAD:three')).toBe(true);
      expect(saidIn(log).slice(1)).toEqual(['.git/hooks/pre-push 2 1']);
      expect(branchesIn(remote).split('\n')).toEqual(['one', 'three', 'two']);
    } finally { await close(); }
  });

  it('asks once in a run inside another, and passes on once', async () => {
    const { work, remote } = await remotePair(), log = join(await tempDir(), 'log');
    ownHook(join(work, '.git', 'hooks'), 'pre-push', log);
    const outer = await fromFolder(work), inner = await fromFolder(work, { ...process.env, ...outer.env });
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], { ...outer.env, ...inner.env })).toBe(true);
      expect([outer.asked.length, inner.asked.length, saidIn(log).length, branchesIn(remote)]).toEqual([0, 1, 1, 'main']);
    } finally { await Promise.all([outer.close(), inner.close()]); }
  });

  it.skipIf(process.getuid?.() === 0)('lets no program write its hooks there while a run has it, and can be deleted once none has', async () => {
    const { work } = await remotePair(), first = await fromFolder(work), second = await fromFolder(work);
    expect(first.hooks).toBe(second.hooks);
    await first.close();
    expect(() => { writeFileSync(join(second.hooks, 'pre-push'), ''); }).toThrow('EACCES');
    expect(() => { writeFileSync(join(second.hooks, 'pre-push.old'), ''); }).toThrow('EACCES');
    await second.close();
    expect(statSync(second.hooks).mode & 0o200).toBe(0o200);
  });

  /** Another process of Briefy's with a run in `folder`: `over` ends that run, and `kill` the process with the run still open. */
  const another = async (folder: string): Promise<{ readonly hooks: string; readonly over: () => Promise<void>; readonly kill: () => Promise<void> }> => {
    const script = join(await tempDir(), 'briefy.ts');
    writeFileSync(script, `const { pushAsks } = await import(${JSON.stringify(join(import.meta.dirname, 'push-ask.ts'))});
      const { pairs, close } = await pushAsks(() => Promise.resolve(null), { folder: ${JSON.stringify(folder)}, way: 'folder' });
      console.log(new Map(pairs).get('core.hooksPath'));
      process.stdin.on('end', async () => { await close(); process.exit(0); }).resume();`);
    const briefy = spawn(process.execPath, [script], { env: AT_HOME, stdio: ['pipe', 'pipe', 'inherit'] }), ended = once(briefy, 'exit');
    onTestFinished(() => { briefy.kill('SIGKILL'); });
    const hooks = String((await once(briefy.stdout, 'data'))[0]).trim();
    return { hooks, over: async () => { briefy.stdin.end(); await ended; }, kill: async () => { briefy.kill('SIGKILL'); await ended; } };
  };
  const writable = (dir: string): boolean => (statSync(dir).mode & 0o200) !== 0;

  it('stays read-only while one of two processes has a run from it, whichever ends first', async () => {
    const { work } = await remotePair(), here = await fromFolder(work), there = await another(work);
    expect([there.hooks, writable(here.hooks)]).toEqual([here.hooks, false]);
    await there.over();
    expect(writable(here.hooks)).toBe(false);
    const next = await another(work);
    await here.close();
    expect(writable(here.hooks)).toBe(false);
    await next.over();
    expect(writable(here.hooks)).toBe(true);
  });

  it('keeps no folder read-only for a process that was killed, and leaves its files for what that process started', async () => {
    const { work } = await remotePair(), here = await fromFolder(work), there = await another(work);
    await there.kill();
    await here.close();
    expect([writable(here.hooks), existsSync(join(here.hooks, 'pre-push'))]).toEqual([true, true]);
  });

  it('stops the push of a Git LFS repository in Git LFS’s own words where it is not installed', async () => {
    const { work, remote } = await remotePair(), bin = await tempDir();
    for (const name of ['git', 'sh', 'cat', 'base64', 'tr', 'mktemp', 'mv', 'rm', 'date', 'sleep']) symlinkSync(await onPathAsync(name) ?? name, join(bin, name));
    for (const key of ['filter.lfs.process', 'lfs.repositoryformatversion']) gitIn(work, ['config', key, '0']);
    const { env, close } = await fromFolder(work);
    try {
      expect(await whyNot(work, ['push', 'origin', 'HEAD:main'], { ...env, PATH: bin })).toContain("This repository is configured for Git LFS but 'git-lfs' was not found on your path.");
      expect(branchesIn(remote)).toBe('');
    } finally { await close(); }
  });

  it('is what a run gets whose git did not answer which way it asks', async () => {
    const bin = await tempDir();
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const { pairs, close } = await pushAsks(() => Promise.resolve(null), { folder: await tempDir(), env: { PATH: bin } });
    await close();
    expect(pairs.map(([key]) => key)).toEqual(['briefy.push', 'core.hooksPath']);
  });

  it('is what a run gets whose first git is on a relative entry of the PATH, and that git is not started for it', async () => {
    const bin = await tempDir(), ran = join(bin, 'ran');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    const { pairs, close } = await pushAsks(() => Promise.resolve(null), { folder: bin, env: { PATH: '.' } });
    await close();
    expect([pairs.map(([key]) => key), existsSync(ran)]).toEqual([['briefy.push', 'core.hooksPath'], false]);
  });

  it('is put right for the next run where a file in it was changed or added', async () => {
    const { work } = await remotePair(), { hooks, close } = await fromFolder(work), file = join(hooks, 'pre-push'), whole = readFileSync(file, 'utf8');
    await close();
    chmodSync(file, 0o755);
    writeFileSync(file, '#!/bin/sh\n');
    writeFileSync(join(hooks, 'pre-push.old'), '');
    await (await fromFolder(work)).close();
    expect([readFileSync(file, 'utf8') === whole, readdirSync(hooks).includes('pre-push.old')]).toEqual([true, false]);
  });
});

const CONFIG = { ok: true, value: 'config' }, FOLDER = { ok: true, value: 'folder' };
/** Why a git asks in no way; '' where it asks. */
const whyNone = async (way: ReturnType<typeof pushWay>): Promise<string> => { const found = await way; return found.ok ? '' : found.error; };

describe('whether a git runs the push signal', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('says yes only where a shell ran the hook set in config, never for a git that says it back, and else says why', async () => {
    const dir = await tempDir();
    const git = (name: string, body: string): string => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file; };
    const runs = git('runs', 'sh -c "$GIT_CONFIG_VALUE_1"');
    const echoes = git('echoes', 'echo "$GIT_CONFIG_VALUE_1"; echo "$GIT_CONFIG_VALUE_1" >&2');
    const refuses = git('refuses', 'echo "error: cannot find a hook named pre-push" >&2; exit 1'), none = join(dir, 'none');
    const why = await Promise.all([echoes, refuses, none].map((file) => whyNone(pushWay(file))));
    expect(await pushWay(runs)).toEqual({ ok: true, value: 'config' });
    const neither = 'did not run a hook set in config (git help config: hook.<name>.command, from git 2.54) or one in a hooks folder (git help config: core.hooksPath)';
    expect(why[0]).toContain(`${echoes} ${neither}, so outside`);
    expect(why[1]).toContain(`${refuses} ${neither} — cannot find a hook named pre-push, so outside`);
    expect(why[2]).toContain('ENOENT');
  });

  /** A git that knows no hook set in config, as those before 2.54: `git hook run` finds none there. */
  const older = async (): Promise<string> => {
    const file = join(await tempDir(), 'git');
    writeFileSync(file, `#!/bin/sh\n[ "$3" != hook ] || { echo "error: cannot find a hook named pre-push" >&2; exit 1; }\nPATH=${JSON.stringify(process.env['PATH'] ?? '')}\nexec git "$@"\n`, { mode: 0o755 });
    return file;
  };

  it('is the hooks folder on a git that runs no hook set in config', async () => {
    expect(await pushWay(await older())).toEqual({ ok: true, value: 'folder' });
  });

  it('names the git by its path and its version where it asks in neither way', async () => {
    const git = join(await tempDir(), 'git');
    writeFileSync(git, '#!/bin/sh\n[ "$1" != --version ] || echo "git version 2.50.1"\n', { mode: 0o755 });
    expect(await whyNone(pushWay(git))).toContain(`${git}, git version 2.50.1, did not run a hook`);
  });

  it('is asked of another git on the PATH in the way the first one asks', async () => {
    const first = await tempDir(), other = await older(), on = { env: { PATH: [first, dirname(other)].join(delimiter) }, folder: await tempDir() };
    writeFileSync(join(first, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await othersUnasked({ ...on, way: 'config' })).toEqual([expect.stringContaining(`${other}, git version`)]);
    expect(await othersUnasked({ ...on, way: 'folder' })).toEqual([]);
  });

  it('is given one limit for all it is asked', async () => {
    const git = join(await tempDir(), 'git');
    writeFileSync(git, '#!/bin/sh\nsleep 3\nsh -c "$GIT_CONFIG_VALUE_1"\n', { mode: 0o755 });
    expect(await whyNone(pushWay(git))).toContain('it did not answer in time');
    // For a worker that is no answer, which is asked for again; a git that ran and refused has given one.
    await expect(workersWay(git, { env: workerEnv(), each: [] }, 300)).rejects.toThrow('it did not answer in time');
    writeFileSync(git, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(await whyNone(workersWay(git, { env: workerEnv(), each: [] }))).toContain('did not run a hook set in config');
  }, 20_000);

  describe('for a worker, in the shell its commands run in', () => {
    const platform = process.platform;
    /** The workers' environment names a shell of its own whose startup changes git's environment, as where Briefy prepares
     *  none: what `ask` makes of the shells handed to it. */
    const shellNamed = async (name: string, ask: ReadWay, startup = 'export GIT_CONFIG_COUNT=0') => {
      const bin = await tempDir(), shell = join(bin, name), git = await onPathAsync('git') ?? '';
      // What it prints is no reason of git's.
      writeFileSync(shell, `#!/bin/sh\necho "error: welcome"\n${startup}\n[ "$1" = -lc ] && echo "git version 0" && exec echo ${JSON.stringify(git)}\nexec /bin/sh "$@"\n`, { mode: 0o755 });
      vi.stubEnv('SHELL', shell);
      vi.stubEnv('BRIEFY_WORKER_SHELL', undefined);
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const read = await workerGit(bin, ask);
      return read.ok ? read.value.way : read;
    };
    /** Why the git of that shell asks in no way. */
    const whyIn = async (...of: Parameters<typeof shellNamed>): Promise<string> => { const read = await shellNamed(...of); return read === undefined || read.ok ? '' : read.error; };
    const inOnly = (named: CommandShell): ReadWay => (git, { env, each }) => workersWay(git, { env, each: each.filter(({ shell }) => shell === named) });
    afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); });

    it('reads what that shell’s startup leaves of git’s environment, and in no other', async () => {
      expect(await shellNamed('bash', inOnly('/bin/sh'))).toEqual(CONFIG);
      const said = await whyIn('bash', inOnly('$SHELL'));
      expect(said).toContain('did not run a hook set in config');
      expect(said).not.toContain('welcome');
    });

    it('reads the git a command finds by name there, too', async () => {
      const bin = await tempDir();
      writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      expect(await whyIn('bash', inOnly('$SHELL'), `PATH=${JSON.stringify(bin)}:$PATH`)).toMatch(/^git did not run a hook set in config/u);
    });

    it('is the hooks folder for every shell where one of them finds an older git by name', async () => {
      const bin = JSON.stringify(dirname(await older()));
      expect(await shellNamed('bash', workersWay, `PATH=${bin}:$PATH`)).toEqual(FOLDER);
    });

    it('reads the shell the account signs in with, whatever the environment names', async () => {
      const named = await whyIn('bash', async (_git, { each }) => err((await Promise.all(each.filter(({ shell }) => shell === 'account').map(async ({ run }) => (await run('echo "$0"')).stdout.trim()))).join())), signsIn = userInfo().shell ?? '';
      expect(named).not.toContain('welcome');
      if (/\/(?:bash|zsh|sh)$/u.test(signsIn)) expect(named).toBe(signsIn);
    });

    it('reads a bash or a zsh of the PATH where the environment names another shell', async () => {
      expect(await shellNamed('fish', inOnly('$SHELL'))).toEqual(CONFIG);
      const kinds = await whyIn('fish', async (_git, { each }) => err((await Promise.all(each.filter(({ shell }) => shell === '$SHELL').map(async ({ run }) => (await run('echo "$0"')).stdout.trim().split('/').at(-1)))).join()));
      expect(['bash', 'zsh', 'bash,zsh']).toContain(kinds);
    });
  });

  it('is read directly for a worker where Briefy prepares no shell', async () => {
    const git = await onPathAsync('git') ?? '', on = { env: workerEnv(), each: [] };
    expect([await workersWay(git, on), await workersWay(await older(), on)]).toEqual([CONFIG, FOLDER]);
  });

  it('names the launch it is said of', async () => {
    const git = join(await tempDir(), 'git');
    writeFileSync(git, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const said = await gitsUnasked({ file: git, way: err('read elsewhere') }, await tempDir());
    expect(said[0]).toContain(`In the chat’s commands: ${git} did not run a hook set in config`);
    expect(said.slice(1).every((text) => text.startsWith('In the chat’s commands: Another git') || text === 'In a task’s commands: read elsewhere')).toBe(true);
    expect(said.at(-1)).toBe('In a task’s commands: read elsewhere');
  });

  it('is read in the environment the run has: beside another hook set there, and with the reason where git asks at no push there', async () => {
    const off = (...set: readonly string[]) => ({ ...process.env, GIT_CONFIG_PARAMETERS: ["'hook.briefy-push.enabled'='false'", ...set].join(' ') });
    expect(await pushWay('git', { ...process.env, ...REFUSING })).toEqual({ ok: true, value: 'config' });
    expect(await pushWay('git', off())).toEqual({ ok: true, value: 'folder' });
    expect(await whyNone(pushWay('git', off("'core.hooksPath'='/dev/null'")))).toMatch(/^git, git version .* did not run a hook set in config/u);
  });

  it('names each other git on the PATH that would ask at no push, once, and not the first', async () => {
    const [first, second, third] = [await tempDir(), await tempDir(), await tempDir()], mute = '#!/bin/sh\nexit 0\n';
    for (const dir of [first, second]) writeFileSync(join(dir, 'git'), mute, { mode: 0o755 });
    symlinkSync(join(second, 'git'), join(third, 'git'));
    const said = await othersUnasked({ env: { PATH: [first, second, third].join(delimiter) }, folder: await tempDir() });
    expect(said).toEqual([expect.stringContaining(`Another git is on the PATH: ${join(second, 'git')} did not run a hook set in config`)]);
  });

  it('starts no git that is in the project or on a relative entry of the PATH, and names it as not checked', async () => {
    const { work } = await remotePair(), first = await tempDir(), linked = await tempDir(), bin = join(work, 'bin'), ran = join(first, 'ran');
    mkdirSync(join(work, 'src'));
    mkdirSync(bin);
    writeFileSync(join(first, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'other'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    symlinkSync(join(bin, 'other'), join(linked, 'git'));
    writeFileSync(join(linked, 'machine'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    symlinkSync(join(linked, 'machine'), join(work, 'git'));
    const said = await othersUnasked({ env: { PATH: [first, bin, linked, work].join(delimiter) }, folder: join(work, 'src') });
    expect(said.map((text) => text.split(' was not checked')[0])).toEqual([join(bin, 'git'), join(linked, 'git'), join(work, 'git')].map((file) => `Another git is on the PATH: ${file}`));
    const folder = join(work, 'src');
    expect(await othersUnasked({ env: { PATH: [first, '../bin'].join(delimiter) }, folder })).toEqual([expect.stringContaining(`${folder}/../bin/git was not checked`)]);
    expect(existsSync(ran)).toBe(false);
  });

  it('starts a few other gits at most, and names those it left', async () => {
    const dirs = await Promise.all(Array.from({ length: 8 }, () => tempDir()));
    for (const dir of dirs) writeFileSync(join(dir, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const said = await othersUnasked({ env: { PATH: dirs.join(delimiter) }, folder: await tempDir() });
    expect(said.map((text) => text.includes('not checked'))).toEqual([false, false, false, false, false, true]);
    for (const dir of dirs.slice(6)) expect(said.at(-1)).toContain(join(dir, 'git'));
  });

  it('is read in a repository of its own, whatever repository the environment names', async () => {
    const { work } = await remotePair(), dir = join(work, '.git'), config = readFileSync(join(dir, 'config'), 'utf8');
    expect(await pushWay('git', { ...process.env, GIT_DIR: dir, GIT_WORK_TREE: work, GIT_COMMON_DIR: dir, GIT_OBJECT_DIRECTORY: join(dir, 'objects') })).toEqual({ ok: true, value: 'config' });
    expect(readFileSync(join(dir, 'config'), 'utf8')).toBe(config);
  });

  it('does not start the system’s git where it has none behind it', async () => {
    const [first, second] = [await tempDir(), await tempDir()], asked: (string | undefined)[] = [];
    for (const dir of [first, second]) writeFileSync(join(dir, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const env = { PATH: [first, '/usr/bin', second].join(delimiter) };
    const said = await othersUnasked({ env, folder: await tempDir(), runs: (on) => { asked.push(on['PATH']); return Promise.resolve(false); } });
    expect(said).toEqual([expect.stringContaining(`${join(second, 'git')} did not run a hook`)]);
    expect(asked.length).toBe(existsSync('/usr/bin/git') ? 1 : 0);
  });

  it.skipIf(!existsSync('/usr/bin/git'))('does not start it through a link either', async () => {
    const [first, link] = [await tempDir(), await tempDir()], asked: (string | undefined)[] = [];
    writeFileSync(join(first, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    symlinkSync('/usr/bin/git', join(link, 'git'));
    expect(await othersUnasked({ env: { PATH: [first, link].join(delimiter) }, folder: await tempDir(), runs: (on) => { asked.push(on['PATH']); return Promise.resolve(false); } })).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it('starts the other gits once for a folder and a PATH, however often they are asked about', async () => {
    const [first, other, folder, elsewhere] = await Promise.all([tempDir(), tempDir(), tempDir(), tempDir()]), starts = join(folder, 'starts');
    writeFileSync(join(first, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(other, 'git'), `#!/bin/sh\necho "$3" >> ${JSON.stringify(starts)}\n`, { mode: 0o755 });
    const env = { PATH: [first, other].join(delimiter) }, count = (): number => readFileSync(starts, 'utf8').split('\n').filter((l) => l === 'init').length;
    const said = [await othersKept({ env, folder }), await othersKept({ env: { ...env }, folder })];
    expect(said[1]).toEqual(said[0]);
    expect(count()).toBe(1);
    await othersKept({ env, folder: elsewhere });
    expect(count()).toBe(2);
  });

  /** A project, and a `git` written to a folder: what each start of one is told is kept in `ran`. */
  const written = async () => {
    const root = await tempDir(), work = join(root, 'work'), ran = join(root, 'ran');
    for (const dir of ['.git', 'src', join('node_modules', '.bin')]) mkdirSync(join(work, dir), { recursive: true });
    const git = (dir: string, body = '', mode = 0o755): string => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'git'), `#!/bin/sh\necho "$1" >> ${JSON.stringify(ran)}\n${body}\n`, { mode }); return dir; };
    return { root, work, ran, git, first: (folder: string, ...entries: readonly string[]) => whyNone(firstWay({ env: { PATH: entries.join(delimiter) }, folder })) };
  };
  const ASKS = '/bin/sh -c "$GIT_CONFIG_VALUE_1"';

  it.each([['', ''], ['.', '/.'], ['bin', '/bin'], ['../beside', '/../beside']])('reads the entry “%s” of the PATH from the folder a run starts in, and starts no git found there', async (entry, at) => {
    const { root, work, ran, git, first } = await written(), machine = git(join(root, 'machine'), ASKS);
    git(`${work}${at}`);
    expect(await first(work, entry, machine)).toContain(`${work}${at}/git was not checked for whether it asks at a push`);
    expect(existsSync(ran)).toBe(false);
  });

  it('passes over a folder named git and a file that cannot be run', async () => {
    const { root, work, git, first } = await written(), folder = join(root, 'folder'), machine = git(join(root, 'machine'));
    mkdirSync(join(folder, 'git'), { recursive: true });
    expect(await first(work, folder, git(join(root, 'plain'), '', 0o644), machine)).toContain(`${join(machine, 'git')} did not run a hook`);
  });

  it('takes no account of an entry that holds no git, wherever it is', async () => {
    const { root, work, git, first } = await written(), machine = git(join(root, 'machine'), ASKS);
    expect(await first(join(work, 'src'), '', '.', '../node_modules/.bin', join(work, 'node_modules', '.bin'), join(root, 'gone'), machine)).toBe('');
  });

  it('checks the first git of an absolute entry wherever it lies, in the folder a run starts in too', async () => {
    const { work, git, first } = await written();
    expect(await first(work, git(join(work, 'bin'), ASKS))).toBe('');
  });

  it('says so where the PATH holds no git', async () => {
    const { work, first } = await written();
    expect(await first(work, join(work, 'src'))).toContain('no git was found on the PATH');
  });

  it('is read for a worker without what only the daemon’s environment holds', async () => {
    vi.stubEnv('GIT_CONFIG_PARAMETERS', "'hook.briefy-push.enabled'='false'");
    expect(await pushWay('git')).toEqual({ ok: true, value: 'config' });
  });
});
