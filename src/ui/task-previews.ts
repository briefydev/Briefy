// **What a command would do with the task you are on**, in one line: read from the same table as the command's picker
// (`core/task-takes.ts`), so the two never disagree. Three answers: it takes the task, it takes it though the picker
// leaves it out (said as what will happen), or it refuses it (said about this task, in the daemon's words for its
// state). Where the client lacks a fact (a live worker, a kept session, a slot wait) the line says what the command
// does, never that it will work.
import { answerOf, type TaskFacts } from '../core/task-takes.js';

/** The task a preview reads: the facts the table reads, and what the client knows of its review. */
export type PreviewTask = TaskFacts & {
  /** The review task still reading it, '' where none is (`harness/findings.ts runningReview`). */
  readonly reviewing: string;
  /** Its row says a review finished on it. Whether that one still covers the branch is the daemon's to read. */
  readonly reviewed: boolean;
};
/** Where the task merges: the branch kept for it, '' where none was said, and the branch your checkout is on. */
export type Lands = { readonly on: string; readonly checkout: string };
type Line = (id: string, t: PreviewTask, lands: Lands) => string;
type Says = { readonly takes: Line; readonly typed?: Line; readonly refuses?: Line };

const goalTask = (id: string, t: PreviewTask): string => `#${id} is a task of ${t.goal}. Its work lands on the goal's branch`;
const noWork = (id: string): string => `#${id} has no work on a branch yet`;

const reviewLine: Line = (id, t) => {
  if (t.reviewing !== '') return `#${id} is being reviewed now, as task #${t.reviewing}`;
  return t.reviewed ? `Show the review of #${id} on record. If its branch moved since, /review ${id} buys a new one` : `Show the review of #${id}, or buy one where none is on record`;
};

const SAYS: Readonly<Record<string, Says>> = {
  '/diff': { takes: (id) => `Show what #${id} changed on its branch`, refuses: noWork },
  '/merge': {
    takes: (id, _t, lands) => `Merge #${id} into ${lands.on || (lands.checkout === '' ? 'your branch' : lands.checkout)}`,
    refuses: (id, t) => (t.goal !== '' ? `#${id} is a task of ${t.goal}. /merge ${t.goal} merges the goal` : t.row === 'merged' ? `#${id} is already merged` : t.row !== 'done' ? `#${id} is ${t.row}. Only finished work can be merged` : noWork(id)),
  },
  '/into': {
    takes: (id, _t, lands) => (lands.on === '' ? `Choose the branch #${id} merges into` : `#${id} merges into ${lands.on}. Name another branch to change it`),
    typed: (id) => `#${id} is merged. /into ${id} says where it landed`,
    refuses: (id, t) => (t.goal !== '' ? goalTask(id, t) : `#${id} is a review. It has nothing to land`),
  },
  '/pr': { takes: (id) => `Push #${id}'s branch and open a pull request`, refuses: (id, t) => (t.goal !== '' ? goalTask(id, t) : noWork(id)) },
  '/report': { takes: (id) => `Show the full report on #${id}` },
  '/drop': { takes: (id) => `Throw #${id} away. Its branch, PR and checkout go` },
  '/remove': {
    takes: (id, t) => (t.room ? `Close #${id}'s terminal and remove it from the board` : t.row === 'failed' ? `Remove #${id} from the board, with the work that waits on it` : `Remove #${id} from the board. /report ${id} still knows it`),
    refuses: (id, t) => `#${id} is ${t.row}. /kill stops it first`,
  },
  '/resume': {
    takes: (id, t) => (t.row === 'dropped' ? `Queue #${id} again` : `Continue #${id} from its last checkpoint`),
    // A second run of work under way is refused, never kept for later (`harness/legs.ts oneRun`).
    typed: (id, t) => RESUMED[t.row]?.(id) ?? `#${id} is ${t.row}. /resume ${id} starts it again`,
  },
  '/tell': {
    takes: (id, t) => (t.room ? `Send your words to #${id}'s terminal` : TOLD[t.row]?.(id) ?? `Send #${id} a message. It reads it at its next checkpoint`),
    refuses: (id, t) => `#${id} is ${t.row}. It cannot take a message`,
  },
  '/pause': {
    takes: (id, t) => (t.room ? `Pause #${id}` : PAUSED[t.row]?.(id) ?? `Ask #${id} to pause at its next checkpoint`),
    refuses: (id, t) => `#${id} is ${t.row}. Nothing is left to pause`,
  },
  '/kill': {
    takes: (id, t) => (t.row === 'queued' ? `Take #${id} out of the queue` : ['paused', 'blocked'].includes(t.row) ? `Close #${id} for good. Its checkout stays` : `Stop #${id}. Its checkout stays`),
    refuses: (id, t) => `#${id} is already ${t.row}. Nothing is left to stop; /remove ${id} clears its row`,
  },
  '/trace': { takes: (id) => `Show the latest events of #${id}` },
  '/rename': { takes: (id) => `Give #${id} a name of your own. Its row, tab and commands use it` },
  '/review': { takes: reviewLine },
};
/** What a pause does to a task no worker runs: it waits as yours until your /resume (`memory/held.ts pausedByUser`). */
const PAUSED: Readonly<Record<string, (id: string) => string>> = {
  queued: (id) => `Keep #${id} from starting until you /resume it`,
  paused: (id) => `Keep #${id} paused until you /resume it, as your pause`,
  blocked: (id) => `Keep #${id} paused until you /resume it, as your pause`,
};
/** What a typed resume does with work already queued or under way. */
const RESUMED: Readonly<Record<string, (id: string) => string>> = {
  queued: (id) => `#${id} is queued. /resume ${id} starts it only if nothing is starting it yet`,
  running: (id) => `#${id} is running already. /resume ${id} does nothing until its run has ended`,
  verifying: (id) => `#${id} is verifying already. /resume ${id} does nothing until its run has ended`,
};
/** Where a message to a task that is not running goes (`harness/tell-card.ts tellPaused`). */
const TOLD: Readonly<Record<string, (id: string) => string>> = {
  queued: (id) => `Send #${id} a message. It goes with its first leg`,
  paused: (id) => `Send #${id} a message for its next leg. It stays paused`,
  done: (id) => `Send #${id} a message for its saved session, where one was kept`,
};

/** The line for `command` on task `id`, or null for a command with no task preview. */
export const taskPreview = (command: string, id: string, t: PreviewTask, lands: Lands): string | null => {
  const says = SAYS[command];
  if (says === undefined) return null;
  const answer = answerOf(command, t);
  const line = answer === 'takes' ? says.takes : answer === 'typed' ? (says.typed ?? says.takes) : (says.refuses ?? says.takes);
  return line(id, t, lands);
};
