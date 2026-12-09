// **A lesson lives by what it was useful for** (the learning plan, step 2, 2026-10-06; after ReMe's utility pruning).
// A worker's lesson is handed to tasks by how often tasks leaned on it (`lesson.ts lessonsFor`) — a count that only ever
// grows, so a lesson that led five tasks astray kept its place at the top of every brief. Each task's compile now
// records the lessons it was handed (`task.compiled.lessons`); here a lesson handed to five or more tasks that have
// ended expires when fewer than half of them merged and stayed merged. Ended is merged, merged and undone, or failed —
// a task still at work or waiting on a merge is not counted either way. Only a worker's lesson is weighed: a fact you
// wrote, or a scan's, is never touched.
import type { EventBus } from '../core/events.js';
import { isLesson } from './lesson.js';
import { taskRows, type Store } from './store.js';

/** Handed to fewer tasks than this, a lesson has not been tried enough to judge. */
const TRIED = 5;
/** The share of its ended tasks that must have merged and stayed merged for a lesson to stay. */
const KEPT_SHARE = 0.5;
/** How far back the compiles and undos are read: a cap, not a window. */
const READ = 20_000;

type Prune = Pick<Store, 'recent' | 'tasks' | 'memoryById' | 'setExpiry'>;

/** How each task ended: true merged and stayed so, false failed or undone, absent while it has not ended. */
const endings = (store: Prune): ReadonlyMap<string, boolean> => {
  const undone = store.recent(['task.reverted'], READ);
  const reverted = new Set((undone.ok ? undone.value : []).flatMap((e) => (e.type === 'task.reverted' ? [e.taskId] : [])));
  const ended = new Map<string, boolean>();
  for (const t of taskRows(store)) {
    if (reverted.has(t.id)) ended.set(t.id, false);
    else if (t.state === 'merged') ended.set(t.id, true);
    else if (t.state === 'failed') ended.set(t.id, false);
  }
  return ended;
};

/** Each lesson's ended tasks, by the compiles that handed it. */
const handedTo = (store: Prune, ended: ReadonlyMap<string, boolean>): ReadonlyMap<number, readonly boolean[]> => {
  const compiled = store.recent(['task.compiled'], READ);
  const tasks = new Map<number, Map<string, boolean>>();
  for (const e of compiled.ok ? compiled.value : []) {
    const end = e.type === 'task.compiled' ? ended.get(e.taskId) : undefined;
    if (e.type !== 'task.compiled' || end === undefined) continue;
    for (const id of e.lessons) tasks.set(id, (tasks.get(id) ?? new Map<string, boolean>()).set(e.taskId, end));
  }
  return new Map([...tasks].map(([id, by]) => [id, [...by.values()]]));
};

/** Expires, as of `now`, every worker lesson tried enough and useful too rarely; says each why. Returns how many. */
export const pruneLessons = (store: Prune, bus: EventBus, now: number): number => {
  let pruned = 0;
  for (const [id, ends] of handedTo(store, endings(store))) {
    const good = ends.filter(Boolean).length;
    if (ends.length < TRIED || good >= ends.length * KEPT_SHARE) continue;
    const found = store.memoryById(id);
    const m = found.ok ? found.value : null;
    if (m === null || !isLesson(m) || (m.expiresAt !== null && m.expiresAt <= now)) continue;
    store.setExpiry(id, now);
    bus.emit({ type: 'memory.disputed', id, text: m.text, why: `merged and stayed merged in ${String(good)} of the ${String(ends.length)} tasks it was handed to`, source: 'usefulness', until: now });
    pruned += 1;
  }
  return pruned;
};
