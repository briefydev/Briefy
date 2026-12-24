import { createHash, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as processes from 'node:child_process';
import * as sockets from './codex-socket.js';
import { writeNativeFile } from './native-files.js';
import { err, ok } from '../core/result.js';
import { tellRefused } from './codex-refused.js';
import { nativeOwner, nativeOwnerIdentity, stopNativeOwner } from './native-owner.js';
import { pipedNativeProcess, scriptedNativeServer } from '../workers/native-fixture.js';
import * as fences from '../workers/keeper-lock.js';
import * as owned from '../workers/owned.js';
import { tempDir } from '../workers/fixture.js';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn() };
});
vi.mock('./native-files.js', () => ({
  readNativeFile: (file: string) => files.has(file) ? Promise.resolve(files.get(file)) : Promise.reject(new Error('missing')),
  writeNativeFile: vi.fn((file: string, value: string) => { files.set(file, value); return Promise.resolve(); }),
}));
vi.mock('../workers/owned.js', () => ({ heldTable: vi.fn(() => Promise.resolve(ok([]))), ownerLives: vi.fn(() => true), sweepStrays: vi.fn(() => Promise.resolve(ok({ count: 0, kb: 0, forced: 0 }))) }));
vi.mock('../workers/owner-mark.js', async (original) => ({ ...(await original<typeof import('../workers/owner-mark.js')>()), thisOwner: () => ({ pid: 600, start: 42 }), markOf: () => 'fixture-owner' }));
vi.mock('../workers/env.js', () => ({ freePort: () => Promise.resolve(12345) }));

const transport = () => {
  let alive = true;
  const initialized = vi.fn(), close = vi.fn();
  const call = vi.fn(() => Promise.resolve(ok({})));
  const server = scriptedNativeServer({ alive: () => alive, call });
  vi.spyOn(sockets, 'codexSocket').mockResolvedValue(ok({ server, initialized, close }));
  onTestFinished(() => { vi.restoreAllMocks(); });
  return { initialized, close, call, die: () => { alive = false; } };
};

/** No owner holds the profile, so a call starts one. */
const freeToLaunch = () => {
  vi.spyOn(fences, 'lifetimeLock').mockImplementation(() => Promise.resolve(ok({ fd: 3, close: () => undefined })));
  const child = pipedNativeProcess();
  vi.mocked(processes.spawn).mockReset().mockReturnValueOnce(child).mockImplementation(() => pipedNativeProcess());
  vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('old child is absent'); });
  return child;
};

/** An owner this daemon starts on a profile of its own. */
const startedHere = async () => {
  const wire = transport(), child = freeToLaunch();
  const spec = { profile: await tempDir(), bin: '/pinned/codex', generation: 'pinned', config: {} }, first = await nativeOwner(spec);
  if (!first.ok) throw new Error(first.error);
  return { wire, spec, first, child };
};

it('binds a fresh nonsecret launch identity after authentication and changes it on replacement', async () => {
  const { wire, spec, first } = await startedHere();
  const identity = nativeOwnerIdentity(first.value);
  expect(identity).toMatchObject({ pid: 601, origin: { pid: 600, start: 42 } });
  expect(identity?.launchId).toMatch(/^[a-f0-9-]{36}$/u);
  expect(identity === null ? [] : Object.keys(identity).sort()).toEqual(['generation', 'launchId', 'origin', 'pid']);
  expect(wire.initialized).toHaveBeenCalledTimes(1);
  expect(wire.call).toHaveBeenCalledExactlyOnceWith('initialize', { clientInfo: { name: 'Briefy', title: 'Briefy', version: 'native-v1' }, capabilities: { experimentalApi: true } });
  const reused = await nativeOwner(spec);
  expect(reused).toEqual(first);
  expect(processes.spawn).toHaveBeenCalledTimes(1);
  wire.die();
  transport();
  const replaced = await nativeOwner(spec);
  if (!replaced.ok) throw new Error(replaced.error);
  expect(nativeOwnerIdentity(replaced.value)?.launchId).not.toBe(identity?.launchId);
  expect(processes.spawn).toHaveBeenCalledTimes(2);
});

