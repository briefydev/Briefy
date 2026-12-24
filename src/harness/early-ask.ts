// **Asked before the worker did anything**: an interrupted leg that made no call ends in the vendor's error, and is no
// vendor that never started. With nothing to checkpoint, a pause is a pause then, and a tell goes to the same worker.
import { err, type Result } from '../core/result.js';
import { pausedOutcome } from './legs.js';

type Asks = Owed & { readonly pauses: ReadonlyMap<string, string> };
export type Step<P> = { readonly outcome: Result<never, string> } | { readonly next: { readonly p: P; readonly input: string } };

/** The words a task is owed until a worker takes them: `told`, for its next leg; `handing`, in a leg's input now; `unheard`,
 *  in one whose worker never answered; `heard`, taken in the attempt now running, owed again if it does nothing (`letGo`). */
export type Owed = { readonly told: Map<string, string[]>; readonly handing: Map<string, string[]>; readonly unheard: Map<string, string[]>; readonly heard: Map<string, string[]> };
export const owedTo = (): Owed => ({ told: new Map(), handing: new Map(), unheard: new Map(), heard: new Map() });
/** What the next `taken` hands a task, which a brief built before it leaves out: what no worker answered, then its queue. */
export const owing = (owed: Owed, taskId: string): readonly string[] => [...(owed.unheard.get(taskId) ?? []), ...(owed.told.get(taskId) ?? [])];
/** `words` put on a task's queue: after what waits there, or `ahead` of it. */
export const owe = (queue: Map<string, string[]>, taskId: string, words: readonly string[], ahead = false): void => { if (words.length > 0) queue.set(taskId, ahead ? [...words, ...(queue.get(taskId) ?? [])] : [...(queue.get(taskId) ?? []), ...words]); };
/** A task's words, taken off `queue`. */
export const drained = (queue: Map<string, string[]>, taskId: string): string[] => { const words = queue.get(taskId) ?? []; queue.delete(taskId); return words; };

/** The words owed a task, unheard first, then its queue's, taken for one leg's input: `handing` holds them until that
 *  leg's worker answers (`tell-card.ts queuedTells`), so a daemon after one that stopped first hands them on. */
export const taken = (queue: Map<string, string[]>, taskId: string, owed: Owed): readonly string[] => { const words = [...drained(owed.unheard, taskId), ...drained(queue, taskId)]; owe(owed.handing, taskId, words); return words; };
/** A leg is over: what its input carried and its worker never answered is owed again. */
export const unanswered = (owed: Owed, taskId: string): void => { owe(owed.unheard, taskId, drained(owed.handing, taskId), true); };
/** Every word a leg's input carried that no worker answered, taken out for the first leg of the task's next run. */
export const notHeard = (owed: Owed, taskId: string): readonly string[] => { unanswered(owed, taskId); return drained(owed.unheard, taskId); };

/** How a leg is handed what it was told — `## from the user`, a line each in the order said — or '' for nothing. */
export const fromTheUser = (told: readonly string[]): string => (told.length === 0 ? '' : `\n## from the user\n${told.map((t) => `- ${t}`).join('\n')}`);

/** An input that reached no worker, without the words it carried, which are owed again: `input` for a worker that takes up the
 *  conversation it was for, `after` for one whose own brief comes first. A `Turn`'s `after` is what followed its brief. */
export type Turn = { readonly input: string; readonly after?: string };
export const unsent = (owed: Owed, taskId: string, { input, after }: Turn): Required<Turn> => { const bare = input.replace(fromTheUser(owed.unheard.get(taskId) ?? []), ''); return { input: bare, after: after ?? `\n${bare}` }; };

/** What an ask means for a leg that made no call: the task paused, or the same worker's next input — or null, for
 *  a leg that did work, which a checkpoint answers as it always has. `touched` is called where the pause stands:
 *  the worker was there, so the outcome is said, and no next model is tried. */
export const earlyStep = <P extends { readonly taskId: string }>(leg: { readonly touched: boolean }, p: P, asks: Asks, touched: () => void): Step<P> | null => {
  if (leg.touched) return null;
  const pause = asks.pauses.get(p.taskId);
  if (pause !== undefined) {
    touched();
    return { outcome: err(pausedOutcome(pause)) };
  }
  // Only a new tell asks for another leg here; words already owed ride along with it.
  return !asks.told.has(p.taskId) ? null : { next: { p, input: `Carry on with the task.${fromTheUser(taken(asks.told, p.taskId, asks))}` } };
};
