import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { freshStore, recording } from '../harness/fixture.js';
import { err, ok } from '../core/result.js';
import { NATIVE_RUNTIME_IDENTITY } from '../providers/native-runtime.js';
import { assignmentEvidence } from './native-assignment.js';
import { claimNativeAssignment, withTaskOwner } from './task-owner.js';

const start = { workerId: 'worker', leg: 'leg', runtime: NATIVE_RUNTIME_IDENTITY };
const observation = { profile: '/private/profile', owner: { launchId: randomUUID(), pid: 601, origin: { pid: 600, start: 42 }, generation: 'config-generation' }, environmentId: 'briefy-slot-3', threadId: 'thread' };
const setup = () => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  const task = store.addTask('one request', 'implement');
  if (!task.ok) throw task.error;
  const events = recording();
  store.updateTask(task.value, { repo: '/r', ownerRevision: 1, ownerToken: 'captured-owner' });
  const context = { store, bus: events.bus, taskId: task.value, repo: '/r', ownerRevision: 1, ownerToken: 'captured-owner' };
  const created = assignmentEvidence(context, start);
  if (!created.ok) throw new Error(created.error);
  return { ...context, evidence: created.value, seen: events.seen };
};
const readNativeAssignment = (store: ReturnType<typeof freshStore>, key: string) => {
  const receipt = store.findReceipt(key);
  if (!receipt.ok) throw receipt.error;
  if (receipt.value === null) throw new Error('missing assignment evidence');
  expect(receipt.value.name).toBe('native-assignment');
  const value: unknown = JSON.parse(receipt.value.body);
  expect(value).toMatchObject({ kind: 'native-assignment' });
  return ok(value);
};
const attempt = (s: ReturnType<typeof setup>) => {
  const begun = s.evidence.begin();
  if (!begun.ok) throw new Error(begun.error);
  return begun.value;
};

it('records each startup intent before its observed exact assignment and confirmed close', () => {
  const s = setup(), id = attempt(s);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: 'intent', ownerRevision: 1, ownerToken: 'captured-owner', ...start, attempts: [{ id }] } });
  expect(s.evidence.observed(id, observation).ok).toBe(true);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: 'observed', attempts: [{ id, observed: observation }] } });
  expect(s.evidence.close().ok).toBe(true);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: 'closed' } });
  expect(s.seen).toHaveLength(4);
});

it.each(['missing', 'legacy', 'unbound'] as const)('holds %s startup evidence rather than inferring closure', (kind) => {
  const s = setup(), id = attempt(s);
  if (kind !== 'missing') expect(s.evidence.observed(id, { ...observation, owner: kind === 'legacy' ? { ...observation.owner, launchId: null } : null }).ok).toBe(false);
  expect(s.evidence.close().ok).toBe(false);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: kind === 'missing' ? 'intent' : 'observed' } });
});

it('refuses stale-owner evidence writes atomically without replacing the saved intent', () => {
  const s = setup(), id = attempt(s);
  expect(s.store.updateTask(s.taskId, { ownerRevision: 2, ownerToken: 'successor' }).ok).toBe(true);
  expect(s.evidence.observed(id, observation).ok).toBe(false);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: 'intent', attempts: [{ id }] } });
  expect(s.seen).toHaveLength(2);
});

it('pins linked unresolved evidence across generic cache pruning, but not forged or closed records', () => {
  const s = setup();
  const forged = { key: 'forged', repo: '/r', head: '', tree: '', name: 'native-assignment', at: 0, body: JSON.stringify({ kind: 'native-assignment', id: 'forged', state: 'intent' }) };
  expect(s.store.keepReceipt(forged).ok).toBe(true);
  const fill = () => {
    for (let i = 0; i < 2001; i += 1) expect(s.store.keepReceipt({ ...forged, key: `cache:${String(i)}`, name: 'check', at: Date.now() + i, body: '{}' }).ok).toBe(true);
  };
  fill();
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { state: 'intent' } });
  expect(s.store.findReceipt('forged')).toEqual(ok(null));
  expect(s.evidence.close().ok).toBe(true);
  fill();
  expect(s.store.findReceipt(s.evidence.key)).toEqual(ok(null));
});

it.each(['missing', 'write-failed'] as const)('keeps the owner held when retirement evidence is %s', async (failure) => {
  const store = freshStore(), bus = recording().bus;
  onTestFinished(() => { store.close(); });
  const added = store.addTask('one request', 'implement');
  if (!added.ok) throw added.error;
  const result = await withTaskOwner(store, added.value, () => {
    const claimed = claimNativeAssignment({ store, bus }, added.value, start);
    if (!claimed.ok || claimed.value.evidence === undefined) throw new Error('missing assignment');
    const begun = claimed.value.evidence.begin();
    if (!begun.ok) throw new Error(begun.error);
    if (failure === 'write-failed') {
      expect(claimed.value.evidence.observed(begun.value, observation).ok).toBe(true);
      const writing = vi.spyOn(store, 'keepReceipt').mockReturnValue(err(new Error('evidence unavailable')));
      onTestFinished(() => { writing.mockRestore(); });
    }
    expect(() => { claimed.value.retired(); }).toThrow(failure === 'missing' ? 'unresolved assignment' : 'evidence unavailable');
    return Promise.resolve(ok(undefined));
  });
  expect(result.ok).toBe(false);
  const row = store.task(added.value);
  if (!row.ok || row.value === null) throw new Error('missing task');
  expect(row.value.ownerToken).not.toBe('');
});

it('keeps the captured request and worker namespace through intent and observation', () => {
  const s = setup();
  const began = s.evidence.begin('immutable-request');
  if (!began.ok) throw new Error(began.error);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { attempts: [{ id: began.value, request: 'immutable-request' }] } });
  const observed = { ...observation, workerHome: '/private/vendor/worker-leg' };
  expect(s.evidence.observed(began.value, observed).ok).toBe(true);
  expect(readNativeAssignment(s.store, s.evidence.key)).toMatchObject({ value: { attempts: [{ id: began.value, request: 'immutable-request', observed }] } });
});
