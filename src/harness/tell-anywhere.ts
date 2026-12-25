// **A tell reaches the task wherever it runs** (task row 27). A task id is the daemon's — one tasks table serves every
// repo (`store-tasks.ts` nextTaskId) — so `/tell 7 …` typed in one project to a task running in another answered
// "not running" while it ran. Each attached repo leaves its runner's tell here, by repo; a tell this repo's runner
// refused goes to the repo the task's row names, and the answer says which project took the words, since this
// board does not show that task. Only the words cross: the room, its tab and its lists stay their project's.
import { basename } from 'node:path';
import type { EventBus, TellBy } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { WORK_OVER, type Store } from '../memory/store.js';
import { keepOwner } from './plan-card.js';
import { workNamed } from './review-name.js';
import type { TaskRunner } from './tasks.js';

export type Tellers = Map<string, TaskRunner['tell']>;

/** This repo's tells, from every project: its runner's is left here for the others while it is attached (`stop` lets
 *  go of it), and `tell` turns what this repo's own runner `said` into the answer — kept, unless it refused a task
 *  another attached repo holds; then that repo's runner takes the words. */
export const tellsFrom = (o: { readonly store: Store; readonly tellers: Tellers; readonly repo: string }, workers: { readonly runner: TaskRunner } | null): { readonly tell: (taskId: string, text: string, said: Result<string, string>, by?: TellBy) => Result<string, string>; readonly stop: () => void } => {
  const mine = workers?.runner.tell;
  if (mine !== undefined && o.repo !== '') o.tellers.set(o.repo, mine);
  return {
    tell: (taskId, text, said, by) => {
      if (said.ok) return said;
      const rows = o.store.tasks();
      const home = rows.ok ? (rows.value.find((r) => r.id === taskId)?.repo ?? '') : '';
      const there = home === '' || home === o.repo ? undefined : o.tellers.get(home);
      if (there === undefined) return said;
      const told = there(taskId, text, by);
      return told.ok ? ok([told.value, `in ${basename(home)}`].filter((part) => part !== '').join(' — ')) : told;
    },
    stop: () => {
      if (mine !== undefined && o.tellers.get(o.repo) === mine) o.tellers.delete(o.repo);
    },
  };
};

/** **`/tell gN <words>`: what you tell a running goal is its owner's word** (the conflict-settled-once goal): kept on the
 *  goal's own row with the plan card's append (`plan-card.ts keepOwner`), so every later task of that goal reads it in
 *  its brief and review (`answers.ts ownersWord`) and the goal's row and card show it (`goal.owner`). Only your own
 *  words: Briefy's carried ones are never its owner's. Only a goal of this project that has not ended; and the answer
 *  says kept only once the words are written. A task's id goes on through `tellsFrom` as before.
 *  Kept for later tasks and sent to no running program, which is what lets a program run on as it is said (`moverOf`). */
export const tellGoal = (o: { readonly store: Pick<Store, 'goal' | 'updateGoal'>; readonly bus: EventBus; readonly repo: string }, goalId: string, text: string, by?: TellBy): Result<string, string> => {
  if (by === 'briefy') return err('this work keeps only your own words');
  if (text.trim() === '') return err('say what to tell this work');
  const goal = o.store.goal(goalId);
  if (!goal.ok) return err(goal.error.message);
  if (goal.value === null) return err('no planned work found');
  const title = workNamed(goalId, goal.value.line);
  if (goal.value.repo !== o.repo) return err(`${title} is ${goal.value.repo === null ? 'no project\'s' : `in ${basename(goal.value.repo)}`} — tell it there`);
  if (WORK_OVER.has(goal.value.state)) return err(`${title} is ${goal.value.state} — nothing to tell it`);
  const kept = keepOwner(o.store, goal.value, text.trim(), o.bus);
  return kept.ok ? ok(`kept on ${title}: its later tasks read it as your word`) : err(`not kept on ${title}: ${kept.error}`);
};
