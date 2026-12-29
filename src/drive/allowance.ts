// How far a goal may go: a stretch of steps and time that counts again each time the page moves, inside the most the whole
// goal may take. A goal ends where it stops getting anywhere, not at a fixed count.
import { GOAL } from '../core/budgets.js';
import type { Look } from './hands.js';
import type { PersonWait } from './person-wait.js';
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

/** The whole goal's limits alone: how often its page moved is no part of them. */
export const wholeLimits = (s: { readonly executed: number }, person: Pick<PersonWait, 'ms' | 'ends'>): Allowance => {
  const began = Date.now();
  const steps: Allowance['steps'] = () => ({ left: GOAL.mostSteps - s.executed, said: `the most steps a goal may take (${String(GOAL.mostSteps)})` });
  const time: Allowance['time'] = () => {
    const by = began + GOAL.mostMs + person.ms();
    return by < person.ends ? { by, said: `the most time a goal may take (${String(GOAL.mostMs / MS_PER_S)} s)` } : { by: person.ends, said: `the longest a goal may take from its call, every wait included (${String(GOAL.callMs / MS_PER_S)} s)` };
  };
  const spent = (): string | null => {
    const count = steps(), clock = time();
    return count.left <= 0 ? `${count.said} is spent` : Date.now() >= clock.by ? `${clock.said} is spent` : null;
  };
  return { steps, time, spent };
};

export const allowance = (s: Moved & { readonly ran: readonly PlanStep[]; readonly executed: number }, person: Pick<PersonWait, 'ms' | 'ends'>): Allowance => {
  const began = Date.now(), from = { executed: 0, ran: 0, at: began, waited: 0 };
  const renewed = (): void => { if (progressed(s, s.ran.slice(from.ran))) Object.assign(from, { executed: s.executed, ran: s.ran.length, at: Date.now(), waited: person.ms() }); };
  const steps: Allowance['steps'] = () => {
    renewed();
    const stretch = GOAL.steps - (s.executed - from.executed), whole = GOAL.mostSteps - s.executed;
    return whole < stretch ? { left: whole, said: `the most steps a goal may take (${String(GOAL.mostSteps)})` } : { left: stretch, said: `the step budget (${String(GOAL.steps)}) since the page last changed` };
  };
  const time: Allowance['time'] = () => {
    renewed();
    const waited = person.ms();
    const stretch = { by: from.at + GOAL.ms + waited - from.waited, said: `the time budget (${String(GOAL.ms / MS_PER_S)} s) since the page last changed` };
    const whole = { by: began + GOAL.mostMs + waited, said: `the most time a goal may take (${String(GOAL.mostMs / MS_PER_S)} s)` };
    const call = { by: person.ends, said: `the longest a goal may take from its call, every wait included (${String(GOAL.callMs / MS_PER_S)} s)` };
    return [whole, call].reduce((first, x) => (x.by < first.by ? x : first), stretch);
  };
  const spent = (): string | null => {
    const { left, said } = steps(), clock = time();
    return left <= 0 ? `${said} is spent` : Date.now() >= clock.by ? `${clock.said} is spent` : null;
  };
  return { steps, time, spent };
};
