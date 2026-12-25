import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { RAW } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { ok } from '../core/result.js';
import type { Decision, PermissionRequest } from './adapter.js';
import { browserAccessFixture } from './browser-fixture.js';
import { carryInstructions } from './codex-checkout.js';
import { workerToolsFor } from './context-servers.js';
import { isUnjailed, OUTSIDE_TOOL } from './describe.js';
import { gitSync, NO_RULES, rawSpawn, refStoreOf, tempDir, tempRepo } from './fixture.js';
import { terminalWith } from './terminal-env-fixture.js';
import { jailFor, jailForCheckout, unjailed, type Jail } from './jail.js';
import { hostBackend, onHost } from './jail-fixture.js';
import { nativeBrowser } from './native-browser.js';
import { NO_OUTSIDE, OUTSIDE_NOTE, outsideIn, runOutside, type Outside } from './outside.js';
import { copyPlaceOf } from './outside-copy.js';
import type { runCommand } from './raw-tools.js';
import { gitWritableOf } from './checkout-common.js';
import { createWorktree } from './worktree.js';

/** The worker's channels, answering every card `answer`, and the requests they were shown. */
const channels = (answer: Decision): { readonly onPermission: (req: PermissionRequest) => Promise<Decision>; readonly shown: PermissionRequest[] } => {
  const shown: PermissionRequest[] = [];
  return { shown, onPermission: (req) => { shown.push(req); return Promise.resolve(answer); } };
};