const receiptOf = (profile: string): string => `${profile}/briefy-owner.json`;
/** The receipt of an owner an earlier build started. */
const LEFT = { pid: 601, owner: { pid: 700, start: 42 }, generation: `pinned:${createHash('sha256').update('{}').digest('hex')}`, capability: 'a'.repeat(64), url: 'ws://127.0.0.1:12345' };
/** The process the receipt names, as the table has it. */
const row = (mark: string | null): owned.Held => ({ pid: LEFT.pid, ppid: 1, kb: 0, start: 42, mark, name: 'codex' });
/** An owner runs, and holds the profile's lock. */
const heldLock = () => {
  vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(err({ kind: 'busy', message: 'held' }));
  vi.spyOn(process, 'kill').mockReturnValue(true);
};

it('holds the control token in memory alone, and clears the files of earlier builds as the owner starts', async () => {
  transport();
  freeToLaunch();
  const profile = await tempDir(), old = ['briefy-control-token', 'briefy-control-token.7.u.new', 'briefy-owner.json.7.u.new'].map((name) => join(profile, name));
  for (const file of old) writeFileSync(file, LEFT.capability);
  files.set(receiptOf(profile), JSON.stringify(LEFT));
  expect((await nativeOwner({ profile, bin: '/pinned/codex', generation: 'pinned', config: {} })).ok).toBe(true);
  const [url, token = ''] = vi.mocked(sockets.codexSocket).mock.lastCall ?? [], args = vi.mocked(processes.spawn).mock.lastCall?.[1] ?? [];
  expect([url, token.length]).toEqual(['ws://127.0.0.1:12345', 64]);
  expect(args.slice(args.indexOf('--ws-token-sha256')).at(1)).toBe(createHash('sha256').update(token).digest('hex'));
  expect(JSON.stringify([args, vi.mocked(processes.spawn).mock.lastCall?.[2].env, [...files.values()]])).not.toMatch(new RegExp(`${token}|${LEFT.capability}|capability"`, 'u'));
  expect(old.filter((file) => existsSync(file))).toEqual([]);
});

it('joins its own running owner again after the connection went, starts no second one, and can stop it', async () => {
  const { wire, spec, first, child } = await startedHere();
  const token = vi.mocked(sockets.codexSocket).mock.lastCall?.[1];
  wire.die();
  transport();
  heldLock();
  const again = await nativeOwner(spec);
  if (!again.ok) throw new Error(again.error);
  expect(vi.mocked(sockets.codexSocket).mock.lastCall?.[1]).toBe(token);
  expect(nativeOwnerIdentity(again.value)).toEqual(nativeOwnerIdentity(first.value));
  expect(processes.spawn).toHaveBeenCalledTimes(1);
  const kill = vi.spyOn(child, 'kill').mockImplementation(() => child.emit('exit', null, 'SIGKILL'));
  expect((await stopNativeOwner(again.value)).ok).toBe(true);
  expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
});

it('shares the one owner it starts between two calls that find none', async () => {
  const { wire, spec } = await startedHere();
  wire.die();
  transport();
  const starts = vi.mocked(processes.spawn), locks = vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(err({ kind: 'busy', message: 'held' }));
  locks.mockResolvedValueOnce(ok({ fd: 3, close: () => undefined }));
  vi.spyOn(process, 'kill').mockImplementation(() => { if (starts.mock.calls.length < 2) throw new Error('old child is absent'); return true; });
  // The receipt can be read for a while before its write is over.
  vi.mocked(writeNativeFile).mockImplementationOnce(async (file, value) => { files.set(file, value); await pause(300); });
  const both = await Promise.all([nativeOwner(spec), nativeOwner(spec)]);
  expect(both.map((owner) => (owner.ok ? nativeOwnerIdentity(owner.value)?.origin.pid : owner.error))).toEqual([600, 600]);
  expect(starts).toHaveBeenCalledTimes(2);
});

