import { nativeRequestBinding } from './native-request.js';
import * as processes from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as channels from '../browser/channel.js';
import * as files from '../providers/native-files.js';
import * as shell from '../core/shell.js';
import * as pty from './pty.js';
import * as executors from './native-executor.js';
import { nativeSlot } from './native-slot.js';
import { openNativeLease } from './native-lease.js';
import { err, ok } from '../core/result.js';
import { NATIVE_REFUSED } from '../core/words.js';
import type { SpawnOptions } from './adapter.js';
import { nativeExecutor } from './native-executor.js';
import { rawSpawn, tempDir } from './fixture.js';
import { unjailed } from './jail.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { nativeFence, pipedNativeProcess, scriptedNativeServer, underSettings } from './native-fixture.js';

vi.mock('node:child_process', async (load) => ({ ...await load<typeof import('node:child_process')>() }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const openedExecutor = async (configure: (o: SpawnOptions) => SpawnOptions = (o) => o) => {
  const child = pipedNativeProcess();
  const writes: string[] = [];
  child.stdin.on('data', (data: Buffer) => { writes.push(data.toString()); });
  let forward: (line: string) => void = () => { throw new Error('no executor peer'); };
  const peerClose = vi.fn(), reply = vi.fn();
  let peerClosed = false;
  let onPeerClose: (end: channels.PeerEnd) => void = () => undefined;
  const closePeer = (): void => {
    if (peerClosed) return;
    peerClosed = true; peerClose();
    queueMicrotask(() => { onPeerClose({ by: 'server', code: 1000 }); });
  };
  const bridgeClose = vi.fn(() => Promise.resolve());
  const spawn = vi.spyOn(processes, 'spawn').mockReturnValue(child);
  vi.spyOn(shell, 'killGroup').mockResolvedValue(undefined);
  let ended = false;
  const stop = vi.spyOn(pty, 'stopProcess').mockImplementation(async (_pid, gone, eof) => {
    eof?.();
    if (!ended) {
      ended = true;
      child.stdout.end(); child.stderr.end();
      child.emit('exit', null, 'SIGTERM');
      child.emit('close', null, 'SIGTERM');
    }
    await gone;
  });
  vi.spyOn(channels, 'listenChannel').mockImplementationOnce((o) => {
    o.onPeer({ origin: '', path: '/', send: reply, close: closePeer, onText: (read) => { forward = read; }, onClose: (read) => { onPeerClose = read; } });
    return Promise.resolve(ok({ port: 1, close: bridgeClose }));
  });
  const base = rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') });
  const options = configure({ ...base, vendorHome: await tempDir(), jail: { ...base.jail, backend: 'seatbelt', wrapWorker: (file, args) => ({ file, args }) } });
  const result = await nativeExecutor(options, '/stand-in/executor');
  return { options, result, spawn, stop, writes, reply, peerClose, bridgeClose, child, forward: (line: string) => { forward(line); } };
};

const controlledExecutor = async () => {
  let allowed = true;
  const run = await openedExecutor((o) => ({ ...o, sessionAuthority: () => allowed ? ok(undefined) : err('current restriction') }));
  if (!run.result.ok) throw new Error(run.result.error);
  return { ...run, executor: run.result.value, revoke: () => { allowed = false; }, restore: () => { allowed = true; } };
};

it('forwards allowed frames and replies unchanged, then permanently refuses frames after current authority is revoked', async () => {
  const run = await controlledExecutor();
  const executor = run.executor;
  try {
    const frames = ['{"id":1,"method":"vendor/unknown","params":{"anything":true}}', 'opaque protocol bytes'];
    for (const frame of frames) run.forward(frame);
    expect(run.writes).toEqual(frames.map((frame) => `${frame}\n`));
    run.child.stdout.write('executor reply\n');
    expect(run.reply).toHaveBeenCalledExactlyOnceWith('executor reply');
    run.revoke();
    run.forward('denied frame');
    expect(executor.alive()).toBe(false);
    run.restore();
    run.forward('later frame in the same connection');
    expect(run.writes).toHaveLength(2);
    expect(await executor.gone).toMatchObject({ closedBy: 'authority-revoked', error: `${NATIVE_REFUSED.authority} current restriction` });
    expect(run.peerClose).toHaveBeenCalledTimes(1);
    expect(run.bridgeClose).toHaveBeenCalledTimes(1);
    expect(run.stop).toHaveBeenCalledTimes(1);
  } finally { await executor.close(); }
});

it('fails closed when the current policy callback throws before a frame is forwarded', async () => {
  let broken = false;
  const run = await openedExecutor((o) => ({ ...o, sessionAuthority: () => { if (broken) throw new Error('reader failed'); return ok(undefined); } }));
  if (!run.result.ok) throw new Error(run.result.error);
  try {
    broken = true;
    run.forward('must not execute');
    expect(run.writes).toHaveLength(0);
    expect(await run.result.value.gone).toMatchObject({ closedBy: 'authority-revoked', error: `${NATIVE_REFUSED.authority} The current policy reader failed.` });
  } finally { await run.result.value.close(); }
});

it('starts with no jail for an open worker alone, whose commands ask at a push for as long as it runs', async () => {
  const jail = unjailed(), done = vi.fn(), start = vi.fn(() => Promise.resolve({ env: { GIT_CONFIG_COUNT: '1' }, done }));
  const switchedOff = await openedExecutor((o) => ({ ...o, jail }));
  expect([switchedOff.result.ok, switchedOff.spawn.mock.calls.length]).toEqual([false, 0]);
  vi.restoreAllMocks();
  const run = await openedExecutor((o) => ({ ...o, jail, terminal: terminalWith({ JAVA_HOME: '/opt/jdk' }), asYou: launchWith({ start }) }));
  if (!run.result.ok) throw new Error(run.result.error);
  try {
    expect(run.spawn.mock.calls[0]?.[2]?.env).toMatchObject({ JAVA_HOME: '/opt/jdk', GIT_CONFIG_COUNT: '1', CODEX_HOME: run.options.vendorHome });
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ JAVA_HOME: '/opt/jdk' }));
    expect(done).not.toHaveBeenCalled();
  } finally { await run.result.value.close(); }
  await vi.waitFor(() => { expect(done).toHaveBeenCalledTimes(1); });
});