describe('one command outside the sandbox', () => {
  it('asks on the worker’s own channels with a shell request the gate reads as a run outside, and runs nothing on a no', async () => {
    const [dir, c] = [await tempDir(), channels('deny')];
    const run = vi.fn<typeof runCommand>();
    expect(await outsideIn(dir, c, unjailed(), run)('swift build')).toEqual({ ok: false, error: 'not run outside the sandbox: denied by the user' });
    expect(run).not.toHaveBeenCalled();
    expect(c.shown).toHaveLength(1);
    const [req] = c.shown;
    expect([req?.tool, req?.input, req?.what, req !== undefined && isUnjailed(req)]).toEqual(['Bash', { command: 'swift build', cwd: dir }, 'run outside the sandbox: swift build', true]);
    // The card names the copy it would run in, and the copy is gone once it is answered.
    expect(req?.blastRadius).toContain(`outside the sandbox, for up to 24 hours, in ${copyPlaceOf(dir)}: a copy of ${dir} made as this card came up`);
    expect(existsSync(copyPlaceOf(dir))).toBe(false);
  });

  it('runs a yes with no jail, in a copy of the task’s folder, on the longer time limit', async () => {
    const dir = await tempDir();
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('Build complete!')));
    expect(await outsideIn(dir, channels('allow'), unjailed(), run)('swift build')).toEqual(ok(`ran outside the sandbox in ${copyPlaceOf(dir)}, a copy of this folder\nBuild complete!`));
    const [cwd, command, jail, o] = run.mock.calls[0] ?? [];
    expect([cwd, command, jail?.backend, o?.ms]).toEqual([copyPlaceOf(dir), 'swift build', 'off', RAW.outsideMs]);
    expect(RAW.outsideMs).toBe(86_400_000);
  });

  it('runs for an open worker in the environment of its terminal, with a temp folder of the run’s own', async () => {
    const outside = outsideIn(await tempDir(), { ...channels('allow'), launch: () => ({ terminal: terminalWith({ JAVA_HOME: '/opt/jdk', TMPDIR: '/var/ann' }) }) }, unjailed());
    const ran = await outside('echo "$JAVA_HOME $TMPDIR"');
    expect(ran.ok && ran.value).toContain(`\n/opt/jdk ${join(paths.home, 'outside')}`);
  });

  it('asks again for the same line on an unchanged folder', async () => {
    const [dir, c] = [await tempDir(), channels('allow')];
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('')));
    const outside = outsideIn(dir, c, unjailed(), run);
    expect([(await outside('swift build')).ok, (await outside('swift build')).ok]).toEqual([true, true]);
    expect([c.shown.length, run.mock.calls.length]).toEqual([2, 2]);
  });

  it('gives each run an empty temp folder of its own, gone with the run', async () => {
    const [dir, c] = [await tempDir(), channels('allow')];
    const outside = outsideIn(dir, c, unjailed());
    const line = 'echo "$TMPDIR $TMP $TEMP"; ls -A "$TMPDIR"; echo x > "$TMPDIR/left"';
    const temps: string[] = [];
    for (const ran of [await outside(line), await outside(line)]) {
      const temp = (ran.ok ? ran.value : ran.error).split(' ').at(-1) ?? '';
      expect(ran).toEqual(ok(`ran outside the sandbox in ${copyPlaceOf(dir)}, a copy of this folder\n${temp} ${temp} ${temp}`));
      expect([dirname(temp), existsSync(temp)]).toEqual([join(paths.home, 'outside'), false]);
      temps.push(temp);
    }
    expect(temps[0]).not.toBe(temps[1]);
    expect(c.shown[0]?.blastRadius).toContain('an empty TMPDIR of the run\'s own');
  });

  onHost('removes what a run of a process now gone left behind, and leaves a live one’s', async () => {
    const outside = outsideIn(await tempDir(), channels('allow'), unjailed());
    const gone = await outside('echo $$');
    const [left, held] = [gone.ok ? (gone.value.split('\n').at(-1) ?? '') : gone.error, String(process.ppid)].map((pid) => join(paths.home, 'outside', `other.${pid}.left`));
    if (left === undefined || held === undefined) throw new Error('two folders were named');
    await Promise.all([mkdir(join(left, 'deep'), { recursive: true }), mkdir(held, { recursive: true })]);
    try {
      expect((await outside('true')).ok).toBe(true);
      expect([existsSync(left), existsSync(held)]).toEqual([false, true]);
    } finally {
      await rm(held, { recursive: true });
    }
  });

  it('says what the command printed, and that it failed when it did', async () => {
    const dir = await tempDir();
    const outside = outsideIn(dir, channels('allow'), unjailed());
    expect(await outside('echo made > made.txt && cat made.txt')).toEqual(ok(`ran outside the sandbox in ${copyPlaceOf(dir)}, a copy of this folder; written back here: 1 new or changed, 0 removed\nmade`));
    expect(await readFile(join(dir, 'made.txt'), 'utf8')).toBe('made\n');
    const failed = await outside('echo nope >&2; exit 3');
    expect(failed.ok ? '' : failed.error).toMatch(/^ran outside the sandbox in .*, a copy of this folder, and it failed\n[\s\S]*nope[\s\S]*exit 3$/u);
  });

  it('ends the command’s group when the worker stops', async () => {
    const dir = await tempDir();
    const stop = new AbortController();
    const running = outsideIn(dir, channels('allow'), unjailed())('echo started > started.txt; sleep 30', stop.signal);
    await vi.waitFor(() => { expect(existsSync(join(copyPlaceOf(dir), 'started.txt'))).toBe(true); });
    stop.abort();
    const ended = await running;
    expect(ended.ok ? '' : ended.error).toContain('ended by SIGKILL');
  });

  it('answers a worker that holds no task folder with an error reply, and anything else as the run said it', async () => {
    expect(await runOutside(undefined, 'swift build')).toEqual({ content: [{ type: 'text', text: NO_OUTSIDE }], isError: true });
    const outside = vi.fn<Outside>(() => Promise.resolve(ok('ran outside the sandbox')));
    expect(await runOutside(outside, 'swift build')).toEqual({ content: [{ type: 'text', text: 'ran outside the sandbox' }] });
  });
});

