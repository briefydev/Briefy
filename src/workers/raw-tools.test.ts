import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as processes from 'node:child_process';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RAW } from '../core/budgets.js';
import { killGroup } from '../core/shell.js';
import type { SpawnOptions } from './adapter.js';
import { rawSpawn, tempDir, tempRepo, until } from './fixture.js';
import { callRawTool, RAW_TOOLS, runCommand, TIMED_OUT } from './raw-tools.js';
import { learnKeptOut } from './kept-out.js';
import { useKeptOut } from '../core/secrets.js';
import { ended, hostBackend, insideJail, onHost, signalPid } from './jail-fixture.js';
import { jailFor, jailRules, unjailed } from './jail.js';

// Shared socket helpers can load before this file's process mocks. They must not cache the real PID table reader.
await vi.hoisted(async () => { await import('./door-fixture.js'); });

vi.mock('node:child_process', async (original) => {
  const { spawn, ...rest } = await original<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const execute = vi.fn(rest.execFile);
  Object.defineProperty(execute, promisify.custom, { value: vi.fn(promisify(rest.execFile)) });
  return { ...rest, execFile: execute, spawn: vi.fn(spawn) };
});

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const commandChild = (exitCode: number | null = null) => {
  const child = new processes.ChildProcess();
  const stdout = new PassThrough(), stderr = new PassThrough();
  Object.defineProperties(child, { pid: { value: 601 }, exitCode: { value: exitCode }, stdout: { value: stdout }, stderr: { value: stderr } });
  const end = (text: string): void => { stdout.write(text); child.emit('exit', 0, null); child.emit('close', 0, null); };
  return { child, stdout, stderr, end };
};

