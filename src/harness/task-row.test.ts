import { expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { seedStore } from '../memory/fixture.js';
import { err, ok } from '../core/result.js';
import { pausedByUser } from '../memory/held.js';
import { goalIn, taskIn } from '../memory/store.js';
import { BY_YOU } from '../tools/types.js';
import { awaitsGoalJudgment } from '../core/goal-recheck.js';
import { waitsOn } from './goal-block.js';
import { pausedOnRow, pausedOutcome } from './legs.js';
import { moveTask, rowSaved } from './task-row.js';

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

// A pause Briefy took and the user then made theirs kept Briefy's words, and read as one that lifts by itself.
it('makes a pause Briefy took the user’s in one move, and refuses Briefy’s resume of it without an alert', () => {
  const { store, bus, heard, id } = oneTask();
  store.updateTask(id, { state: 'paused', summary: pausedOutcome('as the vendor refused more usage') });
  const paused = pausedByUser(store, id, { pause: () => err('no worker holds it'), onRow: () => pausedOnRow({ store, bus }, id, BY_YOU) });
  expect([paused, taskIn(store, id)]).toMatchObject([ok(`task #${id} stays paused until you /resume ${id}`), { summary: pausedOutcome(BY_YOU), heldBy: 'user' }]);
  expect(heard.map((e) => e.type)).toEqual(['task.paused']);
  expect(rowSaved(bus, id, moveTask({ store, bus }, id, { state: 'queued', fromStates: ['paused'] }, { type: 'task.resumed' }))).toBe(false);
  expect([taskIn(store, id)?.state, heard.map((e) => e.type)]).toEqual(['paused', ['task.paused']]);
});

// What Briefy says of a goal the user holds (a failed advance, a park, a task it waits on) read as the goal's reason,
// and let a road meant for Briefy's own waits carry the goal on.
it('keeps the user’s words on a goal they hold, and refuses Briefy’s carry without an alert', () => {
  const { store, bus, heard } = oneTask();
  const goal = store.addGoal('ship the page');
  if (!goal.ok) throw goal.error;
  const g = goal.value;
  store.updateGoal(g, { state: 'awaiting', summary: `paused by you — /resume ${g} to carry on`, heldBy: 'user' });
  for (const summary of ['planned work could not continue: no branch', 'waiting on #1: paused', 'parked: its ceiling']) expect(store.updateGoal(g, { state: 'awaiting', fromStates: ['awaiting', 'running'], summary }).ok).toBe(true);
  expect(store.updateGoal(g, { summary: 'parked at its ceiling before the restart' }).ok).toBe(true);
  const row = goalIn(store, g);
  expect([row?.summary, waitsOn(row ?? null), awaitsGoalJudgment(row)]).toEqual([`paused by you — /resume ${g} to carry on`, false, false]);
  expect(rowSaved(bus, g, store.updateGoal(g, { state: 'running', fromStates: ['awaiting'], summary: 'runs on: #1 started again' }))).toBe(false);
  expect(store.updateGoal(g, { state: 'running', fromStates: ['awaiting'], summary: 'resumed by you', heldBy: '' }).ok).toBe(true);
  expect(heard.filter((e) => e.type === 'task.alert')).toEqual([]);
});
