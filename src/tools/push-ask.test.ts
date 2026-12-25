// A push asks at git's own signal, whatever form of the line starts it, and the repository's own hooks still run.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { branchesIn, remotePair, went } from './fixture.js';
import { firstUnasked, othersKept, othersUnasked, pushAsks, pushSaid, pushUnasked, type Push } from './push-ask.js';
import { gitIn, tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** What git said of a push that did not go. */
const whyNot = (cwd: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<string> =>
  new Promise((done) => { execFile('git', [...args], { cwd, env: { ...process.env, ...env } }, (_e, _out, said) => { done(said); }); });

/** A person's own hook for a push, set in the environment, which refuses every push. */
const REFUSING = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'hook.outer.event', GIT_CONFIG_VALUE_0: 'pre-push', GIT_CONFIG_KEY_1: 'hook.outer.command', GIT_CONFIG_VALUE_1: 'false' };

describe('a push asked at git’s own signal', () => {
  it('asks once per push, through an alias too, with what it sends and where: a no keeps it off the remote', async () => {
    const { work, remote } = await remotePair();
    const ownHook = join(work, 'own-hook-ran');
    writeFileSync(join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch ${JSON.stringify(ownHook)}\n`);
    chmodSync(join(work, '.git', 'hooks', 'pre-push'), 0o755);
    const asked: Push[] = [], answers = [false, true];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(answers.shift() === true ? null : 'not pushed: denied by user'); });
    try {
      expect(await went(work, ['-c', 'alias.ship=push', 'ship', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect(branchesIn(remote)).toBe('main');
      expect(asked).toEqual([0, 1].map(() => ({ at: realpathSync(work), remote: 'origin', url: remote, to: remote, refs: [expect.stringMatching(/^HEAD [0-9a-f]{40} refs\/heads\/main [0-9a-f]{40}$/u)] })));
      expect(pushSaid(asked[0] ?? { at: '', remote: '', url: '', to: '', refs: [] })).toBe(`it publishes: git sends HEAD to refs/heads/main to origin (${remote})`);
      expect(existsSync(ownHook)).toBe(true);
    } finally { await pushes.close(); }
  });

  it('lets a push with nothing to send go unasked', async () => {
    const asked: Push[] = [], push = ['push', 'origin', 'HEAD:main'], { work, remote } = await remotePair();
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); });
    try {
      expect([await went(work, push, pushes.env), await went(work, push, pushes.env)]).toEqual([true, true]);
      expect(asked.map(({ url, refs }) => [url, refs.length])).toEqual([[remote, 1]]);
    } finally { await pushes.close(); }
  });

  it('asks at a push whose address cannot be shown, says so, and sends it nowhere on a no', async () => {
    const { work } = await remotePair(), asked: Push[] = [], pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve('not pushed: denied by user'); });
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
    const { work } = await remotePair(), asked: Push[] = [], pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); });
    const [event, command] = [pushes.env['GIT_CONFIG_VALUE_0'], pushes.env['GIT_CONFIG_VALUE_1'] ?? ''], unshown = 'https://ann:held/1@host.example/app.git';
    try {
      expect(event).toBe('pre-push');
      const ended = (sent: string): Promise<boolean> => new Promise((done) => { execFile('sh', ['-c', `${command} "$@"`, 'hook', 'origin', unshown], { cwd: work }, (e) => { done(e === null); }).stdin?.end(sent); });
      expect(await ended('')).toBe(true);
      expect(asked).toEqual([]);
    } finally { await pushes.close(); }
  });

  it.each(['repository’s', 'user’s'])('asks at a script’s push whatever the %s git configuration for hooks says', async (whose) => {
    const { work, remote } = await remotePair(), own = join(work, '..', 'own-config');
    writeFileSync(own, '');
    writeFileSync(join(work, 'ship.sh'), 'git push origin HEAD:main\n');
    const at = whose === 'user’s' ? ['--file', own] : [], counted = { asks: 0 };
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve('not pushed: denied by user'); });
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
    const { work, remote } = await remotePair(), counted = { asks: 0 };
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve(null); }, REFUSING);
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], { ...REFUSING, ...pushes.env })).toBe(false);
      expect([counted.asks, branchesIn(remote)]).toEqual([1, '']);
    } finally { await pushes.close(); }
  });

  it('says to git’s own output why a push did not go', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.resolve('not pushed: it holds a secret'));
    try {
      expect(await whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toContain('not pushed: it holds a secret');
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });

  it('refuses a push once its run is over, at once and with no card', async () => {
    const { work, remote } = await remotePair();
    const asked: Push[] = [];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); });
    await pushes.close();
    expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
    expect([asked, branchesIn(remote)]).toEqual([[], '']);
  });

  it('refuses a push whose card could not be raised', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.reject(new Error('the turn is over')));
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });
});

describe('whether a git runs the push signal', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('says yes only where a shell ran the hook set in config, never for a git that says it back, and else says why', async () => {
    const dir = await tempDir();
    const git = (name: string, body: string): string => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file; };
    const runs = git('runs', 'sh -c "$GIT_CONFIG_VALUE_1"');
    const echoes = git('echoes', 'echo "$GIT_CONFIG_VALUE_1"; echo "$GIT_CONFIG_VALUE_1" >&2');
    const refuses = git('refuses', 'echo "error: cannot find a hook named pre-push" >&2; exit 1'), none = join(dir, 'none');
    const said = await Promise.all([runs, echoes, refuses, none].map((file) => pushUnasked(file)));
    expect(said[0]).toBeNull();
    expect(said[1]).toContain(`${echoes} did not run a hook set in config (git help config: hook.<name>.command), so outside`);
    expect(said[2]).toContain(`${refuses} did not run a hook set in config (git help config: hook.<name>.command) — cannot find a hook named pre-push, so outside`);
    expect(said[3]).toContain('ENOENT');
  });

  it('is given one limit for all it is asked', async () => {
    const git = join(await tempDir(), 'git');
    writeFileSync(git, '#!/bin/sh\nsleep 3\n[ "$1" = init ] || sh -c "$GIT_CONFIG_VALUE_1"\n', { mode: 0o755 });
    expect(await pushUnasked(git)).toContain('it did not answer in time');
  }, 20_000);

  it('is read in the environment the run has: beside another hook set there, and with the reason where git asks at no push there', async () => {
    const off = { ...process.env, GIT_CONFIG_PARAMETERS: "'hook.briefy-push.enabled'='false'" };
    expect(await pushUnasked('git', { ...process.env, ...REFUSING })).toBeNull();
    expect(await pushUnasked('git', off)).toContain('git did not run a hook set in config');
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
    expect(await pushUnasked('git', { ...process.env, GIT_DIR: dir, GIT_WORK_TREE: work, GIT_COMMON_DIR: dir })).toBeNull();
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
    writeFileSync(join(other, 'git'), `#!/bin/sh\necho "$1" >> ${JSON.stringify(starts)}\n`, { mode: 0o755 });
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
    return { root, work, ran, git, first: (folder: string, ...entries: readonly string[]) => firstUnasked({ env: { PATH: entries.join(delimiter) }, folder }) };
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
    expect(await first(join(work, 'src'), '', '.', '../node_modules/.bin', join(work, 'node_modules', '.bin'), join(root, 'gone'), machine)).toBeNull();
  });

  it('checks the first git of an absolute entry wherever it lies, in the folder a run starts in too', async () => {
    const { work, git, first } = await written();
    expect(await first(work, git(join(work, 'bin'), ASKS))).toBeNull();
  });

  it('says so where the PATH holds no git', async () => {
    const { work, first } = await written();
    expect(await first(work, join(work, 'src'))).toContain('no git was found on the PATH');
  });

  it('is read for a worker without what only the daemon’s environment holds', async () => {
    vi.stubEnv('GIT_CONFIG_PARAMETERS', "'hook.briefy-push.enabled'='false'");
    expect(await pushUnasked('git')).toBeNull();
  });
});