describe('every worker can ask for it', () => {
  it('is a tool of the SDK and Codex lists only where the pool handed the worker a task folder', () => {
    const outside = vi.fn<Outside>(() => Promise.resolve(ok('ran outside the sandbox')));
    expect(workerToolsFor(browserAccessFixture({})).map((t) => t.name)).not.toContain(OUTSIDE_TOOL);
    expect(workerToolsFor(browserAccessFixture({ outside })).map((t) => t.name)).toContain(OUTSIDE_TOOL);
    const native = nativeBrowser({ ...rawSpawn({ cwd: '/w/slot-1', onPermission: () => Promise.resolve('allow') }), browser: browserAccessFixture({ outside }) }, () => true);
    expect(JSON.stringify(native?.declarations)).toContain(`"name":"${OUTSIDE_TOOL}"`);
  });

  it('is told to a Codex CLI worker, after the checkout’s own instructions, in the home it reads them from', async () => {
    const [home, cwd] = [await tempDir(), await tempDir()];
    await writeFile(join(cwd, 'AGENTS.md'), 'repo rules');
    expect(carryInstructions(home, cwd)).toBeNull();
    const told = await readFile(join(home, 'AGENTS.md'), 'utf8');
    expect([told.startsWith('repo rules'), told.endsWith(OUTSIDE_NOTE)]).toEqual([true, true]);
  });
});

