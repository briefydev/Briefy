import { describe, expect, it, onTestFinished } from 'vitest';
import { taskRequest } from '../memory/task-completion.js';
import { nativeRequestBinding } from '../workers/native-request.js';
import { valueOf } from '../memory/fixture.js';
import { freshStore, recording } from './fixture.js';
import { nativeRequestAuthority, nativeSessionAuthority } from './native-authority.js';

const opened = () => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  return store;
};

it('lets a session run under any kept rule, which is text its agent is told', () => {
  const store = opened();
  for (const text of ['ask me before deploy', 'never run git push', 'never ask me']) {
    const kept = store.insertMemory({ text, kind: 'rule', source: 'user', repo: '/r', here: true });
    if (!kept.ok) throw kept.error;
  }
  expect(nativeSessionAuthority(store, null)).toEqual({ ok: true, value: undefined });
});

it('fails closed for a missing task', () => {
  expect(nativeSessionAuthority(opened(), 'missing').ok).toBe(false);
});

const told = (store: ReturnType<typeof opened>, text: string): void => {
  expect(recording(store).bus.emit({ type: 'task.told', taskId: '1', text })).not.toBeNull();
};
/** A task whose worker was handed its request and bound to it, as a leg binds a native worker. */
const withTask = (): ReturnType<typeof opened> => {
  const store = opened();
  expect(store.ensureTask('1', 'ordinary task', 'implement').ok).toBe(true);
  return store;
};
const handed = (): { readonly store: ReturnType<typeof opened>; readonly captured: string; readonly binding: ReturnType<typeof nativeRequestBinding> } => {
  const store = withTask();
  const captured = valueOf(taskRequest(store, '1'));
  const binding = nativeRequestBinding({ required: true });
  expect(binding.bind(nativeRequestAuthority(store, '1', captured)).ok).toBe(true);
  return { store, captured, binding };
};

describe('a native worker bound to the task it was handed', () => {
  it('acts on after the user tells it something, and the sends after the tell bind to the same order', () => {
    const { store, captured, binding } = handed();
    told(store, 'also cover the empty case');
    expect(binding.check().ok).toBe(true);
    // The checkpoint is handed under the request from before the tell, the leg that carries the line under the one after.
    expect(binding.bind(nativeRequestAuthority(store, '1', captured)).ok).toBe(true);
    expect(binding.bind(nativeRequestAuthority(store, '1', valueOf(taskRequest(store, '1')))).ok).toBe(true);
    told(store, 'and the full one');
    expect([binding.check().ok, binding.bind(nativeRequestAuthority(store, '1', captured)).ok]).toEqual([true, true]);
  });

  // A checkpoint with no trusted basis is handed an empty request: it binds nothing, and the binding answers as before.
  it.each([
    { required: true, ok: false },
    { required: false, ok: true },
  ])('binds nothing for an empty request, and lets it through only where none is required ($required)', ({ required, ok }) => {
    const store = withTask();
    const unbound = nativeRequestBinding({ required });
    expect(nativeRequestAuthority(store, '1', '').expected).toBe('');
    expect([unbound.bind(nativeRequestAuthority(store, '1', '')).ok, unbound.expected()]).toEqual([ok, undefined]);
  });

  it('keeps the tell in the completion proof: a report under the request before it is not the task’s request', () => {
    const { store, captured } = handed();
    told(store, 'also cover the empty case');
    expect(valueOf(taskRequest(store, '1'))).not.toBe(captured);
  });

  it.each([
    { change: 'an edited brief', patch: { brief: 'another task' } },
    { change: 'a changed goal', patch: { goalId: 'g2' } },
    { change: 'changed rules', patch: { rulesHash: 'other-rules' } },
  ] as const)('refuses the next act after $change, and a send handed under the order before it', ({ patch }) => {
    const { store, captured, binding } = handed();
    expect(store.updateTask('1', patch).ok).toBe(true);
    expect(binding.check().ok).toBe(false);
    const after = nativeRequestBinding({ required: true });
    expect(after.bind(nativeRequestAuthority(store, '1', captured)).ok).toBe(false);
  });

  it('refuses the next act once the task row cannot be read', () => {
    const { store, binding } = handed();
    expect(store.deleteTask('1').ok).toBe(true);
    expect(binding.check().ok).toBe(false);
  });

  it('refuses new work after a stop, whatever the order', () => {
    const { store, binding } = handed();
    expect(store.updateTask('1', { stopReason: 'stopped from the board', stopRevision: 1 }).ok).toBe(true);
    expect(binding.check().ok).toBe(true);
    expect(nativeSessionAuthority(store, '1').ok).toBe(false);
  });
});
