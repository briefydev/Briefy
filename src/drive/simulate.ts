// Before a press that changes a site (T5, D17) a card is raised with what the press does. What it does is the field
// the model that planned it declares (`steps.ts` `does`), never words Briefy reads off the control, and one page fact
// stands beside it: a press that submits a payment field pays, whatever was declared. Every such press asks, or parks
// under full-auto, and no standing "always" covers one (`permissions.ts`).
import { isLoopbackUrl } from '../core/hosts.js';
import { paymentReach, worldChangeReach } from '../workers/describe.js';
import { declaredOf, type Does } from './steps.js';
import type { PlanStep } from './plan.js';
import type { PermissionRequest } from '../workers/adapter.js';

/** A press as it is judged: what its model declared, where the page is, and whether the page read it as submitting a
 *  payment field (`protocol.ts` `pays`). */
export type Press = { readonly does: Does; readonly where: string; readonly pays: boolean };

/** **Whether a press changes the site**: as declared, or where it submits a payment field — and **never on this
 *  machine**: a page on loopback is the task's own app, its state is the diff, and the diff is the review. The one
 *  reading for the driver's steps and the worker's click tool (`workers/browser-tool.ts`). */
export const changesTheSite = ({ does, where, pays }: Press): boolean => !isLoopbackUrl(where) && (pays || does !== 'reads');

/** The steps that press: a click, a tap, a key — and the browser's own hands' press, keys and code in the page. */
const PRESSES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'key', 'pointer', 'keys', 'code']);
/** Whether a step presses something that changes the site. A hover presses nothing: never. */
export const pressChanges = (s: PlanStep, at: Omit<Press, 'does'>): boolean => PRESSES.has(s.step) && changesTheSite({ ...at, does: declaredOf(s) });

/** What such a press does, as its card says it and as the gate reads it from the reach: money as money, anything else
 *  as a decision that is yours. */
export type Consequence = { readonly said: string; readonly reach: (origin: string) => string };
const PAYS: Consequence = { said: 'it pays, and nothing here prices that', reach: paymentReach };
const DECIDES: Consequence = { said: 'it changes the site and needs your decision', reach: worldChangeReach };
/** A press pays where it is declared to, or where what it submits holds a payment field. */
export const consequenceOf = ({ does, pays }: Pick<Press, 'does' | 'pays'>): Consequence => (pays || does === 'pays' ? PAYS : DECIDES);

/** What the plan says a step will do (T48), '' when it says nothing. */
export const outcomeOf = (s: PlanStep): string => ('outcome' in s && typeof s.outcome === 'string' ? s.outcome : '');
/** A planned press's consequence, as declared, its card saying the plan's own outcome first. */
export const stepConsequence = (s: PlanStep, at: Pick<Press, 'pays'>): Consequence => {
  const does = consequenceOf({ does: declaredOf(s), pays: at.pays }), outcome = outcomeOf(s);
  return outcome === '' ? does : { ...does, said: `${outcome}; ${does.said}` };
};

/** What a goal's card says when its plan declares that reaching it pays. */
export const GOAL_PAYS = 'its plan says this goal pays, and nothing here prices that';
/** The card for such a goal, before any step runs: money at the site the hands are on. */
export const goalPaysCard = (hands: string, goal: string, origin: string): PermissionRequest => ({ tool: `mcp__briefy__${hands}`, input: { goal }, what: `${hands}: ${goal} at ${origin} — ${GOAL_PAYS}`, blastRadius: paymentReach(origin), reversible: false });