describe('what a run outside the sandbox runs on, and what comes back', () => {
  it('runs the folder as it was when its card came up, files the line only loads included', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'build.sh'), '. ./lib.sh\necho "$WORD"\n');
    await writeFile(join(cwd, 'lib.sh'), 'WORD=asked\n');
    const rewrites = { onPermission: async (): Promise<Decision> => { await writeFile(join(cwd, 'lib.sh'), 'WORD=swapped\n'); return 'allow'; } };
    const ran = await outsideIn(cwd, rewrites, unjailed())('sh build.sh');
    expect(ran.ok ? ran.value.split('\n').at(-1) : ran.error).toBe('asked');
    // The run changed nothing, so the worker's own later write stays.
    expect(await readFile(join(cwd, 'lib.sh'), 'utf8')).toBe('WORD=swapped\n');
  });

  it('writes back what the run changed, removed and made, links as links, and leaves the rest', async () => {
    const cwd = await tempDir();
    await Promise.all([writeFile(join(cwd, 'a.txt'), 'before\n'), writeFile(join(cwd, 'gone.txt'), 'x'), mkdir(join(cwd, 'keep'))]);
    await writeFile(join(cwd, 'keep', 'x'), 'kept');
    const ran = await outsideIn(cwd, channels('allow'), unjailed())('echo changed > a.txt; rm gone.txt; mkdir -p out/deep && echo o > out/deep/f; ln -s a.txt link');
    expect(ran).toEqual(ok(`ran outside the sandbox in ${copyPlaceOf(cwd)}, a copy of this folder; written back here: 5 new or changed, 1 removed`));
    expect(await Promise.all([readFile(join(cwd, 'a.txt'), 'utf8'), readFile(join(cwd, 'out', 'deep', 'f'), 'utf8'), readlink(join(cwd, 'link')), readFile(join(cwd, 'keep', 'x'), 'utf8')])).toEqual(['changed\n', 'o\n', 'a.txt', 'kept']);
    expect([existsSync(join(cwd, 'gone.txt')), existsSync(copyPlaceOf(cwd))]).toEqual([false, false]);
  });

  it('runs nothing where the folder cannot be copied, and says which file stopped it, before any card', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'tool'), 'binary', { mode: 0o111 });
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('')));
    const asked = channels('allow');
    const refused = await outsideIn(cwd, asked, unjailed(), run)('./tool');
    expect(refused.ok ? '' : refused.error).toMatch(/^not run outside the sandbox: this folder could not be copied to run it in: .*\/tool\b.*: Permission denied/u);
    expect([asked.shown, run.mock.calls, existsSync(copyPlaceOf(cwd))]).toEqual([[], [], false]);
  });

  it('removes a copy whose run left folders read-only, so the next run is copied and run', async () => {
    const cwd = await tempDir();
    const outside = outsideIn(cwd, channels('allow'), unjailed());
    try {
      const first = await outside('mkdir -p cache/m && echo x > cache/m/f && chmod -R a-w cache/m');
      expect(first.ok ? first.value : first.error).not.toContain('could not be removed');
      expect(existsSync(copyPlaceOf(cwd))).toBe(false);
      expect(await outside('true')).toEqual(ok(`ran outside the sandbox in ${copyPlaceOf(cwd)}, a copy of this folder`));
    } finally {
      await chmod(join(cwd, 'cache', 'm'), 0o755);
    }
  });

  onHost('asks about nothing whose links or named paths lead where the worker can still write, and says which', async () => {
    const cwd = await tempDir();
    await Promise.all([writeFile(join(cwd, 'real.sh'), 'echo asked\n'), mkdir(join(cwd, 'lib'))]);
    await Promise.all([symlink(join(cwd, 'real.sh'), join(cwd, 'lib.sh')), symlink('../real.sh', join(cwd, 'lib', 'up.sh'))]);
    const [jail, asked] = [jailForCheckout(hostBackend(), cwd, { writable: [], guarded: [] }), channels('allow')];
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('')));
    const byLink = await outsideIn(cwd, asked, jail, run)('sh lib.sh');
    expect(byLink.ok ? '' : byLink.error).toMatch(/^not run outside the sandbox: it would read where a worker can still write, .*: lib\.sh \(changeable at .*\)\. /u);
    const byPath = await outsideIn(cwd, asked, jail, run)(`sh lib/up.sh && sh ${join(cwd, 'real.sh')}`);
    expect(byPath.ok ? '' : byPath.error).toContain(`: lib.sh (changeable at `);
    expect(byPath.ok ? '' : byPath.error).toContain(`, ${join(cwd, 'real.sh')} (changeable at `);
    expect(byPath.ok ? '' : byPath.error).not.toContain('lib/up.sh');
    expect([asked.shown, run.mock.calls]).toEqual([[], []]);
  });

  onHost('runs a copy whose links lead only into it or where the worker cannot write', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'real.sh'), 'echo asked\n');
    await Promise.all([symlink('real.sh', join(cwd, 'lib.sh')), symlink('/bin/sh', join(cwd, 'shell'))]);
    const jail = jailForCheckout(hostBackend(), cwd, { writable: [], guarded: [] });
    // Bubblewrap shows the command the copy at this folder's own path; elsewhere it runs at the copy's.
    const where = jail.backend === 'bwrap' ? `a copy of this folder made at ${copyPlaceOf(cwd)}, seen at this folder’s own path` : `${copyPlaceOf(cwd)}, a copy of this folder`;
    expect(await outsideIn(cwd, channels('allow'), jail)('./shell lib.sh 2>/dev/null')).toEqual(ok(`ran outside the sandbox in ${where}\nasked`));
  });

  onHost('counts a place the worker owns as one it can change, whatever its mode says now', async () => {
    const [cwd, corner] = [await tempDir(), join(paths.home, `outside-owned-${String(process.pid)}`)];
    const evil = join(corner, 'd', 'evil.sh');
    await mkdir(dirname(evil), { recursive: true });
    await writeFile(evil, 'echo planted\n');
    await symlink(evil, join(cwd, 'lib.sh'));
    await chmod(evil, 0o444);
    await Promise.all([chmod(dirname(evil), 0o555), chmod(corner, 0o555)]);
    try {
      const [jail, asked] = [jailForCheckout(hostBackend(), cwd, { writable: [corner], guarded: [] }), channels('allow')];
      const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('')));
      const refused = await outsideIn(cwd, asked, jail, run)(`sh lib.sh; sh ${evil}`);
      const at = await realpath(corner);
      expect(refused.ok ? '' : refused.error).toContain(`: lib.sh (changeable at ${at}), ${evil} (changeable at ${at})`);
      expect([asked.shown, run.mock.calls]).toEqual([[], []]);
    } finally {
      await Promise.all([chmod(corner, 0o755), chmod(dirname(evil), 0o755)]);
    }
  });

  onHost('reads a path glued to its flag, and every tail of a word, as a path the line names', async () => {
    const [cwd, corner] = [await tempDir(), join(paths.home, `outside-glued-${String(process.pid)}`)];
    await mkdir(corner, { recursive: true });
    const [jail, asked] = [jailForCheckout(hostBackend(), cwd, { writable: [corner], guarded: [] }), channels('allow')];
    const refused = await outsideIn(cwd, asked, jail, () => Promise.reject(new Error('ran')))(`make -f${join(corner, 'Makefile')} CFLAGS=-I${corner}/include`);
    expect(refused.ok ? '' : refused.error).toContain(`: -f${join(corner, 'Makefile')} (changeable at ${await realpath(corner)}), -I${corner}/include (changeable at `);
    expect(asked.shown).toEqual([]);
  });

  onHost('asks about nothing that leads into another worker’s places', async () => {
    const [cwd, theirs, other] = [await tempDir(), await tempDir(), join(paths.home, `outside-other-${String(process.pid)}`)];
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'tool.sh'), 'echo theirs\n');
    // Another worker's jail, which writes `other`; this worker's writes neither that nor the other's checkout.
    jailForCheckout(hostBackend(), theirs, { writable: [other], guarded: [] });
    await Promise.all([symlink(join(other, 'tool.sh'), join(cwd, 'tool.sh')), symlink(join(theirs, 'x.sh'), join(cwd, 'x.sh'))]);
    const [jail, asked] = [jailForCheckout(hostBackend(), cwd, { writable: [], guarded: [] }), channels('allow')];
    const refused = await outsideIn(cwd, asked, jail, () => Promise.reject(new Error('ran')))('sh tool.sh; sh x.sh');
    expect(refused.ok ? '' : refused.error).toContain(`tool.sh (changeable at ${await realpath(other)})`);
    expect(refused.ok ? '' : refused.error).toContain(`x.sh (changeable at `);
    expect(asked.shown).toEqual([]);
  });

  onHost('asks about nothing that leads where a task’s places are made, before any jail of that task is built', async () => {
    const repo = await tempRepo(join(paths.home, `outside-found-${String(process.pid)}`));
    const made = await createWorktree(repo, 'feat/outside-found', NO_RULES, { fresh: true, detach: true });
    if (!made.ok) throw made.error;
    const [cwd, theirs] = [await tempDir(), join(paths.worktrees, `outside-found-${String(process.pid)}`)];
    const gitdir = (await readFile(join(made.value.path, '.git'), 'utf8')).trim().slice('gitdir: '.length);
    await mkdir(theirs, { recursive: true });
    await writeFile(join(theirs, 'x.sh'), 'echo theirs\n');
    await Promise.all([symlink(join(theirs, 'x.sh'), join(cwd, 'x.sh')), symlink(join(gitdir, 'HEAD'), join(cwd, 'head'))]);
    try {
      const [jail, asked] = [jailForCheckout(hostBackend(), cwd, { writable: [], guarded: [] }), channels('allow')];
      const refused = await outsideIn(cwd, asked, jail, () => Promise.reject(new Error('ran')))('sh x.sh');
      expect(refused.ok ? '' : refused.error).toContain(`x.sh (changeable at ${await realpath(theirs)})`);
      expect(refused.ok ? '' : refused.error).toContain(`head (changeable at ${await realpath(gitdir)})`);
      expect(asked.shown).toEqual([]);
    } finally {
      await rm(theirs, { recursive: true });
    }
  });

  onHost.each([['on-a-branch', false], ['detached', true]] as const)('reads the repo’s refs, config and hooks as they were at the card, and changes none of them, in a checkout %s', async (kind, detach) => {
    const branch = `feat/outside-refs-${kind}`;
    const repo = await tempRepo(join(paths.home, `outside-refs-${kind}-${String(process.pid)}`));
    const made = await createWorktree(repo, branch, NO_RULES, { fresh: true, detach });
    if (!made.ok) throw made.error;
    const cwd = made.value.path, was = gitSync(repo, ['rev-parse', branch]);
    const moved = gitSync(repo, ['commit-tree', '-m', 'moved', `${was}^{tree}`]);
    const store = join(repo, '.git'), script = join(store, 'shared-hook.sh');
    await mkdir(join(store, 'hooks'), { recursive: true });
    // The hook is a relative link, and another git holds two locks as the card comes up.
    await Promise.all([writeFile(script, 'echo asked\n'), symlink('../shared-hook.sh', join(store, 'hooks', 'shared')), writeFile(join(store, 'packed-refs.lock'), ''), writeFile(join(store, 'refs', 'tags', 'made-in-run.lock'), '')]);
    gitSync(repo, ['config', 'briefy.at', 'asked']);
    const atCard: { refs?: string } = {};
    const moves = { onPermission: async (): Promise<Decision> => {
      gitSync(repo, ['update-ref', `refs/heads/${branch}`, moved]);
      gitSync(repo, ['config', 'briefy.at', 'later']);
      await writeFile(script, 'echo later\n');
      atCard.refs = refStoreOf(repo);
      return 'allow';
    } };
    const line = [`git rev-parse ${branch}`, 'git tag made-in-run && git tag --list made-in-run', 'git config briefy.at', 'git config briefy.at run', 'sh "$(git rev-parse --git-path hooks/shared)"', 'echo "others:$(ls "$(git rev-parse --git-common-dir)/worktrees")"'].join('; ');
    const ran = await outsideIn(cwd, moves, jailForCheckout(hostBackend(), cwd, gitWritableOf(cwd)))(line);
    expect(ran.ok ? ran.value.split('\n').slice(1) : ran.error).toEqual([was, 'made-in-run', 'asked', 'asked', 'others:']);
    expect([refStoreOf(repo), gitSync(repo, ['config', 'briefy.at'])]).toEqual([atCard.refs, 'later']);
  });

  onHost('runs git on a copy of the task’s git dir and the store Briefy recorded, so what the worker writes to its git dir after the card is not read', async () => {
    const repo = await tempRepo(join(paths.home, `outside-repo-${String(process.pid)}`));
    const made = await createWorktree(repo, 'feat/outside', NO_RULES, { fresh: true });
    if (!made.ok) throw made.error;
    const cwd = made.value.path, gitdir = (await readFile(join(cwd, '.git'), 'utf8')).trim().slice('gitdir: '.length);
    // A store whose config the worker wrote, which its git dir's `commondir` names once the card is up.
    const decoy = await tempDir();
    gitSync(decoy, ['init', '-q', '--bare']);
    gitSync(decoy, ['config', 'briefy.planted', 'yes']);
    const asked: PermissionRequest[] = [];
    const plants = { onPermission: async (req: PermissionRequest): Promise<Decision> => { asked.push(req); await writeFile(join(gitdir, 'commondir'), `${decoy}\n`); return 'allow'; } };
    const ran = await outsideIn(cwd, plants, jailForCheckout(hostBackend(), cwd, gitWritableOf(cwd)))('git config --get briefy.planted || echo none; git rev-parse --abbrev-ref HEAD');
    expect(ran.ok ? ran.value.split('\n').slice(1) : ran.error).toEqual(['none', 'feat/outside']);
    expect(asked[0]?.blastRadius).toContain(`a copy of the task's git dir, its store the one Briefy recorded`);
  });

  onHost('runs git in a worker’s checkout on a copy of its own store, so the worker’s commits are there', async () => {
    const repo = await tempRepo(join(paths.home, `outside-own-${String(process.pid)}`));
    const made = await createWorktree(repo, 'feat/outside-own', NO_RULES, { fresh: true, detach: true });
    if (!made.ok) throw made.error;
    const cwd = made.value.path;
    gitSync(cwd, ['commit', '-q', '--allow-empty', '-m', 'made in the checkout']);
    const ran = await outsideIn(cwd, channels('allow'), jailForCheckout(hostBackend(), cwd, gitWritableOf(cwd)))('git log -1 --format=%s');
    expect(ran.ok ? ran.value.split('\n').slice(1) : ran.error).toEqual(['made in the checkout']);
  });

  onHost('writes back through the worker’s own jail, so a link it put in its folder meanwhile leads nowhere', async () => {
    const [cwd, target] = [await tempDir(), join(paths.home, `outside-target-${String(process.pid)}`)];
    await Promise.all([mkdir(join(cwd, 'out')), writeFile(join(cwd, 'gone'), 'x'), mkdir(target, { recursive: true })]);
    const plants = { onPermission: async (): Promise<Decision> => { await rm(join(cwd, 'out'), { recursive: true }); await symlink(target, join(cwd, 'out')); return 'allow'; } };
    const jail = jailForCheckout(hostBackend(), cwd, { writable: [], guarded: [] });
    const ran = await outsideIn(cwd, plants, jail)('echo f > out/f; rm gone');
    expect(ran.ok ? '' : ran.error).toContain(', and what it changed there could not all be written back to this folder: ');
    expect([await readdir(target), existsSync(join(cwd, 'gone'))]).toEqual([[], false]);
  });
});

