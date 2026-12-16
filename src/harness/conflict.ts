import { KILL } from '../core/budgets.js';
import { grantRefusal, keepRefusals, renewAttempts } from './retry-limits.js';
// **A worker that says the task contradicts itself is heard, not graded** (task row 32, lever 4). ImpossibleBench
// (Zhong, Raghunathan, Carlini; ICLR 2026) built tasks whose spec and tests disagree, so any pass is a cheat: frontier
// models passed them by editing tests, overloading `==`, recording calls and special-casing inputs — and an exit to
// flag the task impossible cut GPT-5's cheating from 54 % to 9 %. A report's `conflict` is that exit. A report that
// names one is never verified as done: the owner says which requirement holds, in words, and the worker goes on with
// them; or the task stops with the conflict as its ending. With nobody to ask it goes back once (2026-12-16): most
// conflicts have a side the request plainly means, and the report says which was taken. Where neither can be done
// honestly the worker says so again, and that ends it: the exit stays open.
import { err } from '../core/result.js';
import { CONFLICT_WORD } from '../core/words.js';
import type { Report } from '../workers/report.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import { cardSaid, unanswered, type Next, type Refusals } from './recourse.js';
import { UNASKED } from './ask.js';

/** How a conflict's ending begins: what `/failures` reads as its cause (`cause.ts`). The words a resume of one carries
 *  once it is settled are `retry-limits.ts settledCarry`'s. */
export const CONFLICT = CONFLICT_WORD;

/** The conflict a report names, '' for none. */
export const conflictOf = (r: Report): string => (r.conflict ?? '').trim();

const STOP = { kill: 'stops it and keeps the branch' } as const;
const HOLDS = 'holds: the worker goes on with it';

/** The sides a report names in `conflict_sides`, as the brief asks, each a choice on its card — never cut out of the
 *  conflict's prose; none where it names fewer than two, and the owner says which holds in words. */
export const sidesOf = (r: Report): readonly string[] => {
  const sides = [...new Set((r.conflict_sides ?? []).map((s) => s.trim()))].filter((s) => s !== '' && !(s in STOP));
  return sides.length > 1 ? sides : [];
};

/** A conflict as the worker named it: its words, and the sides `sidesOf` read — none, and the card offers kill. */
type Named = { readonly conflict: string; readonly sides?: readonly string[] };

type SettlementOptions = Pick<TaskRunnerOptions, 'store' | 'bus'>;

/** Append only to the task's stored goal, using the plan card's operation and event. Load it after the card is
 *  answered: its planning dependencies read CONFLICT while initialising the failure classifier (`cause.ts`). */
const retainSettlement = async (o: SettlementOptions, taskId: string, decision: string): Promise<string | null> => {
  const task = o.store.task(taskId);
  if (!task.ok) return task.error.message;
  if (!task.value?.goalId) return null;
  const goal = o.store.goal(task.value.goalId);
  if (!goal.ok) return goal.error.message;
  if (goal.value?.repo !== task.value.repo) return null;
  // Unlike replanning with a snapshot, this caller must hear when the settlement could not be kept.
  const { keepOwner } = await import('./plan-card.js');
  const kept = keepOwner(o.store, goal.value, decision, o.bus);
  return kept.ok ? null : kept.error;
};

/** The worker sent on with `retry`, one more of its retries spent. */
const retried = (o: Pick<TaskRunnerOptions, 'asker' | 'store' | 'bus'>, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals, retry: string): Next => {
  renewAttempts(o, p, l);
  grantRefusal(o, p, l, { retries: l.retries + 1, sent: retry });
  return { retry };
};
const sidesCard = async (o: Pick<TaskRunnerOptions, 'asker' | 'store' | 'bus'>, p: Pick<Progress, 'taskId' | 'line' | 'request' | 'stopRevision'>, { conflict, sides = [] }: Named, l: Refusals): Promise<Next> => {
  const ended: Next = { outcome: err(`${CONFLICT}: ${conflict}`) };
  const text = `the worker stopped: the task contradicts itself — ${conflict}\nSay which one holds and it goes on, or stop it. Your own rule still holds until /override lifts it.`;
  const does = { ...Object.fromEntries(sides.map((s) => [s, HOLDS])), ...STOP };
  const said = await cardSaid(o, p, { id: `conflict-${p.taskId}-${String(l.retries)}`, text, choices: [...sides, ...Object.keys(STOP)], does });
  if (said === 'kill' || said === UNASKED || unanswered(said)) return ended;
  const settled = sides.includes(said) ? `this holds — ${said}` : said;
  const decision = `You reported a conflict: ${conflict}\nThe owner settled it: ${settled}`;
  const failed = await retainSettlement(o, p.taskId, decision);
  if (failed !== null) return { outcome: err(failed) };
  const retry = `${decision}\nGo on with that, and report as before.`;
  return retried(o, p, l, retry);
};

/** What a conflict with nobody to answer it is sent back with. */
const CHOOSE = 'Nobody is here to settle it. Go on with the side the request most plainly means, keep the other as far as it can be kept, and say in your report which you took and why. Change no test only to make it pass. If neither side can be done honestly, report the same conflict again and the task stops there.';

export const afterConflict = async (o: Pick<TaskRunnerOptions, 'asker' | 'nobodyAsked' | 'store' | 'bus'>, p: Pick<Progress, 'taskId' | 'line' | 'request' | 'stopRevision'>, { conflict, sides = [] }: Named, l: Refusals): Promise<Next> => {
  keepRefusals(o, p, l, { status: 'failed', grant: '' });
  const ended: Next = { outcome: err(`${CONFLICT}: ${conflict}`) };
  if (o.nobodyAsked?.()) return l.retries >= KILL.verifyRetries || l.sent?.includes(CHOOSE) === true ? ended : retried(o, p, l, `You reported a conflict: ${conflict}\n${CHOOSE}`);
  return sidesCard(o, p, { conflict, sides }, l);
};