describe('command group termination', () => {
  beforeEach(() => { vi.mocked(promisify(processes.execFile)).mockClear().mockResolvedValue({ stdout: '601 S\n', stderr: '' }); });

  it('keeps cross-realm signal errors usable for zombie checks and missing-group fallback', async () => {
    const { child } = commandChild();
    const listed = vi.mocked(promisify(processes.execFile)).mockResolvedValue({ stdout: '601 Z\n', stderr: '' });
    const denied: unknown = runInNewContext('Object.assign(new Error("denied"), { code: "EPERM" })');
    const missing: unknown = runInNewContext('Object.assign(new Error("gone"), { code: "ESRCH" })');
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw denied; });
    await killGroup(child, 'SIGKILL');
    expect(listed).toHaveBeenCalledExactlyOnceWith('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' });
    listed.mockResolvedValue({ stdout: '601 S\n', stderr: '' });
    kill.mockImplementationOnce(() => { throw denied; });
    await expect(killGroup(child, 'SIGKILL')).rejects.toBe(denied);
    kill.mockImplementationOnce(() => { throw missing; }).mockReturnValueOnce(true);
    await killGroup(child, 'SIGKILL');
    expect(kill.mock.calls).toEqual([[-601, 'SIGKILL'], [-601, 'SIGKILL'], [-601, 'SIGKILL'], [601, 'SIGKILL']]);
    expect(listed).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['601 Z\n601 Z+\n', false],
    ['602 S\n', false],
    ['601 Z\n601 S\n', true],
    ['601 S\n', true],
    ['unreadable row\n', true],
    [null, true],
  ])('distinguishes a zombie-only group from a denied live group: %s', async (table, denied) => {
    const { child } = commandChild(0);
    const listed = vi.mocked(promisify(processes.execFile));
    if (table === null) listed.mockRejectedValue(new Error('table denied'));
    else listed.mockResolvedValue({ stdout: table, stderr: '' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    if (denied) await expect(killGroup(child, 'SIGKILL')).rejects.toThrow('denied');
    else await killGroup(child, 'SIGKILL');
    expect(kill.mock.calls).toEqual([[-601, 'SIGKILL']]);
    expect(listed).toHaveBeenCalledWith('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' });
  });

  it.each([null, 0])('reports unexpected group failures with exit code %s without a pid fallback', async (exitCode) => {
    const { child } = commandChild(exitCode);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    await expect(killGroup(child, 'SIGKILL')).rejects.toThrow('denied');
    expect(kill.mock.calls).toEqual([[-601, 'SIGKILL']]);
  });

  it.each(['ESRCH', 'EPERM'])('falls back only for a missing group and handles fallback %s', async (code) => {
    const { child } = commandChild();
    const kill = vi.spyOn(process, 'kill')
      .mockImplementationOnce(() => { throw Object.assign(new Error('no group'), { code: 'ESRCH' }); })
      .mockImplementationOnce(() => { throw Object.assign(new Error('pid signal failed'), { code }); });
    if (code === 'ESRCH') await killGroup(child, 'SIGKILL');
    else await expect(killGroup(child, 'SIGKILL')).rejects.toThrow('pid signal failed');
    expect(kill.mock.calls).toEqual([[-601, 'SIGKILL'], [601, 'SIGKILL']]);
  });

  it('never falls back to the pid of an exited child when its group is gone', async () => {
    const { child } = commandChild(0);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    await killGroup(child, 'SIGKILL');
    expect(kill).toHaveBeenCalledExactlyOnceWith(-601, 'SIGKILL');
  });

  it.each([null, 'EPERM'])('cleans an unowned command group on normal exit and reports cleanup error %s', async (code) => {
    vi.useFakeTimers();
    const { child, end } = commandChild(0);
    const spawn = vi.mocked(processes.spawn).mockReturnValueOnce(child);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (code !== null) throw Object.assign(new Error('group denied'), { code });
      return true;
    });
    const running = runCommand('/worktree', 'stand-in', unjailed(), { env: {} });
    end('ready');
    const result = await running;
    if (code === null) expect(result).toEqual({ ok: true, value: 'ready' });
    else {
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toContain('group denied');
    }
    expect(kill.mock.calls).toEqual([[-601, 'SIGKILL']]);
    expect(spawn).toHaveBeenCalledWith('/bin/sh', ['-c', 'stand-in'], expect.objectContaining({ detached: true }));
    await vi.runAllTimersAsync();
  });

  it('waits for the zombie-group reading before returning a command’s result', async () => {
    const { child, end } = commandChild(0);
    vi.mocked(processes.spawn).mockReturnValueOnce(child);
    const table = Promise.withResolvers<{ stdout: string; stderr: string }>();
    const listed = vi.mocked(promisify(processes.execFile)).mockReturnValue(Object.assign(table.promise, { child }));
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('zombie group'), { code: 'EPERM' }); });
    let finished = false;
    const running = runCommand('/worktree', 'stand-in', unjailed(), { env: {} }).then((result) => { finished = true; return result; });
    end('ready');
    expect(await until(() => listed.mock.calls.length > 0, 5000)).toBe(true);
    expect(finished).toBe(false);
    table.resolve({ stdout: '601 Z\n', stderr: '' });
    expect(await running).toEqual({ ok: true, value: 'ready' });
  });

  it('returns an owner’s asynchronous cleanup failure rather than leaving its command pending', async () => {
    const { child } = commandChild(0);
    vi.mocked(processes.spawn).mockReturnValueOnce(child);
    const running = runCommand('/worktree', 'stand-in', unjailed(), { env: {}, own: () => ({
      stop: () => undefined,
      close: () => Promise.reject(new Error('owner cleanup refused')),
    }) });
    child.emit('close', 0, null);
    const result = await running;
    expect(result.ok ? result.value : result.error).toContain('could not stop command group: owner cleanup refused');
    expect(result.ok).toBe(false);
  });

  it('settles a timed-out command when signalling its live group is refused without a close event', async () => {
    vi.useFakeTimers();
    const { child, stdout, stderr } = commandChild();
    vi.mocked(processes.spawn).mockReturnValueOnce(child);
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('live group denied'), { code: 'EPERM' }); });
    const settled = vi.fn();
    void runCommand('/worktree', 'stand-in', unjailed(), { env: {} }).then(settled);
    await vi.advanceTimersByTimeAsync(RAW.toolTimeoutMs);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ ok: false, error: '\n\ncould not stop command group: live group denied' });
    expect(stdout.destroyed && stderr.destroyed).toBe(true);
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  onHost('ends the background job of an unowned shell when the shell exits', async () => {
    const result = await runCommand(await tempDir(), 'sleep 600 >/dev/null 2>&1 & echo $!', unjailed());
    const pid = result.ok ? Number(result.value) : undefined;
    try {
      expect(result.ok).toBe(true);
      expect(pid).toBeGreaterThan(1);
      expect(await until(() => ended(pid), 5000)).toBe(true);
    } finally { if (pid !== undefined && !ended(pid)) signalPid(pid, 'SIGKILL'); }
  });
});

