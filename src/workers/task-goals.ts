// The goals of a task that are held in a small session of their own, on the model and the sign-in of the task's worker. The
// worker's call waits for the goal, and its session is asked nothing on the way.
import type { Connection } from '../browser/older.js';
import { ok, type Result } from '../core/result.js';
import type { Took } from '../drive/took.js';
import type { TurnTook } from '../drive/turn-took.js';
import type { WorkerDrive } from '../drive/worker.js';
import type { Effort } from '../providers/types.js';
import type { GoalSessions } from './goal-session.js';

/** What a goal runs with where a session holds it. `earlier`: what the task's goals before it did. */
export type Holding = { readonly signal: AbortSignal; readonly converse: WorkerDrive['converse']; readonly earlier: TurnTook; readonly tooOld: (from: Connection) => void };
/** Null where no session holds this task's goals, or the browser's extension is too old for one: nothing ran then. */
export type HoldGoal = (work: (held: Holding) => Promise<string>, signal?: AbortSignal) => Promise<string | null>;

/** What a task's row says of the worker that has it. */
export type Worked = { readonly workerId?: string | null; readonly adapter?: string | null; readonly model?: string | null };
export type OwnSessions = { readonly sessions: Pick<GoalSessions, 'takes' | 'hold'>; readonly effort: (model: string | null) => Effort | null };

type Life = { readonly over: AbortController; took: readonly Took[] };
type TaskGoals = {
  readonly hold: (taskId: string, ...on: Parameters<HoldGoal>) => ReturnType<HoldGoal>;
  /** Stops the task's goals and forgets what they did. */
  readonly close: (taskId: string) => void;
  readonly open: () => Iterable<string>;
};

const saidOf = (r: Result<string, string>): string => (r.ok ? r.value : r.error);

export const taskGoals = (taskOf: (taskId: string) => Worked | null, own: OwnSessions | undefined): TaskGoals => {
  const lives = new Map<string, Life>();
  const lifeOf = (taskId: string): Life => {
    const life = lives.get(taskId) ?? { over: new AbortController(), took: [] };
    lives.set(taskId, life);
    return life;
  };
  return {
    open: () => lives.keys(),
    close: (taskId) => { lives.get(taskId)?.over.abort('the task ended'); lives.delete(taskId); },
    hold: async (taskId, work, called) => {
      const { workerId, adapter, model } = taskOf(taskId) ?? {};
      if (own === undefined || !workerId || !adapter || !own.sessions.takes(adapter, 'task')) return null;
      const life = lifeOf(taskId), signal = called === undefined ? life.over.signal : AbortSignal.any([called, life.over.signal]);
      const earlier: TurnTook = { add: (took) => { life.took = [...life.took, ...took]; }, all: () => life.took };
      const runs = model === undefined || model === '' ? null : model, old: Connection[] = [];
      const held = await own.sessions.hold({ task: { id: taskId, workerId }, signal, adapter, model: runs, effort: own.effort(runs) }, async ({ converse }) => ok(await work({ signal, converse, earlier, tooOld: (from) => { old.push(from); } })));
      return old.length > 0 ? null : saidOf(held);
    },
  };
};
