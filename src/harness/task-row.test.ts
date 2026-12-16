import { expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { seedStore } from '../memory/fixture.js';
import { taskIn } from '../memory/store.js';
import { moveTask } from './task-row.js';

const oneTask = () => {
  const store = seedStore([]), bus = createBus(), heard: Stamped[] = [];
  const made = store.addTask('add a line', 'feature');
  if (!made.ok) throw made.error;
  bus.subscribe((event) => heard.push(event));
  return { store, bus, heard, id: made.value };
};

it('tells a move on the row’s own repo, falling back to the one the event names', () => {
  const { store, bus, heard, id } = oneTask();
  const named = { ...store, task: () => ({ ok: true as const, value: null }) };
  expect(moveTask({ store: named, bus }, id, {}, { type: 'task.resumed', repo: '/named' }).ok).toBe(true);
  expect(moveTask({ store, bus }, id, { repo: '/own' }, { type: 'task.resumed', repo: '/named' }).ok).toBe(true);
  expect(moveTask({ store, bus }, id, {}, { type: 'task.resumed', repo: '/named' }).ok).toBe(true);
  expect(heard.map((event) => event.repo)).toEqual(['/named', '/own', '/own']);
});

it('keeps the row and says nothing where the move is refused', () => {
  const { store, bus, heard, id } = oneTask();
  const before = taskIn(store, id);
  const event = { type: 'task.failed', message: 'stopped' } as const;
  expect(moveTask({ store, bus }, { id, expectedState: 'running' }, { state: 'failed', fromStates: ['queued'] }, event).ok).toBe(false);
  expect(moveTask({ store, bus }, id, { state: 'failed', fromStates: ['running'] }, event).ok).toBe(false);
  expect(taskIn(store, id)).toEqual(before);
  expect(heard).toEqual([]);
});