const spawnOptions = (cwd: string, asked: string[]): SpawnOptions =>
  rawSpawn({
    cwd,
    onPermission: (req) => {
      asked.push(req.what);
      return Promise.resolve(req.what.includes('rm ') ? 'deny' : 'allow');
    },
    forbid: (_tool, input) => (JSON.stringify(input).includes('secret') ? 'never touch secret files' : null),
  });

describe('a raw worker’s long commands', () => {
  /** On a clock the test moves, the next command: it runs until it is killed. */
  const heldCommand = (): void => {
    vi.useFakeTimers();
    const { child } = commandChild();
    vi.mocked(processes.spawn).mockReturnValueOnce(child);
    vi.spyOn(process, 'kill').mockImplementation(() => { queueMicrotask(() => child.emit('close', null, 'SIGKILL')); return true; });
  };
  const stoppedNow = async (settled: ReturnType<typeof vi.fn>): Promise<void> => {
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ ok: false, error: `\n\n${TIMED_OUT}` });
  };

  // Every command was stopped at two minutes, so a whole test suite or build never finished.
  it.each([
    [undefined, RAW.toolTimeoutMs],
    [300_000, 300_000],
    [RAW.toolTimeoutMostMs * 2, RAW.toolTimeoutMostMs],
  ])('asked for %s ms, a command is stopped at %s', async (asked, limit) => {
    heldCommand();
    const settled = vi.fn();
    void callRawTool(spawnOptions('/worktree', []), 'bash', { command: 'npm test', ...(asked === undefined ? {} : { timeout_ms: asked }) }).then(settled);
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(settled).not.toHaveBeenCalled();
    await stoppedNow(settled);
  });

  it('has its time limit stand still while a push it made is asked about', async () => {
    heldCommand();
    const settled = vi.fn(), answer = Promise.withResolvers<undefined>();
    let asking = (): void => undefined;
    void callRawTool(spawnOptions('/worktree', []), 'bash', { command: './ship.sh' }, (clock) => { asking = () => { clock.hold(answer.promise); }; return Promise.resolve({}); }).then(settled);
    await vi.advanceTimersByTimeAsync(RAW.toolTimeoutMs - 1);
    asking();
    await vi.advanceTimersByTimeAsync(RAW.toolTimeoutMs);
    expect(settled).not.toHaveBeenCalled();
    answer.resolve(undefined);
    await stoppedNow(settled);
  });

  // The middle of a long log was gone for good: nothing said where the rest was, and running it again cut it again.
  onHost('keep an output too long to show whole where the worker can read it and no commit takes it, its secrets hidden', async () => {
    const [cwd, scratch, home] = [await tempRepo(), await tempDir(), await tempDir()], PASSWORD = 'correct-Horse-9-battery-staple';
    const jail = jailFor({ backend: hostBackend(), worktree: cwd, writable: [scratch], scratch, net: 'none', home, denied: [], guarded: [], vendor: [] });
    const o: SpawnOptions = { ...spawnOptions(cwd, []), jail };
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: PASSWORD });
    try {
      const long = await callRawTool(o, 'bash', { command: `i=0; while [ $i -lt 2000 ]; do i=$((i+1)); if [ $i -eq 1000 ]; then echo "error: the first ${PASSWORD}"; else echo "line $i"; fi; done` });
      expect(long.ok && long.value).not.toContain('error: the first');
      const file = /The whole output is in (\S+);/u.exec(long.ok ? long.value : '')?.[1] ?? '';
      expect(await readFile(file, 'utf8')).toContain('line 999\nerror: the first [secret hidden]\nline 1001');
      expect(await callRawTool(o, 'bash', { command: `sed -n 999,1001p ${file}` })).toEqual({ ok: true, value: 'line 999\nerror: the first [secret hidden]\nline 1001' });
      expect(processes.execFileSync('git', ['-C', cwd, 'status', '--porcelain', '--ignored'], { encoding: 'utf8' })).toBe('');
      expect(await callRawTool(o, 'bash', { command: 'echo short' })).toEqual({ ok: true, value: 'short' });
      expect((await readdir(scratch)).filter((name) => name.startsWith('output-'))).toHaveLength(1);
    } finally { useKeptOut([]); }
  });
});

