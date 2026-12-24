// How far a goal may go: a stretch of steps and time that counts again each time the page moves, inside the most the whole
// goal may take. A goal ends where it stops getting anywhere, not at a fixed count.
import { GOAL } from '../core/budgets.js';
import type { Look } from './hands.js';
import { withAbort } from '../core/abort.js';
import { err, type Result } from '../core/result.js';
import type { PlanStep } from './plan.js';

const MS_PER_S = 1000;

type Moved = { readonly look: Look; /** The look the plan was written against. */ readonly written: Look };
/** Only the steps handed here can justify going on, by an action that ran and a page that changed since the plan was
 *  written: an earlier action is not credit forever. */
export const progressed = ({ look, written }: Moved, steps: readonly PlanStep[]): boolean =>
  steps.some((step) => step.step !== 'wait' && step.step !== 'expect' && step.step !== 'ask') && (look.where !== written.where || look.kept.fingerprint !== written.kept.fingerprint || look.text !== written.text);

/** A limit as it stands now, and what the goal's ending calls it: the stretch since the page last moved, or the whole goal's. */
type Limit = { readonly said: string };
export type Allowance = {
  readonly steps: () => Limit & { readonly left: number };
  readonly time: () => Limit & { readonly by: number };
  /** Which limit is spent, said; null while neither is. */
  readonly spent: () => string | null;
};

/** The whole goal's time, as its ending names it. */
const MOST = `the most time a goal may take (${String(GOAL.mostMs / MS_PER_S)} s)`;

/** `asked`: when the goal was asked for, where it waited for a worker first; the whole goal's time counts from there. */
export const allowance = (s: Moved & { readonly ran: readonly PlanStep[]; readonly executed: number }, asked: number = Date.now()): Allowance => {
  const from = { executed: 0, ran: 0, at: Date.now() };
  const renewed = (): void => { if (progressed(s, s.ran.slice(from.ran))) Object.assign(from, { executed: s.executed, ran: s.ran.length, at: Date.now() }); };
  const steps: Allowance['steps'] = () => {
    renewed();
    const stretch = GOAL.steps - (s.executed - from.executed), whole = GOAL.mostSteps - s.executed;
    return whole < stretch ? { left: whole, said: `the most steps a goal may take (${String(GOAL.mostSteps)})` } : { left: stretch, said: `the step budget (${String(GOAL.steps)}) since the page last changed` };
  };
  const time: Allowance['time'] = () => {
    renewed();
    const stretch = from.at + GOAL.ms, whole = asked + GOAL.mostMs;
    return whole < stretch ? { by: whole, said: MOST } : { by: stretch, said: `the time budget (${String(GOAL.ms / MS_PER_S)} s) since the page last changed` };
  };
  const spent = (): string | null => {
    const { left, said } = steps(), clock = time();
    return left <= 0 ? `${said} is spent` : Date.now() >= clock.by ? `${clock.said} is spent` : null;
  };
  return { steps, time, spent };
};

/** A goal not yet driving: when it was asked for, the signal its wait ends on, and what it waits for, as last said. */
export type Unstarted = { readonly asked: number; readonly signal: AbortSignal; readonly waits: (line: string) => void; /** The drive has begun: its own clock (`allowance`) holds it from here. */ readonly begun: () => void };

/** **A goal's time covers its wait to start.** `run` answers at the latest when the whole goal's time is spent with no
 *  drive begun, naming what it waited for; what it had taken is given back behind the answer. */
export const startsInTime = async <T>(run: (goal: Unstarted) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const late = new AbortController();
  let waited = '';
  const timer = setTimeout(() => { late.abort(); }, GOAL.mostMs);
  const begun = (): void => { clearTimeout(timer); };
  try {
    return await withAbort(run({ asked: Date.now(), signal: late.signal, waits: (line) => { waited = line; }, begun }), late.signal);
  } catch (cause) {
    if (!late.signal.aborted) throw cause;
    return err(`the goal never started: ${MOST} is spent${waited === '' ? '' : ` — ${waited}`}`);
  } finally {
    begun();
  }
};
