import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { claimNativeAssignment } from '../memory/task-owner.js';
import { requiredTask } from '../memory/task-completion.js';
import type { Store } from '../memory/store.js';
import { bootHarness } from './fixture.js';
import { nativeSessionAuthority } from './native-authority.js';
import { ownedChatBrowse, type ChatTurn } from './chat-browse-owner.js';

const OWNER_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const setup = () => {
  const { store, bus, repo } = bootHarness('/browser-chat');
  onTestFinished(() => { store.close(); });
  const line = 'Read the current page';
  const parent = store.takeRequest(repo, 'turn-one', line);
  if (!parent.ok) throw parent.error;
  return { store, bus, repo, id: `chat-${randomUUID()}`, turn: { turnId: 'turn-one', line, parentRequest: { repo, ref: 'turn-one', at: parent.value.request.at, origin: 'front' as const } } };
};
const claimed = (s: ReturnType<typeof setup>) => {
  const claim = claimNativeAssignment(s, s.id);
  if (!claim.ok) throw new Error(claim.error);
  return claim.value;
};

const expectNoChatWork = (s: ReturnType<typeof setup>, run: () => unknown): void => {
  expect(run).toHaveBeenCalledTimes(0);
  expect(s.store.task(s.id)).toEqual(ok(null));
};

it('retains the actual request and drops the stopped task only after native retirement', async () => {
  const s = setup();
  const release = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  const running = ownedChatBrowse(s, s.id, s.turn, () => {
    const claim = claimed(s);
    expect(requiredTask(s.store, s.id)).toMatchObject({ brief: s.turn.line, mode: 'browse', state: 'running', repo: s.repo });
    expect(claim.check().ok).toBe(true);
    claim.closing();
    void release.promise.then(() => { claim.retired(); });
    entered.resolve(undefined);
    return Promise.resolve(ok('read'));
  });
  await entered.promise;
  expect(requiredTask(s.store, s.id).ownerToken ?? '').toMatch(OWNER_TOKEN);
  release.resolve(undefined);
  expect(await running).toEqual(ok('read'));
  const row = requiredTask(s.store, s.id);
  expect(row).toMatchObject({ state: 'dropped', stopReason: 'Browser chat turn ended.', brief: s.turn.line });
  expect(row.ownerToken ?? '').toBe('');
  expect(s.store.workRequest({ kind: 'task', id: s.id, at: row.at })).toEqual(ok(s.turn.parentRequest));
});

it.each(['active', 'failed'] as const)('keeps the row and token when native retirement is %s', async (state) => {
  const s = setup();
  const result = await ownedChatBrowse(s, s.id, s.turn, () => {
    const claim = claimed(s);
    if (state === 'failed') claim.failed();
    return Promise.resolve(ok('not retired'));
  });
  expect(result.ok).toBe(false);
  expect(requiredTask(s.store, s.id).ownerToken ?? '').toMatch(OWNER_TOKEN);
  expect(requiredTask(s.store, s.id)).toMatchObject({ state: 'running', stopReason: 'Browser chat turn ended.' });
});

it('blocks native authority on abort and releases only after its assignment retires', async () => {
  const s = setup(), stop = new AbortController();
  const result = await ownedChatBrowse(s, s.id, { ...s.turn, signal: stop.signal }, () => {
    const claim = claimed(s);
    stop.abort();
    expect(nativeSessionAuthority(s.store, s.repo, s.id).ok).toBe(false);
    expect(requiredTask(s.store, s.id).stopReason).not.toBe('');
    claim.retired();
    return Promise.resolve(ok('late success'));
  });
  expect(result).toEqual(err('Browser chat turn was stopped.'));
  const row = requiredTask(s.store, s.id);
  expect(row).toMatchObject({ state: 'dropped', stopReason: 'Browser chat turn was stopped.' });
  expect(row.ownerToken ?? '').toBe('');
});

it('never overwrites an existing chat task', async () => {
  const s = setup(), run = vi.fn(() => Promise.resolve(ok('wrong')));
  expect(s.store.ensureTask(s.id, 'earlier request', 'browse').ok).toBe(true);
  const original = requiredTask(s.store, s.id);
  expect((await ownedChatBrowse(s, s.id, s.turn, run)).ok).toBe(false);
  expect(run).toHaveBeenCalledTimes(0);
  expect(requiredTask(s.store, s.id)).toEqual(original);
});

it.each(['line', 'parent'] as const)('refuses a native chat without its actual %s before creating work', async (missing) => {
  const s = setup();
  const run = vi.fn(() => Promise.resolve(ok('wrong')));
  const turn: ChatTurn = missing === 'line' ? { ...s.turn, line: ' ' } : { turnId: s.turn.turnId, line: s.turn.line };
  expect((await ownedChatBrowse(s, s.id, turn, run)).ok).toBe(false);
  expectNoChatWork(s, run);
});

it('saves a pre-existing abort without admitting the browser callback', async () => {
  const s = setup(), stop = new AbortController();
  const run = vi.fn(() => Promise.resolve(ok('wrong')));
  stop.abort();
  expect(await ownedChatBrowse(s, s.id, { ...s.turn, signal: stop.signal }, run)).toEqual(err('Browser chat turn was stopped.'));
  expect(run).toHaveBeenCalledTimes(0);
  expect(requiredTask(s.store, s.id)).toMatchObject({ state: 'dropped', stopReason: 'Browser chat turn was stopped.' });
});

it.each(['ensureTask', 'updateTask', 'bindWorkRequest'] as const)('does not enter work after %s persistence fails', async (method) => {
  const s = setup(), run = vi.fn(() => Promise.resolve(ok('wrong')));
  const store: Store = { ...s.store, [method]: () => err(new Error('storage failed')) };
  const turn: ChatTurn = { ...s.turn, parentRequest: { repo: s.repo, ref: 'parent', at: 1 } };
  expect(await ownedChatBrowse({ ...s, store }, s.id, turn, run)).toEqual(err('storage failed'));
  expectNoChatWork(s, run);
});

it('finalizes ownership when work throws after retiring its assignment', async () => {
  const s = setup();
  expect(await ownedChatBrowse(s, s.id, s.turn, () => {
    claimed(s).retired();
    throw new Error('browser failed');
  })).toEqual(err('browser failed'));
  const row = requiredTask(s.store, s.id);
  expect(row).toMatchObject({ state: 'dropped', stopReason: 'Browser chat turn ended.' });
  expect(row.ownerToken ?? '').toBe('');
});

it('retains the native owner token when the final stop cannot be saved', async () => {
  const s = setup();
  let denyStop = false;
  const store: Store = { ...s.store, writeRowEvent: (...args) => denyStop ? err(new Error('stop failed')) : s.store.writeRowEvent(...args) };
  const result = await ownedChatBrowse({ ...s, store }, s.id, s.turn, () => {
    claimed({ ...s, store }).retired();
    denyStop = true;
    return Promise.resolve(ok('read'));
  });
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('failed stop unexpectedly succeeded');
  expect(result.error).toContain('stop failed');
  expect(requiredTask(s.store, s.id).ownerToken ?? '').toMatch(OWNER_TOKEN);
  expect(nativeSessionAuthority(store, s.repo, s.id).ok).toBe(false);
});