it('refuses an owner another running Briefy started, and says which holds it', async () => {
  transport();
  heldLock();
  const spawn = vi.mocked(processes.spawn).mockReset(), profile = await tempDir(), kept = join(profile, 'briefy-control-token');
  writeFileSync(kept, LEFT.capability);
  files.set(receiptOf(profile), JSON.stringify(LEFT));
  expect(await nativeOwner({ profile, bin: '/pinned/codex', generation: 'pinned', config: {} })).toEqual(err(expect.stringContaining('Another Briefy (process 700) holds')));
  // It is the other's still.
  expect(existsSync(kept)).toBe(true);
  expect(sockets.codexSocket).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it.each<readonly [string, typeof owned.heldTable, 'starts' | 'refuses']>([
  ['starts where the last owner’s process id is another program’s now', () => Promise.resolve(ok([row(null)])), 'starts'],
  ['refuses while the last owner still runs, and says how that ends', () => Promise.resolve(ok([row('fixture-owner')])), 'refuses'],
  ['refuses where the processes cannot be read, and says how that ends', () => Promise.resolve(err('no table')), 'refuses'],
])('%s', async (_name, table, does) => {
  transport();
  freeToLaunch();
  vi.spyOn(process, 'kill').mockReturnValue(true);
  // Read once for what the last daemon left, then for the process itself.
  vi.mocked(owned.heldTable).mockResolvedValueOnce(ok([])).mockImplementationOnce(table);
  const profile = await tempDir();
  files.set(receiptOf(profile), JSON.stringify(LEFT));
  const next = await nativeOwner({ profile, bin: '/pinned/codex', generation: 'pinned', config: {} });
  expect(next.ok ? 'starts' : next.error).toEqual(does === 'starts' ? 'starts' : expect.stringMatching(/Restart Briefy.+process 601.+end it yourself/u));
  expect(processes.spawn).toHaveBeenCalledTimes(does === 'starts' ? 1 : 0);
});

it('starts an owner of its own after a restart, once the one its last daemon left is cleaned up', async () => {
  transport();
  freeToLaunch();
  vi.mocked(owned.ownerLives).mockReturnValueOnce(false);
  const profile = await tempDir();
  files.set(receiptOf(profile), JSON.stringify({ ...LEFT, launchId: randomUUID() }));
  const next = await nativeOwner({ profile, bin: '/pinned/codex', generation: 'pinned', config: {} });
  expect(owned.sweepStrays).toHaveBeenCalledTimes(1);
  expect(next.ok ? nativeOwnerIdentity(next.value)?.origin : next).toEqual({ pid: 600, start: 42 });
  expect(processes.spawn).toHaveBeenCalledTimes(1);
});

it('lets a refusal’s reason through to the thread, and nothing else by that call, nor a change of the login', async () => {
  const wire = transport();
  freeToLaunch();
  const owner = await nativeOwner({ profile: await tempDir(), bin: '/pinned/codex', generation: 'pinned', config: {} });
  if (!owner.ok) throw new Error(owner.error);
  await tellRefused(owner.value, { threadId: 'thread-1' }, 'the rule');
  expect(wire.call).toHaveBeenLastCalledWith('thread/inject_items', { threadId: 'thread-1', items: [expect.objectContaining({ role: 'developer' })] });
  const note = { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'why' }] };
  const [part] = note.content;
  const others: readonly (readonly [string, readonly unknown[], Readonly<Record<string, unknown>>?])[] = [
    ['function_call', [{ type: 'function_call', name: 'shell', arguments: '{}', call_id: 'c1' }]],
    ['function_call_output', [{ type: 'function_call_output', call_id: 'c1', output: 'done' }]],
    ['additional_tools', [{ type: 'additional_tools', role: 'developer', tools: [] }]],
    ['configuration_update', [{ type: 'configuration_update', reasoning: {} }]],
    ['a second item', [note, note]],
    ['no item', []],
    ['another role', [{ ...note, role: 'user' }]],
    ['a part that is not text', [{ ...note, content: [...note.content, { type: 'input_image', image_url: 'data:,' }] }]],
    ['a role in another case', [{ ...note, role: 'Developer' }]],
    ['no part', [{ ...note, content: [] }]],
    ['words for the parts', [{ ...note, content: 'why' }]],
    ['a field beside the item’s', [{ ...note, phase: 'commentary' }]],
    ['a field beside a part’s', [{ ...note, content: [{ ...part, annotations: [] }] }]],
    ['a field beside the call’s', [note], { turnId: 'turn-1' }],
  ];
  wire.call.mockClear();
  const refused = (method: string) => ({ ok: false, error: `Briefy does not expose native Codex ${method}; no login or account setting was changed.` });
  for (const [what, items, more] of others) expect(await owner.value.call('thread/inject_items', { threadId: 'thread-1', items, ...more }), what).toEqual(refused('thread/inject_items'));
  expect(await owner.value.call('account/logout', {})).toEqual(refused('account/logout'));
  expect(wire.call).not.toHaveBeenCalled();
});
