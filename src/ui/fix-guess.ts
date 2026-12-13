// **An error's fix is the composer's suggestion** (task row 118, the owner 2026-10-10: "Instead of telling user to do
// after showing an error if we can resolve it we should show it in our suggestion and if its a command we should exact
// command in suggestion with “!”"). The suggestion already has a place: the guess at your next line (task row 96), drawn
// dim in the empty composer, Tab to take, Enter to send (`offer.ts guessOf`). A failure that knows its exact fix
// (`harness/fault.ts faultOf`) puts it there — a Briefy command with all it takes, a shell line as `!cmd`, or the line you
// sent, again — and a failure that does not leaves the composer as it was: a wrong fix offered is worse than none.
import { faultOf, taskFailed } from '../harness/fault.js';
import type { Stamped } from '../core/events.js';
import type { Fault } from '../core/fault.js';
import { stoppedBy } from '../core/words.js';
import type { Line } from './state.js';

export type Guess = {
  readonly turnId: string;
  readonly line: string;
  /** An error's fix rather than a model's guess: it stands with no answer under it, until the next turn. */
  readonly fix?: true;
  /** The task the fix carries on: it goes once that task moves another way. */
  readonly task?: string;
};

/** The suggestion a failure leaves, or null: `again` is the line to send again where the fix is that. */
export const fixGuess = (message: string, o: { readonly turnId: string; readonly again: string | null; readonly task?: string; readonly fault?: Fault | undefined }): Guess | null => {
  const fix = faultOf(message, o.fault).fix;
  const line = fix === null ? null : 'line' in fix ? fix.line : o.again;
  return line === null || line.trim() === '' ? null : { turnId: o.turnId, line, fix: true, ...(o.task === undefined ? {} : { task: o.task }) };
};

/** The line the turn in flight answers: yours, never the daemon's news, which opens a turn of its own. */
export const lineAsked = (lines: readonly Line[]): string | null => {
  const opened = lines.findLast((l) => l.kind === 'you' || (l.kind === 'note' && l.news !== undefined));
  return opened?.kind === 'you' ? opened.text : null;
};

/** A task's failure offers its fix — `/resume 3`, `!git init`, what its card's step names — and a stop you made none. */
export const taskGuess = (e: Stamped, turnId: string): Guess | null =>
  e.type === 'task.failed' && stoppedBy(e.message) === null ? fixGuess(taskFailed(e.taskId, e.message), { turnId, again: null, task: e.taskId, fault: e.fault }) : null;

/** A task moving on its own way — resumed from its row, finished, paused, removed — takes its fix with it. */
const MOVES: ReadonlySet<string> = new Set(['task.started', 'task.resumed', 'task.done', 'task.merged', 'task.paused', 'task.dismissed']);
const taskOf = (e: Stamped): string | undefined => ('taskId' in e && typeof e.taskId === 'string' ? e.taskId : undefined);

/** The guess as it stands after this event: a task's fix offered after the task moved would be a wrong one. */
export const fixStands = (guess: Guess | null, e: Stamped): Guess | null => (guess?.task !== undefined && MOVES.has(e.type) && taskOf(e) === guess.task ? null : guess);