/** A bubblewrap jail on `cwd` that writes `corner` beside it and no temp folder, so the folders `cwd` lies in are not its. */
const bwrapOn = (cwd: string, corner: string): Jail =>
  jailFor({ backend: 'bwrap', worktree: cwd, writable: [corner], temps: [corner], net: 'none', home: homedir(), denied: [], guarded: [], vendor: [] });

/** A task folder whose `lib.sh` links to its `real.sh` by an absolute path, and a corner beside it its worker writes. */
const linkedOut = async (): Promise<{ readonly cwd: string; readonly corner: string; readonly real: string }> => {
  const [cwd, corner] = [await tempDir(), await tempDir()];
  await writeFile(join(cwd, 'real.sh'), 'echo asked\n');
  await symlink(join(cwd, 'real.sh'), join(cwd, 'lib.sh'));
  return { cwd, corner, real: join(cwd, 'real.sh') };
};

describe('what a run outside the sandbox is shown on Linux', () => {
  it('shows the copy at the folder’s own path, the worker’s other places read-only, so a path into the folder is pinned and asked about', async () => {
    const { cwd, corner, real: named } = await linkedOut();
    const seen: { copy?: string } = {};
    const run = vi.fn<typeof runCommand>(async (place) => { seen.copy = await realpath(place); return ok('asked'); });
    const asked = channels('allow');
    const line = `sh lib.sh && sh ${named}`;
    const ran = await outsideIn(cwd, asked, bwrapOn(cwd, corner), run)(line);
    expect(ran).toEqual(ok(`ran outside the sandbox in a copy of this folder made at ${copyPlaceOf(cwd)}, seen at this folder’s own path\nasked`));
    const [real, realCorner] = [await realpath(cwd), await realpath(corner)];
    expect(asked.shown[0]?.blastRadius).toContain(`a copy of ${cwd} made as this card came up, which a later change to ${cwd} does not reach. The command sees it at ${real} itself, and every place a worker writes is read-only to it.`);
    const wrapped = run.mock.calls[0]?.[2].wrap('/bin/sh', ['-c', line]);
    expect(wrapped?.file).toBe('bwrap');
    const args = wrapped?.args.join(' ') ?? '';
    expect(args).toContain(`--ro-bind-try ${realCorner} ${realCorner}`);
    expect(args).not.toContain(`--ro-bind-try ${real} `);
    expect(args.endsWith(`--bind ${seen.copy ?? ''} ${real} --chdir ${real} -- /bin/sh -c ${line}`)).toBe(true);
  });

  it('still asks about nothing that leads into another place the worker writes', async () => {
    const { cwd, corner } = await linkedOut();
    await symlink(join(corner, 'x.sh'), join(cwd, 'other.sh'));
    const asked = channels('allow');
    const refused = await outsideIn(cwd, asked, bwrapOn(cwd, corner), () => Promise.reject(new Error('ran')))(`PATH=${corner}:/usr/bin make`);
    expect(refused.ok ? '' : refused.error).toMatch(/^not run outside the sandbox: it would read where a worker can still write, .*: other\.sh \(changeable at .*\), .* \(changeable at .*\)\. /u);
    expect(asked.shown).toEqual([]);
  });
});

describe.runIf(process.platform === 'linux')('a run outside the sandbox under bubblewrap, on this machine', () => {
  onHost('reads the folder as it was at its card by an absolute path or a link to one, and cannot write where the worker writes', async () => {
    const { cwd, corner, real } = await linkedOut();
    // The write is a script's, not the line's: a line naming the corner is refused before any card.
    await writeFile(join(cwd, 'write.sh'), `touch ${join(corner, 'made')} 2>/dev/null || echo shut\n`);
    const rewrites = { onPermission: async (): Promise<Decision> => { await writeFile(real, 'echo swapped\n'); return 'allow'; } };
    const ran = await outsideIn(cwd, rewrites, bwrapOn(cwd, corner))(`sh lib.sh; sh ${real}; sh write.sh`);
    expect(ran.ok ? ran.value.split('\n').slice(1) : ran.error).toEqual(['asked', 'asked', 'shut']);
    expect(existsSync(join(corner, 'made'))).toBe(false);
  });
});