it('starts no executor whose commands could not ask at a push', async () => {
  const run = await openedExecutor((o) => ({ ...o, jail: unjailed(), asYou: launchWith({ start: () => Promise.reject(new Error('no door')) }) }));
  expect([run.result, run.spawn.mock.calls.length]).toEqual([err('Briefy cannot prepare this native worker’s commands: no door'), 0]);
});

it('refuses a missing reader before spawning an executor', async () => {
  const run = await openedExecutor((o) => {
    const { sessionAuthority, ...withoutReader } = o;
    expect(sessionAuthority).toBeDefined();
    return withoutReader;
  });
  expect(run.result).toEqual(err(`${NATIVE_REFUSED.authority} The current policy reader is unavailable.`));
  expect(run.spawn).not.toHaveBeenCalled();
  expect(run.writes).toHaveLength(0);
});

it('rechecks authority after asynchronous configuration preparation and before process start', async () => {
  let allowed = true;
  const write = vi.spyOn(files, 'writeNativeFile').mockImplementationOnce(() => { allowed = false; return Promise.resolve(); });
  const run = await openedExecutor((o) => ({ ...o, sessionAuthority: () => allowed ? ok(undefined) : err('policy changed during preparation') }));
  expect(write).toHaveBeenCalledTimes(1);
  expect(run.result).toEqual(err(`${NATIVE_REFUSED.authority} policy changed during preparation`));
  expect(run.spawn).not.toHaveBeenCalled();
});

it('stops forwarding immediately when normal teardown starts', async () => {
  const run = await openedExecutor();
  if (!run.result.ok) throw new Error(run.result.error);
  const closed = run.result.value.close();
  run.forward('buffered after close');
  expect(run.writes).toHaveLength(0);
  expect(run.result.value.alive()).toBe(false);
  await closed;
  expect(await run.result.value.gone).toMatchObject({ closedBy: 'caller' });
});

it.each([
  { phase: 'environment/add', revoked: false }, { phase: 'environment/add', revoked: true },
  { phase: 'thread/start', revoked: false }, { phase: 'thread/start', revoked: true },
  { phase: 'thread/resume', revoked: false }, { phase: 'thread/resume', revoked: true },
] as const)('preserves the actual $phase startup failure (revoked: $revoked)', async ({ phase, revoked }) => {
  const run = await controlledExecutor();
  vi.spyOn(executors, 'nativeExecutor').mockResolvedValueOnce(ok(run.executor));
  const fenceClose = nativeFence();
  const calls: string[] = [];
  const server = scriptedNativeServer({
    call: underSettings((method) => {
      calls.push(method);
      if (method !== phase) return Promise.resolve(ok({}));
      if (revoked) run.revoke();
      run.forward('opaque startup frame');
      return Promise.resolve(err('vendor transport disconnected'));
    }),
  });
  const session = { bin: '/stand-in/executor', profile: '/fixture/profile', server };
  try {
    const result = phase === 'environment/add' ? await nativeSlot(run.options, session) : await openNativeLease(run.options, phase === 'thread/resume' ? 'saved-thread' : null, session);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('revoked authority opened a lease');
    if (revoked) {
      expect(result.error).toContain(NATIVE_REFUSED.authority);
      expect(result.error).toContain('authority-revoked');
    } else expect(result.error).toBe('vendor transport disconnected');
    expect(run.writes).toHaveLength(revoked ? 0 : 1);
    expect(calls).toEqual(phase === 'environment/add' ? ['environment/add'] : ['environment/add', phase]);
    expect(fenceClose).toHaveBeenCalledTimes(1);
  } finally { await run.executor.close(); }
});

it('forwards zero old frames after steering even when new send options offer a fresh basis', async () => {
  let current = 'original request';
  const binding = nativeRequestBinding({ required: true });
  expect(binding.bind({ expected: current, current: () => ok(current) }).ok).toBe(true);
  const run = await openedExecutor((o) => ({ ...o, sessionAuthority: binding.check }));
  if (!run.result.ok) throw new Error(run.result.error);
  try {
    run.forward('original frame');
    expect(run.writes).toEqual(['original frame\n']);
    current = 'new steering';
    expect(binding.bind({ expected: current, current: () => ok(current) }).ok).toBe(false);
    run.forward('old frame after steering');
    current = 'original request';
    run.forward('old frame after restoring the old request');
    expect(run.writes).toEqual(['original frame\n']);
    expect(await run.result.value.gone).toMatchObject({ closedBy: 'authority-revoked' });
  } finally { await run.result.value.close(); }
});
