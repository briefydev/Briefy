// **Which tasks a command's picker offers**, from the facts the client and the daemon both hold: the row's own state,
// its goal, mode, branch and whether it is an agent you drive. The daemon decides; this only chooses what is offered.
// A wrong `false` costs an offer a typed id still reaches, so a fact the client lacks (a live worker, the slot queue,
// a kept session) offers, and a state this client has never heard of offers.
import { LIFECYCLE } from './lifecycle.js';

export type TaskFacts = { readonly row: string; readonly goal: string; readonly mode: string; readonly branch: string; readonly room: boolean };
type Takes = {
  readonly takes: (t: TaskFacts) => boolean;
  /** Taken by the daemon though the picker leaves it out: still reached by typing the id. */
  readonly typed?: (t: TaskFacts) => boolean;
  /** What an empty picker says. */
  readonly none: string;
};

/** The states in which work is over: nothing is left to stop (`harness/task-stop.ts endedForStop`). */
export const WORK_ENDED: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);
/** The finished rows a board row can be removed from: the rest is stopped first (`harness/crew.ts removeRow`). A
 *  dropped row is over too: nothing is left to stop, and `/kill` refuses it. */
export const REMOVABLE: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);
/** The rows a worker may still be pinned for (`harness/task-routing.ts`). */
export const UNPINNABLE: ReadonlySet<string> = new Set(['done', 'merged']);

const among = (...states: readonly string[]): ((t: TaskFacts) => boolean) => (t) => states.includes(t.row);
const own = (t: TaskFacts): boolean => t.goal === '' && t.branch !== '';

const TAKES: Readonly<Record<string, Takes>> = {
  '/kill': { takes: (t) => !WORK_ENDED.has(t.row), none: 'No task here is still going, so there is nothing to stop.' },
  '/pause': { takes: (t) => t.room || among('queued', 'running', 'verifying', 'paused', 'blocked')(t), none: 'No task here can be paused: every one is finished.' },
  // A typed resume queues finished or running work again (`harness/task-stop.ts resumeTaskRow`); the picker offers what waits.
  '/resume': { takes: among('paused', 'blocked', 'failed', 'dropped'), typed: among('queued', 'running', 'verifying', 'done', 'merged'), none: 'No task here is paused, blocked or failed, so there is nothing to resume.' },
  // A finished task takes a message only where its session was kept, which the client cannot see: it is offered.
  '/tell': { takes: (t) => t.room || among('queued', 'running', 'verifying', 'paused', 'done')(t), none: 'No task here can take a message.' },
  '/remove': { takes: (t) => t.room || REMOVABLE.has(t.row), none: 'No task here is finished, so none can be removed from the board. /kill stops one first.' },
  // A bare `/into` of merged work only says where it landed (`harness/lands-on.ts intoSaid`).
  '/into': { takes: (t) => t.goal === '' && t.mode !== 'review' && t.row !== 'merged', typed: (t) => t.goal === '' && t.mode !== 'review' && t.row === 'merged', none: 'No task here lands on a branch you choose: a goal’s tasks land on its branch.' },
  '/switch': { takes: (t) => t.room || among('running', 'verifying')(t), none: 'No task here is running, so there is no model to switch.' },
  '/merge': { takes: (t) => t.row === 'done' && own(t), none: 'No finished task here waits to merge. A goal’s tasks merge with /merge and the goal’s id.' },
  '/pr': { takes: own, none: 'No task here has a branch of its own to open a pull request for.' },
  '/first': { takes: among('queued'), none: 'No task here is queued, so there is nothing to move ahead.' },
  '/diff': { takes: (t) => t.branch !== '', none: 'No task here has work on a branch yet.' },
  '/pin': { takes: (t) => !UNPINNABLE.has(t.row), none: 'No task here can still be given a worker: all of them are finished.' },
};

const KNOWN: ReadonlySet<string> = new Set(Object.keys(LIFECYCLE.task.moves));

/** Whether `command`'s picker offers this task: every task for a command the table does not name. */
export const offers = (command: string, t: TaskFacts): boolean => !KNOWN.has(t.row) || (TAKES[command]?.takes(t) ?? true);
/** What the daemon does with this task, as far as the client can tell: `typed` where it takes one the picker leaves out. */
export type Answer = 'takes' | 'typed' | 'refuses';
export const answerOf = (command: string, t: TaskFacts): Answer => {
  if (offers(command, t)) return 'takes';
  return TAKES[command]?.typed?.(t) === true ? 'typed' : 'refuses';
};
/** What `command`'s picker says when it offers nothing; null for a command the table does not name, whose own answer
 *  to an empty list stands (`engine/command-run.ts choicesMessage`). */
export const noneOffered = (command: string): string | null => TAKES[command]?.none ?? null;
