import { expect, it, onTestFinished } from 'vitest';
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

it('keeps the captured request fixed while reading committed steering', () => {
  const store = opened();
  expect(store.ensureTask('1', 'ordinary task', 'implement').ok).toBe(true);
  const original = nativeRequestAuthority(store, '1', 'captured');
  const before = original.current();
  expect(recording(store).bus.emit({ type: 'task.told', taskId: '1', text: 'new requirement' })).not.toBeNull();
  expect(original.expected).toBe('captured');
  expect(original.current()).not.toEqual(before);
});