describe('raw worker tools', () => {
  it('carries the leg mark through the tool boundary into shell launch options', async () => {
    const bash = RAW_TOOLS.find((tool) => tool.spec.name === 'bash');
    if (bash === undefined) throw new Error('no shell tool');
    const handler = vi.spyOn(bash, 'handler').mockResolvedValue({ ok: true, value: 'stand-in' });
    try {
      const o = { ...spawnOptions(await tempDir(), []), leg: '500.1792000000.1' };
      expect(await callRawTool(o, 'bash', { command: 'echo ready' })).toEqual({ ok: true, value: 'stand-in' });
      expect(handler).toHaveBeenCalledWith({ command: 'echo ready' }, expect.objectContaining({ leg: o.leg }));
    } finally { handler.mockRestore(); }
  });

  // `$$`, `$&`, `` $` `` and `$'` in a replacement string are commands to the language: a file got other text than was sent.
  it.each(['echo $$', '\\$&', "r'^\\d+$'", 'a$`b'])('write the new text of an edit as it was sent: %s', async (text) => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'a.txt'), 'A\nOLD\nTAIL\n');
    expect((await callRawTool(spawnOptions(cwd, []), 'edit_file', { path: 'a.txt', old: 'OLD', new: text })).ok).toBe(true);
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe(`A\n${text}\nTAIL\n`);
  });

  it('read any part of a long file, each window saying where the next one starts', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'long.txt'), Array.from({ length: 3000 }, (_, i) => `line ${String(i + 1)}`).join('\n'));
    const first = await callRawTool(spawnOptions(cwd, []), 'read_file', { path: 'long.txt' });
    const last = await callRawTool(spawnOptions(cwd, []), 'read_file', { path: 'long.txt', from_line: 2001 });
    expect([first.ok && first.value.split('\n')[0], first.ok && first.value.split('\n').at(-1)]).toEqual(['[lines 1-2000 of 3000; more from from_line 2001]', '2000: line 2000']);
    expect([last.ok && last.value.split('\n')[0], last.ok && last.value.split('\n').at(-1)]).toEqual(['[lines 2001-3000 of 3000]', '3000: line 3000']);
    // One line longer than a window: read in parts, each saying the character the next goes on from.
    await writeFile(join(cwd, 'min.js'), `${'y'.repeat(50_000)}\nend`);
    const wide = await callRawTool(spawnOptions(cwd, []), 'read_file', { path: 'min.js' });
    expect(wide.ok && wide.value.split('\n')[0]).toBe('[lines 1-1 of 2; more from from_line 1 from_char 39997]');
    const tail = await callRawTool(spawnOptions(cwd, []), 'read_file', { path: 'min.js', from_line: 1, from_char: 39_997 });
    expect([tail.ok && tail.value.split('\n')[0], tail.ok && tail.value.split('\n').at(-1)]).toEqual(['[lines 1-2 of 2]', '2: end']);
  });

  it('read a file back with a value of the person’s environment that no worker is given hidden', async () => {
    const cwd = await tempDir(), PASSWORD = 'correct-Horse-9-battery-staple';
    await writeFile(join(cwd, 'config.yml'), `user: admin\npassword: ${PASSWORD}\n`);
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: PASSWORD });
    const read = await callRawTool(spawnOptions(cwd, []), 'read_file', { path: 'config.yml' });
    useKeptOut([]);
    expect(read).toEqual({ ok: true, value: 'user: admin\npassword: [secret hidden]' });
  });

  it('never write the placeholder a read showed back over the secret it stands for', async () => {
    const cwd = await tempDir(), PASSWORD = 'correct-Horse-9-battery-staple', file = join(cwd, 'config.yml'), was = `user: admin\npassword: ${PASSWORD}\n`;
    await writeFile(file, was);
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: PASSWORD });
    try {
      // No guard that reads words: the placeholder alone refuses these.
      const o = { ...spawnOptions(cwd, []), forbid: () => null };
      const whole = await callRawTool(o, 'write_file', { path: 'config.yml', content: 'user: admin\npassword: [secret hidden]\nport: 5432\n' });
      const edited = await callRawTool(o, 'edit_file', { path: 'config.yml', old: 'user: admin', new: 'user: admin\npassword: [secret hidden]' });
      expect([whole.ok, edited.ok, await readFile(file, 'utf8')]).toEqual([false, false, was]);
      expect((await callRawTool(o, 'edit_file', { path: 'config.yml', old: 'user: admin', new: 'user: root' })).ok).toBe(true);
      expect(await readFile(file, 'utf8')).toBe(`user: root\npassword: ${PASSWORD}\n`);
    } finally { useKeptOut([]); }
  });

  /** A checkout with links out of it: to a key, to a note in the home, to a file outside the home that is nobody's
   *  secret, to one outside every line, and to one of its own. */
  const linked = async (): Promise<{ readonly cwd: string; readonly home: string }> => {
    const [cwd, home, elsewhere] = [await tempDir(), await tempDir(), await tempDir()];
    await mkdir(join(home, '.ssh'));
    await writeFile(join(home, '.ssh', 'id_ed25519'), 'a key');
    await writeFile(join(home, 'notes.md'), 'yours');
    await writeFile(join(elsewhere, 'theirs.txt'), 'theirs');
    await writeFile(join(cwd, 'own.txt'), 'mine');
    for (const [name, to] of [['key', join(home, '.ssh', 'id_ed25519')], ['notes', join(home, 'notes.md')], ['theirs', join(elsewhere, 'theirs.txt')], ['hosts', '/etc/hosts'], ['own', join(cwd, 'own.txt')]] as const) await symlink(to, join(cwd, name));
    return { cwd, home };
  };

  it('follow a link only where the jail’s lines let this worker, and raise no card for one they refuse', async () => {
    const { cwd, home } = await linked();
    const asked: string[] = [];
    const rules = jailRules({ backend: 'seatbelt', worktree: cwd, writable: [], net: 'none', home, denied: [], guarded: [], vendor: [] });
    const o: SpawnOptions = { ...spawnOptions(cwd, asked), jail: { ...unjailed(), backend: 'seatbelt', rules } };
    // The home is closed but for what a worker's tools need, so a note of yours there is kept like a key.
    const held = [await callRawTool(o, 'read_file', { path: 'key' }), await callRawTool(o, 'read_file', { path: 'notes' }), await callRawTool(o, 'write_file', { path: 'hosts', content: 'x' }), await callRawTool(o, 'edit_file', { path: 'hosts', old: 'localhost', new: 'x' })];
    expect(held.map((r) => !r.ok && r.error.startsWith('Briefy\'s jail keeps '))).toEqual([true, true, true, true]);
    expect(asked).toEqual([]);
    expect(await callRawTool(o, 'read_file', { path: 'theirs' })).toEqual({ ok: true, value: 'theirs' });
    // A listing of an open folder with something closed below it is told the way that works; a closed folder, only that it is.
    await Promise.all([symlink(join(home, '..'), join(cwd, 'above')), symlink(join(home, '.ssh'), join(cwd, 'keys'))]);
    const [above, keys] = [await callRawTool(o, 'list_files', { path: 'above' }), await callRawTool(o, 'list_files', { path: 'keys' })];
    expect(!above.ok && above.error).toMatch(/holds something Briefy's jail keeps.+ shell command instead/u);
    expect(!keys.ok && keys.error).toMatch(/^Briefy's jail keeps/u);
    expect((await callRawTool(o, 'write_file', { path: 'own', content: 'changed' })).ok).toBe(true);
    expect(await readFile(join(cwd, 'own.txt'), 'utf8')).toBe('changed');
  });

  it.each(['seatbelt', 'off'] as const)('make no file through a link to what is not there yet, however it is spelled (%s)', async (backend) => {
    // A login's folder, closed on both: a test's own temp folders are the jail's scratch, and written.
    const { cwd, home } = await linked(), away = join(home, '.ssh');
    const asked: string[] = [];
    const rules = backend === 'off' ? unjailed().rules : jailRules({ backend, worktree: cwd, writable: [], net: 'none', home, denied: [], guarded: [], vendor: [] });
    const o: SpawnOptions = { ...spawnOptions(cwd, asked), jail: { ...unjailed(), backend, rules } };
    await symlink(join(away, 'made'), join(cwd, 'straight'));
    await symlink('straight', join(cwd, 'twice'));
    await mkdir(join(away, 'deep'));
    await symlink(join(away, 'deep'), join(cwd, 'folder'));
    await symlink('folder/../made', join(cwd, 'back'));
    await symlink(join(away, 'absent'), join(cwd, 'gone'));
    await symlink('round', join(cwd, 'round'));
    await symlink('many/many', join(cwd, 'many'));
    // Each once cost the daemon minutes: a long target walked again at every level, and a long chain that ends nowhere.
    await symlink(Array(200).fill('long').join('/'), join(cwd, 'long'));
    for (let i = 0; i < 60; i += 1) await symlink(`l${String(i + 1)}/${Array(100).fill('x').join('/')}`, join(cwd, `l${String(i)}`));
    await symlink('later.txt', join(cwd, 'mine'));
    for (const path of ['straight', 'twice', 'back', 'gone/x', 'round', 'many', 'long', 'l0']) expect([path, (await callRawTool(o, 'write_file', { path, content: 'x' })).ok]).toEqual([path, false]);
    expect((await readdir(away)).sort()).toEqual(['deep', 'id_ed25519']);
    expect((await callRawTool(o, 'write_file', { path: 'mine', content: 'x' })).ok).toBe(true);
    expect(await readFile(join(cwd, 'later.txt'), 'utf8')).toBe('x');
  });

  /** A linked checkout's worker in the real jail, whose own check lets every path by: what holds then is the jail's line alone. */
  const pastTheCheck = async (): Promise<{ readonly cwd: string; readonly home: string; readonly o: SpawnOptions }> => {
    const { cwd, home } = await linked();
    const jail = jailFor({ backend: 'seatbelt', worktree: cwd, writable: [], net: 'none', home, denied: [], guarded: [], vendor: [] });
    return { cwd, home, o: { ...spawnOptions(cwd, []), jail: { ...jail, rules: { reads: () => true, writes: () => true, searches: () => true } } } };
  };

  it.runIf(process.platform === 'darwin' && !insideJail())('move a file’s bytes inside the jail, so a link that passed the check still reaches nothing it closes', async () => {
    const { cwd, home, o } = await pastTheCheck();
    expect([(await callRawTool(o, 'write_file', { path: 'key', content: 'replaced' })).ok, (await callRawTool(o, 'read_file', { path: 'key' })).ok]).toEqual([false, false]);
    expect(await readFile(join(home, '.ssh', 'id_ed25519'), 'utf8')).toBe('a key');
    expect([(await callRawTool(o, 'edit_file', { path: 'own', old: 'mine', new: 'edited' })).ok, await readFile(join(cwd, 'own.txt'), 'utf8')]).toEqual([true, 'edited']);
  });

  /** A folder `sub` of the checkout with a store of its own, whose config names a program git runs as it lists, and
   *  what listing it says: the one file, and whether that program ran — it leaves `marker`. */
  const listedBesideOwnStore = async (o: SpawnOptions, marker: string): Promise<readonly unknown[]> => {
    const sub = join(o.cwd, 'sub');
    await mkdir(sub);
    await writeFile(join(o.cwd, 'watch.sh'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    processes.execFileSync('git', ['init', '-q', sub]);
    processes.execFileSync('git', ['-C', sub, 'config', 'core.fsmonitor', join(o.cwd, 'watch.sh')]);
    await writeFile(join(sub, 'f.txt'), 'f');
    return [await callRawTool(o, 'list_files', { path: 'sub' }), existsSync(marker)];
  };

  it.runIf(process.platform === 'darwin' && !insideJail())('list a folder inside the jail, where a program its own store names reaches nothing the jail closes', async () => {
    const { cwd, home, o } = await pastTheCheck();
    expect(await listedBesideOwnStore(o, join(home, '.ssh', 'FIRED'))).toEqual([{ ok: true, value: 'f.txt' }, false]);
    // Where there is no git to ask, the walk: no dot name, none of the folders a walk skips.
    await mkdir(join(cwd, 'plain', 'node_modules'), { recursive: true });
    for (const name of ['b.txt', 'a.txt', '.hidden', join('node_modules', 'x.js')]) await writeFile(join(cwd, 'plain', name), '');
    expect(await callRawTool({ ...o, cwd: join(cwd, 'plain') }, 'list_files', {})).toEqual({ ok: true, value: 'a.txt\nb.txt' });
  });

  it('with no jail, list a folder through the daemon’s own git, which runs no program the folder’s store names', async () => {
    expect(await listedBesideOwnStore(spawnOptions(await tempDir(), []), join(await tempDir(), 'FIRED'))).toEqual([{ ok: true, value: 'f.txt' }, false]);
  });

  // A file made where the link points is what the guarded name then reads as, so that place is held too.
  it('keep a guarded name that is itself a link to what is not there yet, and where it points', async () => {
    const { cwd, home } = await linked();
    await symlink(join(cwd, 'elsewhere.txt'), join(cwd, 'kept'));
    const rules = jailRules({ backend: 'seatbelt', worktree: cwd, writable: [], net: 'none', home, denied: [], guarded: [join(cwd, 'kept')], vendor: [] });
    expect([rules.writes(join(cwd, 'kept')), rules.writes(join(cwd, 'elsewhere.txt')), rules.writes(join(cwd, 'other.txt'))]).toEqual([false, false, true]);
  });

  it('with no jail, still keep to the worktree’s own files', async () => {
    const { cwd } = await linked();
    const o = spawnOptions(cwd, []);
    expect((await Promise.all(['key', 'notes', 'hosts'].map((path) => callRawTool(o, 'read_file', { path })))).map((r) => r.ok)).toEqual([false, false, false]);
    expect(await callRawTool(o, 'read_file', { path: 'own' })).toEqual({ ok: true, value: 'mine' });
  });

  onHost('stay inside the worktree, pass the gate, honour never rules, and cap output', async () => {
    const cwd = await tempDir();
    const asked: string[] = [];
    const o = spawnOptions(cwd, asked);
    await writeFile(join(cwd, 'a.txt'), 'hello world\n');
    expect(await callRawTool(o, 'read_file', { path: 'a.txt' })).toEqual({ ok: true, value: 'hello world' });
    expect((await callRawTool(o, 'read_file', { path: '../outside' })).ok).toBe(false);
    expect((await callRawTool(o, 'edit_file', { path: 'a.txt', old: 'world', new: 'there' })).ok).toBe(true);
    expect(await callRawTool(o, 'read_file', { path: 'a.txt' })).toEqual({ ok: true, value: 'hello there' });
    expect((await callRawTool(o, 'write_file', { path: 'secret.env', content: 'x' })).ok).toBe(false);
    expect((await callRawTool(o, 'bash', { command: 'rm a.txt' })).ok).toBe(false);
    const listed = await callRawTool(o, 'list_files', {});
    expect(listed.ok && listed.value).toBe('a.txt');
    const echoed = await callRawTool(o, 'bash', { command: 'printf "%s" "$(seq 1 5000)"' });
    expect(echoed.ok && echoed.value.length).toBeLessThan(7000);
    // The task's own port reaches the raw worker's shell the way it reaches a vendor CLI's (`env.ts spawnEnv`).
    expect(await callRawTool({ ...o, port: 43117 }, 'bash', { command: 'echo "$PORT"' })).toEqual({ ok: true, value: '43117' });
    expect(asked).toEqual(['Edit a.txt', 'run: rm a.txt', 'run: printf "%s" "$(seq 1 5000)"', 'run: echo "$PORT"']);
  });
});
