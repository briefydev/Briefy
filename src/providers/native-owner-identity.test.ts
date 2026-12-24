import { createHash } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as processes from 'node:child_process';
import * as sockets from './codex-socket.js';
import { err, ok } from '../core/result.js';
import { tellRefused } from './codex-refused.js';
import { nativeOwner, nativeOwnerIdentity } from './native-owner.js';
import { pipedNativeProcess, scriptedNativeServer } from '../workers/native-fixture.js';
import * as fences from '../workers/keeper-lock.js';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn() };
});
vi.mock('./native-files.js', () => ({
  readNativeFile: (file: string) => files.has(file) ? Promise.resolve(files.get(file)) : Promise.reject(new Error('missing')),
  writeNativeFile: (file: string, value: string) => { files.set(file, value); return Promise.resolve(); },
}));
vi.mock('../workers/owned.js', () => ({ heldTable: () => Promise.resolve(ok([])), ownerLives: () => true, sweepStrays: vi.fn() }));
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
  vi.mocked(processes.spawn).mockReset().mockImplementation(() => pipedNativeProcess());
  vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('old child is absent'); });
};

it('binds a fresh nonsecret launch identity after authentication and changes it on replacement', async () => {
  const wire = transport();
  freeToLaunch();
  const spec = { profile: '/fixture/new-owner', bin: '/pinned/codex', generation: 'pinned', config: {} };
  const first = await nativeOwner(spec);
  if (!first.ok) throw new Error(first.error);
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

it('keeps authenticated legacy launch identity explicitly unknown without replacing its owner', async () => {
  const wire = transport();
  vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(err({ kind: 'busy', message: 'held' }));
  vi.spyOn(process, 'kill').mockReturnValue(true);
  const spawn = vi.mocked(processes.spawn).mockReset();
  const spec = { profile: '/fixture/legacy-owner', bin: '/pinned/codex', generation: 'pinned', config: {} };
  const generation = `pinned:${createHash('sha256').update('{}').digest('hex')}`;
  files.set(`${spec.profile}/briefy-owner.json`, JSON.stringify({ pid: 601, owner: { pid: 600, start: 42 }, generation, capability: 'a'.repeat(64), url: 'ws://127.0.0.1:12345' }));
  const found = await nativeOwner(spec);
  if (!found.ok) throw new Error(found.error);
  expect(nativeOwnerIdentity(found.value)).toEqual({ launchId: null, pid: 601, origin: { pid: 600, start: 42 }, generation });
  expect(sockets.codexSocket).toHaveBeenCalledExactlyOnceWith('ws://127.0.0.1:12345', 'a'.repeat(64));
  expect(wire.initialized).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
});

it('lets a refusal’s reason through to the thread, and nothing else by that call, nor a change of the login', async () => {
  const wire = transport();
  freeToLaunch();
  const owner = await nativeOwner({ profile: '/fixture/told-owner', bin: '/pinned/codex', generation: 'pinned', config: {} });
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
