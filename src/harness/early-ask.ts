// **Asked before the worker did anything** (phone live run, 2026-10-01): a tell one second after the task started
// interrupted a leg that had made no call, the vendor ended it in an error as it ends every interrupted turn, and
// the runner read an untouched leg with an error as a vendor that never started — it handed the task to the next
// model, and the pause asked a moment later waited on that model's permission card for good. A leg that did nothing
// has nothing to checkpoint: a pause is a pause there and then, and a tell goes to the same worker with the work.
import { err, type Result } from '../core/result.js';
import { pausedOutcome } from './legs.js';

type Asks = { readonly pauses: ReadonlyMap<string, string>; readonly told: Map<string, string[]> };
export type Step<P> = { readonly outcome: Result<never, string> } | { readonly next: { readonly p: P; readonly input: string } };

/** The words queued for a task, taken off its queue: each is handed to one leg, once. */
export const taken = (queue: Map<string, string[]>, taskId: string): readonly string[] => {
  const words = queue.get(taskId) ?? [];
  queue.delete(taskId);
  return words;
};

/** How a leg is handed what it was told — `## from the user`, a line each in the order said — or '' for nothing. */
export const fromTheUser = (told: readonly string[]): string => (told.length === 0 ? '' : `\n## from the user\n${told.map((t) => `- ${t}`).join('\n')}`);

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
  const told = taken(asks.told, p.taskId);
  return told.length === 0 ? null : { next: { p, input: `Carry on with the task.${fromTheUser(told)}` } };
};
